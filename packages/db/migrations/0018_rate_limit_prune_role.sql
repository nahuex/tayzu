-- Custom SQL migration file, put your code below! --
-- Hand-written custom SQL (046 design D12, Resolved decision Q31; task 10.2).
-- A role and its grants are not expressible through Drizzle's table
-- definitions, so this migration is hand-written, the pattern of 0013 and
-- 0017. No table, column or index changes: the schema snapshot is 0017's.
--
-- `tayzu_rate_limit_prune` is the daily prune job's role (its own pool and
-- secret). It exists so that the job holds only what its one statement needs,
-- `delete from auth.rate_limit where id in (select id from auth.rate_limit
-- where last_request < now() - interval '7 days' limit 5000)`: `USAGE` on
-- schema `auth`, `SELECT` on the two columns that statement reads, and
-- `DELETE` on `auth.rate_limit`. It never reads a key or a count, never
-- writes a record, and reaches no other table. Running the job as
-- `tayzu_auth`, which already holds `DELETE` (0005), was rejected: the job
-- would then hold every auth table (D12).
--
-- No index on `last_request` (D12): every consume updates that column, and
-- an index on it would make each of those updates non-HOT on the hottest
-- table. The daily prune keeps the table bounded, so a sequential scan per
-- batch is accepted.
--
-- Role creation is guarded exactly as 0013 creates `tayzu_purge` and 0017
-- creates `tayzu_purge_warning`: `CREATE ROLE` is cluster-wide but this
-- migration re-applies once per database in the same cluster. No login
-- secret is set here: the role is provisioned out of band with its own
-- secret. `createrole_self_grant` is cleared for this transaction first, so
-- the creating role (`tayzu_migrator`) gets only the admin-only membership
-- (`set_option` and `inherit_option` false) and can never `SET ROLE` to the
-- new role.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'tayzu_rate_limit_prune') THEN
    PERFORM pg_catalog.set_config('createrole_self_grant', '', true);
    CREATE ROLE tayzu_rate_limit_prune LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END
$$;
--> statement-breakpoint
-- Schema `auth` only. No `USAGE` on `public`.
GRANT USAGE ON SCHEMA auth TO tayzu_rate_limit_prune;
--> statement-breakpoint
-- Column-level SELECT only, nothing at table level: a `DELETE ... WHERE`
-- needs SELECT on the columns it filters, and the job's statement filters on
-- `id` and `last_request`. `key` and `count` stay unreadable.
GRANT SELECT (id, last_request) ON auth.rate_limit TO tayzu_rate_limit_prune;
--> statement-breakpoint
-- No INSERT, no UPDATE, no TRUNCATE.
GRANT DELETE ON auth.rate_limit TO tayzu_rate_limit_prune;
