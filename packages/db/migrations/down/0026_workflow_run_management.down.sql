-- Down script for 0026 (007 design D8). It deletes the lines of the receivers. A cancelled run becomes
-- one that failed.
DROP TABLE IF EXISTS "workflow_node_log";
-- The owner of a table with FORCE sees no row.
ALTER TABLE "workflow_run" NO FORCE ROW LEVEL SECURITY;
UPDATE "workflow_run" SET "state" = 'failed', "reason" = 'cancelled' WHERE "state" = 'cancelled';
ALTER TABLE "workflow_run" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS workflows_delete ON "workflow_run";
CREATE POLICY workflows_delete ON "workflow_run" AS PERMISSIVE FOR DELETE TO tayzu_workflows
  USING (state IN ('succeeded', 'failed') AND finished_at < now() - interval '90 days');
DROP INDEX IF EXISTS "workflow_run_state_idx";
ALTER TABLE "workflow_run" DROP CONSTRAINT IF EXISTS "workflow_run_cancelled_check",
  DROP CONSTRAINT IF EXISTS "workflow_run_cancelled_by_check",
  DROP CONSTRAINT IF EXISTS "workflow_run_retries_check",
  DROP CONSTRAINT IF EXISTS "workflow_run_state_check",
  DROP COLUMN IF EXISTS "cancelled_by_type",
  DROP COLUMN IF EXISTS "cancelled_by_id",
  DROP COLUMN IF EXISTS "cancel_requested_at",
  DROP COLUMN IF EXISTS "retries",
  DROP COLUMN IF EXISTS "last_retry_at",
  DROP COLUMN IF EXISTS "first_finished_at",
  DROP COLUMN IF EXISTS "cause_unknown",
  ADD CONSTRAINT "workflow_run_state_check" CHECK ("state" in ('queued', 'running', 'waiting', 'succeeded', 'failed'));
ALTER TABLE "workflow_node_run" DROP COLUMN IF EXISTS "links", DROP COLUMN IF EXISTS "webhook_id";
