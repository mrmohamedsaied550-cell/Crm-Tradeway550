/**
 * Sprint 24 — pure helpers for the milestone foundation.
 *
 * Definitions live in `PipelineStage.allowedStatuses[].milestone`
 * (JSONB) and are validated by `MilestoneDefinitionSchema` in
 * lead-stage-status.dto.ts. Runtime instances live in
 * `LeadMilestoneProgress`. These helpers bridge definition ↔
 * progress without DB access.
 *
 * Sprint 24 ships only the safest subset:
 *   - targetMetric: 'manual'
 *   - timerStartsFrom: 'stage_entered' | 'status_entered'
 *   - onMissedDeadline: 'mark_failed' | 'require_manual_review'
 *
 * Forward-compat fields parse successfully but the runtime helpers
 * defensively no-op or fall back. Sprint 25 wires the additional
 * branches; the schema contract is forward-stable so admins can
 * configure values today and they activate automatically when the
 * matching consumer ships.
 */

import type { MilestoneDefinition, MILESTONE_ON_MISSED_DEADLINE } from './lead-stage-status.dto';

/**
 * Live state of a `LeadMilestoneProgress` row, derived against the
 * current wall clock. Mirrors the DB state column (`in_progress`,
 * `completed`, `failed`, `review_required`, `cancelled`) plus the
 * synthetic `overdue` value the UI uses when a row is technically
 * still `in_progress` but past its `dueAt`.
 *
 * The DB `state` column never holds `overdue` directly — the
 * scheduler (Sprint 25) is what flips an overdue `in_progress` row
 * into `failed` or `review_required` depending on policy. Until that
 * scheduler ticks, the UI shows the row as `overdue` so operators
 * can see the time has passed.
 */
export type DerivedMilestoneState =
  | 'in_progress'
  | 'overdue'
  | 'completed'
  | 'failed'
  | 'review_required'
  | 'cancelled';

export type StoredMilestoneState = Exclude<DerivedMilestoneState, 'overdue'>;

/** Minimum row shape the helpers consume. Mirrors the Prisma row. */
export interface MilestoneProgressLike {
  dueAt: Date;
  state: string;
}

/**
 * Compute the absolute deadline (`due_at`) from a start time and a
 * milestone definition. Validation ensures EXACTLY one of
 * `deadlineDays` / `deadlineMinutes` is set; the helper assumes the
 * definition has passed `MilestoneDefinitionSchema`.
 *
 * Returns a fresh `Date`; does not mutate the input.
 */
export function computeDueAt(startedAt: Date, def: MilestoneDefinition): Date {
  const startMs = startedAt.getTime();
  if (def.deadlineMinutes !== undefined) {
    return new Date(startMs + def.deadlineMinutes * 60_000);
  }
  if (def.deadlineDays !== undefined) {
    return new Date(startMs + def.deadlineDays * 24 * 60 * 60_000);
  }
  // Schema validation enforces one-of; this branch exists to keep
  // the function total at the type level. A caller that bypasses
  // Zod ends up with a same-time deadline (immediate overdue).
  return new Date(startMs);
}

/**
 * True when the progress row's `state === 'in_progress'` AND `now`
 * has passed its `dueAt`. A row already resolved (`completed` /
 * `failed` / `review_required` / `cancelled`) is NEVER overdue —
 * resolution wins over the clock.
 */
export function isOverdueProgress(
  progress: MilestoneProgressLike,
  now: Date = new Date(),
): boolean {
  if (progress.state !== 'in_progress') return false;
  return progress.dueAt.getTime() <= now.getTime();
}

/**
 * Derive the live UI state for a row. See `DerivedMilestoneState`
 * for the union and the `overdue` semantics.
 */
export function derivedMilestoneState(
  progress: MilestoneProgressLike,
  now: Date = new Date(),
): DerivedMilestoneState {
  if (progress.state === 'completed') return 'completed';
  if (progress.state === 'failed') return 'failed';
  if (progress.state === 'review_required') return 'review_required';
  if (progress.state === 'cancelled') return 'cancelled';
  // state === 'in_progress' (defensive default for malformed rows).
  return isOverdueProgress(progress, now) ? 'overdue' : 'in_progress';
}

/**
 * Map an overdue policy to the DB state the scheduler should flip
 * an overdue row into. Returns `null` when the policy is not in the
 * Sprint 24 supported subset — the caller (Sprint 25 scheduler)
 * should skip those rows for now.
 *
 * The schema accepts the wider enum so admins can configure
 * `move_to_status` / `allow_manager_extension` / `freeze_previous_milestone`
 * today, but Sprint 24's runtime cannot resolve them yet.
 */
export function nextStateOnDeadlineMiss(
  policy: (typeof MILESTONE_ON_MISSED_DEADLINE)[number],
): StoredMilestoneState | null {
  if (policy === 'mark_failed') return 'failed';
  if (policy === 'require_manual_review') return 'review_required';
  return null;
}

/**
 * True when the milestone runtime can wire this definition end-to-
 * end. Used by the UI to flag "configured but not yet active" rows
 * and by the trip / scheduler hooks to skip definitions they can't
 * resolve.
 *
 * Sprint 24 shipped the manual subset; Sprint 25 broadens to:
 *   - targetMetric: 'manual' | 'tripCount'
 *   - timerStartsFrom: 'stage_entered' | 'status_entered' | 'first_trip'
 *   - onMissedDeadline: 'mark_failed' | 'require_manual_review'
 *
 * `tripCount` requires a positive `targetValue`. Sprint 26+ broadens
 * the truthy surface further.
 */
export function isMilestoneRuntimeSupported(def: MilestoneDefinition): boolean {
  if (def.targetMetric !== 'manual' && def.targetMetric !== 'tripCount') return false;
  if (def.targetMetric === 'tripCount') {
    if (typeof def.targetValue !== 'number' || def.targetValue < 1) return false;
  }
  if (
    def.timerStartsFrom !== 'stage_entered' &&
    def.timerStartsFrom !== 'status_entered' &&
    def.timerStartsFrom !== 'first_trip'
  ) {
    return false;
  }
  if (def.onMissedDeadline !== 'mark_failed' && def.onMissedDeadline !== 'require_manual_review') {
    return false;
  }
  return true;
}
