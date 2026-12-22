-- database-admin.sql: the database `tayzu` and its migration role (049 design D11, Q28).
--
-- Who: the server administrator, once per environment, through the operator path, before
-- database-roles.sql and before any workload exists (gate G-DB-CREATEROLE-REHEARSAL).
--
-- How: put the password of the migration role in TAYZU_MIGRATOR_PASSWORD and the
-- administrator's in PGPASSWORD, both in the environment and never in an argument (see
-- docs/release/rehearsal-runbook.md, "The database files"). From the repository root:
--
--   psql -X "host=<server> port=5432 dbname=postgres user=<administrator> sslmode=verify-full sslrootcert=system" -f scripts/rehearsal/database-admin.sql
--
-- What it grants to tayzu_migrator, and nothing else:
--   * CREATEROLE: it creates the runtime roles, so it is the role that administers them.
--   * CREATE on the database: the migrations create schemas.
--   * CREATE on the schema public: they create tables there, which PostgreSQL 15 and later
--     refuse by default.
--   * USAGE on the schema public with the grant option: they pass it on to the runtime roles.
--
-- If it fails after CREATE DATABASE, drop the empty database and run it again.

\set ON_ERROR_STOP on

\if :{?database}
\else
  \set database tayzu
\endif
\if :{?migrator}
\else
  \set migrator tayzu_migrator
\endif

-- A missing or empty password stops here, before any change. The error carries only the name
-- of the variable: PostgreSQL logs a failed statement with its text. \quit would exit with 0.
\set migrator_password ''
\getenv migrator_password TAYZU_MIGRATOR_PASSWORD
SELECT :'migrator_password' = '' AS migrator_password_missing \gset
\if :migrator_password_missing
  DO $$ BEGIN RAISE EXCEPTION 'TAYZU_MIGRATOR_PASSWORD is missing or empty'; END $$;
\endif

CREATE DATABASE :"database";

-- The schema public belongs to a database, so its grants are made in the new one.
\connect :"database"

BEGIN;

CREATE ROLE :"migrator" LOGIN CREATEROLE NOSUPERUSER NOCREATEDB NOREPLICATION NOBYPASSRLS;

GRANT CREATE ON DATABASE :"database" TO :"migrator";
GRANT CREATE ON SCHEMA public TO :"migrator";
GRANT USAGE ON SCHEMA public TO :"migrator" WITH GRANT OPTION;

ALTER ROLE :"migrator" PASSWORD :'migrator_password';

COMMIT;
