/**
 * Sprint 21 — Lead/Captain stage-ownership helpers.
 *
 * Pure functions over `PipelineStage` rows. No DB calls, no services,
 * no injected dependencies. Designed for Sprint 22 (admin UI), Sprint
 * 23 (Operations workspace + Open-Journey UX), and Sprint 26 (return
 * request) to consume.
 *
 * Two concepts:
 *
 *   • The **captain-start boundary** — the stage in a pipeline marked
 *     `isCaptainStart = TRUE`. At most one per pipeline (enforced by
 *     a partial unique index in the 0054 migration). When no stage
 *     carries the flag, the pipeline has no configured handoff point
 *     and every stage is treated as Lead-owned.
 *
 *   • The **stage owner** — either `'lead'` or `'operations'`. Per
 *     stage, resolved in this order:
 *       1. If `ownerKind` is explicitly set to `'lead'` or
 *          `'operations'`, use that verbatim.
 *       2. Otherwise apply the convention: stages whose `order >=
 *          captainStartStage.order` are Operations-owned;
 *          everything earlier is Lead-owned.
 *       3. A pipeline with no `isCaptainStart` stage degrades to
 *          all-Lead-owned (so legacy/custom pipelines remain
 *          functionally Lead-side until an admin configures the
 *          handoff via Pipeline Builder).
 *
 * These helpers are deliberately framework-agnostic — they accept a
 * minimal `StageLike` shape so the consumer can pass either a Prisma
 * row or a DTO without coupling this module to Prisma's generated
 * types.
 */

/** Minimal shape consumed by the helpers. */
export interface StageLike {
  id: string;
  code: string;
  order: number;
  isCaptainStart: boolean;
  ownerKind: string | null;
}

/** The two ownership buckets the journey model recognises. */
export type StageOwner = 'lead' | 'operations';

/**
 * Returns the captain-start stage for the given pipeline, or `null`
 * when no stage carries the flag. Used by Sprint 23's Operations
 * workspace filter ("show records currently on Stage X or later").
 *
 * Tolerates duplicates defensively: if multiple rows somehow have
 * the flag set (the DB partial unique index should prevent this),
 * the first match wins. Order is by `order` ascending so the lowest-
 * order captain-start wins — matches the partial unique's intent.
 */
export function findCaptainStartStage<S extends StageLike>(pipelineStages: readonly S[]): S | null {
  const candidates = pipelineStages.filter((s) => s.isCaptainStart);
  if (candidates.length === 0) return null;
  return [...candidates].sort((a, b) => a.order - b.order)[0] ?? null;
}

/**
 * Returns `true` when the given stage sits at or beyond the captain-
 * start boundary in its pipeline. A pipeline with no `isCaptainStart`
 * stage has no handoff point — every stage is Lead-owned and this
 * returns `false` for all of them.
 *
 * @param stage           The stage row under inspection.
 * @param pipelineStages  Every stage in the same pipeline. Caller
 *                        passes the full list so this helper can
 *                        compare `order` without re-querying.
 */
export function isPostHandoffStage(
  stage: StageLike,
  pipelineStages: readonly StageLike[],
): boolean {
  const start = findCaptainStartStage(pipelineStages);
  if (!start) return false;
  return stage.order >= start.order;
}

/**
 * Returns the owning team kind for the given stage. See module
 * docstring for the resolution order.
 */
export function getStageOwner(stage: StageLike, pipelineStages: readonly StageLike[]): StageOwner {
  if (stage.ownerKind === 'lead' || stage.ownerKind === 'operations') {
    return stage.ownerKind;
  }
  return isPostHandoffStage(stage, pipelineStages) ? 'operations' : 'lead';
}

/**
 * Type guard — true when `value` is one of the two recognised
 * StageOwner literals. Useful at the DTO boundary so the service
 * layer never persists an unrecognised `ownerKind` (defence in
 * depth; the DB CHECK constraint also enforces this).
 */
export function isStageOwner(value: unknown): value is StageOwner {
  return value === 'lead' || value === 'operations';
}

// ───────────────────────────────────────────────────────────────────
// Sprint 23 — convenience helpers for callers that already know the
// captain-start stage's `order` (e.g. after a single DB lookup) and
// don't want to pass the full pipeline stage list.
// ───────────────────────────────────────────────────────────────────

/**
 * Order-only variant of `isPostHandoffStage`. Used by service-layer
 * code that resolves the captain-start stage once (via a single
 * `findFirst({ where: { pipelineId, isCaptainStart: true } })`) and
 * then asks the question for many stages without re-fetching the
 * full list each time.
 *
 * Returns `false` when `captainStartOrder` is null (no handoff
 * configured for the pipeline), matching the degradation rule from
 * `isPostHandoffStage`.
 */
export function isPostHandoffByOrder(
  stageOrder: number,
  captainStartOrder: number | null,
): boolean {
  if (captainStartOrder === null) return false;
  return stageOrder >= captainStartOrder;
}

/**
 * Order-only variant of `getStageOwner`. Same resolution order:
 *   1. Explicit `ownerKind` override on the stage.
 *   2. Otherwise the order-based convention.
 *   3. Degrades to `'lead'` when no captain-start is configured.
 */
export function deriveStageOwnerByOrder(
  stage: { order: number; ownerKind: string | null },
  captainStartOrder: number | null,
): StageOwner {
  if (stage.ownerKind === 'lead' || stage.ownerKind === 'operations') {
    return stage.ownerKind;
  }
  return isPostHandoffByOrder(stage.order, captainStartOrder) ? 'operations' : 'lead';
}
