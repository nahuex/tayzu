/**
 * Integration test for task 10.2 of 046-azure-deployment-and-first-release
 * (migration `0018_rate_limit_prune_role`, Checkpoint 3; design D12,
 * Resolved decision Q31).
 *
 * Spec scenario "The prune role can do nothing else"
 * (`specs/auth-and-rbac/spec.md`):
 *
 * - WHEN the prune role reads a key or a count, writes a record, or touches
 *   any other table
 * - THEN the database refuses it, and no other role can assume the prune role
 *
 * D12: migration `0018_rate_limit_prune_role` creates `tayzu_rate_limit_prune`
 * guarded with `createrole_self_grant` cleared,
 * `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`, no
 * password; `GRANT USAGE ON SCHEMA auth`; `GRANT SELECT (id, last_request) ON
 * auth.rate_limit`; `GRANT DELETE ON auth.rate_limit`; nothing else. No table,
 * column or index changes. The down script revokes the grants and leaves the
 * role, which is cluster-wide (the `0017` precedent).
 *
 * The job's statement (D12) is
 * `delete from auth.rate_limit where id in (select id from auth.rate_limit
 * where last_request < now() - interval '7 days' limit 5000)`. On the shared
 * database it is scoped to this test's own random ids (`and id = any($1)`), so
 * that it never deletes a record another test seeded; it runs verbatim only on
 * the private scratch database of the down-script block.
 *
 * Acting as the role: the harness pool for `tayzu_rate_limit_prune` arrives
 * with task 10.4, after this migration. Until then this file acts as the role
 * through the owner pool with `SET LOCAL ROLE tayzu_rate_limit_prune` (a fixed
 * literal) in each transaction, after the same guarded, test-only membership
 * grant the harness gives the `DATABASE_URL` role for every other runtime role
 * (`grantDeletionRoleMemberships`). Once the harness grants it, the guard here
 * is a no-op. The `SET ROLE` itself never counts as a refusal: if it fails,
 * the test errors, so a refusal is never satisfied by the test simply not
 * being the role. Each refusal case also asserts an allowed statement first.
 *
 * `SET ROLE` is checked against the session user, so an attempt "by" another
 * role is asserted through `pg_has_role(<role>, 'tayzu_rate_limit_prune',
 * 'SET')` and the `pg_auth_members` rows, as `purge-warning-grants.int.test.ts`
 * does. The `DATABASE_URL` role itself is the test harness's bootstrap role
 * and is excluded from those assertions.
 *
 * Every id and key is random per run and nothing is truncated. The down
 * script runs only on a private scratch database migrated in full.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { escapeIdentifier, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getOwnerPool } from './harness.js';
import { runMigrations } from './index.js';

const PRUNE_ROLE = 'tayzu_rate_limit_prune';
const RATE_LIMIT = 'auth.rate_limit';

/** Every other role of the platform: none may reach `tayzu_rate_limit_prune` (D12). */
const OTHER_PLATFORM_ROLES = [
  'tayzu_app',
  'tayzu_auth',
  'tayzu_migrator',
  'tayzu_purge',
  'tayzu_deletion_admin',
  'tayzu_purge_warning',
  'tayzu_integrations',
  'tayzu_workflows',
] as const;

/** The columns of `auth.rate_limit` (0004), unchanged by 0018. */
const RATE_LIMIT_COLUMNS = ['count', 'id', 'key', 'last_request'];

/** D12: the only columns the prune role may read. */
const READABLE_COLUMNS = ['id', 'last_request'];

const ALL_TABLE_PRIVILEGES = [
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'TRUNCATE',
  'REFERENCES',
  'TRIGGER',
] as const;

/** SQLSTATE of a privilege refusal. */
const INSUFFICIENT_PRIVILEGE = '42501';

const MIGRATION_TAG = '0018_rate_limit_prune_role';
const PREVIOUS_MIGRATION_TAG = '0017_tenant_deletion_warning';
const PREVIOUS_MIGRATION_IDX = 17;
const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));
const MIGRATION_PATH = join(MIGRATIONS_DIR, `${MIGRATION_TAG}.sql`);
const DOWN_SCRIPT_PATH = join(MIGRATIONS_DIR, 'down', `${MIGRATION_TAG}.down.sql`);
const JOURNAL_PATH = join(MIGRATIONS_DIR, 'meta', '_journal.json');
const SNAPSHOT_PATH = join(MIGRATIONS_DIR, 'meta', '0018_snapshot.json');
const PREVIOUS_SNAPSHOT_PATH = join(MIGRATIONS_DIR, 'meta', '0017_snapshot.json');

/** D12's job statement, verbatim. */
const JOB_DELETE = `delete from auth.rate_limit where id in (select id from auth.rate_limit where last_request < now() - interval '7 days' limit 5000)`;

/** D12's job statement, scoped to this test's own ids on the shared database. */
const SCOPED_JOB_DELETE = `delete from auth.rate_limit where id in (select id from auth.rate_limit where last_request < now() - interval '7 days' and id = any($1::text[]) limit 5000)`;

/** A fixed literal: `SET ROLE` takes no bind parameter. */
const SET_PRUNE_ROLE = 'set local role tayzu_rate_limit_prune';

/**
 * Test-only, fixed literals: the same guarded membership grant the harness
 * gives the `DATABASE_URL` role for every runtime role, so that this file can
 * `SET ROLE` to the prune role before task 10.4 adds its harness pool.
 */
const GRANT_HARNESS_MEMBERSHIP = `
  DO $$
  BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'tayzu_rate_limit_prune')
       AND NOT pg_catalog.pg_has_role(current_user, 'tayzu_rate_limit_prune', 'SET') THEN
      EXECUTE format('GRANT tayzu_rate_limit_prune TO %I', current_user);
    END IF;
  END
  $$;
`;

function newId(): string {
  return `rl-${randomUUID()}`;
}

function newKey(): string {
  return `prune-test:${randomUUID()}`;
}

function sqlState(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

interface Outcome {
  /** SQLSTATE of the refusal, or `undefined` when the statement ran. */
  readonly code: string | undefined;
  readonly rowCount: number;
  readonly rows: Record<string, unknown>[];
}

/**
 * Runs one statement as `tayzu_rate_limit_prune` in its own transaction on
 * `pool` (an owner pool) and reports its outcome; commits on success. The
 * `SET ROLE` runs outside the captured part: if it fails, this throws, so a
 * failure to become the role never reads as a refusal. A database error of
 * the statement becomes `code`; any other error is rethrown.
 */
async function attemptAsPrune(
  pool: Pool,
  statement: string,
  params: unknown[] = [],
): Promise<Outcome> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    try {
      await client.query(SET_PRUNE_ROLE);
      const who = await client.query<{ role: string }>('select current_user::text as role');
      if (who.rows[0]?.role !== PRUNE_ROLE) {
        throw new Error(`the transaction does not run as ${PRUNE_ROLE}`);
      }
    } catch (error) {
      await client.query('rollback');
      throw new Error(`could not act as ${PRUNE_ROLE}`, { cause: error });
    }
    try {
      const result = await client.query<Record<string, unknown>>(statement, params);
      await client.query('commit');
      return { code: undefined, rowCount: result.rowCount ?? 0, rows: result.rows };
    } catch (error) {
      await client.query('rollback');
      const code = sqlState(error);
      if (code === undefined) {
        throw error;
      }
      return { code, rowCount: 0, rows: [] };
    }
  } finally {
    client.release();
  }
}

async function grantHarnessMembership(pool: Pool): Promise<void> {
  await pool.query(GRANT_HARNESS_MEMBERSHIP);
}

async function expectRoleExists(pool: Pool): Promise<void> {
  const { rows } = await pool.query<{ rolname: string }>(
    'select rolname::text as rolname from pg_roles where rolname = $1',
    [PRUNE_ROLE],
  );
  expect(rows, `role "${PRUNE_ROLE}" is created by migration ${MIGRATION_TAG}`).toEqual([
    { rolname: PRUNE_ROLE },
  ]);
}

interface SeedRow {
  readonly id: string;
  readonly key: string;
}

/** Writes one `auth.rate_limit` record through `pool`, `ageDays` days old. */
async function seedRecord(pool: Pool, ageDays: number): Promise<SeedRow> {
  const row = { id: newId(), key: newKey() };
  await pool.query(
    `insert into auth.rate_limit (id, key, count, last_request)
     values ($1, $2, 3, now() - make_interval(days => $3::int))`,
    [row.id, row.key, ageDays],
  );
  return row;
}

/** The full record as JSON, read through `pool` (an owner pool). */
async function ownerRecord(pool: Pool, id: string): Promise<Record<string, unknown> | undefined> {
  const { rows } = await pool.query<{ row: Record<string, unknown> }>(
    'select to_jsonb(r) as row from auth.rate_limit r where id = $1',
    [id],
  );
  return rows[0]?.row;
}

async function ownerIds(pool: Pool, ids: readonly string[]): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    'select id from auth.rate_limit where id = any($1::text[]) order by id',
    [[...ids]],
  );
  return rows.map((row) => row.id);
}

async function tablePrivileges(pool: Pool, role: string, table: string): Promise<string[]> {
  const granted: string[] = [];
  for (const privilege of ALL_TABLE_PRIVILEGES) {
    const { rows } = await pool.query<{ granted: boolean }>(
      'select has_table_privilege($1, $2, $3) as granted',
      [role, table, privilege],
    );
    if (rows[0]?.granted === true) {
      granted.push(privilege);
    }
  }
  return granted.sort();
}

type ColumnPrivilege = 'SELECT' | 'INSERT' | 'UPDATE' | 'REFERENCES';

/** The `auth.rate_limit` columns on which `role` holds `privilege` (column- or table-level). */
async function rateLimitColumnsWith(
  pool: Pool,
  role: string,
  privilege: ColumnPrivilege,
): Promise<string[]> {
  const { rows } = await pool.query<{ column: string }>(
    `select a.attname::text as column
       from pg_attribute a
      where a.attrelid = 'auth.rate_limit'::regclass
        and a.attnum > 0 and not a.attisdropped
        and has_column_privilege($1, a.attrelid, a.attnum, $2)
      order by a.attname`,
    [role, privilege],
  );
  return rows.map((row) => row.column);
}

interface AclEntry {
  readonly object: string;
  readonly privilege: string;
}

/**
 * Every ACL entry naming the role itself (not `PUBLIC`) in this database and
 * in the cluster's shared catalogs: relations, columns, schemas, functions,
 * types, languages, default privileges, databases, tablespaces and
 * parameters.
 */
async function explicitAcl(pool: Pool): Promise<AclEntry[]> {
  const { rows } = await pool.query<AclEntry>(
    `with grantee as (select oid from pg_roles where rolname = $1)
     select object, privilege from (
       select 'relation ' || c.oid::regclass::text as object, a.privilege_type::text as privilege
         from pg_class c, aclexplode(c.relacl) a
        where a.grantee = (select oid from grantee)
       union all
       select 'column ' || att.attrelid::regclass::text || '.' || att.attname,
              a.privilege_type::text
         from pg_attribute att, aclexplode(att.attacl) a
        where a.grantee = (select oid from grantee)
       union all
       select 'schema ' || n.nspname, a.privilege_type::text
         from pg_namespace n, aclexplode(n.nspacl) a
        where a.grantee = (select oid from grantee)
       union all
       select 'function ' || p.oid::regprocedure::text, a.privilege_type::text
         from pg_proc p, aclexplode(p.proacl) a
        where a.grantee = (select oid from grantee)
       union all
       select 'type ' || t.oid::regtype::text, a.privilege_type::text
         from pg_type t, aclexplode(t.typacl) a
        where a.grantee = (select oid from grantee)
       union all
       select 'language ' || l.lanname, a.privilege_type::text
         from pg_language l, aclexplode(l.lanacl) a
        where a.grantee = (select oid from grantee)
       union all
       select 'default acl ' || d.defaclobjtype::text, a.privilege_type::text
         from pg_default_acl d, aclexplode(d.defaclacl) a
        where a.grantee = (select oid from grantee) or d.defaclrole = (select oid from grantee)
       union all
       select 'database ' || db.datname, a.privilege_type::text
         from pg_database db, aclexplode(db.datacl) a
        where a.grantee = (select oid from grantee)
       union all
       select 'tablespace ' || ts.spcname, a.privilege_type::text
         from pg_tablespace ts, aclexplode(ts.spcacl) a
        where a.grantee = (select oid from grantee)
       union all
       select 'parameter ' || pa.parname, a.privilege_type::text
         from pg_parameter_acl pa, aclexplode(pa.paracl) a
        where a.grantee = (select oid from grantee)
     ) entries
     order by object, privilege`,
    [PRUNE_ROLE],
  );
  return rows;
}

/** D12's grants, and nothing else, as `explicitAcl` lists them. */
const EXPECTED_ACL: AclEntry[] = [
  { object: 'column auth.rate_limit.id', privilege: 'SELECT' },
  { object: 'column auth.rate_limit.last_request', privilege: 'SELECT' },
  { object: 'relation auth.rate_limit', privilege: 'DELETE' },
  { object: 'schema auth', privilege: 'USAGE' },
];

/** Strips `--` line comments; the migrations hold no string with `--` in it. */
function withoutComments(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n');
}

/** The statements of a drizzle migration file, split as drizzle's migrator splits them. */
function migrationStatements(text: string): string[] {
  return text
    .split('--> statement-breakpoint')
    .map((statement) => withoutComments(statement).trim())
    .filter((statement) => statement !== '');
}

interface JournalEntry {
  readonly idx: number;
  readonly version: string;
  readonly when: number;
  readonly tag: string;
  readonly breakpoints: boolean;
}

async function readJournalEntries(): Promise<JournalEntry[]> {
  const journal = JSON.parse(await readFile(JOURNAL_PATH, 'utf8')) as {
    entries: JournalEntry[];
  };
  return journal.entries;
}

async function readJson(path: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
}

describe(`the migration file ${MIGRATION_TAG} (task 10.2, design D12)`, () => {
  it('is the journal entry right after 0017_tenant_deletion_warning, and 0019 (047) follows it', async () => {
    const entries = await readJournalEntries();
    const previous = entries.find((entry) => entry.idx === PREVIOUS_MIGRATION_IDX);
    const entry = entries.find((candidate) => candidate.tag === MIGRATION_TAG);
    expect(previous?.tag).toBe(PREVIOUS_MIGRATION_TAG);
    expect(entry, `${MIGRATION_TAG} is in meta/_journal.json`).toBeDefined();
    expect(entry).toMatchObject({
      idx: PREVIOUS_MIGRATION_IDX + 1,
      version: '7',
      breakpoints: true,
    });
    expect((entry?.when ?? 0) > (previous?.when ?? Number.MAX_SAFE_INTEGER)).toBe(true);
    expect(entries.map((candidate) => candidate.tag).slice(PREVIOUS_MIGRATION_IDX, 20)).toEqual([
      PREVIOUS_MIGRATION_TAG,
      MIGRATION_TAG,
      '0019_blueprint_display_order',
    ]);
  });

  it('meta/0018_snapshot.json follows 0017 and changes no table, column or index', async () => {
    const previous = await readJson(PREVIOUS_SNAPSHOT_PATH);
    const snapshot = await readJson(SNAPSHOT_PATH);
    expect(snapshot.prevId, 'prevId is the id of 0017').toBe(previous.id);
    expect(typeof snapshot.id).toBe('string');
    expect(snapshot.id).not.toBe(previous.id);
    expect(
      { ...snapshot, id: undefined, prevId: undefined },
      'the schema snapshot is the one of 0017',
    ).toEqual({ ...previous, id: undefined, prevId: undefined });
  });

  it('creates the role guarded, with createrole_self_grant cleared and no password', async () => {
    const migration = await readFile(MIGRATION_PATH, 'utf8');
    const create = /CREATE ROLE tayzu_rate_limit_prune\b[^;]*;/.exec(migration);
    expect(create, 'a CREATE ROLE tayzu_rate_limit_prune statement').not.toBeNull();
    expect(create?.[0]).toMatch(
      /\bLOGIN\b.*\bNOSUPERUSER\b.*\bNOCREATEDB\b.*\bNOCREATEROLE\b.*\bNOREPLICATION\b.*\bNOBYPASSRLS\b/s,
    );
    expect(migration, 'no password in migration SQL').not.toMatch(/PASSWORD/i);
    expect(migration).toMatch(
      /IF NOT EXISTS\s*\(\s*SELECT 1 FROM pg_catalog\.pg_roles WHERE rolname = 'tayzu_rate_limit_prune'\s*\)/i,
    );
    expect(migration).toMatch(/set_config\('createrole_self_grant', '', true\)/);
  });

  it('holds only the guarded role creation and grants: no table, column, index or row change', async () => {
    const statements = migrationStatements(await readFile(MIGRATION_PATH, 'utf8'));
    expect(statements.length, 'the migration has statements').toBeGreaterThan(0);
    for (const statement of statements) {
      expect(statement, 'each statement is the guarded DO block or a GRANT').toMatch(
        /^(DO\s+\$\$|GRANT\s)/i,
      );
      expect(statement, 'no table, index, policy or trigger DDL').not.toMatch(
        /\b(ALTER|CREATE|DROP)\s+(TABLE|INDEX|UNIQUE|POLICY|TRIGGER|SEQUENCE|VIEW|FUNCTION)\b/i,
      );
      expect(statement, 'no row is written').not.toMatch(
        /^\s*(delete|update|truncate|insert|merge)\b/im,
      );
      expect(statement, 'nothing is granted to another role').not.toMatch(
        /\bTO\s+(?!tayzu_rate_limit_prune\b)\w+/i,
      );
    }
  });
});

describe('The prune role can do nothing else: the role itself (migration 0018, task 10.2)', () => {
  let owner: Pool;

  beforeAll(async () => {
    owner = await getOwnerPool();
    await grantHarnessMembership(owner);
  });

  it('tayzu_rate_limit_prune exists, can log in, and has no superuser, BYPASSRLS, CREATEROLE, CREATEDB or REPLICATION attribute', async () => {
    await expectRoleExists(owner);
    const { rows } = await owner.query(
      `select rolcanlogin, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication
         from pg_roles where rolname = $1`,
      [PRUNE_ROLE],
    );
    expect(rows).toEqual([
      {
        rolcanlogin: true,
        rolsuper: false,
        rolbypassrls: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolreplication: false,
      },
    ]);
  });

  it('tayzu_rate_limit_prune has no password where the catalog is readable', async () => {
    await expectRoleExists(owner);
    const readable = await owner.query<{ readable: boolean }>(
      "select has_table_privilege('pg_catalog.pg_authid', 'SELECT') as readable",
    );
    // `pg_roles.rolpassword` always reads `********`; only `pg_authid` tells,
    // and only a superuser can read it. The migration text check above holds
    // the same rule on every cluster.
    if (readable.rows[0]?.readable === true) {
      const { rows } = await owner.query<{ has_password: boolean }>(
        'select rolpassword is not null as has_password from pg_authid where rolname = $1',
        [PRUNE_ROLE],
      );
      expect(rows).toEqual([{ has_password: false }]);
    }
  });

  it('tayzu_rate_limit_prune has USAGE on schema auth, no CREATE on it, and no privilege on any other schema', async () => {
    await expectRoleExists(owner);
    const { rows } = await owner.query(
      `select has_schema_privilege($1, 'auth', 'USAGE') as auth_usage,
              has_schema_privilege($1, 'auth', 'CREATE') as auth_create,
              has_schema_privilege($1, 'public', 'CREATE') as public_create,
              coalesce((select has_schema_privilege($1, n.oid, 'USAGE')
                          from pg_namespace n where n.nspname = 'drizzle'), false) as drizzle_usage`,
      [PRUNE_ROLE],
    );
    expect(rows).toEqual([
      { auth_usage: true, auth_create: false, public_create: false, drizzle_usage: false },
    ]);
    // `PUBLIC` already has USAGE on schema public, so `has_schema_privilege`
    // cannot tell; the explicit ACL inventory below shows the role holds no
    // grant of its own there.
    const others = await owner.query<{ schema: string }>(
      `select n.nspname::text as schema
         from pg_namespace n
        where n.nspname not in ('auth', 'public', 'pg_catalog', 'information_schema')
          and n.nspname not like 'pg\\_%'
          and (has_schema_privilege($1, n.oid, 'USAGE') or has_schema_privilege($1, n.oid, 'CREATE'))
        order by 1`,
      [PRUNE_ROLE],
    );
    expect(others.rows, 'no other schema is reachable').toEqual([]);
  });

  it('tayzu_rate_limit_prune holds SELECT on id and last_request and DELETE on auth.rate_limit, and nothing else on it', async () => {
    await expectRoleExists(owner);
    expect(await tablePrivileges(owner, PRUNE_ROLE, RATE_LIMIT), 'table-level privileges').toEqual([
      'DELETE',
    ]);
    expect(await rateLimitColumnsWith(owner, PRUNE_ROLE, 'SELECT'), 'readable columns').toEqual(
      READABLE_COLUMNS,
    );
    for (const privilege of ['INSERT', 'UPDATE', 'REFERENCES'] as const) {
      expect(await rateLimitColumnsWith(owner, PRUNE_ROLE, privilege), privilege).toEqual([]);
    }
  });

  it('every ACL entry naming tayzu_rate_limit_prune is one of the D12 grants', async () => {
    await expectRoleExists(owner);
    expect(await explicitAcl(owner)).toEqual(EXPECTED_ACL);
  });

  it('tayzu_rate_limit_prune holds no privilege on any other table, view or sequence', async () => {
    await expectRoleExists(owner);
    const { rows } = await owner.query<{ relation: string }>(
      `select n.nspname || '.' || c.relname as relation
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname not in ('pg_catalog', 'information_schema')
          and n.nspname not like 'pg\\_%'
          and c.oid <> 'auth.rate_limit'::regclass
          and (
            (c.relkind in ('r', 'p', 'v', 'm', 'f')
              and (has_table_privilege($1, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                   or has_any_column_privilege($1, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')))
            or (c.relkind = 'S' and has_sequence_privilege($1, c.oid, 'USAGE, SELECT, UPDATE'))
          )
        order by 1`,
      [PRUNE_ROLE],
    );
    expect(rows).toEqual([]);
  });

  it('tayzu_rate_limit_prune owns no object', async () => {
    await expectRoleExists(owner);
    const { rows } = await owner.query<{ owned: number }>(
      `select (select count(*) from pg_shdepend
                where refclassid = 'pg_authid'::regclass
                  and refobjid = $1::regrole and deptype = 'o')::int
            + (select count(*) from pg_class where relowner = $1::regrole)::int
            + (select count(*) from pg_proc where proowner = $1::regrole)::int
            + (select count(*) from pg_namespace where nspowner = $1::regrole)::int
            + (select count(*) from pg_type where typowner = $1::regrole)::int as owned`,
      [PRUNE_ROLE],
    );
    expect(rows).toEqual([{ owned: 0 }]);
  });

  it('auth.rate_limit keeps its columns, indexes and row-level security setting (no table change)', async () => {
    const columns = await owner.query<{ column: string; type: string; nullable: boolean }>(
      `select a.attname::text as column, format_type(a.atttypid, a.atttypmod) as type,
              not a.attnotnull as nullable
         from pg_attribute a
        where a.attrelid = 'auth.rate_limit'::regclass and a.attnum > 0 and not a.attisdropped
        order by a.attname`,
    );
    expect(columns.rows).toEqual([
      { column: 'count', type: 'integer', nullable: false },
      { column: 'id', type: 'text', nullable: false },
      { column: 'key', type: 'text', nullable: false },
      { column: 'last_request', type: 'timestamp with time zone', nullable: false },
    ]);
    expect(columns.rows.map((row) => row.column)).toEqual(RATE_LIMIT_COLUMNS);
    const indexes = await owner.query<{ name: string }>(
      `select c.relname::text as name
         from pg_index i join pg_class c on c.oid = i.indexrelid
        where i.indrelid = 'auth.rate_limit'::regclass
        order by 1`,
    );
    expect(indexes.rows).toEqual([{ name: 'rate_limit_key_uq' }, { name: 'rate_limit_pkey' }]);
    const rls = await owner.query<{ rls: boolean }>(
      "select relrowsecurity as rls from pg_class where oid = 'auth.rate_limit'::regclass",
    );
    expect(rls.rows).toEqual([{ rls: false }]);
  });
});

describe('The prune role can do nothing else: what it may do (migration 0018, task 10.2)', () => {
  let owner: Pool;

  beforeAll(async () => {
    owner = await getOwnerPool();
    await grantHarnessMembership(owner);
  });

  it("the job's delete removes the records older than seven days and keeps the others", async () => {
    await expectRoleExists(owner);
    const old = await seedRecord(owner, 8);
    const fresh = await seedRecord(owner, 6);

    const outcome = await attemptAsPrune(owner, SCOPED_JOB_DELETE, [[old.id, fresh.id]]);
    expect(outcome).toMatchObject({ code: undefined, rowCount: 1 });

    expect(await ownerIds(owner, [old.id, fresh.id])).toEqual([fresh.id]);
  });

  it('reading id and last_request is allowed', async () => {
    await expectRoleExists(owner);
    const record = await seedRecord(owner, 1);

    const outcome = await attemptAsPrune(
      owner,
      'select id, last_request from auth.rate_limit where id = $1',
      [record.id],
    );
    expect(outcome.code).toBeUndefined();
    expect(outcome.rows.map((row) => row.id)).toEqual([record.id]);
    expect(outcome.rows[0]?.last_request).toBeInstanceOf(Date);
  });
});

describe('The prune role can do nothing else: what it is refused (migration 0018, task 10.2)', () => {
  let owner: Pool;

  beforeAll(async () => {
    owner = await getOwnerPool();
    await grantHarnessMembership(owner);
  });

  /** Precondition: the role really reads `id` here, so a refusal is not a missing grant. */
  async function expectReadsId(id: string): Promise<void> {
    const allowed = await attemptAsPrune(owner, 'select id from auth.rate_limit where id = $1', [
      id,
    ]);
    expect(allowed, 'the role reads id').toMatchObject({ code: undefined, rowCount: 1 });
  }

  it.each([
    { label: 'select key', statement: 'select "key" from auth.rate_limit where id = $1' },
    { label: 'select count', statement: 'select "count" from auth.rate_limit where id = $1' },
    { label: 'select *', statement: 'select * from auth.rate_limit where id = $1' },
    {
      label: 'a filter on key',
      statement: 'select id from auth.rate_limit where id = $1 and "key" is not null',
    },
    {
      label: 'a filter on count',
      statement: 'select id from auth.rate_limit where id = $1 and "count" > 0',
    },
    {
      label: 'a delete filtered on key',
      statement: 'delete from auth.rate_limit where id = $1 and "key" is not null',
    },
    {
      label: 'a delete returning key',
      statement: 'delete from auth.rate_limit where id = $1 returning "key"',
    },
    {
      label: 'a delete returning count',
      statement: 'delete from auth.rate_limit where id = $1 returning "count"',
    },
    {
      label: 'a delete returning *',
      statement: 'delete from auth.rate_limit where id = $1 returning *',
    },
  ])('reading a key or a count is refused: $label', async ({ statement }) => {
    await expectRoleExists(owner);
    const record = await seedRecord(owner, 30);
    const before = await ownerRecord(owner, record.id);
    await expectReadsId(record.id);

    // `statement` is one of the fixed literals above.
    const outcome = await attemptAsPrune(owner, statement, [record.id]);
    expect(outcome.code).toBe(INSUFFICIENT_PRIVILEGE);
    expect(outcome.rows).toEqual([]);
    expect(await ownerRecord(owner, record.id), 'the record is intact').toEqual(before);
  });

  it('writing a record is refused: insert', async () => {
    await expectRoleExists(owner);
    const anchor = await seedRecord(owner, 1);
    await expectReadsId(anchor.id);
    const id = newId();

    const outcome = await attemptAsPrune(
      owner,
      'insert into auth.rate_limit (id, key, count, last_request) values ($1, $2, 1, now())',
      [id, newKey()],
    );
    expect(outcome.code).toBe(INSUFFICIENT_PRIVILEGE);
    expect(await ownerIds(owner, [id])).toEqual([]);
  });

  it.each([
    { column: 'last_request', value: 'now()' },
    { column: 'count', value: '0' },
    { column: 'key', value: "'other'" },
    { column: 'id', value: "id || '-moved'" },
  ])('writing a record is refused: update $column', async ({ column, value }) => {
    await expectRoleExists(owner);
    const record = await seedRecord(owner, 30);
    const before = await ownerRecord(owner, record.id);
    await expectReadsId(record.id);

    // `column` and `value` are fixed literals of the table above.
    const outcome = await attemptAsPrune(
      owner,
      `update auth.rate_limit set "${column}" = ${value} where id = $1`,
      [record.id],
    );
    expect(outcome.code).toBe(INSUFFICIENT_PRIVILEGE);
    expect(await ownerRecord(owner, record.id), 'the record is intact').toEqual(before);
  });

  it('truncating auth.rate_limit is refused', async () => {
    await expectRoleExists(owner);
    const record = await seedRecord(owner, 30);
    await expectReadsId(record.id);

    const outcome = await attemptAsPrune(owner, 'truncate auth.rate_limit');
    expect(outcome.code).toBe(INSUFFICIENT_PRIVILEGE);
    expect(await ownerIds(owner, [record.id])).toEqual([record.id]);
  });

  it.each([
    { label: 'auth.user', statement: 'select id from auth."user" limit 1' },
    { label: 'auth.session', statement: 'select id from auth.session limit 1' },
    { label: 'auth.verification', statement: 'select id from auth.verification limit 1' },
    { label: 'auth.jwks', statement: 'select id from auth.jwks limit 1' },
    {
      label: 'a delete on auth.session',
      statement: "delete from auth.session where id = 'no-such-session'",
    },
    {
      label: 'a delete on auth.verification',
      statement: "delete from auth.verification where id = 'no-such-verification'",
    },
    {
      label: 'public.tenant_deletion_marker',
      statement: 'select tenant_id from public.tenant_deletion_marker limit 1',
    },
    { label: 'public.catalog_entity', statement: 'select 1 from public.catalog_entity limit 1' },
    {
      label: 'drizzle.__drizzle_migrations',
      statement: 'select 1 from drizzle.__drizzle_migrations limit 1',
    },
    { label: 'a new table in auth', statement: 'create table auth.prune_probe (id text)' },
    { label: 'a new table in public', statement: 'create table public.prune_probe (id text)' },
  ])('touching any other table is refused: $label', async ({ statement }) => {
    await expectRoleExists(owner);
    const anchor = await seedRecord(owner, 1);
    await expectReadsId(anchor.id);

    // `statement` is one of the fixed literals above.
    const outcome = await attemptAsPrune(owner, statement);
    expect(outcome.code).toBe(INSUFFICIENT_PRIVILEGE);
    expect(outcome.rows).toEqual([]);
  });

  it('every other table in schema auth is refused, through the catalog', async () => {
    await expectRoleExists(owner);
    const { rows } = await owner.query<{ table: string }>(
      `select c.relname::text as table from pg_class c
        where c.relnamespace = 'auth'::regnamespace and c.relkind in ('r', 'p')
          and c.relname <> 'rate_limit'
        order by 1`,
    );
    expect(
      rows.map((row) => row.table),
      'the other auth tables include user, session and jwks',
    ).toEqual(expect.arrayContaining(['jwks', 'session', 'user']));
    for (const { table } of rows) {
      expect(
        await tablePrivileges(owner, PRUNE_ROLE, `auth."${table}"`),
        `privileges on auth.${table}`,
      ).toEqual([]);
    }
  });
});

describe('The prune role can do nothing else: no other role can assume it (migration 0018, task 10.2)', () => {
  let owner: Pool;

  beforeAll(async () => {
    owner = await getOwnerPool();
  });

  it('tayzu_app, tayzu_auth, tayzu_migrator, tayzu_purge, tayzu_deletion_admin, tayzu_purge_warning, tayzu_integrations and tayzu_workflows hold neither SET nor INHERIT on it', async () => {
    await expectRoleExists(owner);
    for (const role of OTHER_PLATFORM_ROLES) {
      const { rows } = await owner.query<{ can_set: boolean; can_inherit: boolean }>(
        `select pg_has_role($1, $2, 'SET') as can_set, pg_has_role($1, $2, 'USAGE') as can_inherit`,
        [role, PRUNE_ROLE],
      );
      expect(rows, `${role} cannot SET ROLE ${PRUNE_ROLE}`).toEqual([
        { can_set: false, can_inherit: false },
      ]);
    }
  });

  it('no role of the cluster but superusers and the harness role can SET ROLE tayzu_rate_limit_prune', async () => {
    await expectRoleExists(owner);
    const { rows } = await owner.query<{ role: string }>(
      `select r.rolname::text as role
         from pg_roles r
        where r.rolname <> $1
          and r.rolname <> current_user
          and not r.rolsuper
          and (pg_has_role(r.oid, $1::regrole, 'SET') or pg_has_role(r.oid, $1::regrole, 'USAGE'))
        order by 1`,
      [PRUNE_ROLE],
    );
    expect(rows).toEqual([]);
  });

  it('every pg_auth_members row granting tayzu_rate_limit_prune, but the harness role, has set_option and inherit_option false (the creator holds an admin-only membership)', async () => {
    await expectRoleExists(owner);
    const { rows } = await owner.query<{
      member: string;
      set_option: boolean;
      inherit_option: boolean;
    }>(
      `select m.rolname::text as member, am.set_option, am.inherit_option
         from pg_auth_members am
         join pg_roles r on r.oid = am.roleid
         join pg_roles m on m.oid = am.member
        where r.rolname = $1 and m.rolname <> current_user
        order by m.rolname`,
      [PRUNE_ROLE],
    );
    for (const row of rows) {
      expect(row, `membership of ${row.member}`).toEqual({
        member: row.member,
        set_option: false,
        inherit_option: false,
      });
    }
  });

  it('tayzu_rate_limit_prune is a member of no role, so it reaches no other platform role either', async () => {
    await expectRoleExists(owner);
    const { rows } = await owner.query<{ granted: string }>(
      `select r.rolname::text as granted
         from pg_auth_members am
         join pg_roles r on r.oid = am.roleid
        where am.member = $1::regrole`,
      [PRUNE_ROLE],
    );
    expect(rows).toEqual([]);
    for (const role of OTHER_PLATFORM_ROLES) {
      const reach = await owner.query<{ can_set: boolean }>(
        `select pg_has_role($1, $2, 'SET') as can_set`,
        [PRUNE_ROLE, role],
      );
      expect(reach.rows, `${PRUNE_ROLE} cannot SET ROLE ${role}`).toEqual([{ can_set: false }]);
    }
  });
});

function databaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (url === undefined || url.trim() === '') {
    throw new Error(
      'DATABASE_URL is not set: the int project global setup should have stopped this run.',
    );
  }
  return url;
}

function scratchDatabaseUrl(name: string): string {
  const url = new URL(databaseUrl());
  url.pathname = `/${name}`;
  url.searchParams.delete('database');
  url.searchParams.delete('dbname');
  url.hash = '';
  return url.href;
}

interface EndableWithErrorEvent {
  on(event: 'error', listener: (error: unknown) => void): unknown;
  end(): Promise<void>;
}

async function endQuietly(closeable: EndableWithErrorEvent): Promise<void> {
  closeable.on('error', () => {
    // Expected only during teardown.
  });
  await closeable.end();
}

interface Scratch {
  readonly name: string;
  readonly pool: Pool;
}

describe(`the down script of ${MIGRATION_TAG} (task 10.2, design D12)`, () => {
  let admin: Pool;
  let scratch: Scratch | undefined;

  function pool(): Pool {
    if (scratch === undefined) {
      throw new Error('the scratch database was not created');
    }
    return scratch.pool;
  }

  beforeAll(async () => {
    admin = new Pool({ connectionString: databaseUrl(), max: 1 });
    const { rows } = await admin.query<{ allowed: boolean }>(
      'select rolcreatedb or rolsuper as allowed from pg_roles where rolname = current_user',
    );
    if (rows[0]?.allowed !== true) {
      throw new Error(
        'The DATABASE_URL role needs the CREATEDB privilege: this test creates, and then drops, a private scratch database.',
      );
    }
    // A scratch database of its own: the down script, and the job's
    // unscoped statement, never run against the shared database.
    const name = `tayzu_rate_limit_prune_${randomUUID().replaceAll('-', '')}`;
    await admin.query(`create database ${escapeIdentifier(name)}`);
    scratch = { name, pool: new Pool({ connectionString: scratchDatabaseUrl(name), max: 2 }) };
    await runMigrations(scratch.pool);
    await grantHarnessMembership(scratch.pool);
  }, 120_000);

  afterAll(async () => {
    if (scratch !== undefined) {
      await endQuietly(scratch.pool);
      await admin.query(`drop database if exists ${escapeIdentifier(scratch.name)} with (force)`);
    }
    await endQuietly(admin);
  }, 60_000);

  it("the fully migrated scratch database has the grants, and the job's statement runs verbatim as the role", async () => {
    await expectRoleExists(pool());
    expect(await explicitAcl(pool())).toEqual(EXPECTED_ACL);

    const old = await seedRecord(pool(), 8);
    const fresh = await seedRecord(pool(), 6);
    const outcome = await attemptAsPrune(pool(), JOB_DELETE);
    expect(outcome.code, 'the job statement runs').toBeUndefined();
    expect(outcome.rowCount).toBeGreaterThanOrEqual(1);
    expect(await ownerIds(pool(), [old.id, fresh.id])).toEqual([fresh.id]);
  });

  it('revokes the grants and leaves the role, and tayzu_auth keeps its own', async () => {
    const downScript = await readFile(DOWN_SCRIPT_PATH, 'utf8');
    expect(withoutComments(downScript), 'the role is left in place').not.toMatch(
      /\bDROP\s+ROLE\b/i,
    );
    await pool().query(downScript);

    await expectRoleExists(pool());
    expect(await explicitAcl(pool()), 'no grant of the role remains').toEqual([]);
    const { rows } = await pool().query(
      `select has_schema_privilege($1, 'auth', 'USAGE') as auth_usage,
              has_any_column_privilege($1, 'auth.rate_limit', 'SELECT, INSERT, UPDATE, REFERENCES') as columns,
              has_table_privilege($1, 'auth.rate_limit', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') as rate_limit`,
      [PRUNE_ROLE],
    );
    expect(rows).toEqual([{ auth_usage: false, columns: false, rate_limit: false }]);

    const record = await seedRecord(pool(), 30);
    const refused = await attemptAsPrune(pool(), 'delete from auth.rate_limit where id = $1', [
      record.id,
    ]);
    expect(refused.code, 'the role can no longer delete').toBe(INSUFFICIENT_PRIVILEGE);
    expect(await ownerIds(pool(), [record.id])).toEqual([record.id]);

    expect(
      await tablePrivileges(pool(), 'tayzu_auth', RATE_LIMIT),
      'tayzu_auth keeps 0005',
    ).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
    const authUsage = await pool().query<{ usage: boolean }>(
      "select has_schema_privilege('tayzu_auth', 'auth', 'USAGE') as usage",
    );
    expect(authUsage.rows).toEqual([{ usage: true }]);
  });
});
