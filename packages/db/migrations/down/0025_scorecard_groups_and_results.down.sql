-- Down script for 0025 (013 design D7). It deletes the groups and the stored results. The scorecards of
-- a group stay, as ones of their own.
DROP TABLE IF EXISTS "catalog_rule_result_cursor";
DROP TABLE IF EXISTS "catalog_rule_result_walk";
DROP TABLE IF EXISTS "catalog_rule_result";
DROP INDEX IF EXISTS "catalog_scorecard_group_idx";
ALTER TABLE "catalog_scorecard" DROP CONSTRAINT IF EXISTS "catalog_scorecard_group_fk",
  DROP CONSTRAINT IF EXISTS "catalog_scorecard_tenant_id_uq",
  DROP COLUMN IF EXISTS "group_id";
DROP TABLE IF EXISTS "catalog_scorecard_group";
-- The table only grows, so its rows of the kind 'rule_result' stay, and are not checked again.
ALTER TABLE "catalog_change_event" DROP CONSTRAINT "catalog_change_event_resource_kind_check",
  ADD CONSTRAINT "catalog_change_event_resource_kind_check" CHECK ("resource_kind" in ('blueprint', 'entity')) NOT VALID;
