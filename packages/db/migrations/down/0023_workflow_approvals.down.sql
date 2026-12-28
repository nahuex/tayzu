-- Down script for 0023 (055 design D6). It deletes the answers of people. It fails, and changes nothing,
-- while there is a trigger or a run of the types that it added.
ALTER TABLE "workflow_trigger" DROP CONSTRAINT "workflow_trigger_type_check",
  ADD CONSTRAINT "workflow_trigger_type_check" CHECK ("type" in ('manual', 'event', 'schedule'));
ALTER TABLE "workflow_run" DROP CONSTRAINT "workflow_run_trigger_type_check",
  ADD CONSTRAINT "workflow_run_trigger_type_check" CHECK ("trigger_type" in ('manual', 'event', 'schedule'));
ALTER TABLE "workflow_trigger" DROP CONSTRAINT "workflow_trigger_shape_check",
  ADD CONSTRAINT "workflow_trigger_shape_check" CHECK (("type" = 'event') = ("blueprint_identifier" is not null) and ("type" = 'event') = ("after_seq" is not null) and ("type" = 'schedule') = ("next_at" is not null));
DROP TABLE IF EXISTS "workflow_response";
ALTER TABLE "workflow_node_run" DROP CONSTRAINT "workflow_node_run_tenant_id_uq";
DROP INDEX "workflow_run_waiting_idx";
-- Their indexes and the grant of `concluded` go with the columns.
ALTER TABLE "workflow_node_run" DROP COLUMN "asks";
ALTER TABLE "workflow_run" DROP COLUMN "caused_by", DROP COLUMN "output", DROP COLUMN "concluded";
ALTER TABLE "workflow_trigger" DROP COLUMN "source_workflow";
