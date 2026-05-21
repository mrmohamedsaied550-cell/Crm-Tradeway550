import { z } from 'zod';

import { AllowedStatusesSchema } from './lead-stage-status.dto';

/**
 * P2-07 — Pipeline Builder DTOs.
 *
 * Pipelines are scoped to (Tenant) optionally narrowed by
 * (companyId, countryId). Stages live inside a pipeline; codes are
 * unique per pipeline and orders are unique per pipeline.
 *
 * Reorder is a single bulk operation: clients submit the full list
 * of stage ids in their target order. The service rewrites every
 * order column atomically so partial reorders are impossible.
 */

const code = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[a-z][a-z0-9_]*$/u, 'code must be snake_case ASCII');
const name = z.string().trim().min(1).max(120);

export const CreatePipelineSchema = z
  .object({
    name,
    companyId: z.string().uuid().nullable().optional(),
    countryId: z.string().uuid().nullable().optional(),
    isActive: z.boolean().default(true),
  })
  .strict();
export type CreatePipelineDto = z.infer<typeof CreatePipelineSchema>;

export const UpdatePipelineSchema = z
  .object({
    name: name.optional(),
    isActive: z.boolean().optional(),
  })
  .strict();
export type UpdatePipelineDto = z.infer<typeof UpdatePipelineSchema>;

/**
 * Phase A — A6: stages can declare a `terminalKind` (won / lost /
 * none). Drives `Lead.lifecycleState` on stage moves. Service
 * enforces: only terminal stages may have a non-null terminalKind;
 * passing terminalKind on a non-terminal stage is a 400.
 */
const terminalKind = z.enum(['won', 'lost']).nullable();

export const CreateStageSchema = z
  .object({
    code,
    name,
    /** Optional explicit order; service appends to the end if omitted. */
    order: z.number().int().min(0).max(100_000).optional(),
    isTerminal: z.boolean().default(false),
    terminalKind: terminalKind.optional(),
  })
  .strict();
export type CreateStageDto = z.infer<typeof CreateStageSchema>;

export const UpdateStageSchema = z
  .object({
    name: name.optional(),
    isTerminal: z.boolean().optional(),
    terminalKind: terminalKind.optional(),
    /**
     * Sprint 22 — full replacement of the stage's status catalogue.
     * Validated by `AllowedStatusesSchema` (max 64 entries). The
     * service guards removal: a code currently referenced by any
     * `LeadStageStatus` row for this stage is rejected with
     * `pipeline.stage.status.in_use`.
     */
    allowedStatuses: AllowedStatusesSchema.optional(),
    /**
     * Sprint 22 — admin can toggle the D3 `requireStatusOnExit`
     * gate without dropping into raw SQL. Defaults to whatever the
     * row currently has; pass `false` to disable, `true` to enable.
     */
    requireStatusOnExit: z.boolean().optional(),
    /**
     * Sprint 21 schema, wired in Sprint 22. Marks the Lead/Captain
     * handoff stage. At most one TRUE per pipeline — the service
     * catches the Sprint 21 partial-unique violation and surfaces
     * it as `pipeline.stage.captain_start_already_set`.
     */
    isCaptainStart: z.boolean().optional(),
    /**
     * Sprint 21 schema, wired in Sprint 22. Optional per-stage
     * override of the order-based ownership convention. NULL means
     * "use the convention".
     */
    ownerKind: z.enum(['lead', 'operations']).nullable().optional(),
  })
  .strict();
export type UpdateStageDto = z.infer<typeof UpdateStageSchema>;

export const ReorderStagesSchema = z
  .object({
    /** Full list of stage ids in their target order. */
    stageIds: z.array(z.string().uuid()).min(1).max(50),
  })
  .strict();
export type ReorderStagesDto = z.infer<typeof ReorderStagesSchema>;
