-- Sprint 24: milestone foundation.
--
-- Adds the `lead_milestone_progress` table. Definitions live in the
-- existing `pipeline_stages.allowed_statuses` JSONB column (Sprint 22
-- already ships the admin editor for that), so this migration only
-- introduces runtime state.
--
-- Additive only. No backfill — milestones are an opt-in feature; no
-- existing leads / stages need a row.

CREATE TABLE "lead_milestone_progress" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "stage_id" UUID NOT NULL,
    "status_code" TEXT NOT NULL,
    "definition_snapshot" JSONB NOT NULL,
    "started_at" TIMESTAMPTZ(6) NOT NULL,
    "due_at" TIMESTAMPTZ(6) NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'in_progress',
    "completed_at" TIMESTAMPTZ(6),
    "failed_at" TIMESTAMPTZ(6),
    "resolution_note" TEXT,
    "resolved_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "lead_milestone_progress_pkey" PRIMARY KEY ("id")
);

-- Indexes.
CREATE INDEX "lead_milestone_progress_tenant_id_lead_id_idx"
  ON "lead_milestone_progress" ("tenant_id", "lead_id");
CREATE INDEX "lead_milestone_progress_tenant_id_state_due_at_idx"
  ON "lead_milestone_progress" ("tenant_id", "state", "due_at");
CREATE INDEX "lead_milestone_progress_lead_id_state_idx"
  ON "lead_milestone_progress" ("lead_id", "state");

-- Foreign keys.
ALTER TABLE "lead_milestone_progress"
  ADD CONSTRAINT "lead_milestone_progress_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants" ("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "lead_milestone_progress"
  ADD CONSTRAINT "lead_milestone_progress_lead_id_fkey"
  FOREIGN KEY ("lead_id") REFERENCES "leads" ("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "lead_milestone_progress"
  ADD CONSTRAINT "lead_milestone_progress_stage_id_fkey"
  FOREIGN KEY ("stage_id") REFERENCES "pipeline_stages" ("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "lead_milestone_progress"
  ADD CONSTRAINT "lead_milestone_progress_resolved_by_user_id_fkey"
  FOREIGN KEY ("resolved_by_user_id") REFERENCES "users" ("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- Row-Level Security: tenant isolation, matching every other
-- tenant-scoped table in the schema.
ALTER TABLE "lead_milestone_progress" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "lead_milestone_progress" FORCE ROW LEVEL SECURITY;

CREATE POLICY "lead_milestone_progress_tenant_isolation"
  ON "lead_milestone_progress"
  USING ("tenant_id" = current_tenant_id());

-- State CHECK constraint (defence-in-depth on top of the service-
-- layer state machine).
ALTER TABLE "lead_milestone_progress"
  ADD CONSTRAINT "lead_milestone_progress_state_check"
  CHECK ("state" IN ('in_progress', 'completed', 'failed', 'review_required', 'cancelled'));
