/**
 * Integration test for task 3.1 of 012-scorecards-core (migration
 * `0024_scorecards`, Checkpoint 3; design D7): the columns, the checks and the
 * keys of `catalog_scorecard`, the isolation by tenant, what each role may do,
 * the cascade of a deleted blueprint, and up, down and up again.
 *
 * What `tayzu_purge` deletes for a due tenant is in
 * `tenant-deletion-grants.int.test.ts`. `getTestDatabase()` runs as
 * `tayzu_app`; `getOwnerPool()` bypasses row-level security, so it checks
 * constraints and reads back what really happened. Every id is random per run
 * and nothing is truncated.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { escapeIdentifier, Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getOwnerPool, getTestDatabase } from './harness.js';
import { runMigrations } from './index.js';

const TABLE = 'catalog_scorecard';
const TAG = '0024_scorecards';
/** They go down first in the scratch database, in this order: their tables depend on the one of this migration. */
const NEXT_TAGS = ['0029_rule_deadlines', '0025_scorecard_groups_and_results'];
const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));

const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';
const CHECK_VIOLATION = '23514';
const INSUFFICIENT_PRIVILEGE = '42501';

type Row = Readonly<Record<string, unknown>>;

function newTenantId(): string {
  return `tenant-${randomUUID()}`;
}

async function appPool(): Promise<Pool> {
  return (await getTestDatabase()).pool;
}

// ---------------------------------------------------------------------------
// Statements and their outcome.

interface Outcome {
  /** SQLSTATE of the refusal, or `undefined` when the statement ran. */
  readonly code: string | undefined;
  readonly constraint: string | undefined;
  readonly rowCount: number;
  readonly rows: Row[];
}

/**
 * Runs one statement in its own transaction, under `tenantId` when given, and
 * reports its outcome. A database error becomes `code`; any other error is
 * rethrown.
 */
async function attempt(
  pool: Pool,
  tenantId: string | undefined,
  statement: string,
  params: readonly unknown[] = [],
): Promise<Outcome> {
  const client: PoolClient = await pool.connect();
  try {
    await client.query('begin');
    if (tenantId !== undefined) {
      await client.query("select set_config('app.tenant_id', $1, true)", [tenantId]);
    }
    const result = await client.query<Row>(statement, [...params]);
    await client.query('commit');
    return {
      code: undefined,
      constraint: undefined,
      rowCount: result.rowCount ?? 0,
      rows: result.rows,
    };
  } catch (error) {
    await client.query('rollback');
    const { code, constraint } = error as { code?: unknown; constraint?: unknown };
    if (typeof code !== 'string') throw error;
    return {
      code,
      constraint: typeof constraint === 'string' ? constraint : undefined,
      rowCount: 0,
      rows: [],
    };
  } finally {
    client.release();
  }
}

/** `table` and the keys of `row` are fixed literals of this file. */
function insertRow(
  pool: Pool,
  tenantId: string | undefined,
  table: string,
  row: Row,
): Promise<Outcome> {
  const columns = Object.keys(row);
  return attempt(
    pool,
    tenantId,
    `insert into ${table} (${columns.join(', ')})
     values (${columns.map((_, index) => `$${String(index + 1)}`).join(', ')})`,
    Object.values(row),
  );
}

async function insertAsOwner(row: Row): Promise<Outcome> {
  return insertRow(await getOwnerPool(), undefined, TABLE, row);
}

async function expectInserted(outcome: Promise<Outcome>, label: string): Promise<void> {
  expect(await outcome, label).toMatchObject({ code: undefined, rowCount: 1 });
}

async function expectViolation(
  outcome: Promise<Outcome>,
  code: string,
  constraint: string,
): Promise<void> {
  expect(await outcome, constraint).toMatchObject({ code, constraint });
}

const NOW = new Date('2026-12-28T10:00:00.000Z');
const WRITTEN = {
  version: 1,
  created_at: NOW,
  created_by_type: 'user',
  created_by_id: 'user-1',
  updated_at: NOW,
  updated_by_type: 'user',
  updated_by_id: 'user-1',
};

function scorecardRow(tenantId: string, blueprintId: string, overrides: Row = {}): Row {
  return {
    id: randomUUID(),
    tenant_id: tenantId,
    blueprint_id: blueprintId,
    identifier: 'readiness',
    definition: '{}',
    ...WRITTEN,
    ...overrides,
  };
}

async function seedBlueprint(pool: Pool, tenantId: string): Promise<string> {
  const id = randomUUID();
  await expectInserted(
    insertRow(pool, tenantId, 'catalog_blueprint', {
      id,
      tenant_id: tenantId,
      identifier: `bp-${id}`,
      title: '{}',
      schema: '{}',
      ...WRITTEN,
    }),
    'a blueprint is seeded',
  );
  return id;
}

/** A new tenant with a blueprint. */
async function seedTenant(): Promise<{ tenantId: string; blueprintId: string }> {
  const tenantId = newTenantId();
  return { tenantId, blueprintId: await seedBlueprint(await appPool(), tenantId) };
}

/** Every scorecard of `tenantId`, through the owner pool. */
async function ownerRows(tenantId: string): Promise<unknown[]> {
  const { rows } = await (
    await getOwnerPool()
  ).query<{ row: unknown }>(
    `select to_jsonb(t) as row from ${TABLE} t where tenant_id = $1 order by id`,
    [tenantId],
  );
  return rows.map(({ row }) => row);
}

/** Column name to its type, with `not null` where it applies. */
async function columnsOf(pool: Pool): Promise<Record<string, string>> {
  const { rows } = await pool.query<{ name: string; type: string }>(
    `select a.attname::text as name,
            format_type(a.atttypid, a.atttypmod)
              || case when a.attnotnull then ' not null' else '' end as type
       from pg_attribute a
      where a.attrelid = to_regclass('public.' || $1)
        and a.attnum > 0 and not a.attisdropped
      order by a.attname`,
    [TABLE],
  );
  return Object.fromEntries(rows.map(({ name, type }) => [name, type]));
}

/** Everything the migration defines: columns, constraints, security, policies and grants. */
async function shapeOf(pool: Pool): Promise<Record<string, unknown>> {
  const constraints = await pool.query<Row>(
    `select conname::text as name, pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = to_regclass('public.' || $1) and contype <> 'n'
        order by conname`,
    [TABLE],
  );
  const security = await pool.query<Row>(
    `select relrowsecurity as enabled, relforcerowsecurity as forced
         from pg_class where oid = to_regclass('public.' || $1)`,
    [TABLE],
  );
  const policies = await pool.query<Row>(
    `select policyname::text as name, permissive, roles::text as roles, cmd, qual, with_check
         from pg_policies where schemaname = 'public' and tablename = $1 order by policyname`,
    [TABLE],
  );
  const grants = await pool.query<Row>(
    `select a.grantee::regrole::text as grantee, a.privilege_type::text as privilege
         from pg_class c, aclexplode(c.relacl) a
        where c.oid = to_regclass('public.' || $1)
        order by 1, 2`,
    [TABLE],
  );
  return {
    columns: await columnsOf(pool),
    constraints: constraints.rows,
    security: security.rows,
    policies: policies.rows,
    grants: grants.rows,
  };
}

const EXPECTED_COLUMNS = {
  id: 'uuid not null',
  tenant_id: 'text not null',
  blueprint_id: 'uuid not null',
  identifier: 'text not null',
  definition: 'jsonb not null',
  version: 'integer not null',
  created_at: 'timestamp with time zone not null',
  created_by_type: 'text not null',
  created_by_id: 'text not null',
  updated_at: 'timestamp with time zone not null',
  updated_by_type: 'text not null',
  updated_by_id: 'text not null',
};

describe('catalog_scorecard (012 task 3.1; design D7)', () => {
  it('has exactly the columns of the design, and the group of 013', async () => {
    expect(await columnsOf(await getOwnerPool())).toEqual({
      ...EXPECTED_COLUMNS,
      group_id: 'uuid',
    });
  });

  it('an identifier is unique in its blueprint, and free in another one and in another tenant', async () => {
    const { tenantId, blueprintId } = await seedTenant();
    const other = await seedTenant();
    await expectInserted(insertAsOwner(scorecardRow(tenantId, blueprintId)), 'the first');
    await expectViolation(
      insertAsOwner(scorecardRow(tenantId, blueprintId)),
      UNIQUE_VIOLATION,
      'catalog_scorecard_identifier_uq',
    );
    await expectInserted(
      insertAsOwner(scorecardRow(tenantId, blueprintId, { identifier: 'another' })),
      'another identifier',
    );
    await expectInserted(
      insertAsOwner(scorecardRow(tenantId, await seedBlueprint(await appPool(), tenantId))),
      'the same one in another blueprint',
    );
    await expectInserted(
      insertAsOwner(scorecardRow(other.tenantId, other.blueprintId)),
      'the same one in another tenant',
    );
  });

  it('an identifier has 1 to 100 characters', async () => {
    const { tenantId, blueprintId } = await seedTenant();
    for (const identifier of ['x', 'x'.repeat(100)]) {
      await expectInserted(
        insertAsOwner(scorecardRow(tenantId, blueprintId, { identifier })),
        `${String(identifier.length)} characters`,
      );
    }
    for (const identifier of ['', 'x'.repeat(101)]) {
      await expectViolation(
        insertAsOwner(scorecardRow(tenantId, blueprintId, { identifier })),
        CHECK_VIOLATION,
        'catalog_scorecard_identifier_check',
      );
    }
  });

  it.each(['created_by_type', 'updated_by_type'])(
    '%s accepts the four actor types only',
    async (column) => {
      const { tenantId, blueprintId } = await seedTenant();
      for (const type of ['user', 'agent', 'integration', 'system']) {
        await expectInserted(
          insertAsOwner(scorecardRow(tenantId, blueprintId, { identifier: type, [column]: type })),
          type,
        );
      }
      await expectViolation(
        insertAsOwner(scorecardRow(tenantId, blueprintId, { [column]: 'robot' })),
        CHECK_VIOLATION,
        `catalog_scorecard_${column}_check`,
      );
    },
  );

  it('refuses a blueprint that does not exist, and one of another tenant', async () => {
    const foreign = await seedTenant();
    for (const blueprintId of [randomUUID(), foreign.blueprintId]) {
      await expectViolation(
        insertAsOwner(scorecardRow(newTenantId(), blueprintId)),
        FOREIGN_KEY_VIOLATION,
        'catalog_scorecard_blueprint_fk',
      );
    }
  });

  it('deleting a blueprint deletes its scorecards, and no other', async () => {
    const app = await appPool();
    const { tenantId, blueprintId: deleted } = await seedTenant();
    const kept = await seedBlueprint(app, tenantId);
    for (const blueprintId of [deleted, kept]) {
      for (const identifier of ['one', 'two']) {
        await expectInserted(
          insertRow(app, tenantId, TABLE, scorecardRow(tenantId, blueprintId, { identifier })),
          identifier,
        );
      }
    }
    expect(
      await attempt(app, tenantId, 'delete from catalog_blueprint where id = $1', [deleted]),
    ).toMatchObject({ code: undefined, rowCount: 1 });
    expect(await ownerRows(tenantId)).toMatchObject([
      { blueprint_id: kept },
      { blueprint_id: kept },
    ]);
  });
});

describe('isolation and roles of catalog_scorecard (012 task 3.1; design D7)', () => {
  /** A tenant with one scorecard, and that row as the owner reads it. */
  async function seedVictim(): Promise<{ tenantId: string; rows: unknown[] }> {
    const { tenantId, blueprintId } = await seedTenant();
    await expectInserted(insertAsOwner(scorecardRow(tenantId, blueprintId)), 'the row');
    const rows = await ownerRows(tenantId);
    expect(rows).toHaveLength(1);
    return { tenantId, rows };
  }

  it('has row-level security enabled and forced', async () => {
    expect(await shapeOf(await getOwnerPool())).toMatchObject({
      security: [{ enabled: true, forced: true }],
    });
  });

  it('tayzu_app may read and write, tayzu_purge may read and delete, and no other role has a grant', async () => {
    const { rows } = await (
      await getOwnerPool()
    ).query<Row>(
      `select case when a.grantee = 0 then 'public' else a.grantee::regrole::text end as grantee,
              array_agg(a.privilege_type::text order by a.privilege_type::text) as privileges
         from pg_class c, aclexplode(c.relacl) a
        where c.oid = to_regclass('public.' || $1) and a.grantee <> c.relowner
        group by 1 order by 1`,
      [TABLE],
    );
    expect(rows).toEqual([
      { grantee: 'tayzu_app', privileges: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'] },
      { grantee: 'tayzu_purge', privileges: ['DELETE', 'SELECT'] },
    ]);
  });

  describe.each([
    { who: 'with no tenant', actsAs: () => undefined },
    { who: 'as another tenant', actsAs: newTenantId },
  ])('tayzu_app $who', ({ actsAs }) => {
    it('sees no scorecard of a tenant, and cannot insert, change or delete one', async () => {
      const app = await appPool();
      const victim = await seedVictim();
      const all = await attempt(app, actsAs(), `select * from ${TABLE}`);
      expect(all, 'no filter at all').toMatchObject({ code: undefined, rows: [] });

      // A tenant with a blueprint and no scorecard, so that only the policy can refuse the insert.
      const empty = await seedTenant();
      const row = scorecardRow(empty.tenantId, empty.blueprintId);
      expect((await insertRow(app, actsAs(), TABLE, row)).code).toBe(INSUFFICIENT_PRIVILEGE);
      expect(await ownerRows(empty.tenantId), 'nothing was inserted').toEqual([]);

      for (const statement of [`update ${TABLE} set version = 99`, `delete from ${TABLE}`]) {
        const outcome = await attempt(app, actsAs(), `${statement} where tenant_id = $1`, [
          victim.tenantId,
        ]);
        expect(outcome, statement).toMatchObject({ code: undefined, rowCount: 0 });
      }
      expect(await ownerRows(victim.tenantId), 'the row is unchanged').toEqual(victim.rows);
    });
  });

  it('tayzu_app reads, changes and deletes its own, and cannot move it to another tenant', async () => {
    const app = await appPool();
    const { tenantId, rows } = await seedVictim();
    const read = await attempt(app, tenantId, `select tenant_id from ${TABLE}`);
    expect(read.rows).toEqual([{ tenant_id: tenantId }]);

    const moved = await attempt(app, tenantId, `update ${TABLE} set tenant_id = $1`, [
      newTenantId(),
    ]);
    expect(moved.code).toBe(INSUFFICIENT_PRIVILEGE);
    expect(await ownerRows(tenantId)).toEqual(rows);

    const updated = await attempt(app, tenantId, `update ${TABLE} set version = 2`);
    expect(updated).toMatchObject({ code: undefined, rowCount: 1 });
    expect(await ownerRows(tenantId)).toMatchObject([{ version: 2 }]);

    const deleted = await attempt(app, tenantId, `delete from ${TABLE}`);
    expect(deleted).toMatchObject({ code: undefined, rowCount: 1 });
    expect(await ownerRows(tenantId)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The files, and up, down and up again.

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

async function endQuietly(pool: Pool): Promise<void> {
  pool.on('error', () => {
    // Expected only during teardown.
  });
  await pool.end();
}

async function applyUp(pool: Pool): Promise<void> {
  const text = await readFile(join(MIGRATIONS_DIR, `${TAG}.sql`), 'utf8');
  for (const statement of text.split('--> statement-breakpoint')) await pool.query(statement);
}

async function applyDown(pool: Pool, tag = TAG): Promise<void> {
  await pool.query(await readFile(join(MIGRATIONS_DIR, 'down', `${tag}.down.sql`), 'utf8'));
}

describe('the migration file 0024 (012 task 3.1; design D7)', () => {
  let admin: Pool;
  let scratch: { readonly name: string; readonly pool: Pool } | undefined;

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
    const name = `tayzu_scorecards_${randomUUID().replaceAll('-', '')}`;
    await admin.query(`create database ${escapeIdentifier(name)}`);
    scratch = { name, pool: new Pool({ connectionString: scratchDatabaseUrl(name), max: 2 }) };
    await runMigrations(scratch.pool);
    for (const tag of NEXT_TAGS) await applyDown(scratch.pool, tag);
  }, 120_000);

  afterAll(async () => {
    if (scratch !== undefined) {
      await endQuietly(scratch.pool);
      await admin.query(`drop database if exists ${escapeIdentifier(scratch.name)} with (force)`);
    }
    await endQuietly(admin);
  }, 60_000);

  it('follows 0023 in the journal', async () => {
    const { entries } = JSON.parse(
      await readFile(join(MIGRATIONS_DIR, 'meta', '_journal.json'), 'utf8'),
    ) as { entries: { idx: number; when: number; tag: string }[] };
    const [previous, current] = entries.slice(23, 25);
    expect([previous?.tag, current?.tag]).toEqual(['0023_workflow_approvals', TAG]);
    expect(current?.idx).toBe(24);
    // drizzle applies only an entry newer than the last one applied.
    expect(current?.when).toBeGreaterThan(previous?.when ?? Number.MAX_SAFE_INTEGER);
  });

  it('the down file removes the table and keeps the catalog, and the up file gives the same schema back', async () => {
    if (scratch === undefined) throw new Error('the scratch database was not created');
    const { pool } = scratch;
    const tenantId = newTenantId();
    const blueprintId = await seedBlueprint(pool, tenantId);
    const migrated = await shapeOf(pool);
    expect(migrated).toMatchObject({ columns: EXPECTED_COLUMNS });
    await expectInserted(
      insertRow(pool, tenantId, TABLE, scorecardRow(tenantId, blueprintId)),
      'a scorecard',
    );

    await applyDown(pool);
    expect(await columnsOf(pool), 'after down').toEqual({});
    const kept = await pool.query('select id from catalog_blueprint where tenant_id = $1', [
      tenantId,
    ]);
    expect(kept.rows, 'the blueprint stays').toEqual([{ id: blueprintId }]);

    await applyUp(pool);
    expect(await shapeOf(pool), 'the same schema as after the first up').toEqual(migrated);
  }, 60_000);
});
