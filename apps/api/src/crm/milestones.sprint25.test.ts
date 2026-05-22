/**
 * Sprint 25 — auto-fire + deadline scan integration tests.
 *
 * Real Postgres + a throwaway tenant. Covers:
 *
 *   - `applyTripsToCaptain` on the captain's first trip starts a
 *     trip-count milestone configured with `timerStartsFrom='first_trip'`
 *     on the lead's CURRENT status, with `startedAt = occurredAt`.
 *   - subsequent trips update no rows until the captain's tripCount
 *     reaches the configured target, at which point the row flips
 *     to `completed` with an audit entry.
 *   - the hook is idempotent: a duplicate first-trip call does not
 *     double-start (no second row is created).
 *   - `runDeadlineScan` flips an overdue `in_progress` row to `failed`
 *     when the policy is `mark_failed`, and to `review_required`
 *     under `require_manual_review`.
 *   - the deadline scan respects tenant isolation — rows in one
 *     tenant do not bleed into another tenant's scan.
 *
 * Cancels cleanly when DATABASE_URL is unset.
 */

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { tenantContext } from '../tenants/tenant-context';
import { LeadMilestonesService } from './milestones.service';

const TENANT_CODE = '__sprint25_milestones__';
const OTHER_TENANT_CODE = '__sprint25_milestones_other__';

let prisma: PrismaClient;
let prismaSvc: PrismaService;
let svc: LeadMilestonesService;
let tenantId: string;
let otherTenantId: string;
let leadId: string;
let stageId: string;
let actorUserId: string;

function inTenant<T>(tid: string, code: string, fn: () => Promise<T>): Promise<T> {
  return tenantContext.run({ tenantId: tid, tenantCode: code, source: 'header' }, fn);
}

async function withTenantRaw<T>(tid: string, fn: (tx: PrismaClient) => Promise<T>): Promise<T> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return prisma.$transaction(async (tx: any) => {
    await tx.$executeRawUnsafe(`SET LOCAL app.tenant_id = '${tid}'`);
    return fn(tx);
  });
}

describe('Sprint 25 — milestone auto-fire + deadline scan', () => {
  before(async () => {
    prisma = new PrismaClient();
    await prisma.$connect();
    prismaSvc = new PrismaService();
    const audit = new AuditService(prismaSvc);
    svc = new LeadMilestonesService(prismaSvc, audit);

    const tenant = await prisma.tenant.upsert({
      where: { code: TENANT_CODE },
      update: { isActive: true },
      create: { code: TENANT_CODE, name: 'Sprint 25 milestones' },
    });
    tenantId = tenant.id;
    const otherTenant = await prisma.tenant.upsert({
      where: { code: OTHER_TENANT_CODE },
      update: { isActive: true },
      create: { code: OTHER_TENANT_CODE, name: 'Sprint 25 milestones — other' },
    });
    otherTenantId = otherTenant.id;

    await withTenantRaw(tenantId, async (tx) => {
      await tx.tenantSettings.upsert({
        where: { tenantId },
        update: {},
        create: { tenantId, timezone: 'Africa/Cairo', slaMinutes: 60, defaultDialCode: '+20' },
      });
      const role = await tx.role.create({
        data: { tenantId, code: 'ops_manager', nameAr: 'إدارة', nameEn: 'Ops', level: 90 },
      });
      const actor = await tx.user.create({
        data: {
          tenantId,
          email: 'sprint25-actor@test',
          name: 'Actor',
          passwordHash: 'x',
          roleId: role.id,
        },
      });
      actorUserId = actor.id;
      const pipeline = await tx.pipeline.create({
        data: { tenantId, name: 'Default', isDefault: true, isActive: true },
        select: { id: true },
      });
      // Stage with a trip-count milestone on 'first_25_trips' status
      // (target=5 to keep the test count small). Also includes a
      // status with 'require_manual_review' policy for the deadline
      // scan coverage.
      const stage = await tx.pipelineStage.create({
        data: {
          tenantId,
          pipelineId: pipeline.id,
          code: 'active',
          name: 'Active',
          order: 30,
          allowedStatuses: [
            {
              code: 'first_25_trips',
              label: 'First 25 trips',
              labelAr: 'أول ٢٥ رحلة',
              milestone: {
                targetMetric: 'tripCount',
                targetValue: 5,
                timerStartsFrom: 'first_trip',
                deadlineDays: 30,
                onMissedDeadline: 'mark_failed',
              },
            },
            {
              code: 'manual_review_trip',
              label: 'Trip review',
              labelAr: 'مراجعة',
              milestone: {
                targetMetric: 'tripCount',
                targetValue: 5,
                timerStartsFrom: 'first_trip',
                deadlineDays: 30,
                onMissedDeadline: 'require_manual_review',
              },
            },
          ],
        },
      });
      stageId = stage.id;
      const lead = await tx.lead.create({
        data: {
          tenantId,
          name: 'Sprint 25 Lead',
          phone: '+201001100525',
          stageId: stage.id,
          pipelineId: pipeline.id,
          slaStatus: 'active',
          attemptIndex: 1,
        },
        select: { id: true },
      });
      leadId = lead.id;
      // Set the lead's current status to the milestone-bearing one.
      const status = await tx.leadStageStatus.create({
        data: {
          tenantId,
          leadId: lead.id,
          stageId: stage.id,
          status: 'first_25_trips',
          attemptIndex: 1,
        },
        select: { id: true },
      });
      await tx.lead.update({
        where: { id: lead.id },
        data: { currentStageStatusId: status.id },
      });
    });
  });

  after(async () => {
    await prisma.tenant.delete({ where: { code: TENANT_CODE } }).catch(() => {});
    await prisma.tenant.delete({ where: { code: OTHER_TENANT_CODE } }).catch(() => {});
    await prisma.$disconnect();
  });

  // ─── auto-fire on first trip ────────────────────────────────────

  describe('applyTripsToCaptain — first trip auto-start', () => {
    it('starts a trip-count milestone with startedAt = trip occurredAt', async () => {
      const occurredAt = new Date('2026-09-01T08:00:00.000Z');
      const summary = await inTenant(tenantId, TENANT_CODE, () =>
        prismaSvc.withTenant(tenantId, (tx) =>
          svc.applyTripsToCaptain(tx, {
            leadId,
            tripCount: 1,
            isFirst: true,
            occurredAt,
            actorUserId,
          }),
        ),
      );
      assert.equal(summary.started, 1, 'one milestone auto-started');
      assert.equal(summary.completed, 0, 'tripCount=1 < target=5; no completion yet');

      const rows = await withTenantRaw(tenantId, (tx) =>
        tx.leadMilestoneProgress.findMany({
          where: { leadId, statusCode: 'first_25_trips' },
        }),
      );
      assert.equal(rows.length, 1);
      const row = rows[0]!;
      assert.equal(row.state, 'in_progress');
      assert.equal(row.startedAt.toISOString(), occurredAt.toISOString());
      // 30 days from 2026-09-01 = 2026-10-01.
      assert.equal(row.dueAt.toISOString(), '2026-10-01T08:00:00.000Z');

      const audited = await withTenantRaw(tenantId, (tx) =>
        tx.auditEvent.findFirst({
          where: { action: 'lead.milestone.auto_started', entityId: row.id },
        }),
      );
      assert.ok(audited, 'auto_started audit row written');
    });

    it('is idempotent: a second isFirst call does not start a duplicate', async () => {
      const summary = await inTenant(tenantId, TENANT_CODE, () =>
        prismaSvc.withTenant(tenantId, (tx) =>
          svc.applyTripsToCaptain(tx, {
            leadId,
            tripCount: 1,
            isFirst: true,
            occurredAt: new Date('2026-09-02T00:00:00.000Z'),
            actorUserId,
          }),
        ),
      );
      assert.equal(summary.started, 0, 'no second start when an in_progress row already exists');
    });

    it('auto-completes when tripCount reaches targetValue', async () => {
      const occurredAt = new Date('2026-09-05T00:00:00.000Z');
      const summary = await inTenant(tenantId, TENANT_CODE, () =>
        prismaSvc.withTenant(tenantId, (tx) =>
          svc.applyTripsToCaptain(tx, {
            leadId,
            tripCount: 5,
            isFirst: false,
            occurredAt,
            actorUserId,
          }),
        ),
      );
      assert.equal(summary.completed, 1);
      const row = await withTenantRaw(tenantId, (tx) =>
        tx.leadMilestoneProgress.findFirst({
          where: { leadId, statusCode: 'first_25_trips' },
        }),
      );
      assert.equal(row?.state, 'completed');
      assert.ok(row?.completedAt, 'completedAt stamped');

      const audited = await withTenantRaw(tenantId, (tx) =>
        tx.auditEvent.findFirst({
          where: { action: 'lead.milestone.auto_completed', entityId: row!.id },
        }),
      );
      assert.ok(audited, 'auto_completed audit row written');
    });
  });

  // ─── deadline scan ──────────────────────────────────────────────

  describe('runDeadlineScan', () => {
    it('flips an overdue mark_failed milestone to failed', async () => {
      // Manual-start a fresh milestone so we can age its dueAt.
      const created = await inTenant(tenantId, TENANT_CODE, () =>
        svc.startForLead({
          leadId,
          stageId,
          statusCode: 'first_25_trips',
          actorUserId,
          now: new Date('2026-08-01T00:00:00.000Z'),
        }),
      );
      // The freshly-started row's dueAt is 2026-08-31; run the scan
      // "now" against 2026-09-15 — well past dueAt.
      const summary = await inTenant(tenantId, TENANT_CODE, () =>
        svc.runDeadlineScan(new Date('2026-09-15T00:00:00.000Z')),
      );
      assert.ok(summary.failed >= 1, 'at least one mark_failed transition');
      const row = await withTenantRaw(tenantId, (tx) =>
        tx.leadMilestoneProgress.findUnique({ where: { id: created.id } }),
      );
      assert.equal(row?.state, 'failed');
      assert.ok(row?.failedAt, 'failedAt stamped');

      const audited = await withTenantRaw(tenantId, (tx) =>
        tx.auditEvent.findFirst({
          where: { action: 'lead.milestone.deadline_missed', entityId: created.id },
        }),
      );
      assert.ok(audited, 'deadline_missed audit row written');
    });

    it('flips an overdue require_manual_review milestone to review_required', async () => {
      const created = await inTenant(tenantId, TENANT_CODE, () =>
        svc.startForLead({
          leadId,
          stageId,
          statusCode: 'manual_review_trip',
          actorUserId,
          now: new Date('2026-08-01T00:00:00.000Z'),
        }),
      );
      const summary = await inTenant(tenantId, TENANT_CODE, () =>
        svc.runDeadlineScan(new Date('2026-09-15T00:00:00.000Z')),
      );
      assert.ok(summary.reviewRequired >= 1);
      const row = await withTenantRaw(tenantId, (tx) =>
        tx.leadMilestoneProgress.findUnique({ where: { id: created.id } }),
      );
      assert.equal(row?.state, 'review_required');
    });

    it('respects tenant isolation: the other tenant sees zero rows', async () => {
      const summary = await inTenant(otherTenantId, OTHER_TENANT_CODE, () =>
        svc.runDeadlineScan(new Date('2026-09-15T00:00:00.000Z')),
      );
      assert.equal(summary.scanned, 0, 'other tenant has no rows to scan');
    });
  });
});
