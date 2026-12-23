/**
 * Integration test for tasks 4.3 and 4.4 of 047-catalog-ui-customization
 * (migrations `0019_blueprint_display_order` and `0020_catalog_customization`,
 * Checkpoint 3; design D1, D4, D5, D6 and SEC14).
 *
 * - 4.3: the columns, checks, keys and foreign keys of the three tables, the
 *   cascade of a deleted blueprint, and up, down and up again of both files on
 *   a private scratch database.
 * - 4.4: row-level security (enabled and forced) and what `tayzu_app` may do
 *   on each table, with no tenant, for another tenant and for its own.
 *
 * What `tayzu_purge` and the other roles may do on the three tables is in
 * `tenant-deletion-grants.int.test.ts`; the exact grants of `tayzu_app` are
 * also in `roles.int.test.ts`.
 *
 * `getTestDatabase()` runs as `tayzu_app`; `getOwnerPool()` bypasses row-level
 * security, so it checks constraints and reads back what really happened.
 * Every id is random per run and nothing is truncated.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { escapeIdentifier, Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getOwnerPool, getTestDatabase } from './harness.js';
import { runMigrations } from './index.js';

const LAYOUT = 'catalog_blueprint_layout';
const VIEW = 'catalog_saved_view';
const APPEARANCE = 'catalog_organization_appearance';
const TABLES = [LAYOUT, VIEW, APPEARANCE] as const;
type Table = (typeof TABLES)[number];

const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';
const CHECK_VIOLATION = '23514';
const INSUFFICIENT_PRIVILEGE = '42501';

const DISPLAY_ORDER_TAG = '0019_blueprint_display_order';
const CUSTOMIZATION_TAG = '0020_catalog_customization';
const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));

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

async function insertAsOwner(table: Table, row: Row): Promise<Outcome> {
  return insertRow(await getOwnerPool(), undefined, table, row);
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

// ---------------------------------------------------------------------------
// Rows.

const NOW = new Date('2026-12-22T10:00:00.000Z');
const UPDATED = { updated_at: NOW, updated_by_type: 'user', updated_by_id: 'user-1' };

function layoutRow(tenantId: string, blueprintId: string, overrides: Row = {}): Row {
  return {
    tenant_id: tenantId,
    blueprint_id: blueprintId,
    layout: '{}',
    version: 1,
    ...UPDATED,
    ...overrides,
  };
}

/** A shared view unless `overrides` names an owner. */
function viewRow(tenantId: string, blueprintId: string, overrides: Row = {}): Row {
  return {
    id: randomUUID(),
    tenant_id: tenantId,
    blueprint_id: blueprintId,
    owner_type: null,
    owner_id: null,
    name: 'My view',
    config: '{}',
    version: 1,
    created_at: NOW,
    created_by_type: 'user',
    created_by_id: 'user-1',
    ...UPDATED,
    ...overrides,
  };
}

function appearanceRow(tenantId: string, overrides: Row = {}): Row {
  return {
    tenant_id: tenantId,
    display_name: 'Acme',
    icon: 'rocket',
    banner: '{}',
    version: 1,
    ...UPDATED,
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
      version: 1,
      created_at: NOW,
      created_by_type: 'user',
      created_by_id: 'user-1',
      ...UPDATED,
    }),
    'a blueprint is seeded',
  );
  return id;
}

function rowFor(table: Table, tenantId: string, blueprintId: string): Row {
  if (table === LAYOUT) return layoutRow(tenantId, blueprintId);
  if (table === VIEW) return viewRow(tenantId, blueprintId);
  return appearanceRow(tenantId);
}

/** Every row of `tenantId` in `table`, as JSON, through the owner pool. */
async function ownerRows(table: Table, tenantId: string): Promise<unknown[]> {
  const { rows } = await (
    await getOwnerPool()
  ).query<{ row: unknown }>(
    `select to_jsonb(t) as row from ${table} t where tenant_id = $1 order by to_jsonb(t)::text`,
    [tenantId],
  );
  return rows.map(({ row }) => row);
}

// ---------------------------------------------------------------------------
// The shape of a table, from the catalog.

/** Column name to its type, with `not null` where it applies. */
async function columnsOf(pool: Pool, table: string): Promise<Record<string, string>> {
  const { rows } = await pool.query<{ name: string; type: string }>(
    `select a.attname::text as name,
            format_type(a.atttypid, a.atttypmod)
              || case when a.attnotnull then ' not null' else '' end as type
       from pg_attribute a
      where a.attrelid = to_regclass('public.' || $1)
        and a.attnum > 0 and not a.attisdropped
      order by a.attname`,
    [table],
  );
  return Object.fromEntries(rows.map(({ name, type }) => [name, type]));
}

/** Everything the two migrations define: columns, constraints, security, policies and grants. */
async function shapeOf(pool: Pool): Promise<Record<string, unknown>> {
  const shape: Record<string, unknown> = {};
  for (const table of ['catalog_blueprint', ...TABLES]) {
    const constraints = await pool.query<Row>(
      `select conname::text as name, pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conrelid = to_regclass('public.' || $1) and contype <> 'n'
        order by conname`,
      [table],
    );
    const security = await pool.query<Row>(
      `select relrowsecurity as enabled, relforcerowsecurity as forced
         from pg_class where oid = to_regclass('public.' || $1)`,
      [table],
    );
    const policies = await pool.query<Row>(
      `select policyname::text as name, permissive, roles::text as roles, cmd, qual, with_check
         from pg_policies where schemaname = 'public' and tablename = $1 order by policyname`,
      [table],
    );
    const grants = await pool.query<Row>(
      `select a.grantee::regrole::text as grantee, a.privilege_type::text as privilege
         from pg_class c, aclexplode(c.relacl) a
        where c.oid = to_regclass('public.' || $1)
        order by 1, 2`,
      [table],
    );
    shape[table] = {
      columns: await columnsOf(pool, table),
      constraints: constraints.rows,
      security: security.rows,
      policies: policies.rows,
      grants: grants.rows,
    };
  }
  return shape;
}

const UPDATED_COLUMNS = {
  updated_at: 'timestamp with time zone not null',
  updated_by_type: 'text not null',
  updated_by_id: 'text not null',
};

const EXPECTED_COLUMNS: Readonly<Record<Table, Readonly<Record<string, string>>>> = {
  [LAYOUT]: {
    tenant_id: 'text not null',
    blueprint_id: 'uuid not null',
    layout: 'jsonb not null',
    version: 'integer not null',
    ...UPDATED_COLUMNS,
  },
  [VIEW]: {
    id: 'uuid not null',
    tenant_id: 'text not null',
    blueprint_id: 'uuid not null',
    owner_type: 'text',
    owner_id: 'text',
    name: 'text not null',
    config: 'jsonb not null',
    version: 'integer not null',
    created_at: 'timestamp with time zone not null',
    created_by_type: 'text not null',
    created_by_id: 'text not null',
    ...UPDATED_COLUMNS,
  },
  [APPEARANCE]: {
    tenant_id: 'text not null',
    display_name: 'text',
    icon: 'text',
    banner: 'jsonb',
    version: 'integer not null',
    ...UPDATED_COLUMNS,
  },
};

const ACTOR_TYPES = ['user', 'agent', 'integration', 'system'];

// ---------------------------------------------------------------------------

describe('the customization tables (047 task 4.3; design D4, D5, D6)', () => {
  it.each(TABLES)('%s has exactly the columns of the design', async (table) => {
    expect(await columnsOf(await getOwnerPool(), table)).toEqual(EXPECTED_COLUMNS[table]);
  });

  it('catalog_blueprint has a nullable display_order jsonb column (D1)', async () => {
    const columns = await columnsOf(await getOwnerPool(), 'catalog_blueprint');
    expect(columns).toMatchObject({ display_order: 'jsonb' });
  });

  describe(LAYOUT, () => {
    it('holds at most one layout per blueprint', async () => {
      const tenantId = newTenantId();
      const blueprintId = await seedBlueprint(await appPool(), tenantId);
      await expectInserted(insertAsOwner(LAYOUT, layoutRow(tenantId, blueprintId)), 'the first');
      await expectViolation(
        insertAsOwner(LAYOUT, layoutRow(tenantId, blueprintId)),
        UNIQUE_VIOLATION,
        'catalog_blueprint_layout_pk',
      );
    });
  });

  describe(VIEW, () => {
    it('a shared name is unique for its blueprint, although its owner is null', async () => {
      const tenantId = newTenantId();
      const blueprintId = await seedBlueprint(await appPool(), tenantId);
      const otherBlueprintId = await seedBlueprint(await appPool(), tenantId);
      await expectInserted(insertAsOwner(VIEW, viewRow(tenantId, blueprintId)), 'the first');
      await expectViolation(
        insertAsOwner(VIEW, viewRow(tenantId, blueprintId)),
        UNIQUE_VIOLATION,
        'catalog_saved_view_name_uq',
      );
      await expectInserted(
        insertAsOwner(VIEW, viewRow(tenantId, blueprintId, { name: 'Another' })),
        'another shared name',
      );
      await expectInserted(
        insertAsOwner(VIEW, viewRow(tenantId, otherBlueprintId)),
        'the same shared name on another blueprint',
      );
    });

    it('a personal name is unique for its owner and blueprint only', async () => {
      const tenantId = newTenantId();
      const blueprintId = await seedBlueprint(await appPool(), tenantId);
      const mine = { owner_type: 'user', owner_id: 'user-1' };
      await expectInserted(insertAsOwner(VIEW, viewRow(tenantId, blueprintId)), 'a shared view');
      await expectInserted(insertAsOwner(VIEW, viewRow(tenantId, blueprintId, mine)), 'mine');
      await expectViolation(
        insertAsOwner(VIEW, viewRow(tenantId, blueprintId, mine)),
        UNIQUE_VIOLATION,
        'catalog_saved_view_name_uq',
      );
      await expectInserted(
        insertAsOwner(VIEW, viewRow(tenantId, blueprintId, { ...mine, owner_id: 'user-2' })),
        'the same name of another person',
      );
      await expectInserted(
        insertAsOwner(VIEW, viewRow(tenantId, blueprintId, { ...mine, owner_type: 'agent' })),
        'the same name and id of another actor type',
      );
    });

    it.each([
      { half: 'a type with no id', owner: { owner_type: 'user', owner_id: null } },
      { half: 'an id with no type', owner: { owner_type: null, owner_id: 'user-1' } },
    ])('refuses half an owner: $half', async ({ owner }) => {
      const tenantId = newTenantId();
      const blueprintId = await seedBlueprint(await appPool(), tenantId);
      await expectViolation(
        insertAsOwner(VIEW, viewRow(tenantId, blueprintId, owner)),
        CHECK_VIOLATION,
        'catalog_saved_view_owner_check',
      );
    });

    it('a name has 1 to 80 characters', async () => {
      const tenantId = newTenantId();
      const blueprintId = await seedBlueprint(await appPool(), tenantId);
      for (const name of ['x', 'é'.repeat(80)]) {
        await expectInserted(
          insertAsOwner(VIEW, viewRow(tenantId, blueprintId, { name })),
          `${String(name.length)} characters`,
        );
      }
      for (const name of ['', 'x'.repeat(81)]) {
        await expectViolation(
          insertAsOwner(VIEW, viewRow(tenantId, blueprintId, { name })),
          CHECK_VIOLATION,
          'catalog_saved_view_name_check',
        );
      }
    });
  });

  describe(APPEARANCE, () => {
    it('holds at most one appearance per tenant, and needs no blueprint', async () => {
      const tenantId = newTenantId();
      await expectInserted(insertAsOwner(APPEARANCE, appearanceRow(tenantId)), 'the first');
      await expectViolation(
        insertAsOwner(APPEARANCE, appearanceRow(tenantId)),
        UNIQUE_VIOLATION,
        'catalog_organization_appearance_pkey',
      );
    });

    it('the display name, the icon and the banner are optional', async () => {
      const empty = { display_name: null, icon: null, banner: null };
      await expectInserted(
        insertAsOwner(APPEARANCE, appearanceRow(newTenantId(), empty)),
        'an empty appearance',
      );
    });

    it.each([
      {
        column: 'display_name',
        constraint: 'catalog_organization_appearance_display_name_check',
      },
      { column: 'icon', constraint: 'catalog_organization_appearance_icon_check' },
    ])('$column has 1 to 64 characters', async ({ column, constraint }) => {
      for (const value of ['x', 'é'.repeat(64)]) {
        await expectInserted(
          insertAsOwner(APPEARANCE, appearanceRow(newTenantId(), { [column]: value })),
          `${String(value.length)} characters`,
        );
      }
      for (const value of ['', 'x'.repeat(65)]) {
        await expectViolation(
          insertAsOwner(APPEARANCE, appearanceRow(newTenantId(), { [column]: value })),
          CHECK_VIOLATION,
          constraint,
        );
      }
    });
  });

  it.each([
    { table: LAYOUT, column: 'updated_by_type', extra: {} },
    { table: VIEW, column: 'created_by_type', extra: {} },
    { table: VIEW, column: 'updated_by_type', extra: {} },
    { table: VIEW, column: 'owner_type', extra: { owner_id: 'user-1' } },
    { table: APPEARANCE, column: 'updated_by_type', extra: {} },
  ] as const)(
    '$table.$column accepts the four actor types only',
    async ({ table, column, extra }) => {
      const pool = await appPool();
      for (const type of ACTOR_TYPES) {
        const tenantId = newTenantId();
        const row = rowFor(table, tenantId, await seedBlueprint(pool, tenantId));
        await expectInserted(insertAsOwner(table, { ...row, ...extra, [column]: type }), type);
      }
      const tenantId = newTenantId();
      const row = rowFor(table, tenantId, await seedBlueprint(pool, tenantId));
      await expectViolation(
        insertAsOwner(table, { ...row, ...extra, [column]: 'robot' }),
        CHECK_VIOLATION,
        `${table}_${column}_check`,
      );
    },
  );

  it.each([
    { table: LAYOUT, constraint: 'catalog_blueprint_layout_blueprint_fk' },
    { table: VIEW, constraint: 'catalog_saved_view_blueprint_fk' },
  ] as const)(
    '$table refuses a blueprint that does not exist, and one of another tenant',
    async ({ table, constraint }) => {
      const tenantId = newTenantId();
      const foreign = await seedBlueprint(await appPool(), newTenantId());
      for (const blueprintId of [randomUUID(), foreign]) {
        await expectViolation(
          insertAsOwner(table, rowFor(table, tenantId, blueprintId)),
          FOREIGN_KEY_VIOLATION,
          constraint,
        );
      }
    },
  );

  it('deleting a blueprint deletes its layout and views, and the appearance stays', async () => {
    const app = await appPool();
    const tenantId = newTenantId();
    const deleted = await seedBlueprint(app, tenantId);
    const kept = await seedBlueprint(app, tenantId);
    for (const blueprintId of [deleted, kept]) {
      await expectInserted(
        insertRow(app, tenantId, LAYOUT, layoutRow(tenantId, blueprintId)),
        'a layout',
      );
      await expectInserted(
        insertRow(app, tenantId, VIEW, viewRow(tenantId, blueprintId)),
        'a shared view',
      );
      await expectInserted(
        insertRow(
          app,
          tenantId,
          VIEW,
          viewRow(tenantId, blueprintId, { owner_type: 'user', owner_id: 'user-1' }),
        ),
        'a personal view',
      );
    }
    await expectInserted(
      insertRow(app, tenantId, APPEARANCE, appearanceRow(tenantId)),
      'the appearance',
    );
    const appearance = await ownerRows(APPEARANCE, tenantId);

    expect(
      await attempt(app, tenantId, 'delete from catalog_blueprint where id = $1', [deleted]),
    ).toMatchObject({ code: undefined, rowCount: 1 });

    const layouts = await ownerRows(LAYOUT, tenantId);
    expect(layouts, 'only the layout of the other blueprint').toHaveLength(1);
    expect(layouts).toMatchObject([{ blueprint_id: kept }]);
    const views = await ownerRows(VIEW, tenantId);
    expect(views, 'only the views of the other blueprint').toHaveLength(2);
    expect(views).toMatchObject([{ blueprint_id: kept }, { blueprint_id: kept }]);
    expect(await ownerRows(APPEARANCE, tenantId), 'the appearance stays').toEqual(appearance);
  });
});

describe('row-level security and grants of the customization tables (047 task 4.4; SEC14)', () => {
  /** A tenant with one row in `table`, and that row as the owner reads it. */
  async function seedVictim(table: Table): Promise<{ tenantId: string; rows: unknown[] }> {
    const tenantId = newTenantId();
    const blueprintId = await seedBlueprint(await appPool(), tenantId);
    await expectInserted(insertAsOwner(table, rowFor(table, tenantId, blueprintId)), 'the row');
    const rows = await ownerRows(table, tenantId);
    expect(rows).toHaveLength(1);
    return { tenantId, rows };
  }

  /** Reached no row: refused for lack of a privilege or a policy, or zero rows touched. */
  function expectNothingTouched(outcome: Outcome, label: string): void {
    expect([undefined, INSUFFICIENT_PRIVILEGE], label).toContain(outcome.code);
    expect(outcome.rowCount, label).toBe(0);
  }

  it.each(TABLES)('%s has row-level security enabled and forced', async (table) => {
    const { rows } = await (
      await getOwnerPool()
    ).query<Row>(
      `select relrowsecurity as enabled, relforcerowsecurity as forced
         from pg_class where oid = to_regclass('public.' || $1)`,
      [table],
    );
    expect(rows).toEqual([{ enabled: true, forced: true }]);
  });

  describe.each([
    { who: 'with no tenant', actsAs: () => undefined },
    { who: 'as another tenant', actsAs: newTenantId },
  ])('tayzu_app $who', ({ actsAs }) => {
    it.each(TABLES)("sees no row of a tenant's %s", async (table) => {
      const victim = await seedVictim(table);
      const all = await attempt(await appPool(), actsAs(), `select * from ${table}`);
      expect(all, 'no filter at all').toMatchObject({ code: undefined, rows: [] });
      const named = await attempt(
        await appPool(),
        actsAs(),
        `select * from ${table} where tenant_id = $1`,
        [victim.tenantId],
      );
      expect(named, 'naming the tenant').toMatchObject({ code: undefined, rows: [] });
    });

    it.each(TABLES)("cannot insert, update or delete a tenant's row in %s", async (table) => {
      const app = await appPool();
      const victim = await seedVictim(table);
      // A tenant with a blueprint and no row, so that only the policy can refuse the insert.
      const empty = newTenantId();
      const row = rowFor(table, empty, await seedBlueprint(app, empty));

      const inserted = await insertRow(app, actsAs(), table, row);
      expect(inserted.code, 'insert').toBe(INSUFFICIENT_PRIVILEGE);
      expect(await ownerRows(table, empty), 'nothing was inserted').toEqual([]);

      const updated = await attempt(
        app,
        actsAs(),
        `update ${table} set version = 99 where tenant_id = $1`,
        [victim.tenantId],
      );
      expectNothingTouched(updated, 'update');
      const deleted = await attempt(app, actsAs(), `delete from ${table} where tenant_id = $1`, [
        victim.tenantId,
      ]);
      expectNothingTouched(deleted, 'delete');
      expect(await ownerRows(table, victim.tenantId), 'the row is unchanged').toEqual(victim.rows);
    });
  });

  it.each(TABLES)('tayzu_app reads and changes its own row in %s', async (table) => {
    const app = await appPool();
    const own = await seedVictim(table);
    const read = await attempt(app, own.tenantId, `select tenant_id from ${table}`);
    expect(read.rows).toEqual([{ tenant_id: own.tenantId }]);
    const updated = await attempt(app, own.tenantId, `update ${table} set version = 2`);
    expect(updated).toMatchObject({ code: undefined, rowCount: 1 });
    expect(await ownerRows(table, own.tenantId)).toMatchObject([{ version: 2 }]);
  });

  it.each(TABLES)('tayzu_app cannot move its own row of %s to another tenant', async (table) => {
    const own = await seedVictim(table);
    const moved = await attempt(
      await appPool(),
      own.tenantId,
      `update ${table} set tenant_id = $1`,
      [newTenantId()],
    );
    expect(moved.code).toBe(INSUFFICIENT_PRIVILEGE);
    expect(await ownerRows(table, own.tenantId)).toEqual(own.rows);
  });

  it.each([LAYOUT, VIEW] as const)('tayzu_app can delete its own row in %s', async (table) => {
    const own = await seedVictim(table);
    const deleted = await attempt(await appPool(), own.tenantId, `delete from ${table}`);
    expect(deleted).toMatchObject({ code: undefined, rowCount: 1 });
    expect(await ownerRows(table, own.tenantId)).toEqual([]);
  });

  it(`tayzu_app has no DELETE on ${APPEARANCE}, not even for its own row`, async () => {
    const own = await seedVictim(APPEARANCE);
    const deleted = await attempt(await appPool(), own.tenantId, `delete from ${APPEARANCE}`);
    expect(deleted.code).toBe(INSUFFICIENT_PRIVILEGE);
    expect(await ownerRows(APPEARANCE, own.tenantId)).toEqual(own.rows);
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

async function applyUp(pool: Pool, tag: string): Promise<void> {
  const text = await readFile(join(MIGRATIONS_DIR, `${tag}.sql`), 'utf8');
  for (const statement of text.split('--> statement-breakpoint')) await pool.query(statement);
}

async function applyDown(pool: Pool, tag: string): Promise<void> {
  await pool.query(await readFile(join(MIGRATIONS_DIR, 'down', `${tag}.down.sql`), 'utf8'));
}

async function readMeta(name: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(MIGRATIONS_DIR, 'meta', name), 'utf8')) as Record<
    string,
    unknown
  >;
}

describe('the migration files 0019 and 0020 (047 task 4.3; design, Migration Plan)', () => {
  it('follow 0018 in the journal, in order', async () => {
    const { entries } = (await readMeta('_journal.json')) as {
      entries: { idx: number; when: number; tag: string }[];
    };
    const [previous, displayOrder, customization] = entries.slice(18, 21);
    expect([previous?.tag, displayOrder?.tag, customization?.tag]).toEqual([
      '0018_rate_limit_prune_role',
      DISPLAY_ORDER_TAG,
      CUSTOMIZATION_TAG,
    ]);
    expect(displayOrder?.idx).toBe(19);
    expect(customization?.idx).toBe(20);
    // drizzle applies only an entry newer than the last one applied.
    expect(displayOrder?.when).toBeGreaterThan(previous?.when ?? Number.MAX_SAFE_INTEGER);
    expect(customization?.when).toBeGreaterThan(displayOrder?.when ?? Number.MAX_SAFE_INTEGER);
  });

  describe('up, down and up again on a private scratch database', () => {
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
      const name = `tayzu_customization_${randomUUID().replaceAll('-', '')}`;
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

    it('the down files remove the tables and the column and keep the catalog, and the up files give the same schema back', async () => {
      if (scratch === undefined) throw new Error('the scratch database was not created');
      const { pool } = scratch;
      const tenantId = newTenantId();
      const blueprintId = await seedBlueprint(pool, tenantId);
      const migrated = await shapeOf(pool);
      for (const table of TABLES) {
        expect(await columnsOf(pool, table), `${table} after up`).toEqual(EXPECTED_COLUMNS[table]);
        await expectInserted(
          insertRow(pool, tenantId, table, rowFor(table, tenantId, blueprintId)),
          `a row in ${table}`,
        );
      }

      await applyDown(pool, CUSTOMIZATION_TAG);
      for (const table of TABLES) {
        expect(await columnsOf(pool, table), `${table} after down`).toEqual({});
      }
      expect(await columnsOf(pool, 'catalog_blueprint')).toHaveProperty('display_order');

      await applyDown(pool, DISPLAY_ORDER_TAG);
      expect(await columnsOf(pool, 'catalog_blueprint')).not.toHaveProperty('display_order');
      const kept = await pool.query('select id from catalog_blueprint where tenant_id = $1', [
        tenantId,
      ]);
      expect(kept.rows, 'the blueprint stays').toEqual([{ id: blueprintId }]);

      await applyUp(pool, DISPLAY_ORDER_TAG);
      await applyUp(pool, CUSTOMIZATION_TAG);
      expect(await shapeOf(pool), 'the same schema as after the first up').toEqual(migrated);
    }, 60_000);
  });
});
