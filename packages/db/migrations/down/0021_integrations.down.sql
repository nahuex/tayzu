-- Down script for 0021 (004 design D10). It deletes every integration, run and event; the
-- entities that they wrote stay. The role stays too, as in 0018: it is cluster-wide, and
-- another database can still use it.
DROP POLICY IF EXISTS integrations_select ON tenant_deletion_marker;
REVOKE SELECT (tenant_id, state) ON tenant_deletion_marker FROM tayzu_integrations;
-- A policy of the events reads `integration`, so they go first.
DROP TABLE IF EXISTS "integration_event";
DROP TABLE IF EXISTS "integration_entity";
DROP TABLE IF EXISTS "integration_run";
DROP TABLE IF EXISTS "integration";
REVOKE USAGE ON SCHEMA public FROM tayzu_integrations;
