/**
 * Integration test for task 12.1 of 048-production-hardening (migration
 * `0017_tenant_deletion_warning`, Checkpoint 3; design D14, Resolved
 * decisions Q23 and Q24).
 *
 * Spec scenario "The warning role is narrow"
 * (`specs/org-deletion-and-data-retention/spec.md`):
 *
 * - WHEN the warning role reads a pending marker outside the window, a
 *   cancelled or purged marker, or the requesting actor of any marker, or
 *   writes any column other than the warned time, or the request role inserts
 *   a marker with a warned time
 * - THEN the database refuses each, and no other role of the platform can
 *   `SET ROLE` to the warning role
 *
 * D14: `warned_at timestamptz NULL` on `tenant_deletion_marker`; the role
 * `tayzu_purge_warning`, created exactly as `0013` creates `tayzu_purge`
 * (`LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`, no
 * password, `createrole_self_grant` cleared); `GRANT USAGE ON SCHEMA public`;
 * `GRANT SELECT (tenant_id, purge_after, state, warned_at)` and
 * `GRANT UPDATE (warned_at)` on the marker, "nothing else";
 * `purge_warning_select` (`FOR SELECT`): `state = 'pending' AND purge_after >
 * now() + interval '24 hours' AND purge_after <= now() + interval '48 hours'`;
 * `purge_warning_update` (`FOR UPDATE`): `USING` the same predicate and
 * `warned_at IS NULL`, `WITH CHECK` the same predicate and `warned_at =
 * now()`; `tayzu_app`'s column-level `INSERT` does not name `warned_at`;
 * `tayzu_purge` and `tayzu_deletion_admin` gain nothing. The down script drops
 * the policies, revokes the grants, drops the column and leaves the role.
 *
 * The window is therefore enforced by the row-level security policies
 * themselves, not only by the job's claim statement: an `UPDATE` or `SELECT`
 * by the role that names no window at all still reaches only the pending
 * markers due in 24 to 48 hours.
 *
 * Pools (`harness.ts`): `getTestDatabase()` runs as `tayzu_app`,
 * `getPurgeTestDatabase()` as `tayzu_purge`, `getDeletionAdminTestDatabase()`
 * as `tayzu_deletion_admin`, and `getPurgeWarningTestDatabase()` as
 * `tayzu_purge_warning` (task 12.2 adds it to the harness, the same pattern
 * as the two deletion roles). `getOwnerPool()` is the raw `DATABASE_URL` role,
 * which bypasses row-level security: it seeds markers no application role
 * could write (a `requested_at` chosen so that `purge_after` falls a given
 * number of hours ahead, a purged or cancelled state, a warned time) and reads
 * back what really happened.
 *
 * `SET ROLE` is checked against the session user, and the application roles
 * have no password in the test cluster, so an attempt "by" one of them is
 * asserted through `pg_has_role(<role>, 'tayzu_purge_warning', 'SET')` and the
 * `pg_auth_members` rows, as `tenant-deletion-grants.int.test.ts` does for
 * `tayzu_purge`.
 *
 * The job's claim statement (D14) has no tenant filter; here it is scoped to
 * this test's own random tenants (`and tenant_id = any($1)`) so that it never
 * claims a marker another test seeded in the shared database. Every tenant id
 * is random per run and nothing is truncated. The down script runs only on a
 * private scratch database migrated in full.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { escapeIdentifier, Pool } from 'pg';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  getDeletionAdminTestDatabase,
  getOwnerPool,
  getPurgeTestDatabase,
  getPurgeWarningTestDatabase,
  getTestDatabase,
} from './harness.js';
import { runMigrations } from './index.js';

const MARKER = 'tenant_deletion_marker';
const WARNING_ROLE = 'tayzu_purge_warning';
const APP_ROLE = 'tayzu_app';
const AUTH_ROLE = 'tayzu_auth';
const MIGRATOR_ROLE = 'tayzu_migrator';
const PURGE_ROLE = 'tayzu_purge';
const DELETION_ADMIN_ROLE = 'tayzu_deletion_admin';
/** The rate-limit prune job's role (046 design D12, migration `0018`, task 10.2). */
const RATE_LIMIT_PRUNE_ROLE = 'tayzu_rate_limit_prune';
/** The worker's role (004 design D10, migration `0021`, task 2.1). */
const INTEGRATIONS_ROLE = 'tayzu_integrations';
/** The worker's role (006 design D13, migration `0022`, task 2.1). */
const WORKFLOWS_ROLE = 'tayzu_workflows';

/** Every other role of the platform: none may reach `tayzu_purge_warning` (D14). */
const OTHER_PLATFORM_ROLES = [
  APP_ROLE,
  AUTH_ROLE,
  MIGRATOR_ROLE,
  PURGE_ROLE,
  DELETION_ADMIN_ROLE,
  RATE_LIMIT_PRUNE_ROLE,
  INTEGRATIONS_ROLE,
  WORKFLOWS_ROLE,
] as const;

/** Every platform role, the warning role included. */
const PLATFORM_ROLES = [...OTHER_PLATFORM_ROLES, WARNING_ROLE] as const;

/** D14: the only marker columns the warning role may read. */
const READABLE_COLUMNS = ['purge_after', 'state', 'tenant_id', 'warned_at'];

/** Every marker column D14 does not grant the warning role, the requesting actor first. */
const UNREADABLE_COLUMNS = [
  'requested_by',
  'requested_at',
  'catalog_purged_at',
  'auth_purged_at',
  'cancelled_at',
  'cancelled_by',
] as const;

/** The policies of the marker: 0013's five, 0017's two, 0021's one and 0022's one. */
const MARKER_POLICIES = [
  { name: 'deletion_admin_select', command: 'r', roles: [DELETION_ADMIN_ROLE] },
  { name: 'deletion_admin_tombstone', command: 'w', roles: [DELETION_ADMIN_ROLE] },
  { name: 'integrations_select', command: 'r', roles: [INTEGRATIONS_ROLE] },
  { name: 'purge_due_select', command: 'r', roles: [PURGE_ROLE] },
  { name: 'purge_due_update', command: 'w', roles: [PURGE_ROLE] },
  { name: 'purge_warning_select', command: 'r', roles: [WARNING_ROLE] },
  { name: 'purge_warning_update', command: 'w', roles: [WARNING_ROLE] },
  { name: 'tenant_isolation', command: '*', roles: [APP_ROLE] },
  { name: 'workflows_select', command: 'r', roles: [WORKFLOWS_ROLE] },
] as const;

const PRE_0017_MARKER_POLICIES = MARKER_POLICIES.filter(
  (policy) => !policy.name.startsWith('purge_warning_'),
);

const ALL_TABLE_PRIVILEGES = [
  'SELECT',
  'INSERT',
  'UPDATE',
  'DELETE',
  'TRUNCATE',
  'REFERENCES',
  'TRIGGER',
] as const;

/** SQLSTATE of a privilege or row-level security refusal. */
const INSUFFICIENT_PRIVILEGE = '42501';

const MIGRATION_TAG = '0017_tenant_deletion_warning';
const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));
const DOWN_SCRIPT_PATH = join(MIGRATIONS_DIR, 'down', `${MIGRATION_TAG}.down.sql`);

function newTenantId(): string {
  return `tenant-${randomUUID()}`;
}

function newActorId(): string {
  return `actor-${randomUUID()}`;
}

async function appPool(): Promise<Pool> {
  return (await getTestDatabase()).pool;
}

async function purgePool(): Promise<Pool> {
  return (await getPurgeTestDatabase()).pool;
}

async function deletionAdminPool(): Promise<Pool> {
  return (await getDeletionAdminTestDatabase()).pool;
}

async function warningPool(): Promise<Pool> {
  return (await getPurgeWarningTestDatabase()).pool;
}

/** Runs `fn` in one transaction; commits on success, rolls back and rethrows on error. */
async function transaction<T>(
  pool: Pool,
  tenantId: string | undefined,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    try {
      if (tenantId !== undefined) {
        await client.query("select set_config('app.tenant_id', $1, true)", [tenantId]);
      }
      const result = await fn(client);
      await client.query('commit');
      return result;
    } catch (error) {
      await client.query('rollback');
      throw error;
    }
  } finally {
    client.release();
  }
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
 * Runs one statement in its own transaction and reports its outcome. A
 * database error becomes `code`; any other error (a bug in this test) is
 * rethrown.
 */
async function attempt(
  pool: Pool,
  statement: string,
  params: unknown[] = [],
  tenantId?: string,
): Promise<Outcome> {
  try {
    return await transaction(pool, tenantId, async (client) => {
      const result = await client.query<Record<string, unknown>>(statement, params);
      return { code: undefined, rowCount: result.rowCount ?? 0, rows: result.rows };
    });
  } catch (error) {
    const code = sqlState(error);
    if (code === undefined) {
      throw error;
    }
    return { code, rowCount: 0, rows: [] };
  }
}

type MarkerState = 'pending' | 'cancelled' | 'purged';

interface MarkerSeed {
  /** `purge_after` is this many hours after the seeding statement's `now()`. */
  readonly hoursToPurge: number;
  readonly state: MarkerState;
  /** Seeds a `warned_at` one hour in the past. */
  readonly warned?: boolean;
}

/**
 * Writes a marker through the owner pool. `requested_at` is ten days before
 * `purge_after`, inside the 7-to-14-day `CHECK` window; a purged marker
 * carries both purge steps, a cancelled one its tombstone.
 */
async function seedMarker(tenantId: string, seed: MarkerSeed): Promise<void> {
  const owner = await getOwnerPool();
  await owner.query(
    `insert into tenant_deletion_marker
       (tenant_id, requested_at, purge_after, requested_by, state,
        catalog_purged_at, auth_purged_at, cancelled_at, cancelled_by, warned_at)
     values ($1,
             now() + make_interval(hours => $2::int) - interval '10 days',
             now() + make_interval(hours => $2::int),
             $3, $4::text,
             case when $4::text = 'purged' then now() - interval '1 hour' end,
             case when $4::text = 'purged' then now() - interval '1 hour' end,
             case when $4::text = 'cancelled' then now() - interval '1 hour' end,
             case when $4::text = 'cancelled' then $5::text end,
             case when $6::boolean then now() - interval '1 hour' end)`,
    [
      tenantId,
      seed.hoursToPurge,
      newActorId(),
      seed.state,
      `gh:${String(Math.floor(Math.random() * 1_000_000_000))}`,
      seed.warned === true,
    ],
  );
}

/** The full row of `tenantId`'s marker as JSON, read through the owner pool. */
async function ownerMarkerRow(tenantId: string): Promise<Record<string, unknown> | undefined> {
  const owner = await getOwnerPool();
  const { rows } = await owner.query<{ row: Record<string, unknown> }>(
    'select to_jsonb(m) as row from tenant_deletion_marker m where tenant_id = $1',
    [tenantId],
  );
  expect(rows.length, `one marker for ${tenantId}`).toBe(1);
  return rows[0]?.row;
}

/** Whether `tenantId`'s marker carries a warned time, read through the owner pool. */
async function ownerWarned(tenantId: string): Promise<boolean | undefined> {
  const owner = await getOwnerPool();
  const { rows } = await owner.query<{ warned: boolean }>(
    'select warned_at is not null as warned from tenant_deletion_marker where tenant_id = $1',
    [tenantId],
  );
  return rows[0]?.warned;
}

/** The six markers of the scenario, each in its own tenant. */
interface ScenarioTenants {
  readonly in23h: string;
  readonly in25h: string;
  readonly in47h: string;
  readonly in49h: string;
  readonly cancelledInWindow: string;
  readonly purgedInWindow: string;
}

async function seedScenario(): Promise<ScenarioTenants> {
  const tenants: ScenarioTenants = {
    in23h: newTenantId(),
    in25h: newTenantId(),
    in47h: newTenantId(),
    in49h: newTenantId(),
    cancelledInWindow: newTenantId(),
    purgedInWindow: newTenantId(),
  };
  await seedMarker(tenants.in23h, { hoursToPurge: 23, state: 'pending' });
  await seedMarker(tenants.in25h, { hoursToPurge: 25, state: 'pending' });
  await seedMarker(tenants.in47h, { hoursToPurge: 47, state: 'pending' });
  await seedMarker(tenants.in49h, { hoursToPurge: 49, state: 'pending' });
  // Inside the 24-to-48-hour window, so only the state keeps them out.
  await seedMarker(tenants.cancelledInWindow, { hoursToPurge: 30, state: 'cancelled' });
  await seedMarker(tenants.purgedInWindow, { hoursToPurge: 30, state: 'purged' });
  return tenants;
}

function scenarioIds(tenants: ScenarioTenants): string[] {
  return [
    tenants.in23h,
    tenants.in25h,
    tenants.in47h,
    tenants.in49h,
    tenants.cancelledInWindow,
    tenants.purgedInWindow,
  ];
}

async function tablePrivileges(role: string, table: string): Promise<string[]> {
  const owner = await getOwnerPool();
  const granted: string[] = [];
  for (const privilege of ALL_TABLE_PRIVILEGES) {
    const { rows } = await owner.query<{ granted: boolean }>(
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

/** The marker columns on which `role` holds `privilege` (column- or table-level). */
async function markerColumnsWith(
  pool: Pool,
  role: string,
  privilege: ColumnPrivilege,
): Promise<string[]> {
  const { rows } = await pool.query<{ column: string }>(
    `select a.attname::text as column
       from pg_attribute a
      where a.attrelid = 'public.tenant_deletion_marker'::regclass
        and a.attnum > 0 and not a.attisdropped
        and has_column_privilege($1, a.attrelid, a.attnum, $2)
      order by a.attname`,
    [role, privilege],
  );
  return rows.map((row) => row.column);
}

interface PolicyRow {
  readonly name: string;
  readonly command: string;
  readonly permissive: boolean;
  readonly roles: string[];
}

async function markerPolicies(pool: Pool): Promise<PolicyRow[]> {
  const { rows } = await pool.query<PolicyRow>(
    `select pol.polname::text as name, pol.polcmd::text as command, pol.polpermissive as permissive,
            array(select r.rolname::text from pg_roles r where r.oid = any(pol.polroles)
                   order by r.rolname) as roles
       from pg_policy pol
      where pol.polrelid = 'public.tenant_deletion_marker'::regclass
      order by pol.polname`,
  );
  return rows;
}

async function expectRoleExists(pool: Pool, role: string): Promise<void> {
  const { rows } = await pool.query<{ rolname: string }>(
    'select rolname::text as rolname from pg_roles where rolname = $1',
    [role],
  );
  expect(rows, `role "${role}" is created by migration ${MIGRATION_TAG}`).toEqual([
    { rolname: role },
  ]);
}

describe('the warned_at column (migration 0017, task 12.1, design D14)', () => {
  it('tenant_deletion_marker has a nullable timestamptz warned_at', async () => {
    const owner = await getOwnerPool();
    const { rows } = await owner.query<{ type: string; nullable: boolean }>(
      `select format_type(a.atttypid, a.atttypmod) as type, not a.attnotnull as nullable
         from pg_attribute a
        where a.attrelid = 'public.tenant_deletion_marker'::regclass
          and a.attname = 'warned_at' and not a.attisdropped`,
    );
    expect(rows).toEqual([{ type: 'timestamp with time zone', nullable: true }]);
  });

  it("a marker inserted by the request role's own insert is not warned", async () => {
    const tenantId = newTenantId();
    const inserted = await attempt(
      await appPool(),
      `insert into tenant_deletion_marker (tenant_id, purge_after, requested_by)
       values ($1, now() + make_interval(days => 14), $2)`,
      [tenantId, newActorId()],
      tenantId,
    );
    expect(inserted).toMatchObject({ code: undefined, rowCount: 1 });
    expect(await ownerWarned(tenantId)).toBe(false);
  });
});

describe('The warning role is narrow: the role itself (migration 0017, task 12.1)', () => {
  it('tayzu_purge_warning exists, can log in, and has no superuser, BYPASSRLS, CREATEROLE, CREATEDB or REPLICATION attribute', async () => {
    const owner = await getOwnerPool();
    await expectRoleExists(owner, WARNING_ROLE);
    const { rows } = await owner.query(
      `select rolcanlogin, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication
         from pg_roles where rolname = $1`,
      [WARNING_ROLE],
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

  it('the migration creates the role guarded, with createrole_self_grant cleared and no password', async () => {
    const migration = await readFile(join(MIGRATIONS_DIR, `${MIGRATION_TAG}.sql`), 'utf8');
    const create = /CREATE ROLE tayzu_purge_warning\b[^;]*;/.exec(migration);
    expect(create, 'a CREATE ROLE tayzu_purge_warning statement').not.toBeNull();
    expect(create?.[0]).toMatch(
      /\bLOGIN\b.*\bNOSUPERUSER\b.*\bNOCREATEDB\b.*\bNOCREATEROLE\b.*\bNOREPLICATION\b.*\bNOBYPASSRLS\b/s,
    );
    expect(create?.[0], 'no password in migration SQL').not.toMatch(/PASSWORD/i);
    expect(migration).toMatch(
      /IF NOT EXISTS\s*\(\s*SELECT 1 FROM pg_catalog\.pg_roles WHERE rolname = 'tayzu_purge_warning'\s*\)/i,
    );
    expect(migration).toMatch(/set_config\('createrole_self_grant', '', true\)/);
  });

  it('the harness pool for the warning role runs as tayzu_purge_warning', async () => {
    const { rows } = await (
      await warningPool()
    ).query<{ role: string }>('select current_user::text as role');
    expect(rows).toEqual([{ role: WARNING_ROLE }]);
  });

  it('tayzu_purge_warning has USAGE on schema public and none on auth or drizzle', async () => {
    const owner = await getOwnerPool();
    await expectRoleExists(owner, WARNING_ROLE);
    const { rows } = await owner.query(
      `select has_schema_privilege($1, 'public', 'USAGE') as public_usage,
              has_schema_privilege($1, 'public', 'CREATE') as public_create,
              has_schema_privilege($1, 'auth', 'USAGE') as auth_usage,
              coalesce((select has_schema_privilege($1, n.oid, 'USAGE')
                          from pg_namespace n where n.nspname = 'drizzle'), false) as drizzle_usage`,
      [WARNING_ROLE],
    );
    expect(rows).toEqual([
      { public_usage: true, public_create: false, auth_usage: false, drizzle_usage: false },
    ]);
    // `PUBLIC` already has USAGE on schema public, so the role's own grant is
    // what 0017 adds.
    expect(
      await explicitPublicUsage(owner, WARNING_ROLE),
      'the explicit USAGE grant on schema public',
    ).toBe(true);
  });

  it('tayzu_purge_warning holds SELECT on tenant_id, purge_after, state and warned_at and UPDATE on warned_at only, and nothing at table level', async () => {
    const owner = await getOwnerPool();
    await expectRoleExists(owner, WARNING_ROLE);
    expect(await tablePrivileges(WARNING_ROLE, MARKER), 'table-level privileges').toEqual([]);
    expect(await markerColumnsWith(owner, WARNING_ROLE, 'SELECT'), 'readable columns').toEqual(
      READABLE_COLUMNS,
    );
    expect(await markerColumnsWith(owner, WARNING_ROLE, 'UPDATE'), 'updatable columns').toEqual([
      'warned_at',
    ]);
    expect(await markerColumnsWith(owner, WARNING_ROLE, 'INSERT'), 'insertable columns').toEqual(
      [],
    );
    expect(
      await markerColumnsWith(owner, WARNING_ROLE, 'REFERENCES'),
      'referenceable columns',
    ).toEqual([]);
  });

  it('tayzu_purge_warning holds no privilege on any other table, view or sequence', async () => {
    const owner = await getOwnerPool();
    await expectRoleExists(owner, WARNING_ROLE);
    const { rows } = await owner.query<{ relation: string }>(
      `select n.nspname || '.' || c.relname as relation
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname not in ('pg_catalog', 'information_schema')
          and n.nspname not like 'pg\\_%'
          and c.oid <> 'public.tenant_deletion_marker'::regclass
          and (
            (c.relkind in ('r', 'p', 'v', 'm', 'f')
              and (has_table_privilege($1, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
                   or has_any_column_privilege($1, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')))
            or (c.relkind = 'S' and has_sequence_privilege($1, c.oid, 'USAGE, SELECT, UPDATE'))
          )
        order by 1`,
      [WARNING_ROLE],
    );
    expect(rows).toEqual([]);
  });

  it('the marker carries exactly the purge_warning_select and purge_warning_update policies for the warning role, permissive, besides those of 0013, 0021 and 0022', async () => {
    const owner = await getOwnerPool();
    const policies = await markerPolicies(owner);
    expect(
      policies.map(({ name, command, roles }) => ({ name, command, roles })),
      'policies of tenant_deletion_marker',
    ).toEqual(
      MARKER_POLICIES.map(({ name, command, roles }) => ({ name, command, roles: [...roles] })),
    );
    for (const policy of policies) {
      expect(policy.permissive, `${policy.name} is permissive`).toBe(true);
    }

    const elsewhere = await owner.query<{ policy: string }>(
      `select pol.polrelid::regclass::text || '.' || pol.polname as policy
         from pg_policy pol
        where $1::regrole = any(pol.polroles)
          and pol.polrelid <> 'public.tenant_deletion_marker'::regclass`,
      [WARNING_ROLE],
    );
    expect(elsewhere.rows, 'no policy on another table names the warning role').toEqual([]);
  });

  it('tayzu_purge_warning owns no object', async () => {
    const owner = await getOwnerPool();
    await expectRoleExists(owner, WARNING_ROLE);
    const { rows } = await owner.query<{ owned: number }>(
      `select (select count(*) from pg_shdepend
                where refclassid = 'pg_authid'::regclass
                  and refobjid = $1::regrole and deptype = 'o')::int
            + (select count(*) from pg_class where relowner = $1::regrole)::int
            + (select count(*) from pg_proc where proowner = $1::regrole)::int
            + (select count(*) from pg_namespace where nspowner = $1::regrole)::int
            + (select count(*) from pg_type where typowner = $1::regrole)::int as owned`,
      [WARNING_ROLE],
    );
    expect(rows).toEqual([{ owned: 0 }]);
  });
});

describe('The warning role is narrow: what it reads (migration 0017, task 12.1)', () => {
  it('reads only the pending markers due in 24 to 48 hours: not those at 23 or 49 hours, nor a cancelled or purged marker inside the window', async () => {
    const tenants = await seedScenario();
    const warning = await warningPool();

    const read = await warning.query<{ tenant_id: string; state: string }>(
      `select tenant_id, state::text as state from tenant_deletion_marker
        where tenant_id = any($1::text[])`,
      [scenarioIds(tenants)],
    );
    expect(read.rows.map((row) => row.tenant_id).sort()).toEqual(
      [tenants.in25h, tenants.in47h].sort(),
    );
    expect(read.rows.map((row) => row.state)).toEqual(['pending', 'pending']);

    // A query that names neither a state nor a window still sees nothing
    // outside it: the select policy, not the job's query, holds the window.
    const outside = await warning.query<{ count: number }>(
      `select count(*)::int as count from tenant_deletion_marker
        where state <> 'pending'
           or purge_after <= now() + interval '24 hours'
           or purge_after > now() + interval '48 hours'`,
    );
    expect(outside.rows).toEqual([{ count: 0 }]);
  });

  it('a marker already warned inside the window stays readable, with its warned time', async () => {
    const warned = newTenantId();
    await seedMarker(warned, { hoursToPurge: 30, state: 'pending', warned: true });
    const warning = await warningPool();

    const read = await warning.query<{ tenant_id: string; warned: boolean }>(
      `select tenant_id, warned_at is not null as warned from tenant_deletion_marker
        where tenant_id = $1`,
      [warned],
    );
    expect(read.rows).toEqual([{ tenant_id: warned, warned: true }]);
  });

  it.each(UNREADABLE_COLUMNS)(
    'reading %s of any marker, even one inside the window, is refused',
    async (column) => {
      const tenantId = newTenantId();
      await seedMarker(tenantId, { hoursToPurge: 30, state: 'pending' });
      const warning = await warningPool();

      // `column` is one of the fixed `UNREADABLE_COLUMNS` literals.
      const outcome = await attempt(
        warning,
        `select ${column} from tenant_deletion_marker where tenant_id = $1`,
        [tenantId],
      );
      expect(outcome.code, `select ${column}`).toBe(INSUFFICIENT_PRIVILEGE);
      expect(outcome.rows).toEqual([]);
    },
  );

  it('select * is refused, and a filter on the requesting actor is refused too', async () => {
    const tenantId = newTenantId();
    await seedMarker(tenantId, { hoursToPurge: 30, state: 'pending' });
    const warning = await warningPool();

    const star = await attempt(
      warning,
      'select * from tenant_deletion_marker where tenant_id = $1',
      [tenantId],
    );
    expect(star.code, 'select *').toBe(INSUFFICIENT_PRIVILEGE);
    const filtered = await attempt(
      warning,
      'select tenant_id from tenant_deletion_marker where requested_by is not null and tenant_id = $1',
      [tenantId],
    );
    expect(filtered.code, 'a predicate on requested_by').toBe(INSUFFICIENT_PRIVILEGE);
  });
});

describe('The warning role is narrow: what it writes (migration 0017, task 12.1)', () => {
  it("the job's claim statement stamps only the markers due in 24 to 48 hours, returning tenant_id and purge_after, with the transaction's own clock", async () => {
    const tenants = await seedScenario();
    const warning = await warningPool();

    const claimed = await transaction(warning, undefined, async (client) => {
      const claim = await client.query<{ tenant_id: string; purge_after: Date }>(
        `update tenant_deletion_marker set warned_at = now()
          where state = 'pending'
            and purge_after > now() + interval '24 hours'
            and purge_after <= now() + interval '48 hours'
            and warned_at is null
            and tenant_id = any($1::text[])
          returning tenant_id, purge_after`,
        [scenarioIds(tenants)],
      );
      const stamped = await client.query<{ tenant_id: string; stamped_now: boolean }>(
        `select tenant_id, warned_at = now() as stamped_now from tenant_deletion_marker
          where tenant_id = any($1::text[])`,
        [scenarioIds(tenants)],
      );
      return { claim: claim.rows, stamped: stamped.rows };
    });

    expect(claimed.claim.map((row) => row.tenant_id).sort()).toEqual(
      [tenants.in25h, tenants.in47h].sort(),
    );
    for (const row of claimed.claim) {
      expect(row.purge_after, 'purge_after is returned').toBeInstanceOf(Date);
    }
    expect(claimed.stamped.every((row) => row.stamped_now)).toBe(true);
    expect(claimed.stamped).toHaveLength(2);

    expect(await ownerWarned(tenants.in25h)).toBe(true);
    expect(await ownerWarned(tenants.in47h)).toBe(true);
    for (const tenantId of [
      tenants.in23h,
      tenants.in49h,
      tenants.cancelledInWindow,
      tenants.purgedInWindow,
    ]) {
      expect(await ownerWarned(tenantId), `${tenantId} is not warned`).toBe(false);
    }
  });

  it('an update that names no window or state still stamps only the markers due in 24 to 48 hours (the update policy holds the window)', async () => {
    const tenants = await seedScenario();
    const before = new Map<string, Record<string, unknown> | undefined>();
    for (const tenantId of [
      tenants.in23h,
      tenants.in49h,
      tenants.cancelledInWindow,
      tenants.purgedInWindow,
    ]) {
      before.set(tenantId, await ownerMarkerRow(tenantId));
    }
    const warning = await warningPool();

    const outcome = await attempt(
      warning,
      `update tenant_deletion_marker set warned_at = now()
        where tenant_id = any($1::text[]) returning tenant_id`,
      [scenarioIds(tenants)],
    );
    expect(outcome.code).toBeUndefined();
    expect(outcome.rows.map((row) => row.tenant_id).sort()).toEqual(
      [tenants.in25h, tenants.in47h].sort(),
    );
    for (const [tenantId, row] of before) {
      expect(await ownerMarkerRow(tenantId), `${tenantId} is unchanged`).toEqual(row);
    }
  });

  it('a marker is claimed once: a second claim touches no row and leaves the first warned time', async () => {
    const tenantId = newTenantId();
    await seedMarker(tenantId, { hoursToPurge: 30, state: 'pending' });
    const warning = await warningPool();
    const claim = `update tenant_deletion_marker set warned_at = now()
      where state = 'pending'
        and purge_after > now() + interval '24 hours'
        and purge_after <= now() + interval '48 hours'
        and warned_at is null
        and tenant_id = $1
      returning tenant_id, purge_after`;

    expect(await attempt(warning, claim, [tenantId])).toMatchObject({
      code: undefined,
      rowCount: 1,
    });
    const afterFirst = await ownerMarkerRow(tenantId);

    expect(await attempt(warning, claim, [tenantId])).toMatchObject({
      code: undefined,
      rowCount: 0,
    });
    // Without the `warned_at is null` filter, the update policy's USING still
    // hides an already warned marker.
    const restamp = await attempt(
      warning,
      'update tenant_deletion_marker set warned_at = now() where tenant_id = $1',
      [tenantId],
    );
    expect(restamp).toMatchObject({ code: undefined, rowCount: 0 });
    const cleared = await attempt(
      warning,
      'update tenant_deletion_marker set warned_at = null where tenant_id = $1',
      [tenantId],
    );
    expect(cleared).toMatchObject({ code: undefined, rowCount: 0 });

    expect(await ownerMarkerRow(tenantId)).toEqual(afterFirst);
  });

  it.each([
    { label: 'an hour in the past', value: "now() - interval '1 hour'" },
    { label: 'an hour in the future', value: "now() + interval '1 hour'" },
    { label: 'the wall clock, not the transaction clock', value: 'clock_timestamp()' },
    { label: 'null', value: 'null' },
  ])('warned_at can be set only to now(): $label is refused', async ({ value }) => {
    const tenantId = newTenantId();
    await seedMarker(tenantId, { hoursToPurge: 30, state: 'pending' });
    const before = await ownerMarkerRow(tenantId);
    const warning = await warningPool();

    // `value` is one of the fixed literals above.
    const outcome = await attempt(
      warning,
      `update tenant_deletion_marker set warned_at = ${value} where tenant_id = $1`,
      [tenantId],
    );
    expect(outcome.code, `warned_at = ${value}`).toBe(INSUFFICIENT_PRIVILEGE);
    expect(await ownerMarkerRow(tenantId)).toEqual(before);
  });

  it.each([
    { column: 'state', value: "'cancelled'" },
    { column: 'state', value: "'purged'" },
    { column: 'purge_after', value: "purge_after + interval '1 day'" },
    { column: 'requested_by', value: "'someone-else'" },
    { column: 'requested_at', value: "requested_at - interval '1 day'" },
    { column: 'tenant_id', value: "tenant_id || '-moved'" },
    { column: 'catalog_purged_at', value: 'now()' },
    { column: 'auth_purged_at', value: 'now()' },
    { column: 'cancelled_at', value: 'now()' },
    { column: 'cancelled_by', value: "'gh:1'" },
  ])('writing $column (to $value) is refused', async ({ column, value }) => {
    const tenantId = newTenantId();
    await seedMarker(tenantId, { hoursToPurge: 30, state: 'pending' });
    const before = await ownerMarkerRow(tenantId);
    const warning = await warningPool();

    // `column` and `value` are fixed literals of the table above.
    const outcome = await attempt(
      warning,
      `update tenant_deletion_marker set ${column} = ${value} where tenant_id = $1`,
      [tenantId],
    );
    expect(outcome.code, `set ${column}`).toBe(INSUFFICIENT_PRIVILEGE);
    const together = await attempt(
      warning,
      `update tenant_deletion_marker set warned_at = now(), ${column} = ${value} where tenant_id = $1`,
      [tenantId],
    );
    expect(together.code, `set warned_at and ${column}`).toBe(INSUFFICIENT_PRIVILEGE);
    expect(await ownerMarkerRow(tenantId)).toEqual(before);
  });

  it('inserting, deleting or truncating a marker is refused', async () => {
    const tenantId = newTenantId();
    await seedMarker(tenantId, { hoursToPurge: 30, state: 'pending' });
    const before = await ownerMarkerRow(tenantId);
    const warning = await warningPool();
    const fresh = newTenantId();

    const inserted = await attempt(
      warning,
      `insert into tenant_deletion_marker (tenant_id, purge_after, requested_by, warned_at)
       values ($1, now() + interval '30 hours', $2, now())`,
      [fresh, newActorId()],
    );
    expect(inserted.code, 'insert').toBe(INSUFFICIENT_PRIVILEGE);
    const deleted = await attempt(
      warning,
      'delete from tenant_deletion_marker where tenant_id = $1',
      [tenantId],
    );
    expect(deleted.code, 'delete').toBe(INSUFFICIENT_PRIVILEGE);
    const truncated = await attempt(warning, 'truncate tenant_deletion_marker');
    expect(truncated.code, 'truncate').toBe(INSUFFICIENT_PRIVILEGE);

    expect(await ownerMarkerRow(tenantId)).toEqual(before);
    const owner = await getOwnerPool();
    const { rows } = await owner.query<{ count: number }>(
      'select count(*)::int as count from tenant_deletion_marker where tenant_id = $1',
      [fresh],
    );
    expect(rows).toEqual([{ count: 0 }]);
  });
});

describe('The warning role is narrow: the other roles (migration 0017, task 12.1)', () => {
  it('the request role cannot insert a marker with a warned time, nor set one later', async () => {
    const owner = await getOwnerPool();
    expect(
      await markerColumnsWith(owner, APP_ROLE, 'INSERT'),
      'tayzu_app insertable columns',
    ).toEqual(['purge_after', 'requested_by', 'tenant_id']);
    expect(
      await markerColumnsWith(owner, APP_ROLE, 'UPDATE'),
      'tayzu_app updatable columns',
    ).toEqual([]);

    const app = await appPool();
    for (const value of ['now()', "now() - interval '1 day'", 'null']) {
      const tenantId = newTenantId();
      // `value` is one of the fixed literals above.
      const inserted = await attempt(
        app,
        `insert into tenant_deletion_marker (tenant_id, purge_after, requested_by, warned_at)
         values ($1, now() + make_interval(days => 14), $2, ${value})`,
        [tenantId, newActorId()],
        tenantId,
      );
      expect(inserted.code, `insert with warned_at = ${value}`).toBe(INSUFFICIENT_PRIVILEGE);
      const { rows } = await owner.query<{ count: number }>(
        'select count(*)::int as count from tenant_deletion_marker where tenant_id = $1',
        [tenantId],
      );
      expect(rows, `no marker for warned_at = ${value}`).toEqual([{ count: 0 }]);
    }

    const tenantId = newTenantId();
    const accepted = await attempt(
      app,
      `insert into tenant_deletion_marker (tenant_id, purge_after, requested_by)
       values ($1, now() + make_interval(days => 14), $2)`,
      [tenantId, newActorId()],
      tenantId,
    );
    expect(accepted).toMatchObject({ code: undefined, rowCount: 1 });
    const updated = await attempt(
      app,
      'update tenant_deletion_marker set warned_at = now() where tenant_id = $1',
      [tenantId],
      tenantId,
    );
    expect(updated.code, 'update warned_at').toBe(INSUFFICIENT_PRIVILEGE);
    expect(await ownerWarned(tenantId)).toBe(false);
  });

  it('only tayzu_purge_warning may write warned_at, and no role may insert it', async () => {
    const owner = await getOwnerPool();
    await expectRoleExists(owner, WARNING_ROLE);
    const updaters: string[] = [];
    const inserters: string[] = [];
    for (const role of PLATFORM_ROLES) {
      const { rows } = await owner.query<{ can_update: boolean; can_insert: boolean }>(
        `select has_column_privilege($1, 'public.tenant_deletion_marker', 'warned_at', 'UPDATE') as can_update,
                has_column_privilege($1, 'public.tenant_deletion_marker', 'warned_at', 'INSERT') as can_insert`,
        [role],
      );
      if (rows[0]?.can_update === true) {
        updaters.push(role);
      }
      if (rows[0]?.can_insert === true) {
        inserters.push(role);
      }
    }
    // The owner, `tayzu_migrator`, holds every privilege of its own table; the
    // runtime roles are what D14 constrains.
    expect(updaters.filter((role) => role !== MIGRATOR_ROLE)).toEqual([WARNING_ROLE]);
    expect(inserters.filter((role) => role !== MIGRATOR_ROLE)).toEqual([]);
  });

  it('tayzu_purge gains nothing: SELECT and UPDATE on its three columns only, and warned_at is refused', async () => {
    const owner = await getOwnerPool();
    expect(await tablePrivileges(PURGE_ROLE, MARKER), 'table-level privileges').toEqual(['SELECT']);
    expect(await markerColumnsWith(owner, PURGE_ROLE, 'UPDATE'), 'updatable columns').toEqual([
      'auth_purged_at',
      'catalog_purged_at',
      'state',
    ]);
    expect(await markerColumnsWith(owner, PURGE_ROLE, 'INSERT'), 'insertable columns').toEqual([]);

    // A due marker, which the purge role can see and update.
    const tenantId = newTenantId();
    await seedMarker(tenantId, { hoursToPurge: -24, state: 'pending' });
    const before = await ownerMarkerRow(tenantId);
    const outcome = await attempt(
      await purgePool(),
      'update tenant_deletion_marker set warned_at = now() where tenant_id = $1',
      [tenantId],
    );
    expect(outcome.code, 'tayzu_purge sets warned_at').toBe(INSUFFICIENT_PRIVILEGE);
    expect(await ownerMarkerRow(tenantId)).toEqual(before);
  });

  it('tayzu_deletion_admin gains nothing: SELECT and UPDATE on the tombstone columns only, and warned_at is refused', async () => {
    const owner = await getOwnerPool();
    expect(await tablePrivileges(DELETION_ADMIN_ROLE, MARKER), 'table-level privileges').toEqual([
      'SELECT',
    ]);
    expect(
      await markerColumnsWith(owner, DELETION_ADMIN_ROLE, 'UPDATE'),
      'updatable columns',
    ).toEqual(['cancelled_at', 'cancelled_by', 'state']);
    expect(
      await markerColumnsWith(owner, DELETION_ADMIN_ROLE, 'INSERT'),
      'insertable columns',
    ).toEqual([]);

    // A pending marker inside the window, which the reversal role can see.
    const tenantId = newTenantId();
    await seedMarker(tenantId, { hoursToPurge: 30, state: 'pending' });
    const before = await ownerMarkerRow(tenantId);
    const outcome = await attempt(
      await deletionAdminPool(),
      'update tenant_deletion_marker set warned_at = now() where tenant_id = $1',
      [tenantId],
    );
    expect(outcome.code, 'tayzu_deletion_admin sets warned_at').toBe(INSUFFICIENT_PRIVILEGE);
    expect(await ownerMarkerRow(tenantId)).toEqual(before);
  });

  it('tayzu_auth holds no privilege on the marker', async () => {
    const owner = await getOwnerPool();
    expect(await tablePrivileges(AUTH_ROLE, MARKER)).toEqual([]);
    for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'] as const) {
      expect(await markerColumnsWith(owner, AUTH_ROLE, privilege), privilege).toEqual([]);
    }
  });
});

describe('The warning role is narrow: no role can SET ROLE tayzu_purge_warning (migration 0017, task 12.1)', () => {
  it('tayzu_app, tayzu_auth, tayzu_migrator, tayzu_purge, tayzu_deletion_admin, tayzu_rate_limit_prune, tayzu_integrations and tayzu_workflows hold neither SET nor INHERIT on it', async () => {
    const owner = await getOwnerPool();
    await expectRoleExists(owner, WARNING_ROLE);
    for (const role of OTHER_PLATFORM_ROLES) {
      const { rows } = await owner.query<{ can_set: boolean; can_inherit: boolean }>(
        `select pg_has_role($1, $2, 'SET') as can_set, pg_has_role($1, $2, 'USAGE') as can_inherit`,
        [role, WARNING_ROLE],
      );
      expect(rows, `${role} cannot SET ROLE ${WARNING_ROLE}`).toEqual([
        { can_set: false, can_inherit: false },
      ]);
    }
  });

  it('every pg_auth_members row granting tayzu_purge_warning to one of those roles has set_option and inherit_option false', async () => {
    const owner = await getOwnerPool();
    await expectRoleExists(owner, WARNING_ROLE);
    const { rows } = await owner.query<{
      member: string;
      set_option: boolean;
      inherit_option: boolean;
    }>(
      `select m.rolname::text as member, am.set_option, am.inherit_option
         from pg_auth_members am
         join pg_roles r on r.oid = am.roleid
         join pg_roles m on m.oid = am.member
        where r.rolname = $1 and m.rolname = any($2::text[])
        order by m.rolname`,
      [WARNING_ROLE, [...OTHER_PLATFORM_ROLES]],
    );
    for (const row of rows) {
      expect(row, `membership of ${row.member}`).toEqual({
        member: row.member,
        set_option: false,
        inherit_option: false,
      });
    }
  });

  it('tayzu_purge_warning is a member of no role, so it reaches no other platform role either', async () => {
    const owner = await getOwnerPool();
    await expectRoleExists(owner, WARNING_ROLE);
    const { rows } = await owner.query<{ granted: string }>(
      `select r.rolname::text as granted
         from pg_auth_members am
         join pg_roles r on r.oid = am.roleid
        where am.member = $1::regrole`,
      [WARNING_ROLE],
    );
    expect(rows).toEqual([]);
    for (const role of OTHER_PLATFORM_ROLES) {
      const reach = await owner.query<{ can_set: boolean }>(
        `select pg_has_role($1, $2, 'SET') as can_set`,
        [WARNING_ROLE, role],
      );
      expect(reach.rows, `${WARNING_ROLE} cannot SET ROLE ${role}`).toEqual([{ can_set: false }]);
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

/**
 * Whether `role` holds its own explicit `USAGE` grant on schema `public`.
 * `has_schema_privilege` cannot tell: `PUBLIC` itself has `USAGE` on schema
 * `public` in these databases (`=U/pg_database_owner`), so it is true for
 * every role whatever 0017 grants or its down script revokes.
 */
async function explicitPublicUsage(pool: Pool, role: string): Promise<boolean> {
  const { rows } = await pool.query<{ granted: boolean }>(
    `select exists (
       select 1 from pg_namespace n, aclexplode(n.nspacl) a
        where n.nspname = 'public' and a.grantee = $1::regrole and a.privilege_type = 'USAGE'
     ) as granted`,
    [role],
  );
  return rows[0]?.granted === true;
}

async function warningColumnExists(pool: Pool): Promise<boolean> {
  const { rows } = await pool.query<{ exists: boolean }>(
    `select exists (
       select 1 from pg_attribute
        where attrelid = 'public.tenant_deletion_marker'::regclass
          and attname = 'warned_at' and not attisdropped
     ) as exists`,
  );
  return rows[0]?.exists === true;
}

describe(`the down script of ${MIGRATION_TAG} (task 12.1, design D14)`, () => {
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
    // A scratch database of its own: the down script never runs against the
    // shared database.
    const name = `tayzu_purge_warning_${randomUUID().replaceAll('-', '')}`;
    await admin.query(`create database ${escapeIdentifier(name)}`);
    scratch = { name, pool: new Pool({ connectionString: scratchDatabaseUrl(name), max: 2 }) };
    await runMigrations(scratch.pool);
  }, 120_000);

  afterAll(async () => {
    if (scratch !== undefined) {
      await endQuietly(scratch.pool);
      await admin.query(`drop database if exists ${escapeIdentifier(scratch.name)} with (force)`);
    }
    await endQuietly(admin);
  }, 60_000);

  it('the fully migrated scratch database has the column, the two policies and the grants before the down script runs', async () => {
    expect(await warningColumnExists(pool()), 'warned_at exists').toBe(true);
    expect((await markerPolicies(pool())).map((policy) => policy.name)).toEqual(
      MARKER_POLICIES.map((policy) => policy.name),
    );
    expect(await markerColumnsWith(pool(), WARNING_ROLE, 'UPDATE')).toEqual(['warned_at']);
    expect(
      await explicitPublicUsage(pool(), WARNING_ROLE),
      'the explicit USAGE grant on schema public',
    ).toBe(true);
  });

  it('drops the policies, revokes the grants, drops the column and leaves the role, and the other roles keep their grants', async () => {
    const downScript = await readFile(DOWN_SCRIPT_PATH, 'utf8');
    await pool().query(downScript);

    expect(await warningColumnExists(pool()), 'warned_at is gone').toBe(false);
    expect(
      (await markerPolicies(pool())).map(({ name, command, roles }) => ({ name, command, roles })),
      'only the policies of 0013, 0021 and 0022 remain',
    ).toEqual(
      PRE_0017_MARKER_POLICIES.map(({ name, command, roles }) => ({
        name,
        command,
        roles: [...roles],
      })),
    );

    await expectRoleExists(pool(), WARNING_ROLE);
    const { rows } = await pool().query(
      `select exists (
                select 1 from pg_namespace n, aclexplode(n.nspacl) a
                 where n.nspname = 'public' and a.grantee = $1::regrole
                   and a.privilege_type = 'USAGE'
              ) as public_usage,
              has_any_column_privilege($1, 'public.tenant_deletion_marker', 'SELECT, INSERT, UPDATE, REFERENCES') as marker_columns,
              has_table_privilege($1, 'public.tenant_deletion_marker', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') as marker_table,
              (select count(*)::int from pg_policy where $1::regrole = any(polroles)) as policies`,
      [WARNING_ROLE],
    );
    expect(rows).toEqual([
      { public_usage: false, marker_columns: false, marker_table: false, policies: 0 },
    ]);

    expect(await markerColumnsWith(pool(), APP_ROLE, 'INSERT'), 'tayzu_app insert').toEqual([
      'purge_after',
      'requested_by',
      'tenant_id',
    ]);
    expect(await markerColumnsWith(pool(), PURGE_ROLE, 'UPDATE'), 'tayzu_purge update').toEqual([
      'auth_purged_at',
      'catalog_purged_at',
      'state',
    ]);
    expect(
      await markerColumnsWith(pool(), DELETION_ADMIN_ROLE, 'UPDATE'),
      'tayzu_deletion_admin update',
    ).toEqual(['cancelled_at', 'cancelled_by', 'state']);
  });
});
