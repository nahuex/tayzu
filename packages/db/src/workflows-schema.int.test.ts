/**
 * Integration test for tasks 2.1 and 2.2 of 006-workflow-engine-core (migration `0022_workflows`,
 * Checkpoint 3 in Q11; design D13): the seven tables, their isolation, the role `tayzu_workflows`,
 * the type of actor `workflow` in the catalog, and up, down and up again.
 *
 * The columns, checks and privileges are those after `0023_workflow_approvals` (055 task 2.1, design
 * D6), whose own test is `workflow-approvals-schema.int.test.ts`.
 *
 * What `tayzu_purge` may do is in `tenant-deletion-grants.int.test.ts`. Every id is random.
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

const WORKFLOW = 'workflow';
const VERSION = 'workflow_version';
const TRIGGER = 'workflow_trigger';
const RUN = 'workflow_run';
const NODE_RUN = 'workflow_node_run';
const CURSOR = 'workflow_event_cursor';
const SECRET = 'workflow_secret';
const TABLES = [WORKFLOW, VERSION, TRIGGER, RUN, NODE_RUN, CURSOR, SECRET] as const;
type Table = (typeof TABLES)[number];

const ROLE = 'tayzu_workflows';
const WORKER: Actor = { role: 'workflows' };
const TAG = '0022_workflows';
/** They go down first, in this order: they depend on the role or on the tables of this one. */
const NEXT_TAGS = [
  '0029_rule_deadlines',
  '0028_catalog_timer',
  '0027_computed_properties',
  '0026_workflow_run_management',
  '0025_scorecard_groups_and_results',
  '0023_workflow_approvals',
];

const ACTOR_TYPES = ['user', 'agent', 'integration', 'system'];
const TRIGGER_TYPES = ['manual', 'event', 'schedule', 'workflow', 'run'];
const ENDED_STATES = ['succeeded', 'failed'];
const ACTIVE_STATES = ['queued', 'running', 'waiting'];

// ---------------------------------------------------------------------------
// The columns: `type`, or `type?` for one that is empty until something happens.

const TIME = 'timestamp with time zone';
const CREATED = { created_at: TIME, created_by_type: 'text', created_by_id: 'text' };
const AUDIT = { ...CREATED, updated_at: TIME, updated_by_type: 'text', updated_by_id: 'text' };

const COLUMNS: Readonly<Record<Table, Readonly<Record<string, string>>>> = {
  [WORKFLOW]: {
    id: 'uuid',
    tenant_id: 'text',
    identifier: 'text',
    title: 'text',
    version: 'integer',
    last_problem: 'jsonb?',
    skipped_events: 'integer',
    ...AUDIT,
  },
  [VERSION]: {
    tenant_id: 'text',
    workflow_id: 'uuid',
    version: 'integer',
    definition: 'jsonb',
    ...CREATED,
  },
  [TRIGGER]: {
    tenant_id: 'text',
    workflow_id: 'uuid',
    identifier: 'text',
    type: 'text',
    published: 'boolean',
    blueprint_identifier: 'text?',
    after_seq: 'bigint?',
    next_at: `${TIME}?`,
    source_workflow: 'text?',
  },
  [RUN]: {
    id: 'uuid',
    tenant_id: 'text',
    workflow_id: 'uuid',
    version: 'integer',
    trigger: 'text',
    trigger_type: 'text',
    state: 'text',
    reason: 'text?',
    failed_node: 'text?',
    trigger_output: 'jsonb',
    launched_by_type: 'text?',
    launched_by_id: 'text?',
    chain: 'integer',
    trace_parent: 'text?',
    event_seq: 'bigint?',
    scheduled_for: `${TIME}?`,
    attempts: 'integer',
    lease_id: 'uuid?',
    lease_until: `${TIME}?`,
    not_before: TIME,
    wait_until: `${TIME}?`,
    created_at: TIME,
    started_at: `${TIME}?`,
    finished_at: `${TIME}?`,
    caused_by: 'jsonb?',
    output: 'jsonb?',
    concluded: 'boolean',
    cancelled_by_type: 'text?',
    cancelled_by_id: 'text?',
    cancel_requested_at: `${TIME}?`,
    retries: 'integer',
    last_retry_at: `${TIME}?`,
    first_finished_at: `${TIME}?`,
    cause_unknown: 'boolean',
  },
  [NODE_RUN]: {
    id: 'uuid',
    tenant_id: 'text',
    run_id: 'uuid',
    node: 'text',
    attempt: 'integer',
    state: 'text',
    output: 'jsonb?',
    outlet: 'text?',
    request: 'jsonb?',
    report: 'jsonb?',
    reported_at: `${TIME}?`,
    reason: 'text?',
    deadline: `${TIME}?`,
    started_at: TIME,
    finished_at: `${TIME}?`,
    asks: 'jsonb?',
    links: 'jsonb?',
    webhook_id: 'uuid?',
  },
  [CURSOR]: { tenant_id: 'text', last_seq: 'bigint', updated_at: TIME },
  [SECRET]: {
    tenant_id: 'text',
    kind: 'text',
    name: 'text',
    key_id: 'text',
    wrapped_key: 'bytea',
    nonce: 'bytea',
    ciphertext: 'bytea',
    ...AUDIT,
  },
};

// ---------------------------------------------------------------------------
// Rows. What has a default is left out.

const DAY_MS = 86_400_000;
const daysAgo = (days: number): Date => new Date(Date.now() - days * DAY_MS);
const newTenantId = (): string => `tenant-${randomUUID()}`;

const created = (): Row => ({
  created_at: new Date(),
  created_by_type: 'user',
  created_by_id: 'user-1',
});
const audit = (): Row => ({
  ...created(),
  updated_at: new Date(),
  updated_by_type: 'user',
  updated_by_id: 'user-1',
});

interface Parent {
  readonly tenantId: string;
  readonly workflowId: string;
  readonly runId: string;
}

/** A row that `table` accepts beside what `seedWorkflow` writes. */
function rowOf(table: Table, parent: Parent, overrides: Row = {}): Row {
  const { tenantId: tenant_id, workflowId: workflow_id, runId: run_id } = parent;
  const rows: Record<Table, () => Row> = {
    [WORKFLOW]: () => ({
      id: randomUUID(),
      identifier: `w-${randomUUID()}`,
      title: 'Deploy',
      version: 1,
      ...audit(),
    }),
    [VERSION]: () => ({ workflow_id, version: 2, definition: '{}', ...created() }),
    [TRIGGER]: () => ({ workflow_id, identifier: 'by-hand', type: 'manual', published: true }),
    [RUN]: () => ({
      id: randomUUID(),
      workflow_id,
      version: 1,
      trigger: 'by-hand',
      trigger_type: 'manual',
      state: 'queued',
      trigger_output: '{}',
      created_at: daysAgo(1),
    }),
    [NODE_RUN]: () => ({
      id: randomUUID(),
      run_id,
      node: 'call',
      state: 'started',
      started_at: new Date(),
    }),
    [CURSOR]: () => ({ last_seq: 3, updated_at: new Date() }),
    [SECRET]: () => ({
      kind: 'secret',
      name: 'deployer',
      key_id: 'key-1',
      wrapped_key: Buffer.from([1]),
      nonce: Buffer.from([2]),
      ciphertext: Buffer.from([3]),
      ...audit(),
    }),
  };
  return { tenant_id, ...rows[table](), ...overrides };
}

async function seed(table: Table, parent: Parent, overrides: Row = {}, pool?: Pool): Promise<Row> {
  const row = rowOf(table, parent, overrides);
  expectDone(await insert(OWNER, table, row, pool), `${table} is seeded`);
  return row;
}

/** A workflow with its version 1. */
async function seedWorkflow(tenantId = newTenantId(), pool?: Pool): Promise<Parent> {
  const parent = { tenantId, workflowId: randomUUID(), runId: randomUUID() };
  await seed(WORKFLOW, parent, { id: parent.workflowId }, pool);
  await seed(VERSION, parent, { version: 1 }, pool);
  return parent;
}

async function seedRun(parent: Parent, overrides: Row = {}): Promise<string> {
  return String((await seed(RUN, parent, overrides)).id);
}

/** What a new row of `table` references, and nothing else, so its other rows are none. */
async function parentFor(table: Table, tenantId = newTenantId()): Promise<Parent> {
  if (table === WORKFLOW || table === CURSOR || table === SECRET) {
    return { tenantId, workflowId: '', runId: '' };
  }
  const parent = await seedWorkflow(tenantId);
  if (table === NODE_RUN) await seed(RUN, parent, { id: parent.runId });
  return parent;
}

/** Every row of `tenantId`, as JSON, read by the owner. */
async function tenantRows(table: Table, tenantId: string): Promise<Row[]> {
  const { rows } = await (
    await getOwnerPool()
  ).query<{ row: Row }>(
    `select to_jsonb(t) as row from ${table} t where tenant_id = $1 order by to_jsonb(t)::text`,
    [tenantId],
  );
  return rows.map(({ row }) => row);
}

async function countsOf(tenantId: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of TABLES) counts[table] = (await tenantRows(table, tenantId)).length;
  return counts;
}

beforeAll(async () => {
  // Migrates the shared database, and gives the owner every role of the platform.
  await getTestDatabase();
});

// ---------------------------------------------------------------------------

describe('the workflow tables (006 task 2.1; design D13)', () => {
  it.each(TABLES)('%s has exactly the approved columns', async (table) => {
    const { rows } = await attempt(
      OWNER,
      `select attname::text as name,
              format_type(atttypid, atttypmod) || case when attnotnull then '' else '?' end as type
         from pg_attribute
        where attrelid = to_regclass('public.' || $1) and attnum > 0 and not attisdropped`,
      [table],
    );
    expect(Object.fromEntries(rows.map(({ name, type }) => [name, type]))).toEqual(COLUMNS[table]);
  });

  it('a new row starts with the defaults', async () => {
    const parent = await parentFor(NODE_RUN);
    await seed(NODE_RUN, parent);
    const [workflow] = await tenantRows(WORKFLOW, parent.tenantId);
    const [run] = await tenantRows(RUN, parent.tenantId);
    const [node] = await tenantRows(NODE_RUN, parent.tenantId);
    expect(workflow).toMatchObject({ skipped_events: 0 });
    expect(run).toMatchObject({
      chain: 0,
      attempts: 0,
      concluded: false,
      retries: 0,
      cause_unknown: false,
    });
    expect(Math.abs(Date.parse(String(run?.not_before)) - Date.now())).toBeLessThan(DAY_MS / 24);
    expect(node).toMatchObject({ attempt: 1 });
  });

  it.each<{ table: Table; column: string; accepted: unknown[]; refused: unknown[]; with?: Row }>([
    {
      table: WORKFLOW,
      column: 'identifier',
      accepted: ['a', 'a'.repeat(64)],
      refused: ['', 'a'.repeat(65)],
    },
    {
      table: WORKFLOW,
      column: 'title',
      accepted: ['a', 'a'.repeat(120)],
      refused: ['', 'a'.repeat(121)],
    },
    { table: WORKFLOW, column: 'version', accepted: [1], refused: [0] },
    ...[WORKFLOW, SECRET].flatMap((table) =>
      ['created_by_type', 'updated_by_type'].map((column) => ({
        table: table as Table,
        column,
        accepted: ACTOR_TYPES,
        refused: ['robot', 'workflow'],
      })),
    ),
    {
      table: VERSION,
      column: 'created_by_type',
      accepted: ACTOR_TYPES,
      refused: ['robot', 'workflow'],
    },
    { table: TRIGGER, column: 'type', accepted: ['manual'], refused: ['webhook'] },
    { table: RUN, column: 'trigger_type', accepted: TRIGGER_TYPES, refused: ['webhook'] },
    {
      table: RUN,
      column: 'state',
      accepted: [...ACTIVE_STATES, ...ENDED_STATES],
      // `cancelled` has more rules: `workflow-run-management-migration.int.test.ts`.
      refused: ['ended'],
    },
    { table: RUN, column: 'chain', accepted: [0, 1], refused: [-1] },
    {
      table: RUN,
      column: 'launched_by_type',
      accepted: ACTOR_TYPES,
      refused: ['robot', 'workflow'],
      with: { launched_by_id: 'user-1' },
    },
    {
      table: NODE_RUN,
      column: 'state',
      accepted: ['started', 'waiting', ...ENDED_STATES],
      refused: ['queued'],
    },
    { table: NODE_RUN, column: 'attempt', accepted: [1, 2], refused: [0] },
    { table: SECRET, column: 'kind', accepted: ['secret', 'signing_key'], refused: ['token'] },
    {
      table: SECRET,
      column: 'name',
      accepted: ['a', 'a'.repeat(64)],
      refused: ['', 'a'.repeat(65)],
    },
  ])('$table.$column takes only its values', async ({ table, column, accepted, refused, ...c }) => {
    for (const value of accepted) {
      const row = rowOf(table, await parentFor(table), { ...c.with, [column]: value });
      expectDone(await insert(OWNER, table, row), String(value));
    }
    for (const value of refused) {
      const row = rowOf(table, await parentFor(table), { ...c.with, [column]: value });
      expectCode(await insert(OWNER, table, row), CHECK_VIOLATION, String(value));
    }
  });

  it('a trigger has exactly the columns of its type', async () => {
    const parent = await seedWorkflow();
    const blueprint = { blueprint_identifier: 'service' };
    const seq = { after_seq: 0 };
    const next = { next_at: new Date() };
    const source = { source_workflow: 'deploy' };
    const accepted: Row[] = [
      { type: 'manual' },
      { type: 'event', ...blueprint, ...seq },
      { type: 'schedule', ...next },
      { type: 'workflow' },
      { type: 'run', ...source },
    ];
    const refused: Row[] = [
      { type: 'manual', ...blueprint },
      { type: 'manual', ...seq },
      { type: 'manual', ...next },
      { type: 'event' },
      { type: 'event', ...blueprint },
      { type: 'event', ...seq },
      { type: 'event', ...blueprint, ...seq, ...next },
      { type: 'schedule' },
      { type: 'schedule', ...next, ...blueprint },
      { type: 'schedule', ...next, ...seq },
      { type: 'manual', ...source },
      { type: 'event', ...blueprint, ...seq, ...source },
      { type: 'schedule', ...next, ...source },
      { type: 'workflow', ...source },
      { type: 'run' },
      { type: 'run', ...source, ...next },
    ];
    for (const shape of accepted) {
      const row = rowOf(TRIGGER, parent, { identifier: String(shape.type), ...shape });
      expectDone(await insert(OWNER, TRIGGER, row), JSON.stringify(shape));
    }
    for (const shape of refused) {
      const row = rowOf(TRIGGER, parent, { identifier: 'other', ...shape });
      expect(await insert(OWNER, TRIGGER, row), JSON.stringify(shape)).toMatchObject({
        code: CHECK_VIOLATION,
        constraint: 'workflow_trigger_shape_check',
      });
    }
  });

  it('who launched a run is a type and an id, or neither', async () => {
    const parent = await seedWorkflow();
    const type = { launched_by_type: 'user' };
    const id = { launched_by_id: 'user-1' };
    for (const both of [{}, { ...type, ...id }]) await seed(RUN, parent, both);
    for (const half of [type, id]) {
      const refused = await insert(OWNER, RUN, rowOf(RUN, parent, half));
      expectCode(refused, CHECK_VIOLATION, JSON.stringify(half));
    }
  });

  const at = new Date();
  const eventRun = { trigger: 'on-change', trigger_type: 'event', event_seq: 7 };
  const scheduledRun = { trigger: 'nightly', trigger_type: 'schedule', scheduled_for: at };
  it.each<{ what: string; table: Table; row: Row; others: Row[]; constraint?: string }>([
    {
      what: 'one identifier in an organization',
      table: WORKFLOW,
      row: { identifier: 'deploy' },
      others: [{ identifier: 'other' }],
      constraint: 'workflow_identifier_uq',
    },
    { what: 'one row for a version', table: VERSION, row: {}, others: [{ version: 3 }] },
    {
      what: 'one trigger with an identifier',
      table: TRIGGER,
      row: {},
      others: [{ identifier: 'other' }],
    },
    {
      what: 'one run for an event and a trigger',
      table: RUN,
      row: eventRun,
      others: [{ ...eventRun, event_seq: 8 }, { ...eventRun, trigger: 'other' }, {}, {}],
      constraint: 'workflow_run_event_uq',
    },
    {
      what: 'one run for a scheduled time and a trigger',
      table: RUN,
      row: scheduledRun,
      others: [
        { ...scheduledRun, scheduled_for: new Date(at.getTime() + 60_000) },
        { ...scheduledRun, trigger: 'other' },
        {},
        {},
      ],
      constraint: 'workflow_run_schedule_uq',
    },
    {
      what: 'one try of a node',
      table: NODE_RUN,
      row: {},
      others: [{ attempt: 2 }, { node: 'b' }],
    },
    { what: 'one cursor in an organization', table: CURSOR, row: {}, others: [] },
    {
      what: 'one secret of a kind with a name',
      table: SECRET,
      row: {},
      others: [{ kind: 'signing_key' }, { name: 'other' }],
    },
  ])('$what', async ({ table, row, others, constraint }) => {
    const parent = await parentFor(table);
    await seed(table, parent, row);
    const again = await insert(OWNER, table, rowOf(table, parent, row));
    expectCode(again, UNIQUE_VIOLATION, 'the same again');
    if (constraint !== undefined) expect(again.constraint).toBe(constraint);
    for (const other of others) await seed(table, parent, other);
    await seed(table, await parentFor(table), row);
  });

  it('nothing references a row of another organization, or a version that does not exist', async () => {
    const parent = await parentFor(NODE_RUN);
    const foreign = { ...parent, tenantId: newTenantId() };
    for (const table of [VERSION, TRIGGER, RUN, NODE_RUN] as const) {
      const refused = await insert(OWNER, table, rowOf(table, foreign));
      expectCode(refused, FOREIGN_KEY_VIOLATION, table);
    }
    const refused = await insert(OWNER, RUN, rowOf(RUN, parent, { version: 9 }));
    expectCode(refused, FOREIGN_KEY_VIOLATION, 'the version');
  });

  it('a version in use is not deleted alone, and deleting the workflow deletes all of it', async () => {
    const parent = await parentFor(NODE_RUN);
    const { tenantId, workflowId } = parent;
    for (const table of [VERSION, TRIGGER, NODE_RUN, CURSOR, SECRET] as const) {
      await seed(table, parent);
    }
    await seedWorkflow(tenantId);
    const actor = app(tenantId);
    const deleteVersion = `delete from ${VERSION} where workflow_id = $1 and version = $2`;

    const inUse = await attempt(actor, deleteVersion, [workflowId, 1]);
    expectCode(inUse, FOREIGN_KEY_VIOLATION, 'the version of the run');
    expectDone(await attempt(actor, deleteVersion, [workflowId, 2]), 'a version with no run');
    expectDone(
      await attempt(actor, `delete from ${WORKFLOW} where id = $1`, [workflowId]),
      'the workflow',
    );
    expect(await countsOf(tenantId), 'the other workflow and what is of no workflow').toEqual({
      [WORKFLOW]: 1,
      [VERSION]: 1,
      [TRIGGER]: 0,
      [RUN]: 0,
      [NODE_RUN]: 0,
      [CURSOR]: 1,
      [SECRET]: 1,
    });
  });

  it('the published triggers of each kind have a partial index', async () => {
    const { rows } = await attempt(
      OWNER,
      `select c.relname::text as name, pg_get_indexdef(i.indexrelid, 1, true) as first,
              i.indnatts::int as columns, pg_get_expr(i.indpred, i.indrelid) as predicate
         from pg_index i join pg_class c on c.oid = i.indexrelid
        where i.indrelid = to_regclass('public.${TRIGGER}') and i.indpred is not null
        order by c.relname`,
    );
    const predicate = (type: string): unknown =>
      expect.stringMatching(new RegExp(`(?=.*'${type}')(?=.*\\bpublished\\b)`));
    expect(rows).toEqual([
      {
        name: 'workflow_trigger_event_idx',
        first: 'tenant_id',
        columns: 1,
        predicate: predicate('event'),
      },
      {
        name: 'workflow_trigger_run_idx',
        first: 'tenant_id',
        columns: 2,
        predicate: predicate('run'),
      },
      {
        name: 'workflow_trigger_schedule_idx',
        first: 'next_at',
        columns: 1,
        predicate: predicate('schedule'),
      },
    ]);
  });
});

// ---------------------------------------------------------------------------

const allColumns = (table: Table): string[] => Object.keys(COLUMNS[table]).sort();

/** Everything `tayzu_app` may do: a version never changes, and nobody deletes the cursor. */
const appReach = (table: Table): Record<string, string[]> => ({
  SELECT: allColumns(table),
  INSERT: allColumns(table),
  ...(table === VERSION ? {} : { UPDATE: allColumns(table) }),
  ...(table === CURSOR ? {} : { DELETE: ['*'] }),
});

/** A column that changes in each table, and its new value. */
const CHANGE: Readonly<Record<Table, readonly [string, unknown]>> = {
  [WORKFLOW]: ['title', 'Changed'],
  [VERSION]: ['definition', '{"changed":true}'],
  [TRIGGER]: ['published', false],
  [RUN]: ['reason', 'changed'],
  [NODE_RUN]: ['reason', 'changed'],
  [CURSOR]: ['last_seq', 9],
  [SECRET]: ['key_id', 'key-2'],
};

describe('tayzu_app on the workflow tables (006 task 2.1; design D13)', () => {
  it.each(TABLES)(
    '%s: row-level security is forced, and the grants are the approved',
    async (t) => {
      const { rows } = await attempt(
        OWNER,
        `select relrowsecurity as enabled, relforcerowsecurity as forced
         from pg_class where oid = to_regclass('public.' || $1)`,
        [t],
      );
      expect(rows).toEqual([{ enabled: true, forced: true }]);
      expect((await reachOf(await getOwnerPool(), 'tayzu_app'))[`public.${t}`]).toEqual(
        appReach(t),
      );
    },
  );

  it.each(TABLES)('%s: does what it may with its own rows, and no more', async (table) => {
    const parent = await parentFor(table);
    const { tenantId } = parent;
    const actor = app(tenantId);
    const [column, value] = CHANGE[table];

    expectDone(await insert(actor, table, rowOf(table, parent)), 'insert');
    const before = await tenantRows(table, tenantId);
    const read = await attempt(actor, `select tenant_id from ${table}`);
    expect(read.rows).toEqual(before.map(() => ({ tenant_id: tenantId })));

    const updated = await attempt(actor, `update ${table} set ${column} = $1`, [value]);
    if (table === VERSION) {
      expectCode(updated, INSUFFICIENT_PRIVILEGE, 'a version never changes');
      expect(await tenantRows(table, tenantId)).toEqual(before);
    } else {
      expectDone(updated, 'update');
      expect(await tenantRows(table, tenantId)).toMatchObject([{ [column]: value }]);
    }

    const moved = await attempt(actor, `update ${table} set tenant_id = $1`, [newTenantId()]);
    expectCode(moved, INSUFFICIENT_PRIVILEGE, 'a move to another organization');

    const deleted = await attempt(actor, `delete from ${table}`);
    if (table === CURSOR) expectCode(deleted, INSUFFICIENT_PRIVILEGE, 'delete');
    else expectDone(deleted, 'delete', before.length);
    expect(await tenantRows(table, tenantId)).toHaveLength(table === CURSOR ? 1 : 0);
  });

  describe.each([
    { who: 'with no tenant', actsAs: () => app() },
    { who: 'as another tenant', actsAs: () => app(newTenantId()) },
  ])('$who', ({ actsAs }) => {
    it.each(TABLES)('reaches no row of %s', async (table) => {
      const victim = await parentFor(table);
      await seed(table, victim);
      const before = await tenantRows(table, victim.tenantId);
      const [column, value] = CHANGE[table];

      for (const [statement, params] of [
        [`select * from ${table}`, []],
        [`select * from ${table} where tenant_id = $1`, [victim.tenantId]],
        [`update ${table} set ${column} = $2 where tenant_id = $1`, [victim.tenantId, value]],
        [`delete from ${table} where tenant_id = $1`, [victim.tenantId]],
      ] as const) {
        const outcome = await attempt(actsAs(), statement, params);
        const denied =
          (table === VERSION && statement.startsWith('update')) ||
          (table === CURSOR && statement.startsWith('delete'));
        expect(outcome, statement).toMatchObject({
          code: denied ? INSUFFICIENT_PRIVILEGE : undefined,
          rowCount: 0,
        });
      }
      expect(await tenantRows(table, victim.tenantId), 'unchanged').toEqual(before);

      // Everything the row references exists, so only the policy can refuse it.
      const target = await parentFor(table);
      const empty = await tenantRows(table, target.tenantId);
      const inserted = await insert(actsAs(), table, rowOf(table, target));
      expectCode(inserted, INSUFFICIENT_PRIVILEGE, 'insert');
      expect(await tenantRows(table, target.tenantId), 'nothing was inserted').toEqual(empty);
    });
  });
});

// ---------------------------------------------------------------------------

/** Everything the worker's role may reach, by column. */
const WORKER_REACH: Reach = {
  'public.workflow_trigger': { SELECT: ['next_at', 'published', 'tenant_id', 'type'] },
  'public.workflow_run': {
    SELECT: [
      ...['attempts', 'cancel_requested_at', 'concluded', 'created_at', 'finished_at', 'id'],
      ...[
        'lease_id',
        'lease_until',
        'not_before',
        'state',
        'tenant_id',
        'trigger_type',
        'wait_until',
        'workflow_id',
      ],
    ],
    UPDATE: [
      ...['attempts', 'finished_at', 'lease_id', 'lease_until', 'not_before', 'reason'],
      ...['started_at', 'state', 'wait_until'],
    ],
    DELETE: ['*'],
  },
  // 007 design D8, migration `0026`.
  'public.workflow_node_log': { SELECT: ['shown', 'tenant_id'] },
  'public.workflow_event_cursor': { SELECT: ['last_seq', 'tenant_id'] },
  'public.workflow_secret': { SELECT: ['key_id', 'tenant_id'] },
  'public.catalog_tenant_sequence': { SELECT: ['last_seq', 'tenant_id'] },
  // 013 design D7, migration `0025`.
  'public.catalog_rule_result_cursor': { SELECT: ['last_seq', 'next_at', 'tenant_id'] },
  // 011 design D8, migration `0027`.
  'public.catalog_calculation_cursor': { SELECT: ['last_seq', 'next_at', 'passes', 'tenant_id'] },
  // 060 design D9, migration `0028`: neither the entity nor the property.
  'public.catalog_timer': { SELECT: ['ends_at', 'tenant_id'] },
  // 057 design D8, migration `0029`: neither the entity nor the rule.
  'public.catalog_rule_deadline_cursor': { SELECT: ['last_seq', 'next_at', 'tenant_id'] },
  'public.catalog_rule_deadline': { SELECT: ['notice_at', 'tenant_id'] },
  'public.tenant_deletion_marker': { SELECT: ['state', 'tenant_id'] },
};

describe('What its database role can reach: tayzu_workflows (006 task 2.2; design D13)', () => {
  it('can log in, has no other attribute, and holds exactly the approved privileges', async () => {
    const { rows } = await attempt(
      OWNER,
      `select rolcanlogin, rolsuper or rolcreatedb or rolcreaterole or rolreplication
                or rolbypassrls as more,
              has_schema_privilege(oid, 'public', 'USAGE') as public_usage,
              has_schema_privilege(oid, 'public', 'CREATE') as public_create,
              has_schema_privilege(oid, 'auth', 'USAGE') as auth_usage
         from pg_roles where rolname = $1`,
      [ROLE],
    );
    expect(rows).toEqual([
      {
        rolcanlogin: true,
        more: false,
        public_usage: true,
        public_create: false,
        auth_usage: false,
      },
    ]);
    expect(await reachOf(await getOwnerPool(), ROLE)).toEqual(WORKER_REACH);
  });

  it('is not reachable from another platform role, and reaches none', async () => {
    const { rows } = await attempt(
      OWNER,
      `select r.rolname::text as role from pg_roles r
        where r.rolname like 'tayzu\\_%' and r.rolname <> $1::text
          and (pg_has_role(r.oid, $1::text::regrole, 'SET') or pg_has_role(r.oid, $1::text::regrole, 'USAGE')
            or pg_has_role($1::text::regrole, r.oid, 'SET') or pg_has_role($1::text::regrole, r.oid, 'USAGE'))`,
      [ROLE],
    );
    expect(await attempt(OWNER, 'select 1 from pg_roles where rolname = $1', [ROLE])).toMatchObject(
      { rowCount: 1 },
    );
    expect(rows).toEqual([]);
  });

  it.each([
    ['a definition', VERSION, ['definition']],
    ['a workflow', WORKFLOW, ['title', 'last_problem']],
    ['an output', NODE_RUN, ['output', 'request', 'report', 'asks']],
    [
      'the output of a trigger',
      RUN,
      ['trigger_output', 'launched_by_id', 'reason', 'caused_by', 'output'],
    ],
    ['the value of a secret', SECRET, ['ciphertext', 'wrapped_key', 'nonce', 'name']],
    [
      'the blueprint of a trigger',
      TRIGGER,
      ['blueprint_identifier', 'workflow_id', 'source_workflow'],
    ],
  ])('PostgreSQL refuses it %s', async (_, table, columns) => {
    for (const column of [...columns, '*']) {
      const read = await attempt(WORKER, `select ${column} from ${table}`);
      expectCode(read, INSUFFICIENT_PRIVILEGE, column);
    }
  });

  it('PostgreSQL refuses it every other table of the catalog and of the authentication', async () => {
    const { rows } = await attempt(
      OWNER,
      `select format('%I.%I', n.nspname, c.relname) as name
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where c.relkind in ('r', 'p')
          and c.relname not in ('catalog_tenant_sequence', 'catalog_rule_result_cursor',
                                'catalog_calculation_cursor', 'catalog_timer',
                                'catalog_rule_deadline_cursor', 'catalog_rule_deadline')
          and (n.nspname = 'auth' or (n.nspname = 'public' and c.relname like 'catalog\\_%'))`,
    );
    const names = rows.map(({ name }) => String(name));
    expect(names).toEqual(expect.arrayContaining(['auth.session', 'public.catalog_entity']));
    for (const name of names) {
      // `name` comes from pg_catalog, quoted by `format`.
      const read = await attempt(WORKER, `select 1 from ${name} limit 1`);
      expectCode(read, INSUFFICIENT_PRIVILEGE, name);
    }
  });

  it('reads of every organization what it needs to find the work', async () => {
    const tenants = [newTenantId(), newTenantId()].sort();
    for (const tenantId of tenants) {
      const parent = await seedWorkflow(tenantId);
      for (const table of [TRIGGER, RUN, CURSOR, SECRET] as const) await seed(table, parent);
      const sequence = { tenant_id: tenantId, last_seq: 5 };
      expectDone(await insert(OWNER, 'catalog_tenant_sequence', sequence), 'a sequence');
    }
    for (const [table, columns, expected] of [
      [TRIGGER, 'type, published, next_at', { type: 'manual', published: true, next_at: null }],
      [RUN, 'trigger_type, state, attempts', { trigger_type: 'manual', state: 'queued' }],
      [CURSOR, 'last_seq', { last_seq: '3' }],
      [SECRET, 'key_id', { key_id: 'key-1' }],
      ['catalog_tenant_sequence', 'last_seq', { last_seq: '5' }],
    ] as const) {
      const { rows } = await attempt(
        WORKER,
        `select tenant_id, ${columns} from ${table} where tenant_id = any($1) order by tenant_id`,
        [tenants],
      );
      expect(rows, table).toMatchObject(tenants.map((tenant_id) => ({ tenant_id, ...expected })));
    }
  });

  it('takes a run, parks it and ends it, and changes nothing else of it', async () => {
    const { tenantId, runId } = await parentFor(NODE_RUN);
    const [before] = await tenantRows(RUN, tenantId);
    const taken = await attempt(
      WORKER,
      `update ${RUN} set state = 'running', attempts = attempts + 1, lease_id = $2,
              lease_until = now() + interval '2 minutes', started_at = now()
        where id = (select id from ${RUN} where id = $1 and state = 'queued' and not_before <= now()
                     order by created_at limit 1 for update skip locked)
        returning id, tenant_id, attempts`,
      [runId, randomUUID()],
    );
    expect(taken.rows).toEqual([{ id: runId, tenant_id: tenantId, attempts: 1 }]);
    for (const change of [
      `state = 'waiting', lease_id = null, lease_until = null, wait_until = now()`,
      `state = 'failed', wait_until = null, not_before = now(), finished_at = now(), reason = 'lost'`,
    ]) {
      const changed = await attempt(WORKER, `update ${RUN} set ${change} where id = $1`, [runId]);
      expectDone(changed, change);
    }
    for (const change of [
      "tenant_id = 'x'",
      'version = 2',
      "trigger_output = '{}'",
      "failed_node = 'x'",
      "launched_by_id = 'x'",
      'chain = 0',
      'concluded = true',
      "output = '{}'",
      "caused_by = '[]'",
    ]) {
      const refused = await attempt(WORKER, `update ${RUN} set ${change} where id = $1`, [runId]);
      expectCode(refused, INSUFFICIENT_PRIVILEGE, change);
    }
    const [after] = await tenantRows(RUN, tenantId);
    expect(after).toEqual({
      ...before,
      state: 'failed',
      reason: 'lost',
      attempts: 1,
      not_before: after?.not_before,
      started_at: after?.started_at,
      finished_at: after?.finished_at,
    });
  });

  it.each(TABLES)('creates no row of %s', async (table) => {
    const parent = await parentFor(table);
    const refused = await insert(WORKER, table, rowOf(table, parent));
    expectCode(refused, INSUFFICIENT_PRIVILEGE, table);
  });

  it('deletes only the runs that ended more than 90 days ago, with their nodes', async () => {
    const parent = await seedWorkflow();
    const old: string[] = [];
    const kept: string[] = [];
    const add = async (ids: string[], state: string, finished_at: Date | null): Promise<void> => {
      const id = await seedRun(parent, { state, created_at: daysAgo(200), finished_at });
      await seed(NODE_RUN, { ...parent, runId: id });
      ids.push(id);
    };
    for (const state of ENDED_STATES) {
      await add(old, state, daysAgo(91));
      await add(kept, state, daysAgo(89));
    }
    for (const state of ACTIVE_STATES) {
      await add(kept, state, null);
      await add(kept, state, daysAgo(91));
    }

    // No filter on the age: only the policy keeps the others.
    const deleted = await attempt(WORKER, `delete from ${RUN} where tenant_id = $1`, [
      parent.tenantId,
    ]);
    expectDone(deleted, 'the old ones', old.length);
    const left = async (table: Table, key: string): Promise<unknown[]> =>
      (await tenantRows(table, parent.tenantId)).map((row) => row[key]).sort();
    expect(await left(RUN, 'id')).toEqual([...kept].sort());
    expect(await left(NODE_RUN, 'run_id')).toEqual([...kept].sort());
  });

  it('sees which organizations are being deleted, only while it is pending', async () => {
    const pending = newTenantId();
    const cancelled = newTenantId();
    for (const tenantId of [pending, cancelled]) {
      const seeded = await attempt(
        OWNER,
        `insert into tenant_deletion_marker
           (tenant_id, purge_after, requested_by, state, cancelled_at, cancelled_by)
         values ($1, now() + interval '14 days', 'user-1', $2,
                 case when $2 = 'cancelled' then now() end,
                 case when $2 = 'cancelled' then 'admin-1' end)`,
        [tenantId, tenantId === pending ? 'pending' : 'cancelled'],
      );
      expectDone(seeded, 'a marker');
    }
    const seen = await attempt(
      WORKER,
      'select tenant_id, state from tenant_deletion_marker where tenant_id = any($1)',
      [[pending, cancelled]],
    );
    expect(seen.rows).toEqual([{ tenant_id: pending, state: 'pending' }]);
  });
});

// ---------------------------------------------------------------------------

const WIDENED = [
  { table: 'catalog_change_event', column: 'actor_type' },
  { table: 'catalog_entity', column: 'created_by_type' },
  { table: 'catalog_entity', column: 'updated_by_type' },
].map((each) => ({ ...each, constraint: `${each.table}_${each.column}_check` }));

const changeEventRow = (tenantId: string, overrides: Row = {}): Row => ({
  tenant_id: tenantId,
  seq: 1,
  occurred_at: new Date(),
  actor_type: 'user',
  actor_id: 'actor-1',
  action: 'created',
  resource_kind: 'entity',
  blueprint_identifier: 'service',
  resource_identifier: 'api',
  version: 1,
  changed_fields: [],
  snapshot: '{}',
  ...overrides,
});

/** An entity, with its blueprint already seeded, or an event of the history. */
async function catalogRow(table: string, overrides: Row, pool?: Pool): Promise<Row> {
  const tenantId = newTenantId();
  if (table === 'catalog_change_event') return changeEventRow(tenantId, overrides);
  const common = { tenant_id: tenantId, version: 1, ...audit() };
  const id = randomUUID();
  const blueprint = { id, identifier: 'service', title: '{}', schema: '{}', ...common };
  expectDone(await insert(OWNER, 'catalog_blueprint', blueprint, pool), 'a blueprint');
  return {
    id: randomUUID(),
    blueprint_id: id,
    identifier: 'api',
    title: 'API',
    spec_properties: '{}',
    generation: 1,
    ...common,
    ...overrides,
  };
}

describe('the type of actor `workflow` in the catalog (006 task 2.1; design D13)', () => {
  it.each(WIDENED)('$constraint accepts it, and still no other', async (each) => {
    const { table, column, constraint } = each;
    for (const type of [...ACTOR_TYPES, 'workflow']) {
      expectDone(await insert(OWNER, table, await catalogRow(table, { [column]: type })), type);
    }
    const refused = await insert(OWNER, table, await catalogRow(table, { [column]: 'robot' }));
    expect(refused).toMatchObject({ code: CHECK_VIOLATION, constraint });
  });

  it('no other check of a type of actor accepts it', async () => {
    const { rows } = await attempt(
      OWNER,
      `select conname::text as name, pg_get_constraintdef(oid) ~ '''workflow''' as widened
         from pg_constraint
        where contype = 'c' and connamespace = 'public'::regnamespace
          and pg_get_constraintdef(oid) ~ '''agent''.*''integration''.*''system'''
        order by conname`,
    );
    expect(rows.length).toBeGreaterThan(WIDENED.length);
    expect(rows.filter(({ widened }) => widened).map(({ name }) => name)).toEqual(
      // `audit_event` is of 015, and a workflow can be who did something in it too.
      ['audit_event_actor_type_check', ...WIDENED.map(({ constraint }) => constraint)].sort(),
    );
  });

  it('a workflow acts on behalf of somebody, and nobody on behalf of a workflow', async () => {
    const onBehalfOf = (actor_type: string, on_behalf_of_type: string) =>
      insert(
        OWNER,
        'catalog_change_event',
        changeEventRow(newTenantId(), { actor_type, on_behalf_of_type, on_behalf_of_id: 'x' }),
      );
    expectDone(await onBehalfOf('workflow', 'user'), 'a workflow for a user');
    expect(await onBehalfOf('user', 'workflow')).toMatchObject({
      code: CHECK_VIOLATION,
      constraint: 'catalog_change_event_on_behalf_of_type_check',
    });
  });
});

// ---------------------------------------------------------------------------

const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));
const read = (...path: string[]): Promise<string> =>
  readFile(join(MIGRATIONS_DIR, ...path), 'utf8');
const upFile = (): Promise<string> => read(`${TAG}.sql`);
const downFile = (tag = TAG): Promise<string> => read('down', `${tag}.down.sql`);

describe(`the migration ${TAG} (006 task 2.1)`, () => {
  it('follows 0021 in the journal and in the snapshots', async () => {
    const { entries } = JSON.parse(await read('meta', '_journal.json')) as {
      entries: { idx: number; when: number; tag: string }[];
    };
    const [previous, entry] = entries.slice(21, 23);
    expect(entry).toMatchObject({ idx: 22, tag: TAG });
    // drizzle applies only an entry newer than the last one applied.
    expect(entry?.when).toBeGreaterThan(previous?.when ?? Number.MAX_SAFE_INTEGER);
    const snapshot = async (name: string): Promise<Row> =>
      JSON.parse(await read('meta', `${name}_snapshot.json`)) as Row;
    expect((await snapshot('0022')).prevId).toBe((await snapshot('0021')).id);
  });

  it('creates the role guarded, with createrole_self_grant cleared and no password, as 0021', async () => {
    const text = await upFile();
    expect(/CREATE ROLE tayzu_workflows\b[^;]*;/.exec(text)?.[0]).toMatch(
      /\bLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS\b/,
    );
    expect(text).toMatch(
      /IF NOT EXISTS \(SELECT 1 FROM pg_catalog\.pg_roles WHERE rolname = 'tayzu_workflows'\)/,
    );
    expect(text).toMatch(/set_config\('createrole_self_grant', '', true\)/);
    expect(text).not.toMatch(/PASSWORD/i);
  });

  describe('on a private scratch database', () => {
    let scratch: Scratch;

    beforeAll(async () => {
      scratch = await createScratch('tayzu_workflows');
      for (const tag of NEXT_TAGS) await scratch.pool.query(await downFile(tag));
    }, 120_000);

    afterAll(async () => {
      await scratch.drop();
    }, 60_000);

    it('goes down, keeping the rest and the role, and up again to the same schema', async () => {
      const { pool } = scratch;
      const parent = await seedWorkflow(newTenantId(), pool);
      for (const table of [TRIGGER, CURSOR, SECRET] as const) await seed(table, parent, {}, pool);
      const entity = await catalogRow('catalog_entity', {}, pool);
      expectDone(await insert(OWNER, 'catalog_entity', entity, pool), 'an entity');
      const migrated = await schemaOf(pool);

      await pool.query(await downFile());

      const isNew = ({ object, role }: SchemaPart): boolean =>
        (TABLES as readonly string[]).includes(object) || role === ROLE;
      const narrowed = (part: SchemaPart): SchemaPart =>
        WIDENED.some(({ constraint }) => part.definition.startsWith(`constraint ${constraint} `))
          ? {
              ...part,
              definition: part.definition.replace(/, 'workflow'::text|'workflow'::text, /, ''),
            }
          : part;
      expect(await schemaOf(pool), 'the rest is as it was').toEqual(
        migrated.filter((part) => !isNew(part)).map(narrowed),
      );
      expect(await reachOf(pool, ROLE), 'the role reaches nothing').toEqual({});
      const role = await pool.query('select 1 from pg_roles where rolname = $1', [ROLE]);
      expect(role.rowCount, 'the role stays: other databases may use it').toBe(1);
      const kept = await pool.query('select id from catalog_entity where id = $1', [entity.id]);
      expect(kept.rowCount, 'the entity stays').toBe(1);

      for (const statement of (await upFile()).split('--> statement-breakpoint')) {
        await pool.query(statement);
      }
      expect(await schemaOf(pool), 'the same schema as after the first up').toEqual(migrated);
    }, 60_000);

    // The event goes last: the history is append-only, so it cannot be taken back.
    it.each([...WIDENED].reverse())(
      'does not go down, and changes nothing, while a workflow is in $constraint',
      async ({ table, column }) => {
        const { pool } = scratch;
        const row = await catalogRow(table, { [column]: 'workflow' }, pool);
        expectDone(await insert(OWNER, table, row, pool), 'a row of a workflow');
        const before = await schemaOf(pool);
        const down = await downFile();
        await expect(pool.query(down)).rejects.toMatchObject({ code: CHECK_VIOLATION });
        expect(await schemaOf(pool)).toEqual(before);
        if (table === 'catalog_entity') {
          await pool.query('delete from catalog_entity where id = $1', [row.id]);
        }
      },
      60_000,
    );
  });
});
