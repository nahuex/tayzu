/**
 * Integration test for task 2.1 of 007-workflow-runs-and-execution (migration
 * `0026_workflow_run_management`, Checkpoint 3; design D8): a run that is cancelled or tried again,
 * the links and the lines of log of a step, who reaches them, and up, down and up again.
 *
 * The whole list of columns and of privileges of the tables of `0022` is in
 * `workflows-schema.int.test.ts`, and what `tayzu_purge` may do in
 * `tenant-deletion-grants.int.test.ts`. Every id is random.
 */
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { escapeIdentifier, type Pool } from 'pg';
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
  type Row,
  type SchemaPart,
  type Scratch,
} from './__fixtures__/schema-probe.js';
import { getOwnerPool, getTestDatabase } from './harness.js';

const TAG = '0026_workflow_run_management';
const RUN = 'workflow_run';
const NODE_RUN = 'workflow_node_run';
const LOG = 'workflow_node_log';
const WORKER: Actor = { role: 'workflows' };
const TIME = 'timestamp with time zone';
const LOG_COLUMNS = ['content', 'node_run_id', 'received_at', 'seq', 'shown', 'tenant_id'];

const ACTOR_TYPES = ['user', 'agent', 'integration', 'system'];
const OTHER_STATES = ['queued', 'running', 'waiting', 'succeeded', 'failed'];

const daysAgo = (days: number): Date => new Date(Date.now() - days * 86_400_000);
const newTenantId = (): string => `tenant-${randomUUID()}`;

/** Who asked for a run to be cancelled, and when. */
const asked = (): Row => ({
  cancelled_by_type: 'user',
  cancelled_by_id: 'user-1',
  cancel_requested_at: new Date(),
});

// ---------------------------------------------------------------------------
// Rows. What has a default is left out.

interface Parent {
  readonly tenantId: string;
  readonly workflowId: string;
}

interface Step extends Parent {
  readonly runId: string;
  readonly nodeRunId: string;
}

async function seed(table: string, row: Row, pool?: Pool): Promise<void> {
  expectDone(await insert(OWNER, table, row, pool), `${table} is seeded`);
}

/** A workflow with its version 1. */
async function seedWorkflow(tenantId = newTenantId(), pool?: Pool): Promise<Parent> {
  const workflowId = randomUUID();
  const created = { created_at: new Date(), created_by_type: 'user', created_by_id: 'user-1' };
  await seed(
    'workflow',
    {
      id: workflowId,
      tenant_id: tenantId,
      identifier: `w-${workflowId}`,
      title: 'Deploy',
      version: 1,
      ...created,
      updated_at: new Date(),
      updated_by_type: 'user',
      updated_by_id: 'user-1',
    },
    pool,
  );
  await seed(
    'workflow_version',
    { tenant_id: tenantId, workflow_id: workflowId, version: 1, definition: '{}', ...created },
    pool,
  );
  return { tenantId, workflowId };
}

const runRow = ({ tenantId, workflowId }: Parent, overrides: Row = {}): Row => ({
  id: randomUUID(),
  tenant_id: tenantId,
  workflow_id: workflowId,
  version: 1,
  trigger: 'start',
  trigger_type: 'manual',
  state: 'running',
  trigger_output: '{}',
  created_at: new Date(),
  ...overrides,
});

/** A run of a new workflow, with one step. */
async function seedStep(tenantId = newTenantId(), run: Row = {}, pool?: Pool): Promise<Step> {
  const parent = await seedWorkflow(tenantId, pool);
  const runId = randomUUID();
  const nodeRunId = randomUUID();
  await seed(RUN, runRow(parent, { ...run, id: runId }), pool);
  await seed(
    NODE_RUN,
    {
      id: nodeRunId,
      tenant_id: tenantId,
      run_id: runId,
      node: 'call',
      state: 'started',
      started_at: new Date(),
    },
    pool,
  );
  return { ...parent, runId, nodeRunId };
}

const logRow = (
  { tenantId, nodeRunId }: Pick<Step, 'tenantId' | 'nodeRunId'>,
  overrides: Row = {},
): Row => ({
  tenant_id: tenantId,
  node_run_id: nodeRunId,
  seq: 1,
  received_at: new Date(),
  content: '["line"]',
  ...overrides,
});

/** The lines of `tenantId`, read by the owner. */
async function logsOf(tenantId: string): Promise<Row[]> {
  const statement = `select * from ${LOG} where tenant_id = $1 order by node_run_id, seq`;
  const read = await attempt(OWNER, statement, [tenantId]);
  expect(read.code, 'the owner reads the lines').toBeUndefined();
  return read.rows;
}

/** Column to its type, whether it is required, and its default. */
async function columnsOf(table: string, names?: readonly string[]): Promise<Row> {
  const { rows } = await attempt(
    OWNER,
    `select a.attname::text as name,
            concat_ws(' ', format_type(a.atttypid, a.atttypmod),
                      case when a.attnotnull then 'required' end,
                      'default ' || pg_get_expr(d.adbin, d.adrelid)) as definition
       from pg_attribute a
       left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = to_regclass('public.' || $1) and a.attnum > 0 and not a.attisdropped
        and ($2::text[] is null or a.attname = any($2))`,
    [table, names ?? null],
  );
  return Object.fromEntries(rows.map(({ name, definition }) => [name, definition])) as Row;
}

beforeAll(async () => {
  // Migrates the shared database, and gives the owner every role of the platform.
  await getTestDatabase();
});

// ---------------------------------------------------------------------------

describe('a run that is cancelled or tried again (007 task 2.1; design D8)', () => {
  it('adds exactly the approved columns to the runs and to their steps', async () => {
    const run = {
      cancelled_by_type: 'text',
      cancelled_by_id: 'text',
      cancel_requested_at: TIME,
      retries: 'integer required default 0',
      last_retry_at: TIME,
      first_finished_at: TIME,
      cause_unknown: 'boolean required default false',
    };
    const step = { links: 'jsonb', webhook_id: 'uuid' };
    expect(await columnsOf(RUN, Object.keys(run))).toEqual(run);
    expect(await columnsOf(NODE_RUN, Object.keys(step))).toEqual(step);
  });

  it('a cancelled run says who asked for it and when', async () => {
    const parent = await seedWorkflow();
    const cancelled = runRow(parent, { state: 'cancelled', ...asked() });
    expectDone(await insert(app(parent.tenantId), RUN, cancelled), 'a cancelled run');
    expect(await insert(OWNER, RUN, runRow(parent, { state: 'cancelled' }))).toMatchObject({
      code: CHECK_VIOLATION,
      constraint: 'workflow_run_cancelled_check',
    });
  });

  it.each(OTHER_STATES)('a run that is %s may have been asked to be cancelled', async (state) => {
    const parent = await seedWorkflow();
    for (const request of [{}, asked()]) {
      const inserted = await insert(OWNER, RUN, runRow(parent, { state, ...request }));
      expectDone(inserted, Object.keys(request).join());
    }
  });

  it('who asked for it is a known type, an id and a time, or none of them', async () => {
    const parent = await seedWorkflow();
    for (const cancelled_by_type of ACTOR_TYPES) {
      await seed(RUN, runRow(parent, { ...asked(), cancelled_by_type }));
    }
    const all = asked();
    const names = Object.keys(all);
    const without = (left: string): Row =>
      Object.fromEntries(Object.entries(all).filter(([name]) => name !== left));
    for (const request of [
      { ...all, cancelled_by_type: 'robot' },
      { ...all, cancelled_by_type: 'workflow' },
      ...names.map((name) => ({ [name]: all[name] })),
      ...names.map(without),
    ]) {
      expect(
        await insert(OWNER, RUN, runRow(parent, request)),
        JSON.stringify(request),
      ).toMatchObject({ code: CHECK_VIOLATION, constraint: 'workflow_run_cancelled_by_check' });
    }
  });

  it('the times that a run was tried again are never below zero', async () => {
    const parent = await seedWorkflow();
    for (const retries of [0, 1]) await seed(RUN, runRow(parent, { retries }));
    expect(await insert(OWNER, RUN, runRow(parent, { retries: -1 }))).toMatchObject({
      code: CHECK_VIOLATION,
      constraint: 'workflow_run_retries_check',
    });
  });

  it('the runs of a state and the lines that are hidden have an index', async () => {
    const { rows } = await attempt(
      OWNER,
      `select c.relname::text as name, i.indrelid::regclass::text as table, i.indisunique as unique,
              array(select pg_get_indexdef(i.indexrelid, n, true)
                      from generate_series(1, i.indnatts::int) n order by n) as columns,
              pg_get_expr(i.indpred, i.indrelid) as predicate
         from pg_index i join pg_class c on c.oid = i.indexrelid
        where c.relname in ('workflow_run_state_idx', 'workflow_node_log_hidden_idx')
        order by c.relname collate "C"`,
    );
    expect(rows).toEqual([
      {
        name: 'workflow_node_log_hidden_idx',
        table: LOG,
        unique: false,
        columns: ['tenant_id', 'node_run_id'],
        predicate: '(NOT shown)',
      },
      {
        name: 'workflow_run_state_idx',
        table: RUN,
        unique: false,
        columns: ['tenant_id', 'state', 'created_at', 'id'],
        predicate: null,
      },
    ]);
  });
});

// ---------------------------------------------------------------------------

describe('the lines of log of a step: workflow_node_log (007 task 2.1; design D8)', () => {
  it('has exactly the approved columns, and new lines are hidden', async () => {
    expect(await columnsOf(LOG)).toEqual({
      tenant_id: 'text required',
      node_run_id: 'uuid required',
      seq: 'integer required',
      received_at: `${TIME} required`,
      content: 'jsonb required',
      shown: 'boolean required default false',
    });
  });

  it('numbers the lines of each step from 1, once each', async () => {
    const step = await seedStep();
    const actor = app(step.tenantId);
    expectDone(await insert(actor, LOG, logRow(step)), 'the first ones');
    expect(await insert(actor, LOG, logRow(step))).toMatchObject({
      code: UNIQUE_VIOLATION,
      constraint: 'workflow_node_log_pk',
    });
    expect(await insert(actor, LOG, logRow(step, { seq: 0 }))).toMatchObject({
      code: CHECK_VIOLATION,
      constraint: 'workflow_node_log_seq_check',
    });
    expectDone(await insert(actor, LOG, logRow(step, { seq: 2 })), 'the next ones');
    expectDone(await insert(actor, LOG, logRow(await seedStep(step.tenantId))), 'another step');
  });

  it('never references a step of another organization', async () => {
    const { nodeRunId } = await seedStep();
    const tenantId = newTenantId();
    expect(await insert(app(tenantId), LOG, logRow({ tenantId, nodeRunId }))).toMatchObject({
      code: FOREIGN_KEY_VIOLATION,
      constraint: 'workflow_node_log_node_run_fk',
    });
  });

  it('has forced row-level security and exactly its policies', async () => {
    const parts = (await schemaOf(await getOwnerPool())).filter(({ object }) => object === LOG);
    expect(parts.map(({ definition }) => definition)).toContain('security t t');
    const policies = parts.filter(({ definition }) => definition.startsWith('policy '));
    expect(
      policies
        .map(({ role, definition }) => `${role}: ${definition.split(' ').slice(1, 4).join(' ')}`)
        .sort(),
    ).toEqual([
      'tayzu_app: tenant_isolation PERMISSIVE ALL',
      'tayzu_purge: purge_due_delete PERMISSIVE DELETE',
      'tayzu_purge: purge_due_select PERMISSIVE SELECT',
      'tayzu_workflows: workflows_select PERMISSIVE SELECT',
    ]);
  });

  it.each([
    ['tayzu_app', { SELECT: LOG_COLUMNS, INSERT: LOG_COLUMNS, UPDATE: LOG_COLUMNS }],
    ['tayzu_purge', { SELECT: LOG_COLUMNS, DELETE: ['*'] }],
    ['tayzu_workflows', { SELECT: ['shown', 'tenant_id'] }],
    ['tayzu_auth', undefined],
    ['tayzu_deletion_admin', undefined],
    ['tayzu_integrations', undefined],
    ['tayzu_purge_warning', undefined],
    ['tayzu_rate_limit_prune', undefined],
  ])('%s has exactly the approved privileges', async (role, expected) => {
    expect(await columnsOf(LOG), 'the table exists').not.toEqual({});
    expect((await reachOf(await getOwnerPool(), role))[`public.${LOG}`]).toEqual(expected);
  });

  it('tayzu_app hides and shows its own lines, and does not delete them or move them', async () => {
    const step = await seedStep();
    const actor = app(step.tenantId);
    await seed(LOG, logRow(step));
    const change = `update ${LOG} set content = '["***"]', shown = true`;
    expectDone(await attempt(actor, change), 'the change');
    const after = await logsOf(step.tenantId);
    expect(after).toMatchObject([{ content: ['***'], shown: true }]);
    expect((await attempt(actor, `select * from ${LOG}`)).rows).toEqual(after);

    const moved = await attempt(actor, `update ${LOG} set tenant_id = $1`, [newTenantId()]);
    expectCode(moved, INSUFFICIENT_PRIVILEGE, 'a move to another organization');
    expectCode(await attempt(actor, `delete from ${LOG}`), INSUFFICIENT_PRIVILEGE, 'delete');
    expect(await logsOf(step.tenantId)).toEqual(after);
  });

  it.each([
    { who: 'with no tenant', actsAs: () => app() },
    { who: 'as another tenant', actsAs: () => app(newTenantId()) },
  ])('$who, tayzu_app reaches no line', async ({ actsAs }) => {
    const victim = await seedStep();
    await seed(LOG, logRow(victim));
    const before = await logsOf(victim.tenantId);
    for (const statement of [
      `select * from ${LOG} where tenant_id = $1`,
      `update ${LOG} set shown = true where tenant_id = $1`,
    ]) {
      expect(await attempt(actsAs(), statement, [victim.tenantId]), statement).toMatchObject({
        code: undefined,
        rowCount: 0,
      });
    }
    // The step exists and the number is free, so only the policy can refuse it.
    const forged = await insert(actsAs(), LOG, logRow(victim, { seq: 2 }));
    expectCode(forged, INSUFFICIENT_PRIVILEGE, 'insert');
    expect(await logsOf(victim.tenantId)).toEqual(before);
  });

  it.each<{ who: string; what: string; actsAs: (step: Step) => Actor; run?: () => Row }>([
    { who: 'tayzu_app', what: RUN, actsAs: ({ tenantId }) => app(tenantId) },
    { who: 'tayzu_app', what: 'workflow', actsAs: ({ tenantId }) => app(tenantId) },
    {
      who: 'tayzu_workflows',
      what: RUN,
      actsAs: () => WORKER,
      run: () => ({ state: 'cancelled', ...asked(), finished_at: daysAgo(91) }),
    },
  ])('the lines go with their run when $who deletes the $what', async ({ what, actsAs, run }) => {
    const step = await seedStep(newTenantId(), run?.());
    const kept = await seedStep(step.tenantId);
    await seed(LOG, logRow(step));
    await seed(LOG, logRow(kept));
    const id = what === 'workflow' ? step.workflowId : step.runId;
    expectDone(await attempt(actsAs(step), `delete from ${what} where id = $1`, [id]), what);
    expect(await logsOf(step.tenantId)).toMatchObject([{ node_run_id: kept.nodeRunId }]);
  });
});

// ---------------------------------------------------------------------------

describe('what tayzu_workflows reaches of it (007 task 2.1; design D8)', () => {
  it('reads of every organization what was asked to be cancelled and who has lines to hide', async () => {
    const tenants = [newTenantId(), newTenantId()].sort();
    const request = asked();
    for (const tenantId of tenants) await seed(LOG, logRow(await seedStep(tenantId, request)));
    const runs = await attempt(
      WORKER,
      `select tenant_id, cancel_requested_at from ${RUN}
        where tenant_id = any($1) order by tenant_id`,
      [tenants],
    );
    const { cancel_requested_at } = request;
    expect(runs.rows).toEqual(tenants.map((tenant_id) => ({ tenant_id, cancel_requested_at })));
    const lines = await attempt(
      WORKER,
      `select tenant_id from ${LOG} where tenant_id = any($1) and not shown order by tenant_id`,
      [tenants],
    );
    expect(lines.rows).toEqual(tenants.map((tenant_id) => ({ tenant_id })));
  });

  it.each([
    ['the type of who cancelled a run', `select cancelled_by_type from ${RUN}`],
    ['who cancelled a run', `select cancelled_by_id from ${RUN}`],
    ['whether the cause of a run is unknown', `select cause_unknown from ${RUN}`],
    ['how many times a run was tried again', `select retries from ${RUN}`],
    ['the links of a step', `select links from ${NODE_RUN}`],
    ['the lines', `select content from ${LOG}`],
    ['the step of the lines', `select node_run_id from ${LOG}`],
    ['a request to cancel', `update ${RUN} set cancel_requested_at = now()`],
    ['a change of the lines', `update ${LOG} set shown = true`],
    ['a deletion of the lines', `delete from ${LOG}`],
  ])('PostgreSQL refuses it %s', async (_, statement) => {
    expectCode(await attempt(WORKER, statement), INSUFFICIENT_PRIVILEGE, statement);
  });

  it('PostgreSQL refuses it a new line', async () => {
    const step = await seedStep();
    expectCode(await insert(WORKER, LOG, logRow(step)), INSUFFICIENT_PRIVILEGE, 'insert');
    expect(await logsOf(step.tenantId)).toEqual([]);
  });

  it('deletes the cancelled runs that ended more than 90 days ago, and no other cancelled one', async () => {
    const parent = await seedWorkflow();
    const cancelled = { state: 'cancelled', ...asked(), created_at: daysAgo(200) };
    const old = runRow(parent, { ...cancelled, finished_at: daysAgo(91) });
    const kept = [
      runRow(parent, { ...cancelled, finished_at: daysAgo(89) }),
      runRow(parent, { ...cancelled, finished_at: null }),
      runRow(parent, { ...cancelled, state: 'running', finished_at: daysAgo(91) }),
    ];
    for (const run of [old, ...kept]) await seed(RUN, run);

    // No filter on the age: only the policy keeps the others.
    const { tenantId } = parent;
    const deleted = await attempt(WORKER, `delete from ${RUN} where tenant_id = $1`, [tenantId]);
    expectDone(deleted, 'the old one');
    const left = await attempt(OWNER, `select id from ${RUN} where tenant_id = $1`, [tenantId]);
    expect(left.rows.map(({ id }) => id).sort()).toEqual(kept.map(({ id }) => id).sort());
  });
});

// ---------------------------------------------------------------------------

const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));
const read = (...path: string[]): Promise<string> =>
  readFile(join(MIGRATIONS_DIR, ...path), 'utf8');
const downFile = (): Promise<string> => read('down', `${TAG}.down.sql`);

/** What `0026` adds to the tables of before. */
const ADDED: Readonly<Record<string, RegExp>> = {
  [RUN]:
    /\b(cancelled_by_type|cancelled_by_id|cancel_requested_at|retries|last_retry_at|first_finished_at|cause_unknown|workflow_run_cancelled_check|workflow_run_state_idx)\b/,
  [NODE_RUN]: /\b(links|webhook_id)\b/,
};

/** The schema of before `0026`: nothing of what it adds, and no state `cancelled`. */
const before0026 = (parts: readonly SchemaPart[]): SchemaPart[] =>
  parts
    .filter(({ object, definition }) => object !== LOG && !ADDED[object]?.test(definition))
    .map((part) =>
      part.object === RUN && /^(constraint|policy) /.test(part.definition)
        ? {
            ...part,
            definition: part.definition.replace(/, 'cancelled'::text|'cancelled'::text, /, ''),
          }
        : part,
    );

describe(`the migration ${TAG} (007 task 2.1)`, () => {
  it('follows 0025 in the journal and in the snapshots', async () => {
    const { entries } = JSON.parse(await read('meta', '_journal.json')) as {
      entries: { idx: number; when: number; tag: string }[];
    };
    const [previous, entry] = entries.slice(25, 27);
    expect(entry).toMatchObject({ idx: 26, tag: TAG });
    // drizzle applies only an entry newer than the last one applied.
    expect(entry?.when).toBeGreaterThan(previous?.when ?? Number.MAX_SAFE_INTEGER);
    const snapshot = async (name: string): Promise<Row> =>
      JSON.parse(await read('meta', `${name}_snapshot.json`)) as Row;
    expect((await snapshot('0026')).prevId).toBe((await snapshot('0025')).id);
  });

  describe('on a private scratch database', () => {
    const ownerRole = `tayzu_test_owner_${randomUUID().replaceAll('-', '')}`;
    let scratch: Scratch;

    beforeAll(async () => {
      scratch = await createScratch('tayzu_run_management');
    }, 120_000);

    afterAll(async () => {
      await scratch.drop();
      // It is cluster-wide. What it owned went with the database.
      await (await getOwnerPool()).query(`drop role if exists ${escapeIdentifier(ownerRole)}`);
    }, 60_000);

    it('goes down to the schema of before, and up again to the same schema', async () => {
      const { pool } = scratch;
      const migrated = await schemaOf(pool);

      await pool.query(await downFile());
      expect(await schemaOf(pool)).toEqual(before0026(migrated));

      for (const statement of (await read(`${TAG}.sql`)).split('--> statement-breakpoint')) {
        await pool.query(statement);
      }
      expect(await schemaOf(pool), 'the same schema as after the first up').toEqual(migrated);
    }, 60_000);

    // The last one: it leaves the tables to another owner, and the database down.
    it('a cancelled run becomes a failed one on the way down, by an owner that row-level security binds, and FORCE is on after it', async () => {
      const { pool } = scratch;
      const ended = { finished_at: daysAgo(1), ...asked() };
      const step = await seedStep(newTenantId(), { state: 'cancelled', ...ended }, pool);
      await seed(LOG, logRow(step), pool);
      const others = [
        runRow(step, { state: 'succeeded', ...ended }),
        runRow(step, { state: 'failed', reason: 'lost', finished_at: daysAgo(1) }),
        runRow(step, { state: 'running', ...asked() }),
      ];
      for (const run of others) await seed(RUN, run, pool);

      const role = escapeIdentifier(ownerRole);
      await pool.query(`create role ${role} nologin nosuperuser nobypassrls`);
      await pool.query(`grant ${role} to current_user`);
      await pool.query(`grant usage, create on schema public to ${role}`);
      const { rows: tables } = await pool.query<{ name: string }>(
        `select format('%I', relname) as name from pg_class
          where relnamespace = 'public'::regnamespace and relkind = 'r' and relname like 'workflow%'`,
      );
      // `name` comes from pg_catalog, quoted by `format`.
      for (const { name } of tables) await pool.query(`alter table ${name} owner to ${role}`);

      const down = await downFile();
      const client = await pool.connect();
      try {
        await client.query('begin');
        await client.query(`set local role ${role}`);
        const visible = await client.query(`select id from ${RUN}`);
        expect(visible.rowCount, 'an UPDATE by this owner would change no run').toBe(0);
        await client.query(down);
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }

      const { rows } = await pool.query<Row>(
        `select id, state, reason, finished_at is not null as finished from ${RUN}
          where tenant_id = $1`,
        [step.tenantId],
      );
      expect(Object.fromEntries(rows.map(({ id, ...run }) => [id, run]))).toEqual({
        [step.runId]: { state: 'failed', reason: 'cancelled', finished: true },
        [String(others[0]?.id)]: { state: 'succeeded', reason: null, finished: true },
        [String(others[1]?.id)]: { state: 'failed', reason: 'lost', finished: true },
        [String(others[2]?.id)]: { state: 'running', reason: null, finished: false },
      });
      const security = await pool.query<Row>(
        `select relname::text as name, relrowsecurity and relforcerowsecurity as forced
           from pg_class where relname in ('${RUN}', '${NODE_RUN}', '${LOG}') order by relname`,
      );
      expect(security.rows, 'forced, and the table of the lines is gone').toEqual([
        { name: NODE_RUN, forced: true },
        { name: RUN, forced: true },
      ]);
      expect(await insert(OWNER, RUN, runRow(step, { state: 'cancelled' }), pool)).toMatchObject({
        code: CHECK_VIOLATION,
        constraint: 'workflow_run_state_check',
      });
    }, 60_000);
  });
});
