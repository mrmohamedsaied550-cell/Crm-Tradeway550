-- Sprint 21: stage ownership + captain-start foundation.
--
-- Additive only:
--   1. PipelineStage gains `is_captain_start` (boolean) and
--      `owner_kind` (text, enum-via-CHECK). Defaults preserve
--      current behavior — every existing row gets FALSE / NULL.
--   2. Partial unique index ensures at most one captain-start
--      stage per pipeline.
--   3. Backfill: existing `code='converted'` stages are marked
--      `is_captain_start = TRUE`, preserving the implicit current
--      handoff point for every tenant. Custom pipelines without a
--      `converted` stage are left unmarked; admins mark via
--      Pipeline Builder in Sprint 22.
--   4. TenantSettings gains `read_only_after_handoff` and
--      `return_request_required` (booleans, both default TRUE so
--      the future Sprint-23/26 enforcement matches today's UI
--      behavior).
--
-- Inert at the engine level — Sprint 21 ships schema + helpers
-- only. Sprints 22–26 wire the consumers.

-- 1. PipelineStage columns
ALTER TABLE "pipeline_stages"
  ADD COLUMN "is_captain_start" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN "owner_kind" TEXT;

-- 2. At most one captain-start stage per pipeline.
--
-- Postgres-specific partial unique index. Prisma cannot model this
-- shape in `schema.prisma` (no `@@unique([...], where: ...)` for
-- boolean predicates), so the index lives in the migration only.
-- The schema-prisma comment on `is_captain_start` documents that
-- the constraint exists at the DB layer.
CREATE UNIQUE INDEX "pipeline_stages_pipeline_id_is_captain_start_uniq"
  ON "pipeline_stages" ("pipeline_id")
  WHERE "is_captain_start" = TRUE;

-- 3. owner_kind enum CHECK ('lead' | 'operations').
--
-- Prisma doesn't model CHECK constraints natively. The schema
-- comment on `owner_kind` documents the contract; this constraint
-- enforces it at the DB layer.
ALTER TABLE "pipeline_stages"
  ADD CONSTRAINT "pipeline_stages_owner_kind_check"
  CHECK ("owner_kind" IS NULL OR "owner_kind" IN ('lead', 'operations'));

-- 4. Backfill — mark every existing `converted` stage as the
-- captain-start point for its pipeline. Preserves the implicit
-- current behavior: every tenant whose default pipeline still uses
-- the canonical `converted` code automatically gets a configured
-- handoff. Tenants with custom pipelines lacking a `converted`
-- stage remain unmarked and must configure the flag via Sprint 22's
-- Pipeline Builder.
UPDATE "pipeline_stages"
  SET "is_captain_start" = TRUE
  WHERE "code" = 'converted';

-- 5. TenantSettings columns
ALTER TABLE "tenant_settings"
  ADD COLUMN "read_only_after_handoff" BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN "return_request_required" BOOLEAN NOT NULL DEFAULT TRUE;
