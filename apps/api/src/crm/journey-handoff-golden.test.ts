/**
 * Sprint 20 — Lead → Captain handoff golden contract.
 *
 * Locks current behavior so Sprint 21 onwards have a regression net.
 * Every assertion here is a contract Sprint 21+ MUST preserve unless
 * the design doc (docs/sprint-20-journey-model.md) explicitly retires
 * it. References to source file:line are kept in test descriptions
 * so a reviewer can trace the contract back to the code under test.
 *
 * What's covered here (and not duplicated from other test files):
 *
 *   convertFromLead:
 *     - pauses SLA: slaStatus='paused', slaDueAt=null
 *       (apps/api/src/crm/captains.service.ts:165-166)
 *     - sets lifecycleState='won' as a HARDCODED literal, not derived
 *       (captains.service.ts:164)
 *     - moves the Lead to the converted stage
 *       (captains.service.ts:163)
 *     - creates a Captain row with denormalised name + phone
 *       (captains.service.ts:139-141)
 *     - the 3-OR partner-reconciliation "registered captain"
 *       discriminator (!!captain || lifecycleState='won' ||
 *       stage.terminalKind='won') becomes true on ALL three signals
 *       at once
 *       (apps/api/src/partner/partner-reconciliation.service.ts:122)
 *
 *   autoAssign terminal-stage guard:
 *     - throws `lead.terminal_stage` on a converted Lead
 *       (apps/api/src/crm/leads.service.ts:1527)
 *     - throws on a lost Lead too — guard is on `stage.isTerminal`,
 *       not on terminalKind
 *
 *   moveStage from terminal-out:
 *     - moving a Lead OUT of `converted` flips lifecycleState back
 *       to 'open' (the derived-from-terminalKind path)
 *       (apps/api/src/crm/leads.service.ts:1858-1878)
 *
 * Tests NOT duplicated here (already covered):
 *   - lifecycle.test.ts: convert creates Captain, unconvert reverses,
 *     terminal/lost reason validation, moveStage to/from lost
 *   - captains.test.ts: convert happy paths, double-conversion 409,
 *     cross-tenant rejection
 *   - whatsapp-inbound.test.ts: active-captain phone → review queue
 *   - sla.test.ts + sla-threshold-engine.test.ts: SLA exclusion of
 *     terminal stages
 *   - duplicate-rules.test.ts: open/won/lost branching
 *
 * The test file uses real Postgres via the same pattern as
 * lifecycle.test.ts — DATABASE_URL must point at a Manus-local /
 * staging DB. Tests will be skipped in environments without a DB.
 */

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PrismaClient } from '@prisma/client';

import { AuditService } from '../audit/audit.service';
import { AgentCapacitiesService } from '../distribution/capacities.service';
import { DistributionService } from '../distribution/distribution.service';
import { LeadRoutingLogService } from '../distribution/routing-log.service';
import { DistributionRulesService } from '../distribution/rules.service';
import { PrismaService } from '../prisma/prisma.service';
import { tenantContext } from '../tenants/tenant-context';
import { TenantSettingsService } from '../tenants/tenant-settings.service';
import { AssignmentService } from './assignment.service';
import { CaptainsService } from './captains.service';
import { LeadsService } from './leads.service';
import { LostReasonsService } from './lost-reasons.service';
import { PipelineService } from './pipeline.service';
import { SlaService } from './sla.service';

const TENANT_CODE = '__sprint20_journey_handoff__';

let prisma: PrismaClient;
let prismaSvc: PrismaService;
let leads: LeadsService;
let captains: CaptainsService;
let tenantId: string;
let actorUserId: string;
let newStageId: string;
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

async function freshLead(name: string, phone: string): Promise<string> {
  return inTenant(async () => {
    const lead = await leads.create({ name, phone, source: 'manual' }, actorUserId);
    return lead.id;
  });
}

describe('Sprint 20 — Lead → Captain handoff golden contract', () => {
  before(async () => {
    prisma = new PrismaClient();
    await prisma.$connect();
    prismaSvc = new PrismaService();
    const pipeline = new PipelineService(prismaSvc);
    const lostReasons = new LostReasonsService(prismaSvc);
    const assignment = new AssignmentService(prismaSvc);
    const audit = new AuditService(prismaSvc);
    const tenantSettings = new TenantSettingsService(prismaSvc, audit);
    const sla = new SlaService(prismaSvc, assignment, undefined, tenantSettings);
    const rules = new DistributionRulesService(prismaSvc);
    const capacities = new AgentCapacitiesService(prismaSvc);
    const routingLog = new LeadRoutingLogService(prismaSvc);
    const distribution = new DistributionService(prismaSvc, rules, capacities, routingLog);
    leads = new LeadsService(
      prismaSvc,
      pipeline,
      sla,
      tenantSettings,
      distribution,
      undefined,
      lostReasons,
    );
    captains = new CaptainsService(prismaSvc, pipeline, leads);

    const tenant = await prisma.tenant.upsert({
      where: { code: TENANT_CODE },
      update: { isActive: true },
      create: { code: TENANT_CODE, name: 'Sprint 20 journey handoff golden' },
    });
    tenantId = tenant.id;

    await withTenantRaw(tenantId, async (tx) => {
      await tx.tenantSettings.upsert({
        where: { tenantId },
        update: {},
        create: { tenantId, timezone: 'Africa/Cairo', slaMinutes: 60, defaultDialCode: '+20' },
      });

      const role = await tx.role.create({
        data: { tenantId, code: 'sales_agent', nameAr: 'مبيعات', nameEn: 'Sales', level: 30 },
      });
      const actor = await tx.user.create({
        data: {
          tenantId,
          email: 'sprint20-actor@test',
          name: 'Actor',
          passwordHash: 'x',
          status: 'active',
          roleId: role.id,
        },
      });
      actorUserId = actor.id;

      const pipe = await tx.pipeline.create({
        data: { tenantId, name: 'Default', isDefault: true, isActive: true },
        select: { id: true },
      });
      const sNew = await tx.pipelineStage.create({
        data: { tenantId, pipelineId: pipe.id, code: 'new', name: 'New', order: 10 },
      });
      newStageId = sNew.id;
      await tx.pipelineStage.create({
        data: { tenantId, pipelineId: pipe.id, code: 'contacted', name: 'Contacted', order: 20 },
      });
      const sConverted = await tx.pipelineStage.create({
        data: {
          tenantId,
          pipelineId: pipe.id,
          code: 'converted',
          name: 'Converted',
          order: 40,
          isTerminal: true,
          terminalKind: 'won',
        },
      });
      convertedStageId = sConverted.id;
      const sLost = await tx.pipelineStage.create({
        data: {
          tenantId,
          pipelineId: pipe.id,
          code: 'lost',
          name: 'Lost',
          order: 50,
          isTerminal: true,
          terminalKind: 'lost',
        },
      });
      // sLost is created so leads can be moved into a lost terminal stage
      // for one of the autoAssign tests; the stageCode='lost' lookup uses
      // the row, no stageId reference needed.
      void sLost;

      // Lost-reason needed to drive a lead into `lost` for one of the
      // autoAssign-terminal-guard tests.
      await tx.lostReason.create({
        data: {
          tenantId,
          code: 'no_vehicle',
          labelEn: 'No vehicle',
          labelAr: 'لا توجد مركبة',
          displayOrder: 10,
        },
      });
    });
  });

  after(async () => {
    await prisma.tenant.delete({ where: { code: TENANT_CODE } }).catch(() => {});
    await prisma.$disconnect();
  });

  // ───────────────────────────────────────────────────────────────────
  // convertFromLead — the four hardcoded writes (captains.service.ts:160-168)
  // ───────────────────────────────────────────────────────────────────

  describe('convertFromLead — the four hardcoded writes (captains.service.ts:160-168)', () => {
    it("sets lifecycleState='won' as a hardcoded literal", async () => {
      const id = await freshLead('Convert L1', '+201001000201');
      await inTenant(() => captains.convertFromLead(id, {}, actorUserId));
      const after = await inTenant(() => leads.findByIdOrThrow(id));
      assert.equal(
        after.lifecycleState,
        'won',
        'Sprint 21 must preserve this literal write or explicitly retire the contract',
      );
    });

    it("pauses SLA: slaStatus='paused', slaDueAt=null", async () => {
      const id = await freshLead('Convert L2', '+201001000202');
      // Sanity: fresh leads have slaStatus='active' and a non-null slaDueAt.
      const before = await inTenant(() => leads.findByIdOrThrow(id));
      assert.equal(before.slaStatus, 'active', 'precondition: fresh lead has active SLA');
      assert.notEqual(before.slaDueAt, null, 'precondition: fresh lead has a due-at');

      await inTenant(() => captains.convertFromLead(id, {}, actorUserId));
      const after = await inTenant(() => leads.findByIdOrThrow(id));
      assert.equal(after.slaStatus, 'paused', 'SLA must pause on conversion');
      assert.equal(after.slaDueAt, null, 'due-at must be cleared on conversion');
    });

    it('moves the Lead to the converted stage', async () => {
      const id = await freshLead('Convert L3', '+201001000203');
      await inTenant(() => captains.convertFromLead(id, {}, actorUserId));
      const after = await inTenant(() => leads.findByIdOrThrow(id));
      assert.equal(after.stageId, convertedStageId, 'lead must land on the converted stage row');
      assert.equal(
        after.stage.code,
        'converted',
        'stage.code must be the canonical CONVERTED_STAGE_CODE',
      );
      assert.equal(after.stage.isTerminal, true, 'converted is terminal');
      // terminalKind is asserted via the OR-discriminator test below
      // (findByIdOrThrow's projection deliberately omits terminalKind).
    });

    it('creates a Captain row with denormalised name + phone', async () => {
      const id = await freshLead('Convert L4', '+201001000204');
      const captain = await inTenant(() =>
        captains.convertFromLead(id, { hasIdCard: true }, actorUserId),
      );
      assert.equal(captain.name, 'Convert L4', 'name copied from the Lead at conversion time');
      assert.equal(
        captain.phone,
        '+201001000204',
        'phone copied from the Lead at conversion time (already normalised)',
      );
      assert.equal(
        captain.onboardingStatus,
        'in_progress',
        'every newly-converted captain starts at in_progress',
      );
      assert.equal(captain.hasIdCard, true, 'doc flags from the convert DTO land on the captain');
      assert.equal(captain.tripCount, 0, 'fresh captain has zero trips');
      assert.equal(captain.firstTripAt, null, 'fresh captain has no firstTripAt yet');
    });

    it('the 3-OR partner-reconciliation discriminator becomes true on all three signals at once', async () => {
      // Locks the contract at partner-reconciliation.service.ts:122 —
      // `!!captain || lead?.lifecycleState === 'won' || lead?.stage.terminalKind === 'won'`.
      // Any future change that retires one of the three signals without
      // retiring all of them (and updating reconciliation) breaks this.
      const id = await freshLead('Convert L5', '+201001000205');
      await inTenant(() => captains.convertFromLead(id, {}, actorUserId));

      const lead = await inTenant(() =>
        prismaSvc.lead.findUnique({
          where: { id },
          include: { captain: true, stage: true },
        }),
      );
      assert.ok(lead, 'lead must exist after conversion');
      assert.ok(lead.captain, 'signal 1: !!captain must be true');
      assert.equal(lead.lifecycleState, 'won', "signal 2: lifecycleState==='won' must be true");
      assert.equal(
        lead.stage.terminalKind,
        'won',
        "signal 3: stage.terminalKind==='won' must be true",
      );
    });
  });

  // ───────────────────────────────────────────────────────────────────
  // autoAssign terminal-stage guard (leads.service.ts:1527)
  // ───────────────────────────────────────────────────────────────────

  describe('autoAssign terminal-stage guard (leads.service.ts:1527)', () => {
    it('throws lead.terminal_stage on a converted Lead', async () => {
      const id = await freshLead('AutoAssign T1', '+201001000301');
      await inTenant(() => captains.convertFromLead(id, {}, actorUserId));
      await assert.rejects(
        () => inTenant(() => leads.autoAssign(id, actorUserId)),
        (err: { response?: { code?: string } } & Error) => {
          assert.equal(
            err.response?.code,
            'lead.terminal_stage',
            'guard must throw lead.terminal_stage on terminal-stage Leads',
          );
          return true;
        },
      );
    });

    it('throws lead.terminal_stage on a lost Lead too (guard reads stage.isTerminal, not terminalKind)', async () => {
      const id = await freshLead('AutoAssign T2', '+201001000302');
      // Resolve a lost reason inside the tenant so we can move there.
      const reason = await inTenant(() =>
        prismaSvc.lostReason.findFirstOrThrow({
          where: { tenantId, code: 'no_vehicle' },
          select: { id: true },
        }),
      );
      await inTenant(() =>
        leads.moveStage(id, { stageCode: 'lost', lostReasonId: reason.id }, actorUserId),
      );
      await assert.rejects(
        () => inTenant(() => leads.autoAssign(id, actorUserId)),
        (err: { response?: { code?: string } } & Error) => {
          assert.equal(
            err.response?.code,
            'lead.terminal_stage',
            "guard must throw on lost Leads too — terminalKind doesn't matter, isTerminal does",
          );
          return true;
        },
      );
    });
  });

  // ───────────────────────────────────────────────────────────────────
  // moveStage from terminal-out (leads.service.ts:1858-1878)
  // ───────────────────────────────────────────────────────────────────

  describe('moveStage from terminal-out (leads.service.ts:1858-1878)', () => {
    it("moving a converted Lead back to a non-terminal stage flips lifecycleState to 'open'", async () => {
      // Locks the derived-from-terminalKind write. The Lead/Captain
      // refactor (Sprint 21+) must preserve this contract OR retire
      // the derived path explicitly. Today the path is:
      //   toStage.terminalKind === 'won'  ? 'won'
      //   : toStage.terminalKind === 'lost' ? 'lost'
      //   : 'open'
      //
      // Note: this test does NOT delete the Captain row. The Lead
      // moves OUT of `converted` but the Captain stays. That's the
      // current behavior — `unconvertFromLead` is the supported reverse
      // path (lifecycle.test.ts covers it). This test exists to lock
      // the raw stage-move semantics, which Sprint 23 may change.
      const id = await freshLead('MoveBack M1', '+201001000401');
      await inTenant(() => captains.convertFromLead(id, {}, actorUserId));

      // Sanity: lead is on converted with lifecycleState='won'.
      const mid = await inTenant(() => leads.findByIdOrThrow(id));
      assert.equal(mid.lifecycleState, 'won');
      assert.equal(mid.stage.code, 'converted');

      // Move back to the non-terminal `new` stage.
      const moved = await inTenant(() => leads.moveStage(id, { stageCode: 'new' }, actorUserId));
      assert.equal(
        moved.lifecycleState,
        'open',
        "moving out of a terminal stage must flip lifecycleState to 'open'",
      );
      assert.equal(moved.stageId, newStageId, 'stage must be the target row');

      // Captain row still exists — moveStage does NOT delete it.
      // Locks the contract: the supported "undo" is unconvertFromLead.
      // If Sprint 21+ changes this, the contract changes here too.
      const captainStillThere = await inTenant(() =>
        prismaSvc.captain.findUnique({ where: { leadId: id }, select: { id: true } }),
      );
      assert.ok(
        captainStillThere,
        'raw moveStage out of terminal does NOT delete the Captain — only unconvertFromLead does',
      );
    });
  });

  // ───────────────────────────────────────────────────────────────────
  // Documentation-only assertion — keeps the inventory in sync
  // ───────────────────────────────────────────────────────────────────

  describe('inventory checks — lock the well-known constants', () => {
    it("CONVERTED_STAGE_CODE is the literal 'converted'", async () => {
      const reg = await import('./pipeline.registry');
      assert.equal(
        reg.CONVERTED_STAGE_CODE,
        'converted',
        'captains.service.ts:128 references this constant by name; Sprint 21 keeps it',
      );
    });

    it("DEFAULT_STAGE_CODE is the literal 'new'", async () => {
      const reg = await import('./pipeline.registry');
      assert.equal(
        reg.DEFAULT_STAGE_CODE,
        'new',
        'CSV import + Meta webhook ingest use this as the entry stage',
      );
    });

    it('the seeded canonical 5 stages are unchanged', async () => {
      const reg = await import('./pipeline.registry');
      const codes = reg.PIPELINE_STAGE_DEFINITIONS.map((s) => s.code);
      assert.deepEqual(
        codes,
        ['new', 'contacted', 'interested', 'converted', 'lost'],
        'changing the canonical 5 is a backwards-incompatible move and must update this test deliberately',
      );
      const converted = reg.PIPELINE_STAGE_DEFINITIONS.find((s) => s.code === 'converted');
      assert.equal(converted?.isTerminal, true, "'converted' is terminal in the seed");
    });
  });
});
