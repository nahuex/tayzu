/**
 * Integration test for task 3.1 of 060-catalog-timer-and-page-properties (migration
 * `0028_catalog_timer`, Checkpoint 3; design D9): the timers that have not ended, the change that says
 * that one did, the isolation by tenant, what each role may do, the cascade, and up, down and up again.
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
  type Actor,
  type Reach,
  type Row,
  type SchemaPart,
  type Scratch,
} from './__fixtures__/schema-probe.js';
import { getOwnerPool, getTestDatabase } from './harness.js';

const TAG = '0028_catalog_timer';
const BLUEPRINT = 'catalog_blueprint';
const ENTITY = 'catalog_entity';
const TIMER = 'catalog_timer';
const EVENT = 'catalog_change_event';

const WORKER: Actor = { role: 'workflows' };

const EXPECTED_COLUMNS = {
  tenant_id: 'text not null',
  entity_id: 'uuid not null',
  property: 'text not null',
  ends_at: 'timestamp with time zone',
  set_seq: 'bigint not null',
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

const rowOf = ({ tenantId, entityId }: Parent, property = 'expiresAt'): Row => ({
  tenant_id: tenantId,
  entity_id: entityId,
  property,
  ends_at: NOW,
  set_seq: 1,
});

const eventOf = (tenantId: string, action: string): Row => ({
  tenant_id: tenantId,
  seq: 1,
  occurred_at: NOW,
  actor_type: 'system',
  actor_id: 'timers',
  action,
  resource_kind: 'entity',
  blueprint_identifier: 'access',
  resource_identifier: 'one',
  version: 1,
  changed_fields: '{}',
  snapshot: '{}',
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

describe('the timers (060 task 3.1; design D9)', () => {
  it('has exactly the columns of the design', async () => {
    expect(await columnsOf(TIMER)).toEqual(EXPECTED_COLUMNS);
  });

  it('has its key, its index, and goes with its entity', async () => {
    const parts = await schemaOf(await getOwnerPool());
    const definitions = parts
      .filter(({ object }) => object === TIMER)
      .map(({ definition }) => definition)
      .join('\n');
    expect(definitions).toContain('PRIMARY KEY (tenant_id, entity_id, property)');
    expect(definitions).toContain('(ends_at, tenant_id)');
    expect(definitions).toContain(
      'FOREIGN KEY (tenant_id, entity_id) REFERENCES catalog_entity(tenant_id, id) ON DELETE CASCADE',
    );
  });

  it('keeps several of one entity, and refuses the same one twice', async () => {
    const parent = await seedParent();
    await seed(TIMER, rowOf(parent));
    await seed(TIMER, rowOf(parent, 'reviewAt'));
    expectCode(await insert(OWNER, TIMER, rowOf(parent)), UNIQUE_VIOLATION, 'twice');
  });

  it('refuses an entity that does not exist, and one of another tenant', async () => {
    const parent = await seedParent();
    const foreign = await seedParent();
    for (const entityId of [randomUUID(), foreign.entityId]) {
      const refused = await insert(OWNER, TIMER, rowOf({ ...parent, entityId }));
      expectCode(refused, FOREIGN_KEY_VIOLATION, entityId);
    }
  });

  it('deleting an entity, as tayzu_app, deletes its timers, and no other', async () => {
    const parent = await seedParent();
    const { tenantId, blueprintId, entityId } = parent;
    const otherId = await seedEntity(tenantId, blueprintId);
    await seed(TIMER, rowOf(parent));
    await seed(TIMER, rowOf({ ...parent, entityId: otherId }));

    const deleted = await attempt(app(tenantId), `delete from ${ENTITY} where id = $1`, [entityId]);
    expectDone(deleted, 'the entity is deleted');

    expect(await tenantRows(TIMER, tenantId)).toMatchObject([{ entity_id: otherId }]);
  });

  it('a change can say that a timer ended, and nothing that nobody knows', async () => {
    const tenantId = newTenantId();
    await seed(EVENT, eventOf(tenantId, 'timer_expired'));
    const refused = await insert(OWNER, EVENT, { ...eventOf(tenantId, 'other'), seq: 2 });
    expectCode(refused, CHECK_VIOLATION, 'other');
  });

  it('a change can keep who caused its run, or nothing (3.6)', async () => {
    expect((await columnsOf(EVENT))['cause']).toBe('jsonb');
    const tenantId = newTenantId();
    const cause = { by: [{ type: 'user', id: 'ana' }], unknown: false };
    await seed(EVENT, eventOf(tenantId, 'updated'));
    await seed(EVENT, { ...eventOf(tenantId, 'updated'), seq: 2, cause: JSON.stringify(cause) });
    const stored = (await tenantRows(EVENT, tenantId)).map((row) => row['cause']);
    expect(stored).toHaveLength(2);
    expect(stored).toEqual(expect.arrayContaining([null, cause]));
  });
});

describe('isolation and roles (060 task 3.1; design D9)', () => {
  it('has forced row-level security and exactly its policies', async () => {
    const parts = (await schemaOf(await getOwnerPool())).filter(({ object }) => object === TIMER);
    expect(parts.map(({ definition }) => definition)).toContain('security t t');
    const policies = parts
      .filter(({ definition }) => definition.startsWith('policy '))
      .map(({ role, definition }) => `${role}: ${definition.split(' ').slice(1, 4).join(' ')}`);
    expect(policies.sort()).toEqual([
      'tayzu_app: tenant_isolation PERMISSIVE ALL',
      'tayzu_purge: purge_due_delete PERMISSIVE DELETE',
      'tayzu_purge: purge_due_select PERMISSIVE SELECT',
      'tayzu_workflows: workflows_select PERMISSIVE SELECT',
    ]);
  });

  it('tayzu_app may read and write, tayzu_purge read and delete, tayzu_workflows only read whose turn it is, and no other role anything', async () => {
    const pool = await getOwnerPool();
    const all = Object.keys(EXPECTED_COLUMNS).sort();
    const expected: Reach = {
      tayzu_app: { SELECT: all, INSERT: all, UPDATE: all, DELETE: ['*'] },
      tayzu_purge: { SELECT: all, DELETE: ['*'] },
      tayzu_workflows: { SELECT: ['ends_at', 'tenant_id'] },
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
      expect((await reachOf(pool, role))[`public.${TIMER}`], role).toEqual(expected[role]);
    }
  });

  it('tayzu_workflows reads whose turn it is, of every tenant, and PostgreSQL refuses it the rest', async () => {
    const parents = [await seedParent(), await seedParent()];
    for (const parent of parents) await seed(TIMER, rowOf(parent));
    const tenants = parents.map(({ tenantId }) => tenantId).sort();
    const read = await attempt(
      WORKER,
      `select tenant_id, ends_at from ${TIMER} where tenant_id = any($1::text[]) order by tenant_id`,
      [tenants],
    );
    expect(read.rows).toEqual(tenants.map((tenant_id) => ({ tenant_id, ends_at: NOW })));
    for (const statement of [
      `select entity_id from ${TIMER}`,
      `select property from ${TIMER}`,
      `select set_seq from ${TIMER}`,
      `update ${TIMER} set ends_at = now()`,
      `delete from ${TIMER}`,
    ]) {
      expectCode(await attempt(WORKER, statement), INSUFFICIENT_PRIVILEGE, statement);
    }
  });

  describe('tayzu_app', () => {
    const change = 'set_seq = 9';

    it.each([
      { who: 'with no tenant', actsAs: () => app() },
      { who: 'as another tenant', actsAs: () => app(newTenantId()) },
    ])('$who, sees no row, and cannot insert, change or delete one', async ({ actsAs }) => {
      const victim = await seedParent();
      await seed(TIMER, rowOf(victim));
      const before = await tenantRows(TIMER, victim.tenantId);
      expect(before).toHaveLength(1);

      const all = await attempt(actsAs(), `select * from ${TIMER}`);
      expect(all, 'no filter at all').toMatchObject({ code: undefined, rows: [] });
      for (const statement of [`update ${TIMER} set ${change}`, `delete from ${TIMER}`]) {
        const outcome = await attempt(actsAs(), `${statement} where tenant_id = $1`, [
          victim.tenantId,
        ]);
        expectDone(outcome, statement, 0);
      }
      expect(await tenantRows(TIMER, victim.tenantId), 'unchanged').toEqual(before);

      // Everything the row references exists, so only the policy can refuse it.
      const target = await seedParent();
      const inserted = await insert(actsAs(), TIMER, rowOf(target));
      expectCode(inserted, INSUFFICIENT_PRIVILEGE, 'insert');
      expect(await tenantRows(TIMER, target.tenantId), 'nothing was inserted').toEqual([]);
    });

    it('creates, reads, changes and deletes its own, and cannot move it to another tenant', async () => {
      const parent = await seedParent();
      const own = app(parent.tenantId);
      expectDone(await insert(own, TIMER, rowOf(parent)), 'insert');
      const read = await attempt(own, `select tenant_id from ${TIMER}`);
      expect(read.rows).toEqual([{ tenant_id: parent.tenantId }]);

      const before = await tenantRows(TIMER, parent.tenantId);
      const moved = await attempt(own, `update ${TIMER} set tenant_id = $1`, [newTenantId()]);
      expectCode(moved, INSUFFICIENT_PRIVILEGE, 'move');
      expect(await tenantRows(TIMER, parent.tenantId)).toEqual(before);

      expectDone(await attempt(own, `update ${TIMER} set ${change}`), 'update');
      expect(await tenantRows(TIMER, parent.tenantId)).not.toEqual(before);
      expectDone(await attempt(own, `delete from ${TIMER}`), 'delete');
      expect(await tenantRows(TIMER, parent.tenantId)).toEqual([]);
    });
  });
});

// ---------------------------------------------------------------------------

const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));
const read = (...path: string[]): Promise<string> =>
  readFile(join(MIGRATIONS_DIR, ...path), 'utf8');

describe(`the migration ${TAG} (060 task 3.1)`, () => {
  it('follows 0027 in the journal and in the snapshots', async () => {
    const { entries } = JSON.parse(await read('meta', '_journal.json')) as {
      entries: { idx: number; when: number; tag: string }[];
    };
    const [previous, entry] = entries.slice(27, 29);
    expect(entry).toMatchObject({ idx: 28, tag: TAG });
    // drizzle applies only an entry newer than the last one applied.
    expect(entry?.when).toBeGreaterThan(previous?.when ?? Number.MAX_SAFE_INTEGER);
    const snapshot = async (name: string): Promise<Row> =>
      JSON.parse(await read('meta', `${name}_snapshot.json`)) as Row;
    expect((await snapshot('0028')).prevId).toBe((await snapshot('0027')).id);
  });

  describe('on a private scratch database', () => {
    let scratch: Scratch;

    beforeAll(async () => {
      scratch = await createScratch('tayzu_catalog_timer');
    }, 120_000);

    afterAll(async () => {
      await scratch.drop();
    }, 60_000);

    it('goes down, keeping the entities and the changes, and up again to the same schema', async () => {
      const { pool } = scratch;
      const parent = await seedParent(pool);
      const { tenantId, entityId } = parent;
      await seed(TIMER, rowOf(parent), pool);
      await seed(EVENT, eventOf(tenantId, 'timer_expired'), pool);
      const migrated = await schemaOf(pool);

      await pool.query(await read('down', `${TAG}.down.sql`));

      const isCause = ({ object, definition }: SchemaPart): boolean =>
        object === EVENT && definition.startsWith('column cause ');
      const isOther = (part: SchemaPart): boolean =>
        part.object !== TIMER &&
        !part.definition.includes('catalog_change_event_action_check') &&
        !isCause(part);
      const down = await schemaOf(pool);
      expect(down.filter(({ object }) => object === TIMER)).toEqual([]);
      expect(migrated.filter(isCause), 'the cause of a change').toHaveLength(1);
      expect(down.filter(isCause)).toEqual([]);
      expect(down.filter(isOther), 'the rest is as it was').toEqual(migrated.filter(isOther));
      expect(await tenantRows(ENTITY, tenantId, pool)).toMatchObject([{ id: entityId }]);
      expect(await tenantRows(EVENT, tenantId, pool), 'the change stays').toHaveLength(1);
      const next = { ...eventOf(tenantId, 'timer_expired'), seq: 2 };
      expectCode(await insert(OWNER, EVENT, next, pool), CHECK_VIOLATION, 'no new one');

      for (const statement of (await read(`${TAG}.sql`)).split('--> statement-breakpoint')) {
        await pool.query(statement);
      }
      expect(await schemaOf(pool), 'the same schema as after the first up').toEqual(migrated);
    }, 60_000);
  });
});
