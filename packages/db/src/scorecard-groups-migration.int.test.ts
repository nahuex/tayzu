/**
 * Integration test for task 3.1 of 013-scorecards-integrations-and-groups (migration
 * `0025_scorecard_groups_and_results`, Checkpoint 3; design D7): the groups of scorecards, the
 * stored results with their walk and their cursor, the isolation by tenant, what each role may do,
 * each cascade, the kinds of an event, and up, down and up again.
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
  type Outcome,
  type Reach,
  type Row,
  type SchemaPart,
  type Scratch,
} from './__fixtures__/schema-probe.js';
import { getOwnerPool, getTestDatabase } from './harness.js';

const TAG = '0025_scorecard_groups_and_results';
/** It goes down first in the scratch database: its tables depend on a constraint of this one. */
const NEXT_TAG = '0029_rule_deadlines';
const SCORECARD = 'catalog_scorecard';
const EVENT = 'catalog_change_event';
const GROUP = 'catalog_scorecard_group';
const RESULT = 'catalog_rule_result';
const WALK = 'catalog_rule_result_walk';
const CURSOR = 'catalog_rule_result_cursor';
const TABLES = [GROUP, RESULT, WALK, CURSOR] as const;
type Table = (typeof TABLES)[number];

const WORKER: Actor = { role: 'workflows' };
const ACTOR_TYPES = ['user', 'agent', 'integration', 'system'];
const KIND_CHECK = 'catalog_change_event_resource_kind_check';

const EXPECTED_COLUMNS: Record<Table, Record<string, string>> = {
  [GROUP]: {
    id: 'uuid not null',
    tenant_id: 'text not null',
    identifier: 'text not null',
    definition: 'jsonb not null',
    version: 'integer not null',
    created_at: 'timestamp with time zone not null',
    created_by_type: 'text not null',
    created_by_id: 'text not null',
    updated_at: 'timestamp with time zone not null',
    updated_by_type: 'text not null',
    updated_by_id: 'text not null',
  },
  [RESULT]: {
    tenant_id: 'text not null',
    scorecard_id: 'uuid not null',
    entity_id: 'uuid not null',
    failed: 'jsonb not null',
    level: 'smallint not null',
    basis: 'text not null',
  },
  [WALK]: {
    tenant_id: 'text not null',
    scorecard_id: 'uuid not null',
    scorecard_version: 'integer not null',
    blueprint_version: 'integer not null',
    basis: 'text not null',
    position: 'uuid',
    reason: 'text',
    next_at: 'timestamp with time zone',
  },
  [CURSOR]: {
    tenant_id: 'text not null',
    last_seq: 'bigint not null',
    next_at: 'timestamp with time zone not null',
  },
};

// ---------------------------------------------------------------------------
// Rows.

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

const newTenantId = (): string => `tenant-${randomUUID()}`;

/** A tenant with a blueprint, an entity of it, and a scorecard with no group. */
interface Parent {
  readonly tenantId: string;
  readonly blueprintId: string;
  readonly entityId: string;
  readonly scorecardId: string;
}

async function seed(table: string, row: Row, pool?: Pool): Promise<void> {
  expectDone(await insert(OWNER, table, row, pool), `${table} is seeded`);
}

async function seedBlueprint(tenantId: string, pool?: Pool): Promise<string> {
  const id = randomUUID();
  const row = { id, tenant_id: tenantId, identifier: `bp-${id}`, title: '{}', schema: '{}' };
  await seed('catalog_blueprint', { ...row, ...WRITTEN }, pool);
  return id;
}

async function seedEntity(tenantId: string, blueprintId: string, pool?: Pool): Promise<string> {
  const id = randomUUID();
  const row = { id, tenant_id: tenantId, blueprint_id: blueprintId, identifier: id, title: 'API' };
  await seed('catalog_entity', { ...row, spec_properties: '{}', generation: 1, ...WRITTEN }, pool);
  return id;
}

/** `overrides` has the `group_id`, for a scorecard of a group. */
async function seedScorecard(
  tenantId: string,
  blueprintId: string,
  overrides: Row = {},
  pool?: Pool,
): Promise<string> {
  const id = randomUUID();
  const row = { id, tenant_id: tenantId, blueprint_id: blueprintId, identifier: id };
  await seed(SCORECARD, { ...row, definition: '{}', ...WRITTEN, ...overrides }, pool);
  return id;
}

async function seedParent(pool?: Pool): Promise<Parent> {
  const tenantId = newTenantId();
  const blueprintId = await seedBlueprint(tenantId, pool);
  const entityId = await seedEntity(tenantId, blueprintId, pool);
  const scorecardId = await seedScorecard(tenantId, blueprintId, {}, pool);
  return { tenantId, blueprintId, entityId, scorecardId };
}

const groupRow = (tenantId: string, overrides: Row = {}): Row => ({
  id: randomUUID(),
  tenant_id: tenantId,
  identifier: 'readiness',
  definition: '{}',
  ...WRITTEN,
  ...overrides,
});

async function seedGroup(tenantId: string, identifier: string, pool?: Pool): Promise<string> {
  const id = randomUUID();
  await seed(GROUP, groupRow(tenantId, { id, identifier }), pool);
  return id;
}

type ScorecardRef = Pick<Parent, 'tenantId' | 'scorecardId'>;

const resultRow = (
  { tenantId, scorecardId, entityId }: ScorecardRef & Pick<Parent, 'entityId'>,
  overrides: Row = {},
): Row => ({
  tenant_id: tenantId,
  scorecard_id: scorecardId,
  entity_id: entityId,
  failed: '{}',
  level: 1,
  basis: 'basis-1',
  ...overrides,
});

const walkRow = ({ tenantId, scorecardId }: ScorecardRef, overrides: Row = {}): Row => ({
  tenant_id: tenantId,
  scorecard_id: scorecardId,
  scorecard_version: 1,
  blueprint_version: 1,
  basis: 'basis-1',
  position: null,
  reason: null,
  next_at: null,
  ...overrides,
});

const cursorRow = (tenantId: string): Row => ({ tenant_id: tenantId, last_seq: 1, next_at: NOW });

function rowOf(table: Table, parent: Parent): Row {
  switch (table) {
    case GROUP:
      return groupRow(parent.tenantId);
    case RESULT:
      return resultRow(parent);
    case WALK:
      return walkRow(parent);
    case CURSOR:
      return cursorRow(parent.tenantId);
  }
}

const eventRow = (tenantId: string, kind: string): Row => ({
  tenant_id: tenantId,
  seq: 1,
  occurred_at: NOW,
  actor_type: 'system',
  actor_id: 'system',
  action: 'updated',
  resource_kind: kind,
  blueprint_identifier: 'service',
  resource_identifier: 'api',
  version: 1,
  changed_fields: [],
  snapshot: '{}',
});

/** Every row of `tenantId` in `table`, a fixed literal, as the owner reads it. */
async function tenantRows(table: string, tenantId: string): Promise<unknown[]> {
  const { rows } = await attempt(
    OWNER,
    `select to_jsonb(t) as row from ${table} t where tenant_id = $1 order by to_jsonb(t)::text`,
    [tenantId],
  );
  return rows.map(({ row }) => row);
}

/** One column of every row of `tenantId`, sorted. */
async function valuesOf(table: string, column: string, tenantId: string): Promise<unknown[]> {
  const rows = (await tenantRows(table, tenantId)) as Row[];
  return rows.map((row) => row[column]).sort();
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

function expectViolation(outcome: Outcome, code: string, constraint: string): void {
  expect(outcome, constraint).toMatchObject({ code, constraint });
}

beforeAll(async () => {
  await getTestDatabase();
}, 120_000);

// ---------------------------------------------------------------------------

describe('the tables of groups and results (013 task 3.1; design D7)', () => {
  it.each(TABLES)('%s has exactly the columns of the design', async (table) => {
    expect(await columnsOf(table)).toEqual(EXPECTED_COLUMNS[table]);
  });

  it('a scorecard has a group, which can be null', async () => {
    expect(await columnsOf(SCORECARD)).toMatchObject({ group_id: 'uuid' });
    const { tenantId, blueprintId } = await seedParent();
    const groupId = await seedGroup(tenantId, 'readiness');
    await seedScorecard(tenantId, blueprintId, { group_id: groupId });
    expect(await valuesOf(SCORECARD, 'group_id', tenantId)).toEqual(
      expect.arrayContaining([null, groupId]),
    );
  });

  it('a group and a scorecard are unique by tenant and id, and each table has its primary key', async () => {
    const parts = await schemaOf(await getOwnerPool());
    const constraintsOf = (table: string): string[] =>
      parts
        .filter(({ object, definition }) => object === table && definition.startsWith('constraint'))
        .map(({ definition }) => definition);
    expect(constraintsOf(GROUP)).toContain(
      'constraint catalog_scorecard_group_tenant_id_uq UNIQUE (tenant_id, id)',
    );
    expect(constraintsOf(SCORECARD)).toContain(
      'constraint catalog_scorecard_tenant_id_uq UNIQUE (tenant_id, id)',
    );
    for (const [table, key] of [
      [GROUP, 'id'],
      [RESULT, 'tenant_id, scorecard_id, entity_id'],
      [WALK, 'tenant_id, scorecard_id'],
      [CURSOR, 'tenant_id'],
    ] as const) {
      expect(constraintsOf(table).join('\n'), table).toContain(`PRIMARY KEY (${key})`);
    }
  });

  it('the identifier of a group is unique in its tenant, and free in another one', async () => {
    const tenantId = newTenantId();
    await seed(GROUP, groupRow(tenantId));
    expectViolation(
      await insert(OWNER, GROUP, groupRow(tenantId)),
      UNIQUE_VIOLATION,
      'catalog_scorecard_group_identifier_uq',
    );
    await seed(GROUP, groupRow(tenantId, { identifier: 'another' }));
    await seed(GROUP, groupRow(newTenantId()));
  });

  it('the identifier of a group has 1 to 35 characters', async () => {
    const tenantId = newTenantId();
    for (const identifier of ['x', 'x'.repeat(35)]) {
      await seed(GROUP, groupRow(tenantId, { identifier }));
    }
    for (const identifier of ['', 'x'.repeat(36)]) {
      expectViolation(
        await insert(OWNER, GROUP, groupRow(tenantId, { identifier })),
        CHECK_VIOLATION,
        'catalog_scorecard_group_identifier_check',
      );
    }
  });

  it.each(['created_by_type', 'updated_by_type'])(
    '%s of a group accepts the four actor types only',
    async (column) => {
      const tenantId = newTenantId();
      for (const type of ACTOR_TYPES) {
        await seed(GROUP, groupRow(tenantId, { identifier: type, [column]: type }));
      }
      const refused = await insert(OWNER, GROUP, groupRow(tenantId, { [column]: 'robot' }));
      expectCode(refused, CHECK_VIOLATION, column);
      expect(refused.constraint).toContain(column);
    },
  );

  it('an entity has one result in a scorecard, and a scorecard one walk', async () => {
    const parent = await seedParent();
    for (const table of [RESULT, WALK, CURSOR] as const) {
      await seed(table, rowOf(table, parent));
      expectCode(await insert(OWNER, table, rowOf(table, parent)), UNIQUE_VIOLATION, table);
    }
    const another = await seedEntity(parent.tenantId, parent.blueprintId);
    await seed(RESULT, resultRow({ ...parent, entityId: another }));
  });

  it('the reason of a walk is `first`, `time` or null', async () => {
    const { tenantId, blueprintId } = await seedParent();
    for (const reason of ['first', 'time', null]) {
      const scorecardId = await seedScorecard(tenantId, blueprintId);
      const position = randomUUID();
      await seed(WALK, walkRow({ tenantId, scorecardId }, { reason, position, next_at: NOW }));
    }
    const scorecardId = await seedScorecard(tenantId, blueprintId);
    for (const reason of ['change', '']) {
      const refused = await insert(OWNER, WALK, walkRow({ tenantId, scorecardId }, { reason }));
      expectCode(refused, CHECK_VIOLATION, reason);
    }
  });
});

describe('the foreign keys stay inside the tenant (013 task 3.1; design D7)', () => {
  it('refuses a group that does not exist, and one of another tenant', async () => {
    const { tenantId, blueprintId } = await seedParent();
    const foreign = await seedGroup(newTenantId(), 'readiness');
    for (const groupId of [randomUUID(), foreign]) {
      const row = { id: randomUUID(), tenant_id: tenantId, blueprint_id: blueprintId };
      expectViolation(
        await insert(OWNER, SCORECARD, {
          ...row,
          identifier: 'member',
          definition: '{}',
          ...WRITTEN,
          group_id: groupId,
        }),
        FOREIGN_KEY_VIOLATION,
        'catalog_scorecard_group_fk',
      );
    }
  });

  it('refuses a scorecard or an entity that does not exist, and one of another tenant', async () => {
    const parent = await seedParent();
    const foreign = await seedParent();
    for (const scorecardId of [randomUUID(), foreign.scorecardId]) {
      expectViolation(
        await insert(OWNER, RESULT, resultRow({ ...parent, scorecardId })),
        FOREIGN_KEY_VIOLATION,
        'catalog_rule_result_scorecard_fk',
      );
      expectViolation(
        await insert(OWNER, WALK, walkRow({ ...parent, scorecardId })),
        FOREIGN_KEY_VIOLATION,
        'catalog_rule_result_walk_scorecard_fk',
      );
    }
    for (const entityId of [randomUUID(), foreign.entityId]) {
      expectViolation(
        await insert(OWNER, RESULT, resultRow({ ...parent, entityId })),
        FOREIGN_KEY_VIOLATION,
        'catalog_rule_result_entity_fk',
      );
    }
  });
});

describe('each cascade, as tayzu_app in its tenant (013 task 3.1; design D7)', () => {
  /** Two scorecards, one of them of a group, each with a walk and a result of each of two entities. */
  async function seedResults() {
    const parent = await seedParent();
    const { tenantId, blueprintId } = parent;
    const groupId = await seedGroup(tenantId, 'readiness');
    const memberId = await seedScorecard(tenantId, blueprintId, { group_id: groupId });
    const otherEntityId = await seedEntity(tenantId, blueprintId);
    for (const scorecardId of [parent.scorecardId, memberId]) {
      await seed(WALK, walkRow({ tenantId, scorecardId }));
      for (const entityId of [parent.entityId, otherEntityId]) {
        await seed(RESULT, resultRow({ tenantId, scorecardId, entityId }));
      }
    }
    return { ...parent, groupId, memberId, otherEntityId };
  }

  async function deleteById(table: string, tenantId: string, id: string): Promise<void> {
    const deleted = await attempt(app(tenantId), `delete from ${table} where id = $1`, [id]);
    expectDone(deleted, `${table} is deleted`);
  }

  it('deleting a group deletes its scorecards with their results, and no other', async () => {
    const seeded = await seedResults();
    const { tenantId, scorecardId, blueprintId } = seeded;
    const otherGroup = await seedGroup(tenantId, 'another');
    const otherMember = await seedScorecard(tenantId, blueprintId, { group_id: otherGroup });

    await deleteById(GROUP, tenantId, seeded.groupId);

    expect(await valuesOf(GROUP, 'id', tenantId)).toEqual([otherGroup]);
    expect(await valuesOf(SCORECARD, 'id', tenantId)).toEqual([scorecardId, otherMember].sort());
    expect(await valuesOf(WALK, 'scorecard_id', tenantId)).toEqual([scorecardId]);
    expect(await valuesOf(RESULT, 'scorecard_id', tenantId)).toEqual([scorecardId, scorecardId]);
    expect(await valuesOf('catalog_entity', 'id', tenantId), 'the entities stay').toHaveLength(2);
  });

  it('deleting a scorecard deletes its results and its walk, and no other', async () => {
    const { tenantId, scorecardId, memberId, groupId } = await seedResults();

    await deleteById(SCORECARD, tenantId, memberId);

    expect(await valuesOf(WALK, 'scorecard_id', tenantId)).toEqual([scorecardId]);
    expect(await valuesOf(RESULT, 'scorecard_id', tenantId)).toEqual([scorecardId, scorecardId]);
    expect(await valuesOf(GROUP, 'id', tenantId), 'the group stays').toEqual([groupId]);
  });

  it('deleting an entity deletes its results, and no other', async () => {
    const { tenantId, entityId, otherEntityId } = await seedResults();

    await deleteById('catalog_entity', tenantId, entityId);

    expect(await valuesOf(RESULT, 'entity_id', tenantId)).toEqual([otherEntityId, otherEntityId]);
    expect(await valuesOf(WALK, 'scorecard_id', tenantId), 'the walks stay').toHaveLength(2);
    expect(await valuesOf(SCORECARD, 'id', tenantId), 'the scorecards stay').toHaveLength(2);
  });

  it('deleting a blueprint deletes its scorecard of a group with its walk, and not the group', async () => {
    const { tenantId, groupId, scorecardId, memberId } = await seedResults();
    const blueprintId = await seedBlueprint(tenantId);
    const deleted = await seedScorecard(tenantId, blueprintId, { group_id: groupId });
    await seed(WALK, walkRow({ tenantId, scorecardId: deleted }));

    await deleteById('catalog_blueprint', tenantId, blueprintId);

    const kept = [scorecardId, memberId].sort();
    expect(await valuesOf(SCORECARD, 'id', tenantId)).toEqual(kept);
    expect(await valuesOf(WALK, 'scorecard_id', tenantId)).toEqual(kept);
    expect(await valuesOf(GROUP, 'id', tenantId)).toEqual([groupId]);
  });
});

describe('the kinds of an event (013 task 3.1; design D7)', () => {
  it.each(['blueprint', 'entity', 'rule_result'])('accepts %s', async (kind) => {
    const tenantId = newTenantId();
    expectDone(await insert(app(tenantId), EVENT, eventRow(tenantId, kind)), kind);
  });

  it.each(['scorecard_group', 'scorecard', ''])('refuses "%s"', async (kind) => {
    const refused = await insert(OWNER, EVENT, eventRow(newTenantId(), kind));
    expectViolation(refused, CHECK_VIOLATION, KIND_CHECK);
  });
});

describe('isolation and roles (013 task 3.1; design D7)', () => {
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
    const { rows } = await attempt(
      OWNER,
      `select rolname::text as role from pg_roles
        where rolname in ('tayzu_app', 'tayzu_auth', 'tayzu_deletion_admin', 'tayzu_integrations',
                          'tayzu_purge', 'tayzu_purge_warning', 'tayzu_rate_limit_prune',
                          'tayzu_workflows')`,
    );
    expect(rows).toHaveLength(8);
    const expected = (role: string, table: Table): Reach[string] | undefined => {
      const all = Object.keys(EXPECTED_COLUMNS[table]).sort();
      if (role === 'tayzu_app') return { SELECT: all, INSERT: all, UPDATE: all, DELETE: ['*'] };
      if (role === 'tayzu_purge') return { SELECT: all, DELETE: ['*'] };
      return role === 'tayzu_workflows' && table === CURSOR ? { SELECT: all } : undefined;
    };
    for (const role of rows.map((row) => String(row.role))) {
      const reach = await reachOf(pool, role);
      for (const table of TABLES) {
        expect(reach[`public.${table}`], `${role} on ${table}`).toEqual(expected(role, table));
      }
    }
  });

  it('tayzu_workflows reads the cursor of every tenant, and PostgreSQL refuses it the rest', async () => {
    const tenants = [newTenantId(), newTenantId()].sort();
    for (const tenantId of tenants) await seed(CURSOR, cursorRow(tenantId));
    const read = await attempt(
      WORKER,
      `select tenant_id, last_seq::int as last_seq, next_at from ${CURSOR}
        where tenant_id = any($1::text[]) order by tenant_id`,
      [tenants],
    );
    expect(read.rows).toEqual(
      tenants.map((tenantId) => ({ tenant_id: tenantId, last_seq: 1, next_at: NOW })),
    );
    for (const statement of [
      `update ${CURSOR} set last_seq = 2`,
      `delete from ${CURSOR}`,
      `insert into ${CURSOR} (tenant_id, last_seq, next_at) values ('tenant', 1, now())`,
      ...[GROUP, RESULT, WALK].map((table) => `select 1 from ${table}`),
    ]) {
      expectCode(await attempt(WORKER, statement), INSUFFICIENT_PRIVILEGE, statement);
    }
  });

  describe.each(TABLES)('tayzu_app on %s', (table) => {
    const change = {
      [GROUP]: 'version = 9',
      [RESULT]: 'level = 9',
      [WALK]: 'scorecard_version = 9',
      [CURSOR]: 'last_seq = 9',
    }[table];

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

describe(`the migration ${TAG} (013 task 3.1)`, () => {
  it('follows 0024 in the journal and in the snapshots', async () => {
    const { entries } = JSON.parse(await read('meta', '_journal.json')) as {
      entries: { idx: number; when: number; tag: string }[];
    };
    const [previous, entry] = entries.slice(24, 26);
    expect(entry).toMatchObject({ idx: 25, tag: TAG });
    // drizzle applies only an entry newer than the last one applied.
    expect(entry?.when).toBeGreaterThan(previous?.when ?? Number.MAX_SAFE_INTEGER);
    const snapshot = async (name: string): Promise<Row> =>
      JSON.parse(await read('meta', `${name}_snapshot.json`)) as Row;
    expect((await snapshot('0025')).prevId).toBe((await snapshot('0024')).id);
  });

  describe('on a private scratch database', () => {
    let scratch: Scratch;

    beforeAll(async () => {
      scratch = await createScratch('tayzu_scorecard_groups');
      await scratch.pool.query(await read('down', `${NEXT_TAG}.down.sql`));
    }, 120_000);

    afterAll(async () => {
      await scratch.drop();
    }, 60_000);

    it('goes down, keeping the scorecards of a group and the events of a result, and up again to the same schema', async () => {
      const { pool } = scratch;
      const parent = await seedParent(pool);
      const { tenantId, blueprintId, scorecardId } = parent;
      const groupId = await seedGroup(tenantId, 'readiness', pool);
      const memberId = await seedScorecard(tenantId, blueprintId, { group_id: groupId }, pool);
      for (const table of [RESULT, WALK, CURSOR] as const) {
        await seed(table, rowOf(table, parent), pool);
      }
      await seed(EVENT, eventRow(tenantId, 'rule_result'), pool);
      const migrated = await schemaOf(pool);

      await pool.query(await read('down', `${TAG}.down.sql`));

      const down = await schemaOf(pool);
      const isKindCheck = ({ definition }: SchemaPart): boolean =>
        definition.startsWith(`constraint ${KIND_CHECK} `);
      const added = /\bgroup_id\b|\bcatalog_scorecard_tenant_id_uq\b/;
      const isNew = ({ object, definition }: SchemaPart): boolean =>
        (TABLES as readonly string[]).includes(object) ||
        (object === SCORECARD && added.test(definition));
      expect(down.filter(isNew), 'nothing new is left').toEqual([]);
      expect(
        down.filter((part) => !isKindCheck(part)),
        'the rest is as it was',
      ).toEqual(migrated.filter((part) => !isNew(part) && !isKindCheck(part)));
      const [check, ...others] = down.filter(isKindCheck);
      expect(others).toEqual([]);
      expect(check?.definition).toMatch(/'blueprint'.*'entity'.* NOT VALID$/);
      expect(check?.definition).not.toContain('rule_result');

      const scorecards = await pool.query<{ id: string }>(
        `select id from ${SCORECARD} where tenant_id = $1`,
        [tenantId],
      );
      expect(scorecards.rows.map(({ id }) => id).sort(), 'the scorecards stay').toEqual(
        [scorecardId, memberId].sort(),
      );
      const events = await pool.query(`select resource_kind from ${EVENT} where tenant_id = $1`, [
        tenantId,
      ]);
      expect(events.rows, 'the event stays').toEqual([{ resource_kind: 'rule_result' }]);
      expectViolation(
        await insert(OWNER, EVENT, eventRow(newTenantId(), 'rule_result'), pool),
        CHECK_VIOLATION,
        KIND_CHECK,
      );
      await seed(EVENT, eventRow(newTenantId(), 'entity'), pool);

      for (const statement of (await read(`${TAG}.sql`)).split('--> statement-breakpoint')) {
        await pool.query(statement);
      }
      expect(await schemaOf(pool), 'the same schema as after the first up').toEqual(migrated);
    }, 60_000);
  });
});
