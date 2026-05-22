/**
 * Sprint 24 — pure unit tests for the milestone helpers. No DB.
 *
 * Locks the contract Sprint 25 (trip-count + scheduler) will consume:
 *   - deadline computation (days vs minutes vs missing)
 *   - overdue detection (in_progress + past dueAt)
 *   - derived state (resolution wins over clock)
 *   - onMissedDeadline → next state mapping (subset-only)
 *   - runtime-supported predicate (Sprint 24 safest subset)
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  computeDueAt,
  derivedMilestoneState,
  isMilestoneRuntimeSupported,
  isOverdueProgress,
  nextStateOnDeadlineMiss,
} from './milestones.helper';
import type { MilestoneDefinition } from './lead-stage-status.dto';

const REF_DATE = new Date('2026-09-01T00:00:00.000Z');

function def(overrides: Partial<MilestoneDefinition>): MilestoneDefinition {
  return {
    targetMetric: 'manual',
    timerStartsFrom: 'stage_entered',
    deadlineDays: 7,
    onMissedDeadline: 'mark_failed',
    ...overrides,
  } as MilestoneDefinition;
}

describe('Sprint 24 — computeDueAt', () => {
  it('adds deadlineDays to startedAt', () => {
    const due = computeDueAt(REF_DATE, def({ deadlineDays: 7 }));
    assert.equal(due.toISOString(), '2026-09-08T00:00:00.000Z');
  });

  it('adds deadlineMinutes to startedAt', () => {
    const due = computeDueAt(REF_DATE, def({ deadlineDays: undefined, deadlineMinutes: 90 }));
    assert.equal(due.toISOString(), '2026-09-01T01:30:00.000Z');
  });

  it('handles a 1-day deadline correctly', () => {
    const due = computeDueAt(REF_DATE, def({ deadlineDays: 1 }));
    assert.equal(due.toISOString(), '2026-09-02T00:00:00.000Z');
  });

  it('returns a fresh Date — does not mutate input', () => {
    const start = new Date(REF_DATE);
    const due = computeDueAt(start, def({ deadlineDays: 7 }));
    assert.notStrictEqual(due, start, 'returns a new object');
    assert.equal(start.toISOString(), REF_DATE.toISOString(), 'input unchanged');
  });

  it('falls back to startedAt when both deadline fields are absent (defensive)', () => {
    // Real callers always pass a Zod-validated definition; this is
    // the type-level escape hatch for malformed inputs.
    const due = computeDueAt(REF_DATE, {
      targetMetric: 'manual',
      timerStartsFrom: 'stage_entered',
      onMissedDeadline: 'mark_failed',
    } as MilestoneDefinition);
    assert.equal(due.toISOString(), REF_DATE.toISOString());
  });
});

describe('Sprint 24 — isOverdueProgress', () => {
  it('returns true when in_progress and now > dueAt', () => {
    const due = new Date('2026-09-08T00:00:00.000Z');
    const now = new Date('2026-09-10T00:00:00.000Z');
    assert.equal(isOverdueProgress({ dueAt: due, state: 'in_progress' }, now), true);
  });

  it('returns true when in_progress and now === dueAt (boundary)', () => {
    const due = new Date('2026-09-08T00:00:00.000Z');
    assert.equal(isOverdueProgress({ dueAt: due, state: 'in_progress' }, due), true);
  });

  it('returns false when in_progress and now < dueAt', () => {
    const due = new Date('2026-09-08T00:00:00.000Z');
    const now = new Date('2026-09-07T23:59:59.000Z');
    assert.equal(isOverdueProgress({ dueAt: due, state: 'in_progress' }, now), false);
  });

  it('returns false when completed, even if clock passed dueAt', () => {
    const due = new Date('2026-09-08T00:00:00.000Z');
    const now = new Date('2026-09-10T00:00:00.000Z');
    assert.equal(isOverdueProgress({ dueAt: due, state: 'completed' }, now), false);
  });

  it('returns false when failed / review_required / cancelled', () => {
    const due = new Date('2026-09-08T00:00:00.000Z');
    const now = new Date('2026-09-10T00:00:00.000Z');
    for (const state of ['failed', 'review_required', 'cancelled']) {
      assert.equal(isOverdueProgress({ dueAt: due, state }, now), false, state);
    }
  });
});

describe('Sprint 24 — derivedMilestoneState', () => {
  const due = new Date('2026-09-08T00:00:00.000Z');
  const before = new Date('2026-09-07T23:00:00.000Z');
  const after = new Date('2026-09-09T00:00:00.000Z');

  it('returns the stored resolution verbatim (completed)', () => {
    assert.equal(derivedMilestoneState({ dueAt: due, state: 'completed' }, after), 'completed');
  });
  it('returns the stored resolution verbatim (failed)', () => {
    assert.equal(derivedMilestoneState({ dueAt: due, state: 'failed' }, after), 'failed');
  });
  it('returns the stored resolution verbatim (review_required)', () => {
    assert.equal(
      derivedMilestoneState({ dueAt: due, state: 'review_required' }, after),
      'review_required',
    );
  });
  it('returns the stored resolution verbatim (cancelled)', () => {
    assert.equal(derivedMilestoneState({ dueAt: due, state: 'cancelled' }, after), 'cancelled');
  });

  it('returns in_progress when the clock has not passed dueAt', () => {
    assert.equal(
      derivedMilestoneState({ dueAt: due, state: 'in_progress' }, before),
      'in_progress',
    );
  });

  it('returns the synthetic overdue when in_progress + past dueAt', () => {
    assert.equal(derivedMilestoneState({ dueAt: due, state: 'in_progress' }, after), 'overdue');
  });
});

describe('Sprint 24 — nextStateOnDeadlineMiss', () => {
  it('maps mark_failed → failed', () => {
    assert.equal(nextStateOnDeadlineMiss('mark_failed'), 'failed');
  });
  it('maps require_manual_review → review_required', () => {
    assert.equal(nextStateOnDeadlineMiss('require_manual_review'), 'review_required');
  });
  it('returns null for unsupported policies (Sprint 25 territory)', () => {
    for (const p of [
      'freeze_previous_milestone',
      'move_to_status',
      'allow_manager_extension',
    ] as const) {
      assert.equal(nextStateOnDeadlineMiss(p), null, p);
    }
  });
});

describe('Sprint 24 — isMilestoneRuntimeSupported', () => {
  it('accepts the supported manual + stage_entered + mark_failed case', () => {
    assert.equal(
      isMilestoneRuntimeSupported(
        def({
          targetMetric: 'manual',
          timerStartsFrom: 'stage_entered',
          onMissedDeadline: 'mark_failed',
        }),
      ),
      true,
    );
  });

  it('accepts the supported manual + status_entered + require_manual_review case', () => {
    assert.equal(
      isMilestoneRuntimeSupported(
        def({
          targetMetric: 'manual',
          timerStartsFrom: 'status_entered',
          onMissedDeadline: 'require_manual_review',
        }),
      ),
      true,
    );
  });

  it('accepts tripCount metric with a positive targetValue (Sprint 25)', () => {
    assert.equal(
      isMilestoneRuntimeSupported(def({ targetMetric: 'tripCount', targetValue: 25 })),
      true,
    );
  });

  it('rejects tripCount metric when targetValue is missing', () => {
    assert.equal(isMilestoneRuntimeSupported(def({ targetMetric: 'tripCount' })), false);
  });

  it('rejects tripCount metric when targetValue is zero or negative', () => {
    assert.equal(
      isMilestoneRuntimeSupported(def({ targetMetric: 'tripCount', targetValue: 0 })),
      false,
    );
    assert.equal(
      isMilestoneRuntimeSupported(def({ targetMetric: 'tripCount', targetValue: -1 })),
      false,
    );
  });

  it('accepts first_trip timer (Sprint 25)', () => {
    assert.equal(isMilestoneRuntimeSupported(def({ timerStartsFrom: 'first_trip' })), true);
  });

  it('rejects move_to_status policy (Sprint 26+)', () => {
    assert.equal(
      isMilestoneRuntimeSupported(
        def({ onMissedDeadline: 'move_to_status', moveToStatusOnMiss: 'dft' }),
      ),
      false,
    );
  });
});
