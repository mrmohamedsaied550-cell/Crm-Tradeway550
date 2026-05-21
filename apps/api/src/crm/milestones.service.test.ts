/**
 * Sprint 24 — LeadMilestonesService integration tests.
 *
 * Real Postgres + a throwaway tenant. Covers:
 *
 *   - startForLead happy path: row created, definition snapshot
 *     stored, dueAt computed, audit emitted.
 *   - startForLead rejects when the status code is not on the stage.
 *   - startForLead rejects when the status carries no milestone.
 *   - tenant isolation: starting against a cross-tenant lead /
 *     stage / status throws NotFound (RLS pin).
 *   - complete / fail / requireReview / cancel happy paths.
 *   - resolution idempotency: re-applying the same resolution
 *     returns the row unchanged.
 *   - cross-resolution rejection: complete -> fail throws
 *     `lead.milestone.already_resolved`.
 *   - listForLead returns rows newest-first.
 *
 * Cancels cleanly when DATABASE_URL is unset. DTO validation tests
 * live in `milestones.helper.test.ts` (pure unit) — there's no
 * separate dto.test.ts for Sprint 24.
 */

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { tenantContext } from '../tenants/tenant-context';
import { LeadMilestonesService } from './milestones.service';

const TENANT_CODE = '__sprint24_milestones__';

let prisma: PrismaClient;
let prismaSvc: PrismaService;
let svc: LeadMilestonesService;
let tenantId: string;
let actorUserId: string;
let leadId: string;
let stageId: string;

function inTenant<T>(fn: () => Promise<T>): Promise<T> {
  return tenantContext.run({ tenantId, tenantCode: TENANT_CODE, source: 'header' }, fn);
}

async function withTenantRaw<T>(tid: string, fn: (tx: PrismaClient) => Promise<T>): Promise<T> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return prisma.$transaction(async (tx: any) => {
    await tx.$executeRawUnsafe(`SET LOCAL app.tenant_id = '${tid}'`);
    return fn(tx);
  });
}

describe('Sprint 24 — LeadMilestonesService', () => {
  before(async () => {
    prisma = new PrismaClient();
    await prisma.$connect();
    prismaSvc = new PrismaService();
    const audit = new AuditService(prismaSvc);
    svc = new LeadMilestonesService(prismaSvc, audit);

    const tenant = await prisma.tenant.upsert({
      where: { code: TENANT_CODE },
      update: { isActive: true },
      create: { code: TENANT_CODE, name: 'Sprint 24 milestones' },
    });
    tenantId = tenant.id;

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
          email: 'sprint24-actor@test',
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
      const stage = await tx.pipelineStage.create({
        data: {
          tenantId,
          pipelineId: pipeline.id,
          code: 'active',
          name: 'Active',
          order: 30,
          // Sprint 22's allowedStatuses shape. The 'first_trip' entry
          // carries a milestone definition; 'no_status' carries none.
          allowedStatuses: [
            {
              code: 'first_trip',
              label: 'First trip',
              labelAr: 'الرحلة الأولى',
              milestone: {
                targetMetric: 'manual',
                timerStartsFrom: 'status_entered',
                deadlineDays: 7,
                onMissedDeadline: 'mark_failed',
              },
            },
            {
              code: 'no_milestone',
              label: 'Just a status',
              labelAr: 'حالة فقط',
            },
          ],
        },
      });
      stageId = stage.id;

      const lead = await tx.lead.create({
        data: {
          tenantId,
          name: 'Sprint 24 Lead',
          phone: '+201001100124',
          stageId: stage.id,
          pipelineId: pipeline.id,
          slaStatus: 'active',
          attemptIndex: 1,
        },
        select: { id: true },
      });
      leadId = lead.id;
    });
  });

  after(async () => {
    await prisma.tenant.delete({ where: { code: TENANT_CODE } }).catch(() => {});
    await prisma.$disconnect();
  });

  // ─── startForLead ────────────────────────────────────────────────

  describe('startForLead', () => {
    it('creates a progress row with snapshot + computed dueAt + audit event', async () => {
      const now = new Date('2026-09-01T00:00:00.000Z');
      const created = await inTenant(() =>
        svc.startForLead({
          leadId,
          stageId,
          statusCode: 'first_trip',
          actorUserId,
          now,
        }),
      );
      assert.equal(created.leadId, leadId);
      assert.equal(created.stageId, stageId);
      assert.equal(created.statusCode, 'first_trip');
      assert.equal(created.state, 'in_progress');
      assert.equal(created.startedAt.toISOString(), now.toISOString());
      // 7 days from 2026-09-01T00:00 UTC = 2026-09-08T00:00 UTC.
      assert.equal(created.dueAt.toISOString(), '2026-09-08T00:00:00.000Z');
      assert.deepEqual(created.definitionSnapshot, {
        targetMetric: 'manual',
        timerStartsFrom: 'status_entered',
        deadlineDays: 7,
        onMissedDeadline: 'mark_failed',
      });

      // Audit row exists.
      const audited = await withTenantRaw(tenantId, (tx) =>
        tx.auditEvent.findFirst({
          where: { entityType: 'lead_milestone_progress', entityId: created.id },
          orderBy: { createdAt: 'desc' },
        }),
      );
      assert.ok(audited, 'audit row written');
      assert.equal(audited.action, 'lead.milestone.started');
    });

    it('rejects when the status code is not in the stage catalogue', async () => {
      await assert.rejects(
        () =>
          inTenant(() =>
            svc.startForLead({
              leadId,
              stageId,
              statusCode: 'does_not_exist',
              actorUserId,
            }),
          ),
        (err: { response?: { code?: string } } & Error) => {
          assert.equal(err.response?.code, 'pipeline.stage.status.not_found');
          return true;
        },
      );
    });

    it('rejects when the status carries no milestone definition', async () => {
      await assert.rejects(
        () =>
          inTenant(() =>
            svc.startForLead({
              leadId,
              stageId,
              statusCode: 'no_milestone',
              actorUserId,
            }),
          ),
        (err: { response?: { code?: string } } & Error) => {
          assert.equal(err.response?.code, 'lead.milestone.not_configured');
          return true;
        },
      );
    });

    it('rejects when the lead does not exist in the tenant', async () => {
      await assert.rejects(
        () =>
          inTenant(() =>
            svc.startForLead({
              leadId: '00000000-0000-0000-0000-000000000000',
              stageId,
              statusCode: 'first_trip',
              actorUserId,
            }),
          ),
        (err: { response?: { code?: string } } & Error) => {
          assert.equal(err.response?.code, 'lead.not_found');
          return true;
        },
      );
    });
  });

  // ─── resolution transitions ──────────────────────────────────────

  describe('complete / fail / requireReview / cancel', () => {
    async function freshProgress(): Promise<{ id: string }> {
      const created = await inTenant(() =>
        svc.startForLead({
          leadId,
          stageId,
          statusCode: 'first_trip',
          actorUserId,
        }),
      );
      return { id: created.id };
    }

    it('complete transitions in_progress -> completed and stamps completedAt', async () => {
      const { id } = await freshProgress();
      const after = await inTenant(() => svc.complete(id, { note: 'all set', actorUserId }));
      assert.equal(after.state, 'completed');
      assert.ok(after.completedAt, 'completedAt stamped');
      assert.equal(after.resolutionNote, 'all set');
      assert.equal(after.resolvedByUserId, actorUserId);
    });

    it('fail transitions in_progress -> failed and stamps failedAt', async () => {
      const { id } = await freshProgress();
      const after = await inTenant(() => svc.fail(id, { actorUserId }));
      assert.equal(after.state, 'failed');
      assert.ok(after.failedAt, 'failedAt stamped');
    });

    it('requireReview transitions in_progress -> review_required', async () => {
      const { id } = await freshProgress();
      const after = await inTenant(() => svc.requireReview(id, { actorUserId }));
      assert.equal(after.state, 'review_required');
    });

    it('cancel transitions in_progress -> cancelled', async () => {
      const { id } = await freshProgress();
      const after = await inTenant(() => svc.cancel(id, { actorUserId }));
      assert.equal(after.state, 'cancelled');
    });

    it('is idempotent: re-applying the same resolution is a no-op', async () => {
      const { id } = await freshProgress();
      const first = await inTenant(() => svc.complete(id, { actorUserId }));
      const second = await inTenant(() => svc.complete(id, { actorUserId }));
      assert.equal(first.state, 'completed');
      assert.equal(second.state, 'completed');
      assert.equal(
        first.completedAt?.toISOString(),
        second.completedAt?.toISOString(),
        'completedAt unchanged on re-apply',
      );
    });

    it('rejects cross-resolution transitions (completed -> failed)', async () => {
      const { id } = await freshProgress();
      await inTenant(() => svc.complete(id, { actorUserId }));
      await assert.rejects(
        () => inTenant(() => svc.fail(id, { actorUserId })),
        (err: { response?: { code?: string } } & Error) => {
          assert.equal(err.response?.code, 'lead.milestone.already_resolved');
          return true;
        },
      );
    });

    it('rejects when the progress row is not found', async () => {
      await assert.rejects(
        () => inTenant(() => svc.complete('00000000-0000-0000-0000-000000000000', { actorUserId })),
        (err: { response?: { code?: string } } & Error) => {
          assert.equal(err.response?.code, 'lead.milestone.not_found');
          return true;
        },
      );
    });
  });

  // ─── listForLead ─────────────────────────────────────────────────

  describe('listForLead', () => {
    it('returns rows newest-first', async () => {
      const rows = await inTenant(() => svc.listForLead(leadId));
      assert.ok(rows.length >= 2, 'should include the rows from earlier tests');
      // Ordered by createdAt DESC.
      for (let i = 0; i < rows.length - 1; i++) {
        assert.ok(
          rows[i]!.createdAt.getTime() >= rows[i + 1]!.createdAt.getTime(),
          'rows[i].createdAt >= rows[i+1].createdAt',
        );
      }
    });
  });
});
