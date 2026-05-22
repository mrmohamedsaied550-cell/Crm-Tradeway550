/**
 * LeadMilestonesService — Sprint 24 (foundation) + Sprint 25 (auto-fire
 * + scheduler hooks).
 *
 * Sprint 24 shipped the manual operator surface (start / complete /
 * fail / require-review / cancel). Sprint 25 adds two automated
 * pathways:
 *   - `applyTripsToCaptain` — called from `CaptainTripsService.recordTrip`
 *     inside the same transaction. On the captain's first trip, it
 *     auto-starts any milestone configured on the lead's current
 *     status that uses `timerStartsFrom='first_trip'` + `targetMetric='tripCount'`.
 *     On every trip (first or not), it auto-completes in-progress
 *     trip-count milestones for the lead whose target is now met.
 *   - `runDeadlineScan` — called from `LeadMilestonesSchedulerService`
 *     once per minute. Scans in-progress rows past their `dueAt` and
 *     applies the `onMissedDeadline` policy via `nextStateOnDeadlineMiss`
 *     (mark_failed / require_manual_review only — wider policies are
 *     Sprint 26+).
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
 * Capability gating happens at the controller layer. Auto-fire and
 * scheduler pathways run with `actorUserId=null` to mark the row as
 * system-driven (see `LeadMilestoneProgress.resolvedByUserId`).
 */

import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { requireTenantId } from '../tenants/tenant-context';
import { MilestoneDefinitionSchema, type MilestoneDefinition } from './lead-stage-status.dto';
import {
  computeDueAt,
  isMilestoneRuntimeSupported,
  isOverdueProgress,
  nextStateOnDeadlineMiss,
} from './milestones.helper';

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
  private readonly logger = new Logger(LeadMilestonesService.name);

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

  // ─── Sprint 25 — auto-fire on trip events ────────────────────────

  /**
   * Hook called from `CaptainTripsService.recordTrip` INSIDE the trip
   * ingest transaction. Responsibilities:
   *
   *   1. Auto-start (only when `isFirst === true`): scan the lead's
   *      current stage's status catalogue for a milestone definition
   *      tied to the lead's CURRENT status code with
   *      `targetMetric='tripCount'` AND `timerStartsFrom='first_trip'`.
   *      If found and no `in_progress` row exists for the same
   *      (leadId, stageId, statusCode), create one with
   *      `startedAt = occurredAt` (the trip time, not "now").
   *
   *   2. Auto-complete (every call): for every `in_progress` row on
   *      this lead whose snapshot.targetMetric='tripCount', mark the
   *      row `completed` if `tripCount >= snapshot.targetValue`.
   *
   * Runs inside the caller's `tx` so the trip insert + milestone
   * mutations land atomically. Returns a brief summary the caller can
   * log; it does NOT throw on a missing lead / stage / status — those
   * are silent no-ops so the trip ingest path never fails on the
   * milestone hook.
   *
   * `actorUserId=null` marks the rows as system-driven (operator-led
   * resolution still flows through `complete` / `fail`).
   */
  async applyTripsToCaptain(
    tx: Prisma.TransactionClient,
    args: {
      leadId: string;
      tripCount: number;
      isFirst: boolean;
      occurredAt: Date;
      actorUserId: string | null;
    },
  ): Promise<{ started: number; completed: number }> {
    const tenantId = requireTenantId();
    let started = 0;
    let completed = 0;

    // 1. Auto-start (first trip only). We need the lead's current
    //    stageId + current statusCode. Both can be null/missing —
    //    a freshly converted lead may not have a status set yet —
    //    so each lookup is defensive.
    if (args.isFirst) {
      const lead = await tx.lead.findUnique({
        where: { id: args.leadId },
        select: {
          stageId: true,
          currentStageStatus: { select: { status: true } },
        },
      });
      const statusCode = lead?.currentStageStatus?.status ?? null;
      if (lead && statusCode) {
        const stage = await tx.pipelineStage.findUnique({
          where: { id: lead.stageId },
          select: { allowedStatuses: true },
        });
        const catalogue = Array.isArray(stage?.allowedStatuses)
          ? (stage!.allowedStatuses as Array<Record<string, unknown>>)
          : [];
        const entry = catalogue.find((row) => row?.['code'] === statusCode);
        const rawMilestone = (entry as { milestone?: unknown } | undefined)?.milestone;
        if (rawMilestone !== undefined && rawMilestone !== null) {
          const parsed = MilestoneDefinitionSchema.safeParse(rawMilestone);
          if (
            parsed.success &&
            parsed.data.targetMetric === 'tripCount' &&
            parsed.data.timerStartsFrom === 'first_trip' &&
            isMilestoneRuntimeSupported(parsed.data)
          ) {
            // Skip when an in_progress row already exists for the
            // same (lead, stage, status) triple — a second first-trip
            // event would only happen if firstTripAt was somehow
            // re-nulled, but the guard keeps the hook idempotent.
            const existing = await tx.leadMilestoneProgress.findFirst({
              where: {
                leadId: args.leadId,
                stageId: lead.stageId,
                statusCode,
                state: 'in_progress',
              },
              select: { id: true },
            });
            if (!existing) {
              const dueAt = computeDueAt(args.occurredAt, parsed.data);
              const created = await tx.leadMilestoneProgress.create({
                data: {
                  tenantId,
                  leadId: args.leadId,
                  stageId: lead.stageId,
                  statusCode,
                  definitionSnapshot: rawMilestone as Prisma.InputJsonValue,
                  startedAt: args.occurredAt,
                  dueAt,
                  state: 'in_progress',
                },
                select: { id: true },
              });
              await this.audit.writeInTx(tx, tenantId, {
                action: 'lead.milestone.auto_started',
                entityType: 'lead_milestone_progress',
                entityId: created.id,
                actorUserId: args.actorUserId,
                payload: {
                  leadId: args.leadId,
                  stageId: lead.stageId,
                  statusCode,
                  trigger: 'first_trip',
                  dueAt: dueAt.toISOString(),
                } as Prisma.InputJsonValue,
              });
              started += 1;
            }
          }
        }
      }
    }

    // 2. Auto-complete. Pull every in_progress row for the lead and
    //    check the snapshot. We parse defensively — a malformed
    //    snapshot is left alone (operator can still resolve it
    //    manually).
    const open = await tx.leadMilestoneProgress.findMany({
      where: { leadId: args.leadId, state: 'in_progress' },
      select: { id: true, stageId: true, statusCode: true, definitionSnapshot: true },
    });
    const now = new Date();
    for (const row of open) {
      const parsed = MilestoneDefinitionSchema.safeParse(row.definitionSnapshot);
      if (!parsed.success) continue;
      if (parsed.data.targetMetric !== 'tripCount') continue;
      const target = parsed.data.targetValue;
      if (typeof target !== 'number' || target < 1) continue;
      if (args.tripCount < target) continue;

      await tx.leadMilestoneProgress.update({
        where: { id: row.id },
        data: { state: 'completed', completedAt: now },
      });
      await this.audit.writeInTx(tx, tenantId, {
        action: 'lead.milestone.auto_completed',
        entityType: 'lead_milestone_progress',
        entityId: row.id,
        actorUserId: args.actorUserId,
        payload: {
          leadId: args.leadId,
          stageId: row.stageId,
          statusCode: row.statusCode,
          trigger: 'trip_count_target_met',
          tripCount: args.tripCount,
          targetValue: target,
        } as Prisma.InputJsonValue,
      });
      completed += 1;
    }

    return { started, completed };
  }

  // ─── Sprint 25 — scheduled deadline scan ─────────────────────────

  /**
   * Scan in-progress rows for the active tenant that are past their
   * `dueAt`, and resolve them per the milestone definition's
   * `onMissedDeadline` policy.
   *
   * Sprint 25 only honours `mark_failed` and `require_manual_review`
   * (see `nextStateOnDeadlineMiss`). Rows whose snapshot resolves to
   * `null` are left in `in_progress` so the operator (or a later
   * sprint that wires `move_to_status` / `allow_manager_extension`)
   * can pick them up.
   *
   * Called from `LeadMilestonesSchedulerService.tick` once per tenant
   * per minute. The caller has already opened a `tenantContext.run`
   * scope, so `requireTenantId()` here returns the right tenant.
   *
   * Returns a per-policy summary the scheduler logs.
   */
  async runDeadlineScan(now: Date = new Date()): Promise<{
    scanned: number;
    failed: number;
    reviewRequired: number;
    skipped: number;
  }> {
    const tenantId = requireTenantId();
    let scanned = 0;
    let failed = 0;
    let reviewRequired = 0;
    let skipped = 0;

    await this.prisma.withTenant(tenantId, async (tx) => {
      const overdue = await tx.leadMilestoneProgress.findMany({
        where: { state: 'in_progress', dueAt: { lte: now } },
        select: {
          id: true,
          leadId: true,
          stageId: true,
          statusCode: true,
          dueAt: true,
          state: true,
          definitionSnapshot: true,
        },
      });
      scanned = overdue.length;

      for (const row of overdue) {
        // Defensive re-check (a row could have been resolved between
        // the SELECT and the UPDATE in a concurrent transaction).
        if (!isOverdueProgress(row, now)) {
          skipped += 1;
          continue;
        }
        const parsed = MilestoneDefinitionSchema.safeParse(row.definitionSnapshot);
        if (!parsed.success) {
          skipped += 1;
          continue;
        }
        const nextState = nextStateOnDeadlineMiss(parsed.data.onMissedDeadline);
        if (nextState === null) {
          skipped += 1;
          continue;
        }
        await tx.leadMilestoneProgress.update({
          where: { id: row.id },
          data: {
            state: nextState,
            ...(nextState === 'failed' && { failedAt: now }),
          },
        });
        await this.audit.writeInTx(tx, tenantId, {
          action: 'lead.milestone.deadline_missed',
          entityType: 'lead_milestone_progress',
          entityId: row.id,
          actorUserId: null,
          payload: {
            leadId: row.leadId,
            stageId: row.stageId,
            statusCode: row.statusCode,
            policy: parsed.data.onMissedDeadline,
            fromState: 'in_progress',
            toState: nextState,
            dueAt: row.dueAt.toISOString(),
          } as Prisma.InputJsonValue,
        });
        if (nextState === 'failed') failed += 1;
        else reviewRequired += 1;
      }
    });

    if (scanned > 0) {
      this.logger.log(
        `milestones.deadlineScan: scanned=${scanned} failed=${failed} reviewRequired=${reviewRequired} skipped=${skipped}`,
      );
    }
    return { scanned, failed, reviewRequired, skipped };
  }
}
