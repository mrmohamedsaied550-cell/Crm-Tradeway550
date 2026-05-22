/**
 * Sprint 24 — LeadMilestonesService.
 *
 * Manual operator surface for the milestone foundation: start /
 * complete / fail / require-review. The auto-fire-on-trip /
 * auto-fire-on-stage-entry + scheduled overdue scanner are Sprint 25
 * territory; this service only ships the explicit operator
 * transitions.
 *
 * State machine (DB-stored — UI overlays a synthetic `overdue` when
 * `in_progress` + past dueAt; see `milestones.helper.ts`):
 *
 *     in_progress  ──(complete)──>  completed
 *                  ──(fail)──>       failed
 *                  ──(requireReview)──>  review_required
 *
 * All four resolution methods are idempotent at the state-machine
 * level: re-applying the same resolution returns the row unchanged.
 * Crossing resolutions (`complete` then `fail`) throws.
 *
 * Capability gating happens at the controller layer.
 */

import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { requireTenantId } from '../tenants/tenant-context';
import { MilestoneDefinitionSchema, type MilestoneDefinition } from './lead-stage-status.dto';
import { computeDueAt } from './milestones.helper';

export interface StartMilestoneInput {
  leadId: string;
  stageId: string;
  statusCode: string;
  actorUserId: string | null;
  /** Optional override for the start moment; defaults to now. */
  now?: Date;
}

export interface ResolveMilestoneInput {
  /** Optional free-text note attached to the resolution. */
  note?: string;
  actorUserId: string | null;
}

@Injectable()
export class LeadMilestonesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ─── reads ───────────────────────────────────────────────────────

  listForLead(leadId: string) {
    const tenantId = requireTenantId();
    return this.prisma.withTenant(tenantId, (tx) =>
      tx.leadMilestoneProgress.findMany({
        where: { leadId },
        orderBy: { createdAt: 'desc' },
      }),
    );
  }

  async findByIdOrThrow(id: string) {
    const tenantId = requireTenantId();
    const row = await this.prisma.withTenant(tenantId, (tx) =>
      tx.leadMilestoneProgress.findUnique({ where: { id } }),
    );
    if (!row) {
      throw new NotFoundException({
        code: 'lead.milestone.not_found',
        message: `Milestone progress ${id} not found`,
      });
    }
    return row;
  }

  // ─── writes ──────────────────────────────────────────────────────

  /**
   * Start a milestone for the given lead. Validates that the status
   * exists on the stage's `allowedStatuses` JSONB and carries a
   * `milestone` block. The definition is snapshotted into the row;
   * later admin edits to the JSONB do NOT shift in-flight progress.
   */
  async startForLead(input: StartMilestoneInput) {
    const tenantId = requireTenantId();
    const startedAt = input.now ?? new Date();

    return this.prisma.withTenant(tenantId, async (tx) => {
      const [lead, stage] = await Promise.all([
        tx.lead.findUnique({ where: { id: input.leadId }, select: { id: true } }),
        tx.pipelineStage.findUnique({
          where: { id: input.stageId },
          select: { id: true, allowedStatuses: true },
        }),
      ]);
      if (!lead) {
        throw new NotFoundException({
          code: 'lead.not_found',
          message: `Lead ${input.leadId} not found`,
        });
      }
      if (!stage) {
        throw new NotFoundException({
          code: 'pipeline.stage.not_found',
          message: `Stage ${input.stageId} not found`,
        });
      }

      const catalogue = Array.isArray(stage.allowedStatuses)
        ? (stage.allowedStatuses as Array<Record<string, unknown>>)
        : [];
      const entry = catalogue.find((row) => row?.['code'] === input.statusCode);
      if (!entry) {
        throw new NotFoundException({
          code: 'pipeline.stage.status.not_found',
          message: `Status code "${input.statusCode}" not configured on stage ${input.stageId}`,
        });
      }
      const rawMilestone = (entry as { milestone?: unknown }).milestone;
      if (rawMilestone === undefined || rawMilestone === null) {
        throw new BadRequestException({
          code: 'lead.milestone.not_configured',
          message: `Status "${input.statusCode}" does not carry a milestone definition`,
        });
      }
      const parsed = MilestoneDefinitionSchema.safeParse(rawMilestone);
      if (!parsed.success) {
        throw new BadRequestException({
          code: 'lead.milestone.invalid_definition',
          message: `Stored milestone definition for "${input.statusCode}" failed validation`,
        });
      }
      const definition: MilestoneDefinition = parsed.data;
      const dueAt = computeDueAt(startedAt, definition);

      const created = await tx.leadMilestoneProgress.create({
        data: {
          tenantId,
          leadId: input.leadId,
          stageId: input.stageId,
          statusCode: input.statusCode,
          definitionSnapshot: rawMilestone as Prisma.InputJsonValue,
          startedAt,
          dueAt,
          state: 'in_progress',
        },
      });
      await this.audit.writeInTx(tx, tenantId, {
        action: 'lead.milestone.started',
        entityType: 'lead_milestone_progress',
        entityId: created.id,
        actorUserId: input.actorUserId,
        payload: {
          leadId: input.leadId,
          stageId: input.stageId,
          statusCode: input.statusCode,
          dueAt: dueAt.toISOString(),
        } as Prisma.InputJsonValue,
      });
      return created;
    });
  }

  /** Mark a milestone completed. Idempotent against re-completion. */
  complete(id: string, input: ResolveMilestoneInput) {
    return this.transition(id, 'completed', input, 'lead.milestone.completed');
  }

  /** Mark a milestone failed. Idempotent against re-failure. */
  fail(id: string, input: ResolveMilestoneInput) {
    return this.transition(id, 'failed', input, 'lead.milestone.failed');
  }

  /** Mark a milestone as needing manual review. Idempotent. */
  requireReview(id: string, input: ResolveMilestoneInput) {
    return this.transition(id, 'review_required', input, 'lead.milestone.review_required');
  }

  /**
   * Cancel a milestone — used when the lead moves off the host
   * stage / status before the milestone could resolve. Idempotent.
   */
  cancel(id: string, input: ResolveMilestoneInput) {
    return this.transition(id, 'cancelled', input, 'lead.milestone.cancelled');
  }

  // ─── internals ───────────────────────────────────────────────────

  private async transition(
    id: string,
    next: 'completed' | 'failed' | 'review_required' | 'cancelled',
    input: ResolveMilestoneInput,
    auditAction: string,
  ) {
    const tenantId = requireTenantId();
    const now = new Date();

    return this.prisma.withTenant(tenantId, async (tx) => {
      const before = await tx.leadMilestoneProgress.findUnique({ where: { id } });
      if (!before) {
        throw new NotFoundException({
          code: 'lead.milestone.not_found',
          message: `Milestone progress ${id} not found`,
        });
      }
      // Idempotency: re-applying the same resolution is a no-op.
      if (before.state === next) return before;
      // Crossing resolutions throw — a completed milestone is not
      // mutable to failed without an explicit operator override
      // (out of scope for Sprint 24).
      if (before.state !== 'in_progress') {
        throw new ConflictException({
          code: 'lead.milestone.already_resolved',
          message: `Milestone progress ${id} is already ${before.state}; cannot transition to ${next}`,
        });
      }
      const updated = await tx.leadMilestoneProgress.update({
        where: { id },
        data: {
          state: next,
          ...(next === 'completed' && { completedAt: now }),
          ...(next === 'failed' && { failedAt: now }),
          ...(input.note !== undefined && { resolutionNote: input.note }),
          ...(input.actorUserId !== null && { resolvedByUserId: input.actorUserId }),
        },
      });
      await this.audit.writeInTx(tx, tenantId, {
        action: auditAction,
        entityType: 'lead_milestone_progress',
        entityId: id,
        actorUserId: input.actorUserId,
        payload: {
          leadId: before.leadId,
          stageId: before.stageId,
          statusCode: before.statusCode,
          fromState: before.state,
          toState: next,
          ...(input.note && { note: input.note }),
        } as Prisma.InputJsonValue,
      });
      return updated;
    });
  }
}
