-- database-admin.sql: the database `tayzu` and its migration role (049 design D11, Q28).
--
-- Who: the server administrator, once per environment, through the operator path, before
-- database-roles.sql and before any workload exists (gate G-DB-CREATEROLE-REHEARSAL).
--
-- How: put the SCRAM-SHA-256 verifier of the migration role's password, which
-- scripts/rehearsal/scram-verifier.mjs computes, in TAYZU_MIGRATOR_VERIFIER, and the
-- administrator's own token in PGPASSWORD, both in the environment and never in an argument.
-- The server never receives the password in clear: it can keep the text of a statement (Q29).
-- See docs/release/rehearsal-runbook.md, "The database files". From the repository root:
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
-- The role comes first, in its own transaction, so nothing exists if the server refuses the
-- verifier. If a later statement fails, drop the empty database and the role, and run it again.

\set ON_ERROR_STOP on

\if :{?database}
\else
  \set database tayzu
\endif
\if :{?migrator}
\else
  \set migrator tayzu_migrator
\endif

-- A value that is missing, empty or not a verifier stops here, before any change: PostgreSQL
-- takes a malformed verifier for a password in clear. The error carries only the name of the
-- variable. \quit would exit with 0.
\set scram '^SCRAM-SHA-256[$][1-9][0-9]{3,6}:[A-Za-z0-9+/]{22}==[$][A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$'

\set migrator_verifier ''
\getenv migrator_verifier TAYZU_MIGRATOR_VERIFIER
SELECT :'migrator_verifier' !~ :'scram' AS migrator_refused \gset
\if :migrator_refused
  DO $$ BEGIN RAISE EXCEPTION 'TAYZU_MIGRATOR_VERIFIER is missing or not a SCRAM-SHA-256 verifier'; END $$;
\endif

BEGIN;
CREATE ROLE :"migrator" LOGIN CREATEROLE NOSUPERUSER NOCREATEDB NOREPLICATION NOBYPASSRLS;
ALTER ROLE :"migrator" PASSWORD :'migrator_verifier';
COMMIT;

CREATE DATABASE :"database";

-- The schema public belongs to a database, so its grants are made in the new one.
\connect :"database"

BEGIN;
GRANT CREATE ON DATABASE :"database" TO :"migrator";
GRANT CREATE ON SCHEMA public TO :"migrator";
GRANT USAGE ON SCHEMA public TO :"migrator" WITH GRANT OPTION;
COMMIT;
