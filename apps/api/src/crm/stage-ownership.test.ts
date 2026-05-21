/**
 * Sprint 21 — pure unit tests for the stage-ownership helpers.
 *
 * No DB. Exercises every branch of the resolution order documented
 * in `stage-ownership.ts`:
 *
 *   1. Empty / no-captain-start pipelines degrade to all-Lead-owned.
 *   2. Convention path (no `ownerKind` override): order < boundary
 *      → 'lead'; order >= boundary → 'operations'.
 *   3. Override path: `ownerKind = 'lead' | 'operations'` wins over
 *      the convention.
 *   4. `findCaptainStartStage` returns the matching row (lowest-
 *      order when duplicates exist as a defence) or null.
 *   5. `isStageOwner` type guard rejects everything outside the
 *      closed set.
 *
 * These tests run without `DATABASE_URL`. They lock the helper
 * contract so the consumers landing in Sprints 22–26 can rely on
 * the same behaviour.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  findCaptainStartStage,
  getStageOwner,
  isPostHandoffStage,
  isStageOwner,
  type StageLike,
} from './stage-ownership';

function s(partial: Partial<StageLike> & Pick<StageLike, 'code' | 'order'>): StageLike {
  return {
    id: `stage-${partial.code}`,
    isCaptainStart: false,
    ownerKind: null,
    ...partial,
  };
}

describe('Sprint 21 — stage-ownership helpers', () => {
  describe('findCaptainStartStage', () => {
    it('returns null when no stage has the flag', () => {
      const stages = [s({ code: 'new', order: 10 }), s({ code: 'contacted', order: 20 })];
      assert.equal(findCaptainStartStage(stages), null);
    });

    it('returns the flagged stage', () => {
      const stages = [
        s({ code: 'new', order: 10 }),
        s({ code: 'converted', order: 40, isCaptainStart: true }),
      ];
      const found = findCaptainStartStage(stages);
      assert.ok(found);
      assert.equal(found.code, 'converted');
    });

    it('returns the lowest-order match when (defensively) duplicates exist', () => {
      // The DB partial unique index prevents this in practice; the
      // helper tolerates it so callers do not crash on a malformed
      // export / fixture.
      const stages = [
        s({ code: 'new', order: 10 }),
        s({ code: 'first_handoff', order: 30, isCaptainStart: true }),
        s({ code: 'second_handoff', order: 40, isCaptainStart: true }),
      ];
      const found = findCaptainStartStage(stages);
      assert.ok(found);
      assert.equal(found.code, 'first_handoff', 'lowest-order captain-start wins');
    });

    it('returns null on an empty pipeline', () => {
      assert.equal(findCaptainStartStage([]), null);
    });
  });

  describe('isPostHandoffStage', () => {
    const stages = [
      s({ code: 'new', order: 10 }),
      s({ code: 'contacted', order: 20 }),
      s({ code: 'converted', order: 40, isCaptainStart: true }),
      s({ code: 'lost', order: 50 }),
    ];

    it('returns false for stages before the captain-start boundary', () => {
      assert.equal(isPostHandoffStage(stages[0]!, stages), false);
      assert.equal(isPostHandoffStage(stages[1]!, stages), false);
    });

    it('returns true for the captain-start stage itself', () => {
      assert.equal(isPostHandoffStage(stages[2]!, stages), true);
    });

    it('returns true for stages after the captain-start boundary', () => {
      assert.equal(isPostHandoffStage(stages[3]!, stages), true);
    });

    it('returns false everywhere when no stage carries the flag', () => {
      // Backward-compat: pre-Sprint-21 pipelines OR custom pipelines
      // an admin has not yet marked degrade to all-Lead-owned.
      const noHandoff = [
        s({ code: 'a', order: 10 }),
        s({ code: 'b', order: 20 }),
        s({ code: 'c', order: 30 }),
      ];
      for (const stage of noHandoff) {
        assert.equal(isPostHandoffStage(stage, noHandoff), false);
      }
    });
  });

  describe('getStageOwner — convention path (no override)', () => {
    const stages = [
      s({ code: 'new', order: 10 }),
      s({ code: 'contacted', order: 20 }),
      s({ code: 'converted', order: 40, isCaptainStart: true }),
      s({ code: 'lost', order: 50 }),
    ];

    it("returns 'lead' for stages before the boundary", () => {
      assert.equal(getStageOwner(stages[0]!, stages), 'lead');
      assert.equal(getStageOwner(stages[1]!, stages), 'lead');
    });

    it("returns 'operations' for the captain-start stage", () => {
      assert.equal(getStageOwner(stages[2]!, stages), 'operations');
    });

    it("returns 'operations' for stages after the boundary", () => {
      assert.equal(getStageOwner(stages[3]!, stages), 'operations');
    });

    it("degrades to 'lead' for every stage when no boundary is configured", () => {
      const noHandoff = [s({ code: 'a', order: 10 }), s({ code: 'b', order: 20 })];
      assert.equal(getStageOwner(noHandoff[0]!, noHandoff), 'lead');
      assert.equal(getStageOwner(noHandoff[1]!, noHandoff), 'lead');
    });
  });

  describe('getStageOwner — explicit override path', () => {
    it("per-stage 'lead' override beats the convention for a post-handoff stage", () => {
      const stages = [
        s({ code: 'new', order: 10 }),
        s({ code: 'converted', order: 40, isCaptainStart: true }),
        s({ code: 'kept_with_lead_team', order: 50, ownerKind: 'lead' }),
      ];
      // Without the override, stage 3 would be Operations-owned by
      // convention (order > captain-start.order).
      assert.equal(getStageOwner(stages[2]!, stages), 'lead');
    });

    it("per-stage 'operations' override beats the convention for a pre-handoff stage", () => {
      const stages = [
        s({ code: 'new', order: 10 }),
        s({ code: 'pre_handoff_ops', order: 20, ownerKind: 'operations' }),
        s({ code: 'converted', order: 40, isCaptainStart: true }),
      ];
      // Without the override, stage 2 would be Lead-owned by
      // convention (order < captain-start.order).
      assert.equal(getStageOwner(stages[1]!, stages), 'operations');
    });

    it('ignores unknown override values and falls back to the convention', () => {
      // Defence in depth: the DB CHECK constraint rejects unknowns,
      // but if one ever slips into a fixture or a stale Prisma client,
      // the helper falls back to the convention rather than
      // returning a malformed owner.
      const stages = [
        s({ code: 'new', order: 10, ownerKind: 'nonsense' }),
        s({ code: 'converted', order: 40, isCaptainStart: true }),
      ];
      assert.equal(getStageOwner(stages[0]!, stages), 'lead');
    });
  });

  describe('isStageOwner type guard', () => {
    it('accepts the two recognised literals', () => {
      assert.equal(isStageOwner('lead'), true);
      assert.equal(isStageOwner('operations'), true);
    });

    it('rejects everything else', () => {
      assert.equal(isStageOwner(null), false);
      assert.equal(isStageOwner(undefined), false);
      assert.equal(isStageOwner(''), false);
      assert.equal(isStageOwner('LEAD'), false, 'case-sensitive');
      assert.equal(isStageOwner('captain'), false);
      assert.equal(isStageOwner(0), false);
      assert.equal(isStageOwner({}), false);
    });
  });
});
