-- Down script for 0017_tenant_deletion_warning.sql (048 task 12.1, design
-- D14). Drops the two policies of the warning role, revokes its grants, then
-- drops the `warned_at` column. The role is left in place (design D14):
-- `tayzu_purge_warning` is cluster-wide, and another database of the same
-- cluster may still have 0017 applied and grant it privileges. It owns no
-- object and, after this script, holds no privilege in this database.
DROP POLICY IF EXISTS purge_warning_update ON tenant_deletion_marker;
DROP POLICY IF EXISTS purge_warning_select ON tenant_deletion_marker;
REVOKE UPDATE (warned_at) ON tenant_deletion_marker FROM tayzu_purge_warning;
REVOKE SELECT (tenant_id, purge_after, state, warned_at) ON tenant_deletion_marker FROM tayzu_purge_warning;
REVOKE USAGE ON SCHEMA public FROM tayzu_purge_warning;

ALTER TABLE "tenant_deletion_marker" DROP COLUMN IF EXISTS "warned_at";
