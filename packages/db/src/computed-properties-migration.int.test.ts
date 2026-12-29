/**
 * Integration test for task 2.3 of 011-catalog-advanced-properties (migration
 * `0027_computed_properties`, Checkpoint 3; design D8): the definitions of a blueprint, the stored
 * calculations of an entity and their cursor, the isolation by tenant, what each role may do, the
 * cascade, and up, down and up again.
 *
 * What `tayzu_purge` deletes for a due tenant is in `tenant-deletion-grants.int.test.ts`. Every id
 * is random and nothing is truncated.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  app,
  attempt,
  createScratch,
  expectCode,
  expectDone,
  FOREIGN_KEY_VIOLATION,
  insert,
  INSUFFICIENT_PRIVILEGE,
  OWNER,
  reachOf,
  schemaOf,
  UNIQUE_VIOLATION,
  type Actor,
  type Reach,
  type Row,
  type SchemaPart,
  type Scratch,
} from './__fixtures__/schema-probe.js';
import { getOwnerPool, getTestDatabase } from './harness.js';

const TAG = '0027_computed_properties';
const BLUEPRINT = 'catalog_blueprint';
const ENTITY = 'catalog_entity';
const CALCULATION = 'catalog_entity_calculation';
const CURSOR = 'catalog_calculation_cursor';
const TABLES = [CALCULATION, CURSOR] as const;
type Table = (typeof TABLES)[number];

const WORKER: Actor = { role: 'workflows' };

const EXPECTED_COLUMNS: Record<Table, Record<string, string>> = {
  [CALCULATION]: {
    tenant_id: 'text not null',
    entity_id: 'uuid not null',
    entity_version: 'integer not null',
    basis: 'text not null',
    results: 'jsonb not null',
    computed_at: 'timestamp with time zone not null',
  },
  [CURSOR]: {
    tenant_id: 'text not null',
    last_seq: 'bigint not null',
    passes: 'jsonb not null',
    next_at: 'timestamp with time zone not null',
  },
};

// ---------------------------------------------------------------------------
// Rows.

const NOW = new Date('2026-12-29T10:00:00.000Z');
const WRITTEN = {
  version: 1,
  created_at: NOW,
  created_by_type: 'user',
  created_by_id: 'user-1',
  updated_at: NOW,
  updated_by_type: 'user',
  updated_by_id: 'user-1',
};

const newTenantId = (): string => `tenant-${randomUUID()}`;

/** A tenant with a blueprint and an entity of it. */
interface Parent {
  readonly tenantId: string;
  readonly blueprintId: string;
  readonly entityId: string;
}

async function seed(table: string, row: Row, pool?: Pool): Promise<void> {
  expectDone(await insert(OWNER, table, row, pool), `${table} is seeded`);
}

async function seedEntity(tenantId: string, blueprintId: string, pool?: Pool): Promise<string> {
  const id = randomUUID();
  const row = { id, tenant_id: tenantId, blueprint_id: blueprintId, identifier: id, title: 'API' };
  await seed(ENTITY, { ...row, spec_properties: '{}', generation: 1, ...WRITTEN }, pool);
  return id;
}

async function seedParent(pool?: Pool): Promise<Parent> {
  const tenantId = newTenantId();
  const id = randomUUID();
  const row = { id, tenant_id: tenantId, identifier: `bp-${id}`, title: '{}', schema: '{}' };
  await seed(BLUEPRINT, { ...row, ...WRITTEN }, pool);
  return { tenantId, blueprintId: id, entityId: await seedEntity(tenantId, id, pool) };
}

const rowOf = (table: Table, { tenantId, entityId }: Parent): Row =>
  table === CALCULATION
    ? {
        tenant_id: tenantId,
        entity_id: entityId,
        entity_version: 1,
        basis: 'basis-1',
        results: '{}',
        computed_at: NOW,
      }
    : { tenant_id: tenantId, last_seq: 1, passes: '{}', next_at: NOW };

/** Every row of `tenantId` in `table`, a fixed literal, as the owner reads it. */
async function tenantRows(table: string, tenantId: string, pool?: Pool): Promise<Row[]> {
  const { code, rows } = await attempt(
    OWNER,
    `select to_jsonb(t) as row from ${table} t where tenant_id = $1 order by to_jsonb(t)::text`,
    [tenantId],
    pool,
  );
  expect(code, `${table} is read`).toBeUndefined();
  return rows.map(({ row }) => row as Row);
}

/** Column name to its type, with `not null` where it applies. */
async function columnsOf(table: string): Promise<Record<string, string>> {
  const { rows } = await attempt(
    OWNER,
    `select a.attname::text as name,
            format_type(a.atttypid, a.atttypmod)
              || case when a.attnotnull then ' not null' else '' end as type
       from pg_attribute a
      where a.attrelid = to_regclass('public.' || $1) and a.attnum > 0 and not a.attisdropped`,
    [table],
  );
  return Object.fromEntries(rows.map(({ name, type }) => [String(name), String(type)]));
}

beforeAll(async () => {
  await getTestDatabase();
}, 120_000);

// ---------------------------------------------------------------------------

describe('the tables of the computed properties (011 task 2.3; design D8)', () => {
  it.each(TABLES)('%s has exactly the columns of the design', async (table) => {
    expect(await columnsOf(table)).toEqual(EXPECTED_COLUMNS[table]);
  });

  it('a blueprint has its computed properties, which can be null', async () => {
    expect(await columnsOf(BLUEPRINT)).toMatchObject({ computed: 'jsonb' });
    const { tenantId } = await seedParent();
    expect(await tenantRows(BLUEPRINT, tenantId)).toMatchObject([{ computed: null }]);
  });

  it('each table has its primary key, and a calculation goes with its entity', async () => {
    const parts = await schemaOf(await getOwnerPool());
    const definitionsOf = (table: string): string =>
      parts
        .filter(({ object }) => object === table)
        .map(({ definition }) => definition)
        .join('\n');
    expect(definitionsOf(CALCULATION)).toContain('PRIMARY KEY (tenant_id, entity_id)');
    expect(definitionsOf(CALCULATION)).toContain(
      'FOREIGN KEY (tenant_id, entity_id) REFERENCES catalog_entity(tenant_id, id) ON DELETE CASCADE',
    );
    expect(definitionsOf(CURSOR)).toContain('PRIMARY KEY (tenant_id)');
  });

  it.each(TABLES)('%s refuses a second row with the same key', async (table) => {
    const parent = await seedParent();
    await seed(table, rowOf(table, parent));
    expectCode(await insert(OWNER, table, rowOf(table, parent)), UNIQUE_VIOLATION, table);
  });

  it('refuses an entity that does not exist, and one of another tenant', async () => {
    const parent = await seedParent();
    const foreign = await seedParent();
    for (const entityId of [randomUUID(), foreign.entityId]) {
      const refused = await insert(OWNER, CALCULATION, rowOf(CALCULATION, { ...parent, entityId }));
      expectCode(refused, FOREIGN_KEY_VIOLATION, entityId);
    }
  });

  it('deleting an entity, as tayzu_app, deletes its calculation, and no other', async () => {
    const parent = await seedParent();
    const { tenantId, blueprintId, entityId } = parent;
    const otherId = await seedEntity(tenantId, blueprintId);
    await seed(CALCULATION, rowOf(CALCULATION, parent));
    await seed(CALCULATION, rowOf(CALCULATION, { ...parent, entityId: otherId }));
    await seed(CURSOR, rowOf(CURSOR, parent));

    const deleted = await attempt(app(tenantId), `delete from ${ENTITY} where id = $1`, [entityId]);
    expectDone(deleted, 'the entity is deleted');

    expect(await tenantRows(CALCULATION, tenantId)).toMatchObject([{ entity_id: otherId }]);
    expect(await tenantRows(CURSOR, tenantId), 'the cursor stays').toHaveLength(1);
  });
});

describe('isolation and roles (011 task 2.3; design D8)', () => {
  it.each(TABLES)('%s has forced row-level security and exactly its policies', async (table) => {
    const parts = (await schemaOf(await getOwnerPool())).filter(({ object }) => object === table);
    expect(parts.map(({ definition }) => definition)).toContain('security t t');
    const policies = parts
      .filter(({ definition }) => definition.startsWith('policy '))
      .map(({ role, definition }) => `${role}: ${definition.split(' ').slice(1, 4).join(' ')}`);
    expect(policies.sort()).toEqual([
      'tayzu_app: tenant_isolation PERMISSIVE ALL',
      'tayzu_purge: purge_due_delete PERMISSIVE DELETE',
      'tayzu_purge: purge_due_select PERMISSIVE SELECT',
      ...(table === CURSOR ? ['tayzu_workflows: workflows_select PERMISSIVE SELECT'] : []),
    ]);
  });

  it('tayzu_app may read and write, tayzu_purge read and delete, tayzu_workflows only read the cursor, and no other role anything', async () => {
    const pool = await getOwnerPool();
    const expected = (role: string, table: Table): Reach[string] | undefined => {
      const all = Object.keys(EXPECTED_COLUMNS[table]).sort();
      if (role === 'tayzu_app') return { SELECT: all, INSERT: all, UPDATE: all, DELETE: ['*'] };
      if (role === 'tayzu_purge') return { SELECT: all, DELETE: ['*'] };
      return role === 'tayzu_workflows' && table === CURSOR ? { SELECT: all } : undefined;
    };
    for (const role of [
      'tayzu_app',
      'tayzu_auth',
      'tayzu_deletion_admin',
      'tayzu_integrations',
      'tayzu_purge',
      'tayzu_purge_warning',
      'tayzu_rate_limit_prune',
      'tayzu_workflows',
    ]) {
      const reach = await reachOf(pool, role);
      for (const table of TABLES) {
        expect(reach[`public.${table}`], `${role} on ${table}`).toEqual(expected(role, table));
      }
    }
  });

  it('tayzu_workflows reads the cursor of every tenant, and PostgreSQL refuses it the rest', async () => {
    const parents = [await seedParent(), await seedParent()];
    for (const parent of parents) await seed(CURSOR, rowOf(CURSOR, parent));
    const tenants = parents.map(({ tenantId }) => tenantId).sort();
    const read = await attempt(
      WORKER,
      `select tenant_id, last_seq::int as last_seq, passes, next_at from ${CURSOR}
        where tenant_id = any($1::text[]) order by tenant_id`,
      [tenants],
    );
    expect(read.rows).toEqual(
      tenants.map((tenant_id) => ({ tenant_id, last_seq: 1, passes: {}, next_at: NOW })),
    );
    for (const statement of [
      `update ${CURSOR} set last_seq = 2`,
      `delete from ${CURSOR}`,
      `insert into ${CURSOR} (tenant_id, last_seq, passes, next_at) values ('tenant', 1, '{}', now())`,
      `select 1 from ${CALCULATION}`,
      `delete from ${CALCULATION}`,
    ]) {
      expectCode(await attempt(WORKER, statement), INSUFFICIENT_PRIVILEGE, statement);
    }
  });

  describe.each(TABLES)('tayzu_app on %s', (table) => {
    const change = { [CALCULATION]: 'entity_version = 9', [CURSOR]: 'last_seq = 9' }[table];

    it.each([
      { who: 'with no tenant', actsAs: () => app() },
      { who: 'as another tenant', actsAs: () => app(newTenantId()) },
    ])('$who, sees no row, and cannot insert, change or delete one', async ({ actsAs }) => {
      const victim = await seedParent();
      await seed(table, rowOf(table, victim));
      const before = await tenantRows(table, victim.tenantId);
      expect(before).toHaveLength(1);

      const all = await attempt(actsAs(), `select * from ${table}`);
      expect(all, 'no filter at all').toMatchObject({ code: undefined, rows: [] });
      for (const statement of [`update ${table} set ${change}`, `delete from ${table}`]) {
        const outcome = await attempt(actsAs(), `${statement} where tenant_id = $1`, [
          victim.tenantId,
        ]);
        expectDone(outcome, statement, 0);
      }
      expect(await tenantRows(table, victim.tenantId), 'unchanged').toEqual(before);

      // Everything the row references exists, so only the policy can refuse it.
      const target = await seedParent();
      const inserted = await insert(actsAs(), table, rowOf(table, target));
      expectCode(inserted, INSUFFICIENT_PRIVILEGE, 'insert');
      expect(await tenantRows(table, target.tenantId), 'nothing was inserted').toEqual([]);
    });

    it('creates, reads, changes and deletes its own, and cannot move it to another tenant', async () => {
      const parent = await seedParent();
      const own = app(parent.tenantId);
      expectDone(await insert(own, table, rowOf(table, parent)), 'insert');
      const read = await attempt(own, `select tenant_id from ${table}`);
      expect(read.rows).toEqual([{ tenant_id: parent.tenantId }]);

      const before = await tenantRows(table, parent.tenantId);
      const moved = await attempt(own, `update ${table} set tenant_id = $1`, [newTenantId()]);
      expectCode(moved, INSUFFICIENT_PRIVILEGE, 'move');
      expect(await tenantRows(table, parent.tenantId)).toEqual(before);

      expectDone(await attempt(own, `update ${table} set ${change}`), 'update');
      expect(await tenantRows(table, parent.tenantId)).not.toEqual(before);
      expectDone(await attempt(own, `delete from ${table}`), 'delete');
      expect(await tenantRows(table, parent.tenantId)).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------------------

const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));
const read = (...path: string[]): Promise<string> =>
  readFile(join(MIGRATIONS_DIR, ...path), 'utf8');

describe(`the migration ${TAG} (011 task 2.3)`, () => {
  it('follows 0026 in the journal and in the snapshots', async () => {
    const { entries } = JSON.parse(await read('meta', '_journal.json')) as {
      entries: { idx: number; when: number; tag: string }[];
    };
    const [previous, entry] = entries.slice(26, 28);
    expect(entry).toMatchObject({ idx: 27, tag: TAG });
    // drizzle applies only an entry newer than the last one applied.
    expect(entry?.when).toBeGreaterThan(previous?.when ?? Number.MAX_SAFE_INTEGER);
    const snapshot = async (name: string): Promise<Row> =>
      JSON.parse(await read('meta', `${name}_snapshot.json`)) as Row;
    expect((await snapshot('0027')).prevId).toBe((await snapshot('0026')).id);
  });

  describe('on a private scratch database', () => {
    let scratch: Scratch;

    beforeAll(async () => {
      scratch = await createScratch('tayzu_computed_properties');
    }, 120_000);

    afterAll(async () => {
      await scratch.drop();
    }, 60_000);

    it('goes down, keeping the blueprints and the entities, and up again to the same schema', async () => {
      const { pool } = scratch;
      const parent = await seedParent(pool);
      const { tenantId, blueprintId, entityId } = parent;
      for (const table of TABLES) await seed(table, rowOf(table, parent), pool);
      const migrated = await schemaOf(pool);

      await pool.query(await read('down', `${TAG}.down.sql`));

      const isNew = ({ object, definition }: SchemaPart): boolean =>
        (TABLES as readonly string[]).includes(object) ||
        (object === BLUEPRINT && /\bcomputed\b/.test(definition));
      const down = await schemaOf(pool);
      expect(down.filter(isNew), 'nothing new is left').toEqual([]);
      expect(down, 'the rest is as it was').toEqual(migrated.filter((part) => !isNew(part)));
      expect(await tenantRows(BLUEPRINT, tenantId, pool)).toMatchObject([{ id: blueprintId }]);
      expect(await tenantRows(ENTITY, tenantId, pool)).toMatchObject([{ id: entityId }]);

      for (const statement of (await read(`${TAG}.sql`)).split('--> statement-breakpoint')) {
        await pool.query(statement);
      }
      expect(await schemaOf(pool), 'the same schema as after the first up').toEqual(migrated);
      expect(
        await tenantRows(BLUEPRINT, tenantId, pool),
        'a blueprint that existed has none',
      ).toMatchObject([{ id: blueprintId, computed: null }]);
    }, 60_000);
  });
});
