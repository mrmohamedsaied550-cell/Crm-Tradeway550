import { z } from 'zod';

/**
 * Sprint 24 — DTOs for the LeadMilestonesService HTTP surface.
 * The body of every resolve endpoint is the same `note?` shape;
 * `start` carries `stageId` + `statusCode` so the service can look
 * the milestone definition up on the host stage row.
 */

export const StartMilestoneSchema = z
  .object({
    stageId: z.string().uuid(),
    statusCode: z.string().trim().min(1).max(64),
  })
  .strict();
export type StartMilestoneDto = z.infer<typeof StartMilestoneSchema>;

export const ResolveMilestoneSchema = z
  .object({
    note: z.string().trim().min(1).max(500).optional(),
  })
  .strict();
export type ResolveMilestoneDto = z.infer<typeof ResolveMilestoneSchema>;
