/**
 * Integration test for task 2.2 of 057-scorecard-deadlines (migration `0029_rule_deadlines`,
 * Checkpoint 3; design D4 and D8): the deadlines of the rules, their cursor and their walk, and the
 * exceptions, with their keys, cascades and checks, the isolation by tenant, what each role may do,
 * and up, down and up again.
 *
 * Every id is random and nothing is truncated.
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
  type Scratch,
} from './__fixtures__/schema-probe.js';
import { getOwnerPool, getPurgeTestDatabase, getTestDatabase } from './harness.js';

const TAG = '0029_rule_deadlines';
const BLUEPRINT = 'catalog_blueprint';
const ENTITY = 'catalog_entity';
const SCORECARD = 'catalog_scorecard';
const DEADLINE = 'catalog_rule_deadline';
const CURSOR = 'catalog_rule_deadline_cursor';
const WALK = 'catalog_rule_deadline_walk';
const EXCEPTION = 'catalog_rule_exception';
const TABLES = [DEADLINE, CURSOR, WALK, EXCEPTION] as const;
type Table = (typeof TABLES)[number];

const WORKER: Actor = { role: 'workflows' };

const TIME = 'timestamp with time zone';
const COLUMNS: Readonly<Record<Table, Readonly<Record<string, string>>>> = {
  [DEADLINE]: {
    tenant_id: 'text not null',
    scorecard_id: 'uuid not null',
    entity_id: 'uuid not null',
    rule: 'text not null',
    basis: 'text not null',
    since: `${TIME} not null`,
    due_at: `${TIME} not null`,
    notice_at: TIME,
    told_due_at: TIME,
    causes: 'bigint[] not null',
    more_causes: 'boolean not null',
  },
  [CURSOR]: {
    tenant_id: 'text not null',
    last_seq: 'bigint not null',
    next_at: `${TIME} not null`,
  },
  [WALK]: {
    tenant_id: 'text not null',
    scorecard_id: 'uuid not null',
    scorecard_version: 'integer not null',
    blueprint_version: 'integer not null',
    basis: 'text not null',
    is_walking: 'boolean not null',
    position: 'uuid',
    next_at: TIME,
  },
  [EXCEPTION]: {
    tenant_id: 'text not null',
    id: 'uuid not null',
    scorecard_id: 'uuid not null',
    entity_id: 'uuid not null',
    rule: 'text not null',
    basis: 'text not null',
    reason: 'text not null',
    until: `${TIME} not null`,
    state: 'text not null',
    asked_at: `${TIME} not null`,
    asked_by_type: 'text not null',
    asked_by_id: 'text not null',
    asked_for_type: 'text',
    asked_for_id: 'text',
    decided_at: TIME,
    decided_by_type: 'text',
    decided_by_id: 'text',
  },
};

/** What `tayzu_workflows` may read, and nothing of the other two. */
const WORKER_COLUMNS: Readonly<Partial<Record<Table, readonly string[]>>> = {
  [DEADLINE]: ['notice_at', 'tenant_id'],
  [CURSOR]: ['last_seq', 'next_at', 'tenant_id'],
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
const DECIDED = { decided_at: NOW, decided_by_type: 'user', decided_by_id: 'user-2' };

const newTenantId = (): string => `tenant-${randomUUID()}`;

/** A tenant with a blueprint, an entity and a scorecard of it. */
interface Parent {
  readonly tenantId: string;
  readonly blueprintId: string;
  readonly entityId: string;
  readonly scorecardId: string;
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

async function seedScorecard(tenantId: string, blueprintId: string, pool?: Pool): Promise<string> {
  const id = randomUUID();
  const row = { id, tenant_id: tenantId, blueprint_id: blueprintId, identifier: `sc-${id}` };
  await seed(SCORECARD, { ...row, definition: '{}', ...WRITTEN }, pool);
  return id;
}

async function seedParent(pool?: Pool): Promise<Parent> {
  const tenantId = newTenantId();
  const id = randomUUID();
  const row = { id, tenant_id: tenantId, identifier: `bp-${id}`, title: '{}', schema: '{}' };
  await seed(BLUEPRINT, { ...row, ...WRITTEN }, pool);
  return {
    tenantId,
    blueprintId: id,
    entityId: await seedEntity(tenantId, id, pool),
    scorecardId: await seedScorecard(tenantId, id, pool),
  };
}

/** A valid row of each table. The one of an exception waits, and has a new id each time. */
const ROW_OF: Readonly<Record<Table, (parent: Parent) => Row>> = {
  [DEADLINE]: ({ tenantId, scorecardId, entityId }) => ({
    tenant_id: tenantId,
    scorecard_id: scorecardId,
    entity_id: entityId,
    rule: 'has-owner',
    basis: 'basis-1',
    since: NOW,
    due_at: NOW,
    notice_at: NOW,
    causes: ['1', '2'],
    more_causes: false,
  }),
  [CURSOR]: ({ tenantId }) => ({ tenant_id: tenantId, last_seq: 3, next_at: NOW }),
  [WALK]: ({ tenantId, scorecardId }) => ({
    tenant_id: tenantId,
    scorecard_id: scorecardId,
    scorecard_version: 1,
    blueprint_version: 1,
    basis: 'basis-1',
    is_walking: false,
  }),
  [EXCEPTION]: ({ tenantId, scorecardId, entityId }) => ({
    tenant_id: tenantId,
    id: randomUUID(),
    scorecard_id: scorecardId,
    entity_id: entityId,
    rule: 'has-owner',
    basis: 'basis-1',
    reason: 'The team is moving',
    until: NOW,
    state: 'waiting',
    asked_at: NOW,
    asked_by_type: 'user',
    asked_by_id: 'user-1',
  }),
};

const exceptionOf = (parent: Parent, overrides: Row = {}): Row => ({
  ...ROW_OF[EXCEPTION](parent),
  ...overrides,
});

async function seedAll(parent: Parent, pool?: Pool): Promise<void> {
  for (const table of TABLES) await seed(table, ROW_OF[table](parent), pool);
}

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

async function definitionsOf(table: Table): Promise<string> {
  const parts = await schemaOf(await getOwnerPool());
  return parts
    .filter(({ object }) => object === table)
    .map(({ definition }) => definition)
    .join('\n');
}

beforeAll(async () => {
  await getTestDatabase();
}, 120_000);

// ---------------------------------------------------------------------------

describe('the four tables (057 task 2.2; design D8)', () => {
  it.each(TABLES)('%s has exactly its columns', async (table) => {
    expect(await columnsOf(table)).toEqual(COLUMNS[table]);
  });

  it.each([
    [DEADLINE, 'tenant_id, scorecard_id, entity_id, rule'],
    [CURSOR, 'tenant_id'],
    [WALK, 'tenant_id, scorecard_id'],
    [EXCEPTION, 'tenant_id, id'],
  ] as const)('%s has the key (%s), and refuses the same one twice', async (table, key) => {
    expect(await definitionsOf(table)).toContain(`PRIMARY KEY (${key})`);
    const row = ROW_OF[table](await seedParent());
    await seed(table, row);
    // An exception that ended, so that only its key refuses it.
    const again = table === EXCEPTION ? { ...row, state: 'ended' } : row;
    expect(await insert(OWNER, table, again)).toMatchObject({
      code: UNIQUE_VIOLATION,
      constraint: table === CURSOR ? `${CURSOR}_pkey` : `${table}_pk`,
    });
  });

  it('a deadline has the indexes of its page and of its notices', async () => {
    const definitions = await definitionsOf(DEADLINE);
    expect(definitions).toContain('(tenant_id, scorecard_id, due_at');
    expect(definitions).toContain('(notice_at, tenant_id)');
  });

  it('keeps a deadline for each rule, entity and scorecard', async () => {
    const parent = await seedParent();
    const { tenantId, blueprintId } = parent;
    const row = ROW_OF[DEADLINE](parent);
    await seed(DEADLINE, row);
    await seed(DEADLINE, { ...row, rule: 'has-docs' });
    await seed(DEADLINE, { ...row, entity_id: await seedEntity(tenantId, blueprintId) });
    await seed(DEADLINE, { ...row, scorecard_id: await seedScorecard(tenantId, blueprintId) });
    expect(await tenantRows(DEADLINE, tenantId)).toHaveLength(4);
  });

  it('a deadline can have nothing more to tell, and no cause', async () => {
    const parent = await seedParent();
    const row = { ...ROW_OF[DEADLINE](parent), notice_at: null, told_due_at: NOW, causes: [] };
    await seed(DEADLINE, row);
    expect(await tenantRows(DEADLINE, parent.tenantId)).toMatchObject([
      { notice_at: null, causes: [] },
    ]);
  });

  it.each([
    [DEADLINE, 'scorecardId'],
    [DEADLINE, 'entityId'],
    [WALK, 'scorecardId'],
    [EXCEPTION, 'scorecardId'],
    [EXCEPTION, 'entityId'],
  ] as const)(
    '%s refuses a %s that does not exist, and one of another tenant',
    async (table, key) => {
      const parent = await seedParent();
      const foreign = await seedParent();
      for (const id of [randomUUID(), foreign[key]]) {
        const refused = await insert(OWNER, table, ROW_OF[table]({ ...parent, [key]: id }));
        expectCode(refused, FOREIGN_KEY_VIOLATION, id);
      }
    },
  );
});

describe('the cascades (057 task 2.2; design D8)', () => {
  it('deleting an entity, as tayzu_app, deletes its deadlines and its exceptions, and no other', async () => {
    const parent = await seedParent();
    const { tenantId, blueprintId, entityId } = parent;
    const otherId = await seedEntity(tenantId, blueprintId);
    await seedAll(parent);
    for (const table of [DEADLINE, EXCEPTION] as const) {
      await seed(table, ROW_OF[table]({ ...parent, entityId: otherId }));
    }

    const deleted = await attempt(app(tenantId), `delete from ${ENTITY} where id = $1`, [entityId]);
    expectDone(deleted, 'the entity is deleted');

    for (const table of [DEADLINE, EXCEPTION]) {
      const left = await tenantRows(table, tenantId);
      expect(
        left.map((row) => row['entity_id']),
        table,
      ).toEqual([otherId]);
    }
    expect(await tenantRows(WALK, tenantId), 'the walk stays').toHaveLength(1);
    expect(await tenantRows(CURSOR, tenantId), 'the cursor stays').toHaveLength(1);
  });

  it('deleting a scorecard, as tayzu_app, deletes its deadlines, its walk and its exceptions, and no other', async () => {
    const parent = await seedParent();
    const { tenantId, blueprintId, scorecardId } = parent;
    const otherId = await seedScorecard(tenantId, blueprintId);
    await seedAll(parent);
    for (const table of [DEADLINE, WALK, EXCEPTION] as const) {
      await seed(table, ROW_OF[table]({ ...parent, scorecardId: otherId }));
    }

    const deleted = await attempt(app(tenantId), `delete from ${SCORECARD} where id = $1`, [
      scorecardId,
    ]);
    expectDone(deleted, 'the scorecard is deleted');

    for (const table of [DEADLINE, WALK, EXCEPTION]) {
      const left = await tenantRows(table, tenantId);
      expect(
        left.map((row) => row['scorecard_id']),
        table,
      ).toEqual([otherId]);
    }
    expect(await tenantRows(CURSOR, tenantId), 'the cursor stays').toHaveLength(1);
  });
});

describe('an exception (057 task 2.2; design D4 and D8)', () => {
  it.each([
    ['one that waits', {}],
    ['a reason of 1 character', { reason: 'a' }],
    ['a reason of 1,000 characters, of more than one byte', { reason: 'é'.repeat(1000) }],
    [
      'one that an agent asks for a person',
      { asked_by_type: 'agent', asked_for_type: 'user', asked_for_id: 'user-1' },
    ],
    ['one that is approved', { state: 'approved', ...DECIDED }],
    ['one that is refused', { state: 'rejected', ...DECIDED }],
    ['one that is taken back', { state: 'revoked', ...DECIDED }],
    ['one that is withdrawn, with no decision', { state: 'withdrawn' }],
    ['one that ended with no decision', { state: 'ended' }],
    ['one that ended after it was approved', { state: 'ended', ...DECIDED }],
  ] as readonly (readonly [string, Row])[])('keeps %s', async (_, overrides) => {
    const row = exceptionOf(await seedParent(), overrides);
    expectDone(await insert(OWNER, EXCEPTION, row), 'it is kept');
  });

  it.each([
    ['a state that nobody knows', 'state', { state: 'other' }],
    ['an empty reason', 'reason', { reason: '' }],
    ['a reason of 1,001 characters', 'reason', { reason: 'a'.repeat(1001) }],
    ['a kind of actor that nobody knows', 'asked_by_type', { asked_by_type: 'other' }],
    ['the type of whom it is for, with no id', 'asked_for', { asked_for_type: 'user' }],
    ['the id of whom it is for, with no type', 'asked_for', { asked_for_id: 'user-1' }],
    [
      'a kind of whom it is for that nobody knows',
      'asked_for',
      { asked_for_type: 'other', asked_for_id: 'user-1' },
    ],
    ['a decision with no time', 'decided', { state: 'approved', ...DECIDED, decided_at: null }],
    [
      'a decision with no type',
      'decided',
      { state: 'approved', ...DECIDED, decided_by_type: null },
    ],
    ['a decision with no id', 'decided', { state: 'approved', ...DECIDED, decided_by_id: null }],
    ['only the time of a decision', 'decided', { decided_at: NOW }],
    [
      'a decision of an agent',
      'decided',
      { state: 'approved', ...DECIDED, decided_by_type: 'agent' },
    ],
    [
      'a decision of an integration',
      'decided',
      { state: 'approved', ...DECIDED, decided_by_type: 'integration' },
    ],
    [
      'a decision of the system',
      'decided',
      { state: 'rejected', ...DECIDED, decided_by_type: 'system' },
    ],
    ['an approved one with no decision', 'decided', { state: 'approved' }],
    ['a refused one with no decision', 'decided', { state: 'rejected' }],
    ['one taken back with no decision', 'decided', { state: 'revoked' }],
  ] as readonly (readonly [string, string, Row])[])('refuses %s', async (_, check, overrides) => {
    const row = exceptionOf(await seedParent(), overrides);
    expect(await insert(OWNER, EXCEPTION, row)).toMatchObject({
      code: CHECK_VIOLATION,
      constraint: `${EXCEPTION}_${check}_check`,
    });
  });

  const WAITING: Row = { state: 'waiting' };
  const APPROVED: Row = { state: 'approved', ...DECIDED };

  it.each([
    ['waiting', 'waiting', WAITING, WAITING],
    ['waiting', 'approved', WAITING, APPROVED],
    ['approved', 'waiting', APPROVED, WAITING],
    ['approved', 'approved', APPROVED, APPROVED],
  ])('with one %s, refuses one %s for the same rule and entity', async (_, __, first, second) => {
    const parent = await seedParent();
    await seed(EXCEPTION, exceptionOf(parent, first));
    expect(await insert(OWNER, EXCEPTION, exceptionOf(parent, second))).toMatchObject({
      code: UNIQUE_VIOLATION,
      constraint: `${EXCEPTION}_open_key`,
    });
  });

  it('the ones that are over do not count, and they stay', async () => {
    const parent = await seedParent();
    for (const over of [
      { state: 'rejected', ...DECIDED },
      { state: 'revoked', ...DECIDED },
      { state: 'withdrawn' },
      { state: 'ended' },
      { state: 'ended', ...DECIDED },
    ]) {
      await seed(EXCEPTION, exceptionOf(parent, over));
    }
    await seed(EXCEPTION, exceptionOf(parent));
    await seed(EXCEPTION, exceptionOf(parent, { state: 'ended' }));
    expect(await tenantRows(EXCEPTION, parent.tenantId)).toHaveLength(7);
  });

  it('another rule, entity, scorecard or tenant can have its own', async () => {
    const parent = await seedParent();
    const { tenantId, blueprintId } = parent;
    await seed(EXCEPTION, exceptionOf(parent));
    await seed(EXCEPTION, exceptionOf(parent, { rule: 'has-docs' }));
    const entityId = await seedEntity(tenantId, blueprintId);
    await seed(EXCEPTION, exceptionOf({ ...parent, entityId }));
    const scorecardId = await seedScorecard(tenantId, blueprintId);
    await seed(EXCEPTION, exceptionOf({ ...parent, scorecardId }));
    await seed(EXCEPTION, exceptionOf(await seedParent()));
    expect(await tenantRows(EXCEPTION, tenantId)).toHaveLength(4);
  });
});

// ---------------------------------------------------------------------------

describe('isolation and roles (057 task 2.2; design D8)', () => {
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
      ...(table in WORKER_COLUMNS ? ['tayzu_workflows: workflows_select PERMISSIVE SELECT'] : []),
    ]);
  });

  it.each(TABLES)('%s: each role may do what the design says, and no more', async (table) => {
    const pool = await getOwnerPool();
    const all = Object.keys(COLUMNS[table]).sort();
    const ofWorker = WORKER_COLUMNS[table];
    const expected: Reach = {
      tayzu_app: { SELECT: all, INSERT: all, UPDATE: all, DELETE: ['*'] },
      tayzu_purge: { SELECT: all, DELETE: ['*'] },
      ...(ofWorker === undefined ? {} : { tayzu_workflows: { SELECT: [...ofWorker] } }),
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
      expect((await reachOf(pool, role))[`public.${table}`], role).toEqual(expected[role]);
    }
  });

  it('tayzu_workflows reads whose turn it is, of every tenant', async () => {
    const parents = [await seedParent(), await seedParent()];
    for (const parent of parents) await seedAll(parent);
    const tenants = parents.map(({ tenantId }) => tenantId).sort();
    for (const [table, columns, expected] of [
      [CURSOR, 'last_seq, next_at', { last_seq: '3', next_at: NOW }],
      [DEADLINE, 'notice_at', { notice_at: NOW }],
    ] as const) {
      const { rows } = await attempt(
        WORKER,
        `select tenant_id, ${columns} from ${table} where tenant_id = any($1::text[]) order by tenant_id`,
        [tenants],
      );
      expect(rows, table).toEqual(tenants.map((tenant_id) => ({ tenant_id, ...expected })));
    }
  });

  it.each(TABLES)('PostgreSQL refuses tayzu_workflows the rest of %s', async (table) => {
    const allowed = WORKER_COLUMNS[table] ?? [];
    const refused = Object.keys(COLUMNS[table]).filter((column) => !allowed.includes(column));
    for (const statement of [
      ...refused.map((column) => `select ${column} from ${table}`),
      `insert into ${table} (tenant_id) values ('tenant-1')`,
      `update ${table} set tenant_id = tenant_id`,
      `delete from ${table}`,
    ]) {
      expectCode(await attempt(WORKER, statement), INSUFFICIENT_PRIVILEGE, statement);
    }
  });

  it.each(TABLES)('tayzu_purge reads and deletes %s only of a due tenant', async (table) => {
    const due = await seedParent();
    const future = await seedParent();
    const unmarked = await seedParent();
    const parents = [due, future, unmarked];
    for (const parent of parents) await seed(table, ROW_OF[table](parent));
    for (const [{ tenantId }, requestedAt, purgeAfter] of [
      [due, "now() - interval '15 days'", "now() - interval '1 day'"],
      [future, 'now()', "now() + interval '14 days'"],
    ] as const) {
      const marked = await attempt(
        OWNER,
        `insert into tenant_deletion_marker (tenant_id, requested_at, purge_after, requested_by)
         values ($1, ${requestedAt}, ${purgeAfter}, 'user-1')`,
        [tenantId],
      );
      expectDone(marked, 'the marker');
    }

    const { pool } = await getPurgeTestDatabase();
    const tenants = [parents.map(({ tenantId }) => tenantId)];
    const where = 'where tenant_id = any($1::text[])';
    const read = await attempt(OWNER, `select tenant_id from ${table} ${where}`, tenants, pool);
    expect(read.rows).toEqual([{ tenant_id: due.tenantId }]);
    expectDone(await attempt(OWNER, `delete from ${table} ${where}`, tenants, pool), 'delete');

    expect(await tenantRows(table, due.tenantId)).toEqual([]);
    expect(await tenantRows(table, future.tenantId), 'not due').toHaveLength(1);
    expect(await tenantRows(table, unmarked.tenantId), 'no marker').toHaveLength(1);
  });

  describe.each(TABLES)('tayzu_app, in %s', (table) => {
    const change = table === CURSOR ? 'last_seq = 9' : "basis = 'basis-2'";

    it.each([
      { who: 'with no tenant', actsAs: () => app() },
      { who: 'as another tenant', actsAs: () => app(newTenantId()) },
    ])('$who, sees no row, and cannot insert, change or delete one', async ({ actsAs }) => {
      const victim = await seedParent();
      await seed(table, ROW_OF[table](victim));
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
      const inserted = await insert(actsAs(), table, ROW_OF[table](target));
      expectCode(inserted, INSUFFICIENT_PRIVILEGE, 'insert');
      expect(await tenantRows(table, target.tenantId), 'nothing was inserted').toEqual([]);
    });

    it('creates, reads, changes and deletes its own, and cannot move it to another tenant', async () => {
      const parent = await seedParent();
      const own = app(parent.tenantId);
      expectDone(await insert(own, table, ROW_OF[table](parent)), 'insert');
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

describe(`the migration ${TAG} (057 task 2.2)`, () => {
  it('follows 0028 in the journal and in the snapshots', async () => {
    const { entries } = JSON.parse(await read('meta', '_journal.json')) as {
      entries: { idx: number; when: number; tag: string }[];
    };
    const [previous, entry] = entries.slice(28, 30);
    expect(entry).toMatchObject({ idx: 29, tag: TAG });
    // drizzle applies only an entry newer than the last one applied.
    expect(entry?.when).toBeGreaterThan(previous?.when ?? Number.MAX_SAFE_INTEGER);
    const snapshot = async (name: string): Promise<Row> =>
      JSON.parse(await read('meta', `${name}_snapshot.json`)) as Row;
    expect((await snapshot('0029')).prevId).toBe((await snapshot('0028')).id);
  });

  describe('on a private scratch database', () => {
    let scratch: Scratch;

    beforeAll(async () => {
      scratch = await createScratch('tayzu_rule_deadlines');
    }, 120_000);

    afterAll(async () => {
      await scratch.drop();
    }, 60_000);

    it('goes down, keeping the entities and the scorecards, and up again to the same schema', async () => {
      const { pool } = scratch;
      const parent = await seedParent(pool);
      const { tenantId, entityId, scorecardId } = parent;
      await seedAll(parent, pool);
      const migrated = await schemaOf(pool);

      await pool.query(await read('down', `${TAG}.down.sql`));

      const isNew = ({ object }: { readonly object: string }): boolean =>
        TABLES.some((table) => table === object);
      const down = await schemaOf(pool);
      expect(down.filter(isNew), 'nothing new is left').toEqual([]);
      expect(down, 'the rest is as it was').toEqual(migrated.filter((part) => !isNew(part)));
      expect(await tenantRows(ENTITY, tenantId, pool)).toMatchObject([{ id: entityId }]);
      expect(await tenantRows(SCORECARD, tenantId, pool)).toMatchObject([{ id: scorecardId }]);

      for (const statement of (await read(`${TAG}.sql`)).split('--> statement-breakpoint')) {
        await pool.query(statement);
      }
      expect(await schemaOf(pool), 'the same schema as after the first up').toEqual(migrated);
    }, 60_000);
  });
});
