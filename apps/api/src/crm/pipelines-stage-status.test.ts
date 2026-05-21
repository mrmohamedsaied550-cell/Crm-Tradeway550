/**
 * Sprint 22 — PipelinesService.updateStage tests for the new
 * write surface: allowedStatuses, requireStatusOnExit,
 * isCaptainStart, ownerKind.
 *
 * Two sections:
 *
 *   1. Pure DTO validation (Zod) — no DB. Locks the UpdateStageSchema
 *      contract so future DTO changes can't silently widen the
 *      accepted shape.
 *
 *   2. Integration tests against real Postgres — mirrors the
 *      pipelines.test.ts setup. Covers the in-use status guard,
 *      the captain-start partial-unique catch path, and the
 *      ownerKind enum enforcement.
 *
 * Integration tests cancel cleanly when DATABASE_URL is unset (no
 * Postgres reachable). The DTO tests run anywhere.
 */

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { tenantContext } from '../tenants/tenant-context';
import { PipelinesService } from './pipelines.service';
import { UpdateStageSchema } from './pipelines.dto';

// ───────────────────────────────────────────────────────────────────
// Section 1 — pure DTO validation
// ───────────────────────────────────────────────────────────────────

describe('Sprint 22 — UpdateStageSchema validation', () => {
  it('accepts the full set of new fields together', () => {
    const parsed = UpdateStageSchema.parse({
      name: 'Renamed',
      isTerminal: false,
      terminalKind: null,
      allowedStatuses: [
        { code: 'interested', label: 'Interested', labelAr: 'مهتم' },
        { code: 'no_answer', label: 'No answer', labelAr: 'لا رد' },
      ],
      requireStatusOnExit: true,
      isCaptainStart: true,
      ownerKind: 'operations',
    });
    assert.equal(parsed.name, 'Renamed');
    assert.equal(parsed.allowedStatuses?.length, 2);
    assert.equal(parsed.isCaptainStart, true);
    assert.equal(parsed.ownerKind, 'operations');
  });

  it('accepts ownerKind=null to clear the override', () => {
    const parsed = UpdateStageSchema.parse({ ownerKind: null });
    assert.equal(parsed.ownerKind, null);
  });

  it('rejects unknown ownerKind values', () => {
    const result = UpdateStageSchema.safeParse({ ownerKind: 'captain' });
    assert.equal(result.success, false);
  });

  it('accepts an empty allowedStatuses array', () => {
    const parsed = UpdateStageSchema.parse({ allowedStatuses: [] });
    assert.deepEqual(parsed.allowedStatuses, []);
  });

  it('rejects allowedStatuses entries missing required code / label / labelAr', () => {
    const result = UpdateStageSchema.safeParse({
      allowedStatuses: [{ code: 'x', label: 'X' }], // missing labelAr
    });
    assert.equal(result.success, false);
  });

  it('rejects unknown keys (strict)', () => {
    const result = UpdateStageSchema.safeParse({ unexpected: true });
    assert.equal(result.success, false);
  });
});

// ───────────────────────────────────────────────────────────────────
// Section 2 — integration against real Postgres
// ───────────────────────────────────────────────────────────────────

const TENANT_CODE = '__sprint22_pipeline_builder__';

let prisma: PrismaClient;
let prismaSvc: PrismaService;
let svc: PipelinesService;
let tenantId: string;
let actorUserId: string;
let pipelineId: string;
let contactedStageId: string;
let interestedStageId: string;
let convertedStageId: string;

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

describe('Sprint 22 — PipelinesService.updateStage (integration)', () => {
  before(async () => {
    prisma = new PrismaClient();
    await prisma.$connect();
    prismaSvc = new PrismaService();
    const audit = new AuditService(prismaSvc);
    svc = new PipelinesService(prismaSvc, audit);

    const tenant = await prisma.tenant.upsert({
      where: { code: TENANT_CODE },
      update: { isActive: true },
      create: { code: TENANT_CODE, name: 'Sprint 22 pipeline builder' },
    });
    tenantId = tenant.id;

    await withTenantRaw(tenantId, async (tx) => {
      const role = await tx.role.create({
        data: { tenantId, code: 'ops_manager', nameAr: 'إدارة', nameEn: 'Ops', level: 90 },
      });
      const actor = await tx.user.create({
        data: {
          tenantId,
          email: 'sprint22-actor@test',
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
      pipelineId = pipeline.id;

      const contacted = await tx.pipelineStage.create({
        data: { tenantId, pipelineId, code: 'contacted', name: 'Contacted', order: 20 },
      });
      contactedStageId = contacted.id;
      const interested = await tx.pipelineStage.create({
        data: { tenantId, pipelineId, code: 'interested', name: 'Interested', order: 30 },
      });
      interestedStageId = interested.id;
      const converted = await tx.pipelineStage.create({
        data: {
          tenantId,
          pipelineId,
          code: 'converted',
          name: 'Converted',
          order: 40,
          isTerminal: true,
          terminalKind: 'won',
        },
      });
      convertedStageId = converted.id;
    });
  });

  after(async () => {
    await prisma.tenant.delete({ where: { code: TENANT_CODE } }).catch(() => {});
    await prisma.$disconnect();
  });

  // ─── allowedStatuses ─────────────────────────────────────────────

  describe('allowedStatuses', () => {
    it('writes the full catalogue when allowedStatuses is supplied', async () => {
      const updated = await inTenant(() =>
        svc.updateStage(
          pipelineId,
          contactedStageId,
          {
            allowedStatuses: [
              { code: 'in_progress', label: 'In progress', labelAr: 'قيد التنفيذ' },
              { code: 'no_answer', label: 'No answer', labelAr: 'لا رد' },
            ],
          },
          actorUserId,
        ),
      );
      const codes = (updated.allowedStatuses as { code: string }[]).map((s) => s.code);
      assert.deepEqual(codes, ['in_progress', 'no_answer']);
    });

    it('clears the catalogue with []', async () => {
      const updated = await inTenant(() =>
        svc.updateStage(pipelineId, interestedStageId, { allowedStatuses: [] }, actorUserId),
      );
      assert.deepEqual(updated.allowedStatuses, []);
    });

    it('rejects removal of a code that is referenced by a LeadStageStatus row', async () => {
      // 1. Seed a status catalogue with two codes.
      await inTenant(() =>
        svc.updateStage(
          pipelineId,
          contactedStageId,
          {
            allowedStatuses: [
              { code: 'in_progress', label: 'In progress', labelAr: 'قيد التنفيذ' },
              { code: 'docs_pending', label: 'Docs pending', labelAr: 'مستندات معلقة' },
            ],
          },
          actorUserId,
        ),
      );

      // 2. Plant a LeadStageStatus row that references one of the codes.
      await withTenantRaw(tenantId, async (tx) => {
        const lead = await tx.lead.create({
          data: {
            tenantId,
            name: 'Used Status Lead',
            phone: '+201001100888',
            stageId: contactedStageId,
            pipelineId,
            slaStatus: 'active',
            attemptIndex: 1,
          },
          select: { id: true },
        });
        await tx.leadStageStatus.create({
          data: {
            tenantId,
            leadId: lead.id,
            stageId: contactedStageId,
            status: 'docs_pending',
            attemptIndex: 1,
            setByUserId: actorUserId,
          },
        });
      });

      // 3. Attempt to remove the referenced code — must throw.
      await assert.rejects(
        () =>
          inTenant(() =>
            svc.updateStage(
              pipelineId,
              contactedStageId,
              {
                allowedStatuses: [
                  { code: 'in_progress', label: 'In progress', labelAr: 'قيد التنفيذ' },
                ],
              },
              actorUserId,
            ),
          ),
        (err: { response?: { code?: string } } & Error) => {
          assert.equal(err.response?.code, 'pipeline.stage.status.in_use');
          return true;
        },
      );
    });

    it('accepts removal of an unused code', async () => {
      // contactedStageId currently has in_progress + docs_pending; the
      // docs_pending code is referenced by a LeadStageStatus row from
      // the previous test, but in_progress is not. Removing the
      // unused code should succeed.
      const updated = await inTenant(() =>
        svc.updateStage(
          pipelineId,
          contactedStageId,
          {
            allowedStatuses: [
              { code: 'docs_pending', label: 'Docs pending', labelAr: 'مستندات معلقة' },
            ],
          },
          actorUserId,
        ),
      );
      const codes = (updated.allowedStatuses as { code: string }[]).map((s) => s.code);
      assert.deepEqual(codes, ['docs_pending']);
    });
  });

  // ─── isCaptainStart ──────────────────────────────────────────────

  describe('isCaptainStart', () => {
    it('marks the converted stage as the captain-start when no other stage has the flag', async () => {
      const updated = await inTenant(() =>
        svc.updateStage(pipelineId, convertedStageId, { isCaptainStart: true }, actorUserId),
      );
      assert.equal(updated.isCaptainStart, true);
    });

    it('rejects marking a second stage as the captain-start (partial unique violation)', async () => {
      await assert.rejects(
        () =>
          inTenant(() =>
            svc.updateStage(pipelineId, interestedStageId, { isCaptainStart: true }, actorUserId),
          ),
        (err: { response?: { code?: string } } & Error) => {
          assert.equal(err.response?.code, 'pipeline.stage.captain_start_already_set');
          return true;
        },
      );
    });

    it('clearing the flag on the existing captain-start re-opens the slot', async () => {
      // Reset converted, then mark interested. Both should succeed.
      await inTenant(() =>
        svc.updateStage(pipelineId, convertedStageId, { isCaptainStart: false }, actorUserId),
      );
      const updated = await inTenant(() =>
        svc.updateStage(pipelineId, interestedStageId, { isCaptainStart: true }, actorUserId),
      );
      assert.equal(updated.isCaptainStart, true);
    });
  });

  // ─── ownerKind ───────────────────────────────────────────────────

  describe('ownerKind', () => {
    it("persists ownerKind='operations'", async () => {
      const updated = await inTenant(() =>
        svc.updateStage(pipelineId, convertedStageId, { ownerKind: 'operations' }, actorUserId),
      );
      assert.equal(updated.ownerKind, 'operations');
    });

    it("persists ownerKind='lead'", async () => {
      const updated = await inTenant(() =>
        svc.updateStage(pipelineId, convertedStageId, { ownerKind: 'lead' }, actorUserId),
      );
      assert.equal(updated.ownerKind, 'lead');
    });

    it('clears ownerKind with null', async () => {
      const updated = await inTenant(() =>
        svc.updateStage(pipelineId, convertedStageId, { ownerKind: null }, actorUserId),
      );
      assert.equal(updated.ownerKind, null);
    });
  });

  // ─── requireStatusOnExit ─────────────────────────────────────────

  describe('requireStatusOnExit', () => {
    it('toggles the flag', async () => {
      const on = await inTenant(() =>
        svc.updateStage(pipelineId, contactedStageId, { requireStatusOnExit: true }, actorUserId),
      );
      assert.equal(on.requireStatusOnExit, true);
      const off = await inTenant(() =>
        svc.updateStage(pipelineId, contactedStageId, { requireStatusOnExit: false }, actorUserId),
      );
      assert.equal(off.requireStatusOnExit, false);
    });
  });
});
