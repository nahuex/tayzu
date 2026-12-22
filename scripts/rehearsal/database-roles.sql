-- database-roles.sql: the six runtime roles and their passwords (049 design D11, Q28).
--
-- Who: tayzu_migrator, once per environment, through the operator path, after
-- database-admin.sql and before any workload exists (gate G-DB-ROLE-PASSWORDS-SET).
--
-- How: put the six passwords in TAYZU_APP_PASSWORD, TAYZU_AUTH_PASSWORD,
-- TAYZU_PURGE_PASSWORD, TAYZU_DELETION_ADMIN_PASSWORD, TAYZU_PURGE_WARNING_PASSWORD and
-- TAYZU_RATE_LIMIT_PRUNE_PASSWORD, and the one of tayzu_migrator in PGPASSWORD, all in the
-- environment and never in an argument (see docs/release/rehearsal-runbook.md, "The database
-- files"). From the repository root:
--
--   psql -X "host=<server> port=5432 dbname=tayzu user=tayzu_migrator sslmode=verify-full sslrootcert=system" -f scripts/rehearsal/database-roles.sql
--
-- What it grants: LOGIN, and nothing else. The attributes are those of the migrations, which
-- create a role only when it does not exist and then grant it its rights on the tables.
--   * The roles exist before the workloads because the API checks its database roles when it
--     starts.
--   * tayzu_migrator creates them because a CREATEROLE role administers only the roles it
--     created, and it rotates their passwords later.
--
-- It is one transaction: if it fails, nothing changed and it can run again.

\set ON_ERROR_STOP on

-- A missing or empty password stops here, before any change. The error carries only the name
-- of the variable: PostgreSQL logs a failed statement with its text. \quit would exit with 0.
\set app_password ''
\getenv app_password TAYZU_APP_PASSWORD
SELECT :'app_password' = '' AS app_password_missing \gset
\if :app_password_missing
  DO $$ BEGIN RAISE EXCEPTION 'TAYZU_APP_PASSWORD is missing or empty'; END $$;
\endif

\set auth_password ''
\getenv auth_password TAYZU_AUTH_PASSWORD
SELECT :'auth_password' = '' AS auth_password_missing \gset
\if :auth_password_missing
  DO $$ BEGIN RAISE EXCEPTION 'TAYZU_AUTH_PASSWORD is missing or empty'; END $$;
\endif

\set purge_password ''
\getenv purge_password TAYZU_PURGE_PASSWORD
SELECT :'purge_password' = '' AS purge_password_missing \gset
\if :purge_password_missing
  DO $$ BEGIN RAISE EXCEPTION 'TAYZU_PURGE_PASSWORD is missing or empty'; END $$;
\endif

\set deletion_admin_password ''
\getenv deletion_admin_password TAYZU_DELETION_ADMIN_PASSWORD
SELECT :'deletion_admin_password' = '' AS deletion_admin_password_missing \gset
\if :deletion_admin_password_missing
  DO $$ BEGIN RAISE EXCEPTION 'TAYZU_DELETION_ADMIN_PASSWORD is missing or empty'; END $$;
\endif

\set purge_warning_password ''
\getenv purge_warning_password TAYZU_PURGE_WARNING_PASSWORD
SELECT :'purge_warning_password' = '' AS purge_warning_password_missing \gset
\if :purge_warning_password_missing
  DO $$ BEGIN RAISE EXCEPTION 'TAYZU_PURGE_WARNING_PASSWORD is missing or empty'; END $$;
\endif

\set rate_limit_prune_password ''
\getenv rate_limit_prune_password TAYZU_RATE_LIMIT_PRUNE_PASSWORD
SELECT :'rate_limit_prune_password' = '' AS rate_limit_prune_password_missing \gset
\if :rate_limit_prune_password_missing
  DO $$ BEGIN RAISE EXCEPTION 'TAYZU_RATE_LIMIT_PRUNE_PASSWORD is missing or empty'; END $$;
\endif

BEGIN;

CREATE ROLE tayzu_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE tayzu_auth LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE tayzu_purge LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE tayzu_deletion_admin LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE tayzu_purge_warning LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE tayzu_rate_limit_prune LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

-- Every role exists by now, so no statement that holds a password fails for a missing role.
ALTER ROLE tayzu_app PASSWORD :'app_password';
ALTER ROLE tayzu_auth PASSWORD :'auth_password';
ALTER ROLE tayzu_purge PASSWORD :'purge_password';
ALTER ROLE tayzu_deletion_admin PASSWORD :'deletion_admin_password';
ALTER ROLE tayzu_purge_warning PASSWORD :'purge_warning_password';
ALTER ROLE tayzu_rate_limit_prune PASSWORD :'rate_limit_prune_password';

COMMIT;
