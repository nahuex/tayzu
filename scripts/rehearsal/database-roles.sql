-- database-roles.sql: the eight runtime roles and their password verifiers (049 design D11, Q28).
--
-- Who: tayzu_migrator, once per environment, through the operator path, after
-- database-admin.sql and before any workload exists (gate G-DB-ROLE-PASSWORDS-SET).
--
-- How: put the SCRAM-SHA-256 verifiers of the eight passwords, which
-- scripts/rehearsal/scram-verifier.mjs computes, in TAYZU_APP_VERIFIER, TAYZU_AUTH_VERIFIER,
-- TAYZU_PURGE_VERIFIER, TAYZU_DELETION_ADMIN_VERIFIER, TAYZU_PURGE_WARNING_VERIFIER,
-- TAYZU_RATE_LIMIT_PRUNE_VERIFIER, TAYZU_INTEGRATIONS_VERIFIER and TAYZU_WORKFLOWS_VERIFIER, and
-- the password of tayzu_migrator in PGPASSWORD, all in the environment and never in an argument.
-- The server never receives a password in clear: it can keep the text of a statement (Q29). See
-- docs/release/rehearsal-runbook.md, "The database files". From the repository root:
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

-- A value that is missing, empty or not a verifier stops here, before any change: PostgreSQL
-- takes a malformed verifier for a password in clear. The error carries only the name of the
-- variable. \quit would exit with 0.
\set scram '^SCRAM-SHA-256[$][1-9][0-9]{3,6}:[A-Za-z0-9+/]{22}==[$][A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$'

\set app_verifier ''
\getenv app_verifier TAYZU_APP_VERIFIER
SELECT :'app_verifier' !~ :'scram' AS app_refused \gset
\if :app_refused
  DO $$ BEGIN RAISE EXCEPTION 'TAYZU_APP_VERIFIER is missing or not a SCRAM-SHA-256 verifier'; END $$;
\endif

\set auth_verifier ''
\getenv auth_verifier TAYZU_AUTH_VERIFIER
SELECT :'auth_verifier' !~ :'scram' AS auth_refused \gset
\if :auth_refused
  DO $$ BEGIN RAISE EXCEPTION 'TAYZU_AUTH_VERIFIER is missing or not a SCRAM-SHA-256 verifier'; END $$;
\endif

\set purge_verifier ''
\getenv purge_verifier TAYZU_PURGE_VERIFIER
SELECT :'purge_verifier' !~ :'scram' AS purge_refused \gset
\if :purge_refused
  DO $$ BEGIN RAISE EXCEPTION 'TAYZU_PURGE_VERIFIER is missing or not a SCRAM-SHA-256 verifier'; END $$;
\endif

\set deletion_admin_verifier ''
\getenv deletion_admin_verifier TAYZU_DELETION_ADMIN_VERIFIER
SELECT :'deletion_admin_verifier' !~ :'scram' AS deletion_admin_refused \gset
\if :deletion_admin_refused
  DO $$ BEGIN RAISE EXCEPTION 'TAYZU_DELETION_ADMIN_VERIFIER is missing or not a SCRAM-SHA-256 verifier'; END $$;
\endif

\set purge_warning_verifier ''
\getenv purge_warning_verifier TAYZU_PURGE_WARNING_VERIFIER
SELECT :'purge_warning_verifier' !~ :'scram' AS purge_warning_refused \gset
\if :purge_warning_refused
  DO $$ BEGIN RAISE EXCEPTION 'TAYZU_PURGE_WARNING_VERIFIER is missing or not a SCRAM-SHA-256 verifier'; END $$;
\endif

\set rate_limit_prune_verifier ''
\getenv rate_limit_prune_verifier TAYZU_RATE_LIMIT_PRUNE_VERIFIER
SELECT :'rate_limit_prune_verifier' !~ :'scram' AS rate_limit_prune_refused \gset
\if :rate_limit_prune_refused
  DO $$ BEGIN RAISE EXCEPTION 'TAYZU_RATE_LIMIT_PRUNE_VERIFIER is missing or not a SCRAM-SHA-256 verifier'; END $$;
\endif

\set integrations_verifier ''
\getenv integrations_verifier TAYZU_INTEGRATIONS_VERIFIER
SELECT :'integrations_verifier' !~ :'scram' AS integrations_refused \gset
\if :integrations_refused
  DO $$ BEGIN RAISE EXCEPTION 'TAYZU_INTEGRATIONS_VERIFIER is missing or not a SCRAM-SHA-256 verifier'; END $$;
\endif

\set workflows_verifier ''
\getenv workflows_verifier TAYZU_WORKFLOWS_VERIFIER
SELECT :'workflows_verifier' !~ :'scram' AS workflows_refused \gset
\if :workflows_refused
  DO $$ BEGIN RAISE EXCEPTION 'TAYZU_WORKFLOWS_VERIFIER is missing or not a SCRAM-SHA-256 verifier'; END $$;
\endif

BEGIN;

CREATE ROLE tayzu_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE tayzu_auth LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE tayzu_purge LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE tayzu_deletion_admin LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE tayzu_purge_warning LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE tayzu_rate_limit_prune LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE tayzu_integrations LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE tayzu_workflows LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

-- Every role exists by now, so no statement that holds a verifier fails for a missing role.
ALTER ROLE tayzu_app PASSWORD :'app_verifier';
ALTER ROLE tayzu_auth PASSWORD :'auth_verifier';
ALTER ROLE tayzu_purge PASSWORD :'purge_verifier';
ALTER ROLE tayzu_deletion_admin PASSWORD :'deletion_admin_verifier';
ALTER ROLE tayzu_purge_warning PASSWORD :'purge_warning_verifier';
ALTER ROLE tayzu_rate_limit_prune PASSWORD :'rate_limit_prune_verifier';
ALTER ROLE tayzu_integrations PASSWORD :'integrations_verifier';
ALTER ROLE tayzu_workflows PASSWORD :'workflows_verifier';

COMMIT;
