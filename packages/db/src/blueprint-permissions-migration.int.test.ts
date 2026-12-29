/**
 * Integration test for task 2.2 of 014-governance-and-policy-simulation (migration
 * `0030_blueprint_permissions`, Checkpoint 3; design D8): the permissions of each blueprint, the isolation
 * by tenant, what each role may do, the cascade, and up, down and up again.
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
  CHECK_VIOLATION,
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
  type Reach,
  type Row,
  type Scratch,
} from './__fixtures__/schema-probe.js';
import { getOwnerPool, getTestDatabase } from './harness.js';

const TAG = '0030_blueprint_permissions';
const BLUEPRINT = 'catalog_blueprint';
const PERMISSIONS = 'catalog_blueprint_permissions';

const EXPECTED_COLUMNS = {
  tenant_id: 'text not null',
  blueprint_id: 'uuid not null',
  permissions: 'jsonb not null',
  version: 'integer not null',
  updated_at: 'timestamp with time zone not null',
  updated_by_type: 'text not null',
  updated_by_id: 'text not null',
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

interface Parent {
  readonly tenantId: string;
  readonly blueprintId: string;
}

async function seed(table: string, row: Row, pool?: Pool): Promise<void> {
  expectDone(await insert(OWNER, table, row, pool), `${table} is seeded`);
}

async function seedParent(pool?: Pool): Promise<Parent> {
  const tenantId = newTenantId();
  const id = randomUUID();
  const row = { id, tenant_id: tenantId, identifier: `bp-${id}`, title: '{}', schema: '{}' };
  await seed(BLUEPRINT, { ...row, ...WRITTEN }, pool);
  return { tenantId, blueprintId: id };
}

const rowOf = ({ tenantId, blueprintId }: Parent): Row => ({
  tenant_id: tenantId,
  blueprint_id: blueprintId,
  permissions: '{}',
  version: 1,
  updated_at: NOW,
  updated_by_type: 'user',
  updated_by_id: 'user-1',
});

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

describe('the permissions of a blueprint (014 task 2.2; design D8)', () => {
  it('has exactly the columns of the design', async () => {
    expect(await columnsOf(PERMISSIONS)).toEqual(EXPECTED_COLUMNS);
  });

  it('has its key, and goes with its blueprint', async () => {
    const parts = await schemaOf(await getOwnerPool());
    const definitions = parts
      .filter(({ object }) => object === PERMISSIONS)
      .map(({ definition }) => definition)
      .join('\n');
    expect(definitions).toContain('PRIMARY KEY (tenant_id, blueprint_id)');
    expect(definitions).toContain(
      'FOREIGN KEY (tenant_id, blueprint_id) REFERENCES catalog_blueprint(tenant_id, id) ON DELETE CASCADE',
    );
  });

  it('refuses a second row of a blueprint, and an actor of no known type', async () => {
    const parent = await seedParent();
    const unknown = await insert(OWNER, PERMISSIONS, { ...rowOf(parent), updated_by_type: 'x' });
    expectCode(unknown, CHECK_VIOLATION, 'type');
    await seed(PERMISSIONS, rowOf(parent));
    expectCode(await insert(OWNER, PERMISSIONS, rowOf(parent)), UNIQUE_VIOLATION, 'twice');
  });

  it('refuses a blueprint that does not exist, and one of another tenant', async () => {
    const parent = await seedParent();
    const foreign = await seedParent();
    for (const blueprintId of [randomUUID(), foreign.blueprintId]) {
      const refused = await insert(OWNER, PERMISSIONS, rowOf({ ...parent, blueprintId }));
      expectCode(refused, FOREIGN_KEY_VIOLATION, blueprintId);
    }
  });

  it('deleting a blueprint, as tayzu_app, deletes its permissions', async () => {
    const parent = await seedParent();
    await seed(PERMISSIONS, rowOf(parent));
    const { tenantId, blueprintId } = parent;
    const deleted = await attempt(app(tenantId), `delete from ${BLUEPRINT} where id = $1`, [
      blueprintId,
    ]);
    expectDone(deleted, 'the blueprint is deleted');
    expect(await tenantRows(PERMISSIONS, tenantId)).toEqual([]);
  });
});

describe('isolation and roles (014 task 2.2; design D8)', () => {
  it('has forced row-level security and exactly its policies', async () => {
    const parts = (await schemaOf(await getOwnerPool())).filter(
      ({ object }) => object === PERMISSIONS,
    );
    expect(parts.map(({ definition }) => definition)).toContain('security t t');
    const policies = parts
      .filter(({ definition }) => definition.startsWith('policy '))
      .map(({ role, definition }) => `${role}: ${definition.split(' ').slice(1, 4).join(' ')}`);
    expect(policies.sort()).toEqual([
      'tayzu_app: tenant_isolation PERMISSIVE ALL',
      'tayzu_purge: purge_due_delete PERMISSIVE DELETE',
      'tayzu_purge: purge_due_select PERMISSIVE SELECT',
    ]);
  });

  it('tayzu_app may read and write, tayzu_purge read and delete, and no other role anything', async () => {
    const pool = await getOwnerPool();
    const all = Object.keys(EXPECTED_COLUMNS).sort();
    const expected: Reach = {
      tayzu_app: { SELECT: all, INSERT: all, UPDATE: all, DELETE: ['*'] },
      tayzu_purge: { SELECT: all, DELETE: ['*'] },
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
      expect((await reachOf(pool, role))[`public.${PERMISSIONS}`], role).toEqual(expected[role]);
    }
  });

  describe('tayzu_app', () => {
    const change = 'version = 9';

    it.each([
      { who: 'with no tenant', actsAs: () => app() },
      { who: 'as another tenant', actsAs: () => app(newTenantId()) },
    ])('$who, sees no row, and cannot insert, change or delete one', async ({ actsAs }) => {
      const victim = await seedParent();
      await seed(PERMISSIONS, rowOf(victim));
      const before = await tenantRows(PERMISSIONS, victim.tenantId);
      expect(before).toHaveLength(1);

      const all = await attempt(actsAs(), `select * from ${PERMISSIONS}`);
      expect(all, 'no filter at all').toMatchObject({ code: undefined, rows: [] });
      for (const statement of [
        `update ${PERMISSIONS} set ${change}`,
        `delete from ${PERMISSIONS}`,
      ]) {
        const outcome = await attempt(actsAs(), `${statement} where tenant_id = $1`, [
          victim.tenantId,
        ]);
        expectDone(outcome, statement, 0);
      }
      expect(await tenantRows(PERMISSIONS, victim.tenantId), 'unchanged').toEqual(before);

      // Everything the row references exists, so only the policy can refuse it.
      const target = await seedParent();
      const inserted = await insert(actsAs(), PERMISSIONS, rowOf(target));
      expectCode(inserted, INSUFFICIENT_PRIVILEGE, 'insert');
      expect(await tenantRows(PERMISSIONS, target.tenantId), 'nothing was inserted').toEqual([]);
    });

    it('creates, reads, changes and deletes its own, and cannot move it to another tenant', async () => {
      const parent = await seedParent();
      const own = app(parent.tenantId);
      expectDone(await insert(own, PERMISSIONS, rowOf(parent)), 'insert');
      const read = await attempt(own, `select tenant_id from ${PERMISSIONS}`);
      expect(read.rows).toEqual([{ tenant_id: parent.tenantId }]);

      const before = await tenantRows(PERMISSIONS, parent.tenantId);
      const moved = await attempt(own, `update ${PERMISSIONS} set tenant_id = $1`, [newTenantId()]);
      expectCode(moved, INSUFFICIENT_PRIVILEGE, 'move');
      expect(await tenantRows(PERMISSIONS, parent.tenantId)).toEqual(before);

      expectDone(await attempt(own, `update ${PERMISSIONS} set ${change}`), 'update');
      expect(await tenantRows(PERMISSIONS, parent.tenantId)).not.toEqual(before);
      expectDone(await attempt(own, `delete from ${PERMISSIONS}`), 'delete');
      expect(await tenantRows(PERMISSIONS, parent.tenantId)).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------------------

const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));
const read = (...path: string[]): Promise<string> =>
  readFile(join(MIGRATIONS_DIR, ...path), 'utf8');

describe(`the migration ${TAG} (014 task 2.2)`, () => {
  it('follows 0029 in the journal and in the snapshots', async () => {
    const { entries } = JSON.parse(await read('meta', '_journal.json')) as {
      entries: { idx: number; when: number; tag: string }[];
    };
    const [previous, entry] = entries.slice(29, 31);
    expect(entry).toMatchObject({ idx: 30, tag: TAG });
    // drizzle applies only an entry newer than the last one applied.
    expect(entry?.when).toBeGreaterThan(previous?.when ?? Number.MAX_SAFE_INTEGER);
    const snapshot = async (name: string): Promise<Row> =>
      JSON.parse(await read('meta', `${name}_snapshot.json`)) as Row;
    expect((await snapshot('0030')).prevId).toBe((await snapshot('0029')).id);
  });

  describe('on a private scratch database', () => {
    let scratch: Scratch;

    beforeAll(async () => {
      scratch = await createScratch('tayzu_blueprint_permissions');
    }, 120_000);

    afterAll(async () => {
      await scratch.drop();
    }, 60_000);

    it('goes down, keeping the blueprints, and up again to the same schema', async () => {
      const { pool } = scratch;
      const parent = await seedParent(pool);
      await seed(PERMISSIONS, rowOf(parent), pool);
      const migrated = await schemaOf(pool);

      await pool.query(await read('down', `${TAG}.down.sql`));

      expect(await schemaOf(pool), 'the rest is as it was').toEqual(
        migrated.filter(({ object }) => object !== PERMISSIONS),
      );
      const { tenantId, blueprintId } = parent;
      expect(await tenantRows(BLUEPRINT, tenantId, pool)).toMatchObject([{ id: blueprintId }]);

      for (const statement of (await read(`${TAG}.sql`)).split('--> statement-breakpoint')) {
        await pool.query(statement);
      }
      expect(await schemaOf(pool), 'the same schema as after the first up').toEqual(migrated);
    }, 60_000);
  });
});
