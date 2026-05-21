# Sprint 20 — Journey Model Design + Handoff Locks

**Branch:** `sprint/20-journey-model-design-tests`
**Type:** Design + golden tests. **Zero behavior change.**
**Status:** Draft for review. Locks current behavior so Sprint 21 onwards have a regression net.

---

## 1. Scope

This sprint does three things:

1. **Records the journey model** the team has agreed on: one shared pipeline, four big stages, an admin-configurable Captain-start stage, Lead Team owns early stages, Operations team owns later stages, no separate Captain pipeline, no removal of the Captain page.
2. **Documents the current mismatch** between that model and what the code does today, with a full inventory of the read/write sites that touch `lifecycleState`, `terminalKind`, `isTerminal`, and the `convertFromLead` path.
3. **Adds golden tests** (`apps/api/src/crm/journey-handoff-golden.test.ts`) that lock the current Lead → Captain handoff contract so any future refactor (Sprint 21 onwards) breaks the build instead of breaking production.

No schema, no UI, no migration, no behavior change. This sprint exists so the next ones can move safely.

---

## 2. Audit recap — what the code does today

### 2.1 Stage definitions (`apps/api/src/crm/pipeline.registry.ts`)

The seed installs five stages into every new tenant's default pipeline:

| Order | Code         | isTerminal | terminalKind |
| ----: | ------------ | ---------- | ------------ |
|    10 | `new`        | false      | —            |
|    20 | `contacted`  | false      | —            |
|    30 | `interested` | false      | —            |
|    40 | `converted`  | true       | `'won'`      |
|    50 | `lost`       | true       | `'lost'`     |

`pipeline.registry.ts:53-55` exports two constants the rest of the system reads by name:

- `DEFAULT_STAGE_CODE = 'new'` — used by CSV import + Meta webhook ingest as the entry point.
- `CONVERTED_STAGE_CODE = 'converted'` — used by `CaptainsService.convertFromLead` to find the terminal stage to land the Lead on.

Custom pipelines (built via the Pipeline Builder admin UI) can define any codes they want. The two constants above are the **only** stage codes the API still references by name. Every other read goes through `stage.code` as an open string.

### 2.2 Lead → Captain conversion (`apps/api/src/crm/captains.service.ts:104-228`)

The `convertFromLead` transaction does six things in this order, inside `prisma.withTenant`:

1. Loads the Lead via `LeadsService.findByIdOrThrow`. Errors out with `captain.already_exists` if `lead.captain` is non-null.
2. Resolves the `converted` stage **in the Lead's own pipeline** (`leadPipelineId = lead.pipelineId ?? lead.stage.pipelineId`). This is the Phase 1B behavior — custom pipelines get the same `converted` semantics.
3. Creates a `Captain` row. Copies `name` and `phone` from the Lead (denormalised — Captain screens never JOIN through Lead for these). Sets `onboardingStatus = 'in_progress'` and the three boolean doc flags from `dto.hasIdCard / hasLicense / hasVehicleRegistration`.
4. If the Lead isn't already on the converted stage, **updates the Lead with four hardcoded values**:
   - `stageId = convertedStage.id`
   - `lifecycleState = 'won'` ← hardcoded literal, not derived from `terminalKind`
   - `slaDueAt = null`
   - `slaStatus = 'paused'`
5. Appends two activities to the Lead's timeline: a `stage_change` and a `system` "converted."
6. Fires `bonusEngine.onActivationInTx` (the lead's current assignee gets bonus credit for closing the deal). Idempotent against `(rule, captain, trigger)`.

The reverse, `unconvertFromLead` (`captains.service.ts:260-340`), is symmetric: it refuses when `captain.tripCount > 0`, deletes the Captain row, moves the Lead to the pipeline's first non-terminal stage, sets `lifecycleState = 'open'`, and writes a `system` activity with `event: 'unconverted'`.

### 2.3 The "Lead freeze on conversion" effect

The Lead becomes effectively read-only after `convertFromLead` because of four loosely-coupled rules, not one:

1. **SLA scheduler skips terminal stages.** `SlaService.recompute*` queries filter `stage.isTerminal: false` (`sla.service.ts:338,343,425,468,543,549,806,810`). A `converted` lead is excluded; no breach can fire on it.
2. **`autoAssign` hard-throws on a terminal-stage Lead.** `leads.service.ts:1527` raises `lead.terminal_stage`. The reassignment UI cannot reassign a converted lead.
3. **WhatsApp inbound matches only `lifecycleState: 'open'` leads.** `whatsapp-inbound.service.ts:184-185, 353` — new inbound messages from a converted person's phone do NOT link to the original Lead. They route to a review queue (`captain_active` reason at line 370 of the inbound test) when the Captain exists, or spawn a new attempt via the duplicate engine if not.
4. **`moveStage` derives `lifecycleState` from `terminalKind`** (`leads.service.ts:1858-1878`). Moving the Lead OUT of terminal would flip lifecycleState back to `'open'`, BUT moveStage doesn't block terminal-out moves on the stage axis itself. So a programmatic stage move out of `converted` would work AND would un-freeze the Lead. It's only the four downstream guards (1-3 above + the absence of UI to do this) that keep the Lead read-only.

**Net:** the freeze is real but it's emergent behavior, not a single guard. Sprint 21 onwards needs to replace each of these four rules carefully.

### 2.4 Production write sites for `lifecycleState`

| File:line                 | Value    | Trigger              | Notes                                        |
| ------------------------- | -------- | -------------------- | -------------------------------------------- |
| `captains.service.ts:164` | `'won'`  | `convertFromLead`    | Hardcoded literal. Sprint 21's main target.  |
| `captains.service.ts:328` | `'open'` | `unconvertFromLead`  | Reverse path.                                |
| `leads.service.ts:594`    | derived  | `create`             | From `stage.terminalKind` — won/lost/open.   |
| `leads.service.ts:1878`   | derived  | `moveStage`          | From `toStage.terminalKind` — won/lost/open. |
| `leads.service.ts:2258`   | `'open'` | `createFromWhatsApp` | Initial creation from inbound.               |
| `leads.service.ts:2470`   | `'open'` | `manualReactivate`   | D2.6 reactivation override.                  |

No production code writes `'archived'`. `'lost'` is only written via the derived path in `moveStage` and `create`.

### 2.5 Captain side

Captain is a read-display today:

- `CaptainsController` exposes only `GET /captains` and `GET /captains/:id`.
- There is NO mutation endpoint for `status`, `onboardingStatus`, `teamId`, or `activatedAt`.
- The documented four-value `onboardingStatus` lifecycle (`pending`, `in_progress`, `active`, `rejected`) is documented in `schema.prisma:1370` but only `'in_progress'` is ever written — by `convertFromLead` itself.
- Three other code paths touch Captain columns:
  - `CaptainDocumentsService` (approval flips the three boolean doc flags via `onboardingFlagFor`)
  - `CaptainTripsService.recordTrip` (writes `firstTripAt` + `tripCount`)
  - `PartnerMergeService.merge` (writes `dftAt`, via an operator-controlled merge approval)

The Captain has no `pipelineId`, no `stageId`, no `productId`, no `companyId`, no `countryId`. The only link back to acquisition context is `Captain.leadId → Lead.id`. The Lead detail page's "view captain" link points at `/admin/captains` (the list page), not the per-captain detail (`apps/web/app/admin/leads/[id]/page.tsx:1113`).

### 2.6 Partner reconciliation's "registered captain" discriminator

`partner-reconciliation.service.ts:122` reads:

```
!!captain || lead?.lifecycleState === 'won' || lead?.stage.terminalKind === 'won'
```

That's the operational definition of "this person is a registered captain" for partner reconciliation purposes. **Any of the three** signals counts. Sprint 21 must keep all three in sync OR explicitly retire some of them; renaming `'won'` here without retiring would break reconciliation matching.

---

## 3. Product decisions locked in

These are the user-confirmed product decisions for this sprint. Every Sprint 21+ deliverable derives from them.

1. **One shared journey/pipeline.** No separate Captain pipeline.
2. **Four big stages.** The five canonical stages today (`new`, `contacted`, `interested`, `converted`, `lost`) collapse into four big journey steps — the exact mapping is a tenant-admin configuration decision in Sprint 22, not a code-side rewrite.
3. **A configured Captain-start stage** marks where the person becomes a Captain. That stage and every later stage are Captain/Operations stages. Stages strictly before it are Lead/Acquisition stages.
4. **Lead Team owns early stages.** Operations Team owns the Captain-start stage and onwards.
5. **The Captain page stays.** It becomes Operations' entry point. Records on the Captain-start stage and later show up in the Captains list.
6. **The Lead page stays.** After handoff it's read-only history/reference for the Lead Team. Mutations require a return/correction request (Sprint 26).
7. **Single action label** across both pages: "Open Journey / Open Profile / فتح الملف." No duplicate `View Lead` + `View Captain` affordances.
8. **`lifecycleState='won'` semantics preserved.** It means "Lead acquisition completed successfully." It does **NOT** mean "Operations work completed."
9. **Stage Milestones supported as a richer status type.** A status row can be either a simple status OR a milestone with target + deadline + on-miss policy.

---

## 4. Mismatch analysis

| Business model                                          | Today's code                                                                                                                                                                                                  | Resolution sprint                                                                                                                                       |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4 big journey stages                                    | 5 hardcoded stages, `converted` is one of them and is terminal-won                                                                                                                                            | Sprint 22 — admin can collapse/rename/add stages via Pipeline Builder                                                                                   |
| Captain-start stage is configurable per tenant          | `CONVERTED_STAGE_CODE = 'converted'` referenced by name in `captains.service.ts:128`                                                                                                                          | Sprint 21 — `tenantSettings.captainStartStageCode` (or stageId) config + helper                                                                         |
| Operations works the journey continuing on Captain page | Captain is read-only. No state machine. No PATCH endpoint.                                                                                                                                                    | Sprint 23 — Captain page becomes Operations workspace                                                                                                   |
| `lifecycleState='won'` = acquisition completed          | Set unconditionally by convertFromLead and tested as "registered captain" in partner reconciliation                                                                                                           | Sprint 21 (preserve `'won'` semantics) + Sprint 23 (Operations UI uses Captain row + currentStage.order >= captainStartStage.order, NOT lifecycleState) |
| Lead page is read-only after handoff                    | Lead can still be mutated; UI just doesn't surface it after `converted`                                                                                                                                       | Sprint 23 — lock Lead actions when `currentStage.order >= captainStartStage.order` (UI gate; service stays permissive for now)                          |
| Single action label                                     | Two different "view" affordances exist; the Lead → Captain link is broken                                                                                                                                     | Sprint 23 — unify on "Open Journey"                                                                                                                     |
| No separate Captain pipeline                            | Code already only has one pipeline per tenant — no mismatch                                                                                                                                                   | —                                                                                                                                                       |
| Stage Milestones                                        | `allowedStatuses` JSONB already accepts a rich `SmartStatusRule` (lead-stage-status.dto.ts:191-205), but only `code`/`label`/`labelAr` are written today; the rest (including `convertToCaptain`!) is dormant | Sprint 24 + 25                                                                                                                                          |
| Return/correction request flow                          | No mechanism. The existing `LeadTransitionRequestService` may already cover this.                                                                                                                             | Sprint 26 — reuse if it fits                                                                                                                            |
| Captain has product/company/country context             | None — Captain has only `teamId` and a `leadId` FK                                                                                                                                                            | Sprint 27 (productId)                                                                                                                                   |

---

## 5. Decisions to lock in this sprint

The team should validate these before Sprint 21 starts. Each is a fork in the road; the recommended option is bolded.

### Decision 5.1 — Where does `captainStartStageCode` (or stageId) live?

| Option                                                         | Pros                                                          | Cons                                                                                                   |
| -------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| **`TenantSettings.captainStartStageId` (FK to PipelineStage)** | Type-safe, FK integrity, single tenant default.               | Doesn't support multi-pipeline tenants where each pipeline might have a different Captain-start stage. |
| `Pipeline.captainStartStageId` (FK)                            | Supports per-pipeline configuration.                          | More moving parts; tenants with one pipeline pay no benefit.                                           |
| `PipelineStage.isCaptainStart: boolean`                        | Closest to admin UX ("mark this stage as the handoff point"). | Two stages could be flagged accidentally — need a unique-true constraint per pipeline.                 |

**Recommendation:** **`PipelineStage.isCaptainStart: boolean`** with a partial unique index `(pipelineId) WHERE is_captain_start = TRUE`. Matches the user's Sprint 22 ask ("Add stage marker: Captain starts here") and keeps the data model close to the admin mental model. Pipeline.captainStartStageId can be derived for cheap lookups (denormalised on Pipeline) if performance is an issue.

### Decision 5.2 — `lifecycleState` after handoff: keep `'won'` or rethink?

| Option                                                          | Pros                                                                                                        | Cons                                                                                |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| **Keep `lifecycleState='won'` semantics**                       | Smallest blast radius (no read-site refactor). Partner reconciliation continues working. Reports unchanged. | The word "won" doesn't fit Operations stages; UI copy needs reframing.              |
| Add a new `lifecycleState='captain'` value                      | Cleanest semantic separation.                                                                               | Wide blast radius — every read of `'won'` needs to consider `'captain'` too.        |
| Flip to `'open'` and remove terminal semantics from `converted` | Conceptually cleanest.                                                                                      | Largest blast radius. SLA scheduler, dedup, partner reconciliation all need rework. |

**Recommendation:** **Keep `lifecycleState='won'`** with reframed UI copy. The word becomes an internal token; user-facing labels say "Lead acquisition completed" or "Now in Operations." Operations' "the work is not done" signal comes from `currentStage.order >= captainStartStage.order`, not from `lifecycleState`. This is the conservative path — Sprint 23 onwards.

### Decision 5.3 — Stage ownership: column or convention?

Sprint 21 mentions `stageOwnerTeamId or owner role/team metadata`. Three shapes are possible:

| Option                                               | Storage                                                                                                    | Reads                                                                                                                  |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| **Convention** (no column)                           | "Lead Team owns stages before captainStart; Operations owns from captainStart onward." Derived everywhere. | Slightly more code at each read site, but one source of truth (the captainStart flag).                                 |
| Per-stage column (`PipelineStage.ownerTeamId`)       | Each stage explicitly tied to a team.                                                                      | Lets a tenant put Stage 3 under Team A and Stage 5 under Team B if they want. Risk of inconsistency with captainStart. |
| Per-stage role tag (`PipelineStage.ownerKind: 'lead' | 'operations'`)                                                                                             | Hardcoded enum on the stage.                                                                                           | Locks ownership at the data layer; doesn't bind to a specific team row. |

**Recommendation:** **Convention only in Sprint 21**. Add the explicit column in a later sprint if multi-tenant data shows demand. Keeps Sprint 21 small.

### Decision 5.4 — `convertToCaptain` knob inside `SmartStatusRule` — wire or retire?

The `allowedStatuses` JSONB shape already includes a `convertToCaptain` boolean per status entry (lead-stage-status.dto.ts:191-205). It is never read by production code today.

| Option                                                                                                          | Pros                                          | Cons                                                                  |
| --------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------- |
| **Wire it in Sprint 21** as a secondary trigger ("convertToCaptain on a status setting auto-converts the Lead") | Already designed. Matches admin mental model. | Two triggers (stage-based and status-based) need to interact cleanly. |
| Retire it (remove from schema)                                                                                  | Removes ambiguity.                            | Loses a useful future affordance.                                     |

**Recommendation:** **Wire it in Sprint 21** as a secondary path. The primary trigger is "Lead reaches Captain-start stage." A status with `convertToCaptain: true` is a shortcut — e.g. agent flips status to "docs_complete" and the conversion fires automatically because the stage move happens as part of the rule.

### Decision 5.5 — Lead read-only enforcement after handoff: service-level or UI-level?

| Option                         | Pros                                                                                        | Cons                                                         |
| ------------------------------ | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| **UI-level only in Sprint 23** | Smallest blast radius. Lead Team can technically still edit via API, but the UI gates them. | A power user with API access could mutate a handed-off Lead. |
| Service-level in Sprint 21     | Authoritative — even API calls are blocked.                                                 | New capability codes + ~5 service methods need updating.     |
| Both                           | Defense in depth.                                                                           | More work; risk of inconsistency.                            |

**Recommendation:** **UI-level in Sprint 23**; revisit service-level in a later sprint if data shows back-channel writes happening. Aligns with the project's existing pattern (most "this stage is terminal" guards are emergent rather than enforced at the service layer).

---

## 6. Inventory tables

### 6.1 `lifecycleState === 'won'` read sites (production code only — test files excluded)

| File:line                                                                | Purpose                                                                                           | Classification                                       |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `apps/api/src/partner/partner-reconciliation.service.ts:122`             | "Is this person a registered captain?" — OR'd with `!!captain` and `stage.terminalKind === 'won'` | **Keep** (Sprint 21+ preserves the `'won'` semantic) |
| `apps/api/src/partner/partner-reconciliation.service.ts:268,665,755,882` | Same discriminator at other call sites                                                            | **Keep**                                             |
| `apps/api/src/partner/partner-verification.service.ts:215,254,390`       | Verification cache projection                                                                     | **Keep**                                             |
| `apps/api/src/whatsapp/whatsapp-backfill.service.ts:334,342`             | Backfill filter                                                                                   | **Keep** (read-only)                                 |
| `apps/api/src/whatsapp/whatsapp-inbound.service.ts:185,353`              | Open-lead match filter (only matches `'open'` — `'won'` is excluded)                              | **Keep** (current open-only behavior is correct)     |
| `apps/api/src/ingestion/lead-ingestion.service.ts:572`                   | Pre-check for open duplicates by phone                                                            | **Keep**                                             |
| `apps/api/src/duplicates/duplicate-rules.service.ts:231,271,291`         | Branching on previous attempt's lifecycle                                                         | **Keep**                                             |
| `apps/api/src/crm/lead-attempts.service.ts:108,162`                      | Attempt chain reader                                                                              | **Keep**                                             |
| `apps/api/src/crm/leads.service.ts:594,956,1437,1878,1916,1927,2018`     | Various — create, projection, filter, write                                                       | **Mixed** — see table 6.2                            |

### 6.2 `lifecycleState` write classification

| File:line                                                                         | Today     | Sprint 21 plan                                                                                                                                            |
| --------------------------------------------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `captains.service.ts:164` (`'won'` on convert)                                    | Hardcoded | Stays. The trigger of `convertFromLead` becomes the configurable Captain-start stage, but the lifecycle write itself stays — `'won'` semantics preserved. |
| `captains.service.ts:328` (`'open'` on unconvert)                                 | Hardcoded | Stays.                                                                                                                                                    |
| `leads.service.ts:594, 1878` (derived from terminalKind)                          | Derived   | Stays. Sprint 21 doesn't change moveStage.                                                                                                                |
| `leads.service.ts:2258, 2470` (`'open'` on createFromWhatsApp / manualReactivate) | Hardcoded | Stays.                                                                                                                                                    |

### 6.3 `stage.isTerminal` / `stage.terminalKind` read sites — high-density files

| File                                                         | Count                           | Role                                                            |
| ------------------------------------------------------------ | ------------------------------- | --------------------------------------------------------------- |
| `apps/api/src/crm/leads.service.ts`                          | 23 isTerminal + 16 terminalKind | Core service — moveStage, autoAssign guard, create, listByStage |
| `apps/web/app/admin/pipeline-builder/page.tsx`               | 20 + 25                         | Admin UI for stages                                             |
| `apps/api/src/crm/pipelines.service.ts`                      | 9 + 13                          | Stage CRUD service                                              |
| `apps/api/src/crm/sla.service.ts`                            | 8 isTerminal                    | SLA scheduler — filters by terminal stages                      |
| `apps/api/src/crm/lead-pipeline.test.ts`                     | many                            | Test fixtures (excluded from refactor)                          |
| `apps/api/src/partner/partner-reconciliation.service.ts`     | medium                          | "Registered captain" discriminator                              |
| `apps/api/src/crm/captains.service.ts`                       | low                             | Conversion logic                                                |
| `apps/api/src/distribution/distribution.service.ts:219,320`  | 2                               | Capacity counts (exclude terminal)                              |
| `apps/api/src/crm/assignment.service.ts:63,121`              | 2                               | Same                                                            |
| `apps/api/src/crm/agent-workspace.service.ts:83`             | 1                               | Same                                                            |
| `apps/web/components/admin/leads-workspace/kanban-board.tsx` | 5                               | Kanban — drop guards, badges, opacity                           |
| `apps/web/app/admin/leads/page.tsx`                          | 2                               | List filters                                                    |
| `apps/web/components/admin/lead-preview-drawer.tsx:423`      | 1                               | Preview drawer                                                  |
| `apps/web/app/admin/leads/[id]/page.tsx:792`                 | 1                               | Lead detail                                                     |

**Total approx production read sites:** ~170 (api+web). The handoff's "~30" was a significant under-count. **Implication:** Sprint 21's "stage ownership + captain-start foundation" should add the `isCaptainStart` flag but should NOT rewrite any `isTerminal` reader. Subsequent sprints touch read sites only as needed for their specific surface (e.g. Sprint 23 only changes the captain page + lead detail UI gates).

### 6.4 `convertToCaptain` dormant knob

| File:line                                                                                                | What                                                                                                           |
| -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `apps/api/src/crm/lead-stage-status.dto.ts:121-189`                                                      | `SmartStatusRule` Zod schema; `convertToCaptain: z.boolean().optional()` is part of `AllowedStatusEntrySchema` |
| `apps/api/prisma/schema.prisma:1056` (approx — inside the PipelineStage model's `allowedStatuses` JSONB) | Storage                                                                                                        |

**No production reads.** Sprint 21 / 22 should wire it as a secondary auto-conversion trigger per Decision 5.4.

### 6.5 `convertFromLead` callers

| File:line                                    | Caller                                                |
| -------------------------------------------- | ----------------------------------------------------- |
| `apps/api/src/crm/leads.controller.ts:403`   | POST `/leads/:id/convert` (capability `lead.convert`) |
| `apps/api/src/crm/captains.test.ts`          | Direct service test                                   |
| `apps/api/src/crm/captain-documents.test.ts` | Convert-then-document flows                           |
| `apps/api/src/crm/lifecycle.test.ts`         | A3 lifecycle round-trip                               |

Only one production caller. Sprint 21 can refactor the internals safely without changing the public route signature.

### 6.6 UI labels and copy that need attention

| File                                                                            | Label / Copy                                                                                         | Sprint                                                                                 |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `apps/web/app/admin/leads/[id]/page.tsx:1098-1118`                              | "Captain" card with "viewCaptain" link → broken (points at list)                                     | Sprint 23 (also fix the link target)                                                   |
| `apps/web/components/admin/side-nav.tsx:99`                                     | `/admin/captains` entry "Captains"                                                                   | Keep (Sprint 23 only changes the content)                                              |
| `apps/web/i18n/messages/en.json` various `*.converted`, `*.won` keys            | Mixed                                                                                                | Sprint 23 — reframe user-facing labels to "Operations stage" / "Acquisition completed" |
| `apps/web/i18n/messages/ar.json` same                                           | —                                                                                                    | Sprint 23 (translator pass)                                                            |
| `apps/web/components/admin/lead-detail/sidebar-cards.tsx:122` `AttributionCard` | Generic attribution display                                                                          | Keep                                                                                   |
| `apps/web/components/admin/lead-detail/lead-attribution-card.tsx`               | Meta-specific attribution (just landed via Meta Phase 3)                                             | Keep                                                                                   |
| `apps/web/app/admin/captains/page.tsx`                                          | Captains list — read-only today                                                                      | Sprint 23 — add filter for `currentStage.order >= captainStartStage.order`             |
| Various Kanban "Won"/"Converted" badges                                         | (`bg-status-healthy` for terminal=won, `bg-status-breach` for terminal=lost in the existing palette) | Sprint 23 — reframe the "Won" badge to "Captain registered"                            |

---

## 7. Risk map

| #   | Risk                                                                                                                                       | Sprint           | Severity | Mitigation                                                                                                                                                                |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Sprint 21 schema additions (`captainStartStage` flag, owner metadata) interact badly with custom pipelines that lack the `converted` stage | 21               | High     | Migration includes a `captainStartStageCode = 'converted'` default. Tests cover the "tenant has a custom stage code" case.                                                |
| 2   | `partner-reconciliation`'s 3-OR discriminator drifts as Sprint 21+ touches conversion                                                      | 21+              | High     | Golden test 6 below locks the OR contract. Any change that breaks reconciliation matching breaks the test.                                                                |
| 3   | Sprint 22 stage CRUD lets an admin delete a status code in use                                                                             | 22               | Medium   | Sprint 22 must implement "prevent delete when in use" OR "soft-delete" — explicit acceptance criterion.                                                                   |
| 4   | Sprint 23's "Open Journey" UX merges two pages without breaking deep links                                                                 | 23               | Medium   | Keep both routes (`/admin/leads/[id]` + `/admin/captains/[id]`); the "Open Journey" link picks the right target based on `currentStage.order >= captainStartStage.order`. |
| 5   | Sprint 24/25 milestone work overloads the JSONB schema                                                                                     | 24               | Medium   | Decision in Sprint 24 — A. extend `SmartStatusRule` OR B. introduce a `StageMilestone` model. Choose the safer one based on validation complexity.                        |
| 6   | Auto-assign terminal guard (`lead.terminal_stage`) was undocumented in any test until Sprint 20                                            | 20 (this sprint) | Low      | Golden test 4 below.                                                                                                                                                      |
| 7   | `convertToCaptain` JSONB knob wired in Sprint 21 fires unexpectedly on legacy `allowedStatuses` rows with the knob accidentally set        | 21               | Medium   | Sprint 21 should default the read to `false` and require an explicit migration audit of every tenant's allowedStatuses before flipping.                                   |
| 8   | Sprint 23 read-only Lead Team enforcement is UI-only — a determined user could bypass via API                                              | 23               | Low      | Tracked. Service-level lock revisited in a later sprint if back-channel writes appear in audit logs.                                                                      |

---

## 8. Phased implementation plan

Recap of Sprints 21–29 with Sprint 20's view of risk:

- **Sprint 21** — Add `PipelineStage.isCaptainStart` (boolean, partial unique on `pipelineId WHERE TRUE`). Backfill: set `TRUE` on every `converted` stage. Add a tiny helper `isPostHandoff(stage, pipeline)`. **No** rewrite of `convertFromLead` yet — the trigger stays at `CONVERTED_STAGE_CODE`, but the helper is in place for downstream consumers.
- **Sprint 22** — Pipeline Builder admin UI: edit `allowedStatuses` (CRUD), mark a stage as `isCaptainStart`, EN/AR labels. Prevent-delete-when-in-use for statuses.
- **Sprint 23** — Captain page becomes Operations workspace. "Open Journey" unified link. Lead detail shows "Operations stage" badge + Captain link when post-handoff. Fix the broken view-captain link target.
- **Sprint 24** — Milestone foundation. Safest subset only (manual milestone, stage/status entered timer, mark_failed / require_manual_review, remaining time). Decision: `SmartStatusRule` extension OR new `StageMilestone` model.
- **Sprint 25** — Trips milestones with countdown. Uses existing `tripCount` + `firstTripAt`. Operator-configurable target + deadline.
- **Sprint 26** — Return/correction request. Reuse `LeadTransitionRequestService` if it fits; document if it doesn't and propose new path.
- **Sprints 27-29** — Product model + scoping (already planned in detail in master plan).
- **Sprint 30** — Settings Hub.
- **Sprint 31** — Branding theme + logo upload.
- **Sprint 32** — Deploy hygiene.
- **Sprint 33** — Private server migration plan.

Sprint 20 itself contributes nothing executable to production — just docs and tests. That's by design.

---

## 9. Open questions

These can be answered any time before Sprint 21 starts.

1. **Decision 5.1 — `PipelineStage.isCaptainStart` flag vs. `TenantSettings` setting?** (Recommendation: flag on the stage.)
2. **Decision 5.2 — `lifecycleState='won'` stays as the literal value with reframed UI copy?** (Recommendation: yes.)
3. **Decision 5.3 — Stage ownership convention-only (Sprint 21) or per-stage column?** (Recommendation: convention.)
4. **Decision 5.4 — Wire `convertToCaptain` as a secondary trigger in Sprint 21?** (Recommendation: yes.)
5. **Decision 5.5 — Lead read-only after handoff: UI-only in Sprint 23 or also service-level?** (Recommendation: UI-only.)
6. **For tenants with custom pipelines that DON'T have a `converted` stage** — what does Sprint 21's backfill do? (Recommendation: skip them; admin must explicitly mark `isCaptainStart` via Pipeline Builder in Sprint 22.)
7. **The dormant `convertToCaptain` JSONB knob may be present on existing `allowedStatuses` rows** — should Sprint 21 audit every tenant before wiring it, or assume zero false-positives? (Recommendation: audit script, reported only — no auto-fix.)
8. **`partner-reconciliation`'s 3-OR discriminator** — keep all three signals or retire any? (Recommendation: keep all three for back-compat; the golden test locks the contract.)

---

## 10. Sprint 20 deliverables — file list

- `docs/sprint-20-journey-model.md` (this file)
- `apps/api/src/crm/journey-handoff-golden.test.ts` (new — golden tests)

No other files modified.

---

## 11. References

- Audit report dated `2026-05-21` (sent to the team before Sprint 20 started)
- Master execution plan (Sprints 20–33) authored `2026-05-21`
- `apps/api/src/crm/captains.service.ts:104-340` — convertFromLead + unconvertFromLead
- `apps/api/src/crm/leads.service.ts:1527, 1655-1935` — autoAssign guard + moveStage
- `apps/api/src/crm/pipeline.registry.ts` — canonical 5 stages
- `apps/api/src/crm/lead-stage-status.dto.ts:121-205` — SmartStatusRule + convertToCaptain knob
- `apps/api/src/partner/partner-reconciliation.service.ts:122` — registered-captain discriminator
- `apps/api/src/whatsapp/whatsapp-inbound.service.ts:158-218, 184-185, 353` — captain branch + open-lead match
- `apps/api/src/rbac/field-catalogue.registry.ts:327, 2849` — `lifecycleState` + `isTerminal` field-permission entries
- `apps/web/app/admin/leads/[id]/page.tsx:1098-1118` — Lead-detail "view captain" link (currently broken target)
