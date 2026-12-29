-- Down script for 0031 (015 design D1). It deletes who changed the configuration of every organization. The changes of
-- the blueprints and the entities stay in catalog_change_event.
DROP INDEX IF EXISTS "catalog_change_event_person_idx";
DROP INDEX IF EXISTS "catalog_change_event_blueprints_idx";
DROP TABLE IF EXISTS "audit_event";
DROP FUNCTION IF EXISTS audit_event_append_only();
