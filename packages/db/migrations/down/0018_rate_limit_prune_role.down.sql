-- Down script for 0018_rate_limit_prune_role.sql (046 task 10.2, design
-- D12). Revokes the three grants of the prune role. The role is left in
-- place, the precedent of 0017's down script (048 Q38; 0013's down, by
-- contrast, drops its roles): `tayzu_rate_limit_prune` is cluster-wide, and
-- another database of the same cluster may still have 0018 applied and grant
-- it privileges. It owns no object and, after this script, holds no
-- privilege in this database.
REVOKE DELETE ON auth.rate_limit FROM tayzu_rate_limit_prune;
REVOKE SELECT (id, last_request) ON auth.rate_limit FROM tayzu_rate_limit_prune;
REVOKE USAGE ON SCHEMA auth FROM tayzu_rate_limit_prune;
