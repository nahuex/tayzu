-- Down script for 0022 (006 design D13). It deletes every workflow, run and secret; what they wrote
-- stays. So it fails, and changes nothing, while the catalog has a change made by a workflow. The role
-- stays too, as in 0018: it is cluster-wide, and another database can still use it.
ALTER TABLE "catalog_entity" DROP CONSTRAINT "catalog_entity_created_by_type_check",
  ADD CONSTRAINT "catalog_entity_created_by_type_check" CHECK ("created_by_type" in ('user', 'agent', 'integration', 'system'));
ALTER TABLE "catalog_entity" DROP CONSTRAINT "catalog_entity_updated_by_type_check",
  ADD CONSTRAINT "catalog_entity_updated_by_type_check" CHECK ("updated_by_type" in ('user', 'agent', 'integration', 'system'));
ALTER TABLE "catalog_change_event" DROP CONSTRAINT "catalog_change_event_actor_type_check",
  ADD CONSTRAINT "catalog_change_event_actor_type_check" CHECK ("actor_type" in ('user', 'agent', 'integration', 'system'));
DROP POLICY IF EXISTS workflows_select ON tenant_deletion_marker;
REVOKE SELECT (tenant_id, state) ON tenant_deletion_marker FROM tayzu_workflows;
DROP POLICY IF EXISTS workflows_select ON catalog_tenant_sequence;
REVOKE SELECT (tenant_id, last_seq) ON catalog_tenant_sequence FROM tayzu_workflows;
DROP TABLE IF EXISTS "workflow_secret";
DROP TABLE IF EXISTS "workflow_event_cursor";
DROP TABLE IF EXISTS "workflow_node_run";
DROP TABLE IF EXISTS "workflow_run";
DROP TABLE IF EXISTS "workflow_trigger";
DROP TABLE IF EXISTS "workflow_version";
DROP TABLE IF EXISTS "workflow";
REVOKE USAGE ON SCHEMA public FROM tayzu_workflows;
