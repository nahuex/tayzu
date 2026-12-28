/**
 * Integration test for task 2.1 of 055-workflow-approvals-and-composition (migration
 * `0023_workflow_approvals`, Checkpoint 3; design D3, D4 and D6): the answers of people, what waits
 * for the end of a run, the two types of trigger, and up, down and up again.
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
  type Scratch,
} from './__fixtures__/schema-probe.js';
import { getOwnerPool, getTestDatabase } from './harness.js';

const TAG = '0023_workflow_approvals';
/** It goes down first in the scratch database: its table depends on a constraint of this one. */
const NEXT_TAG = '0026_workflow_run_management';
const RESPONSE = 'workflow_response';
const WORKER: Actor = { role: 'workflows' };
const DAY_MS = 86_400_000;

const RESPONSE_COLUMNS = {
  tenant_id: 'text',
  node_run_id: 'uuid',
  responder_type: 'text',
  responder_id: 'text',
  button: 'text',
  inputs: 'jsonb',
  responded_at: 'timestamp with time zone',
};

// ---------------------------------------------------------------------------
// Rows. What has a default is left out.

const newTenantId = (): string => `tenant-${randomUUID()}`;

interface Parent {
  readonly tenantId: string;
  readonly workflowId: string;
}

interface Asked extends Parent {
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
  state: 'waiting',
  trigger_output: '{}',
  created_at: new Date(),
  ...overrides,
});

const triggerRow = ({ tenantId, workflowId }: Parent, overrides: Row = {}): Row => ({
  tenant_id: tenantId,
  workflow_id: workflowId,
  identifier: `t-${randomUUID()}`,
  type: 'manual',
  published: true,
  ...overrides,
});

/** A run of a new workflow, with a node that waits for people. */
async function seedAsked(tenantId = newTenantId(), run: Row = {}): Promise<Asked> {
  const parent = await seedWorkflow(tenantId);
  const runId = randomUUID();
  const nodeRunId = randomUUID();
  await seed('workflow_run', runRow(parent, { ...run, id: runId }));
  await seed('workflow_node_run', {
    id: nodeRunId,
    tenant_id: tenantId,
    run_id: runId,
    node: 'approve',
    state: 'waiting',
    started_at: new Date(),
    asks: '{"text":"Deploy?"}',
  });
  return { ...parent, runId, nodeRunId };
}

const responseRow = (
  { tenantId, nodeRunId }: Pick<Asked, 'tenantId' | 'nodeRunId'>,
  overrides: Row = {},
): Row => ({
  tenant_id: tenantId,
  node_run_id: nodeRunId,
  responder_type: 'user',
  responder_id: 'user-1',
  button: 'approve',
  inputs: '{}',
  responded_at: new Date(),
  ...overrides,
});

/** The answers of `tenantId`, read by the owner. */
async function responsesOf(tenantId: string): Promise<Row[]> {
  const statement = `select * from ${RESPONSE} where tenant_id = $1 order by responder_id`;
  return (await attempt(OWNER, statement, [tenantId])).rows;
}

beforeAll(async () => {
  // Migrates the shared database, and gives the owner every role of the platform.
  await getTestDatabase();
});

// ---------------------------------------------------------------------------

describe('the answers of people: workflow_response (055 task 2.1; design D6)', () => {
  it('has exactly the approved columns, all of them required', async () => {
    const { rows } = await attempt(
      OWNER,
      `select attname::text as name,
              format_type(atttypid, atttypmod) || case when attnotnull then '' else '?' end as type
         from pg_attribute
        where attrelid = to_regclass('public.${RESPONSE}') and attnum > 0 and not attisdropped`,
    );
    expect(Object.fromEntries(rows.map(({ name, type }) => [name, type]))).toEqual(
      RESPONSE_COLUMNS,
    );
  });

  it('keeps one answer for each person and node run', async () => {
    const asked = await seedAsked();
    const actor = app(asked.tenantId);
    expectDone(await insert(actor, RESPONSE, responseRow(asked)), 'the first answer');

    const again = await insert(actor, RESPONSE, responseRow(asked, { button: 'reject' }));
    expect(again).toMatchObject({
      code: UNIQUE_VIOLATION,
      constraint: 'workflow_response_pk',
    });
    expect(await responsesOf(asked.tenantId)).toMatchObject([{ button: 'approve' }]);

    const other = await seedAsked(asked.tenantId);
    for (const [what, row] of [
      ['another person', responseRow(asked, { responder_id: 'user-2' })],
      ['another type of actor', responseRow(asked, { responder_type: 'agent' })],
      ['another node run', responseRow(other)],
    ] as const) {
      expectDone(await insert(actor, RESPONSE, row), what);
    }
  });

  it('takes only the types of actor that can call an operation', async () => {
    const asked = await seedAsked();
    for (const responder_type of ['user', 'agent', 'integration', 'system']) {
      await seed(RESPONSE, responseRow(asked, { responder_type }));
    }
    for (const responder_type of ['robot', 'workflow']) {
      expect(
        await insert(OWNER, RESPONSE, responseRow(asked, { responder_type })),
        responder_type,
      ).toMatchObject({
        code: CHECK_VIOLATION,
        constraint: 'workflow_response_responder_type_check',
      });
    }
  });

  it('row-level security is forced, and tayzu_app only reads and inserts', async () => {
    const { rows } = await attempt(
      OWNER,
      `select relrowsecurity as enabled, relforcerowsecurity as forced
         from pg_class where oid = to_regclass('public.${RESPONSE}')`,
    );
    expect(rows).toEqual([{ enabled: true, forced: true }]);
    const columns = Object.keys(RESPONSE_COLUMNS).sort();
    expect((await reachOf(await getOwnerPool(), 'tayzu_app'))[`public.${RESPONSE}`]).toEqual({
      SELECT: columns,
      INSERT: columns,
    });
  });

  it('PostgreSQL refuses to tayzu_app a change and a deletion of an answer', async () => {
    const asked = await seedAsked();
    const actor = app(asked.tenantId);
    expectDone(await insert(actor, RESPONSE, responseRow(asked)), 'an answer');
    const before = await responsesOf(asked.tenantId);
    expect((await attempt(actor, `select * from ${RESPONSE}`)).rows).toEqual(before);
    for (const statement of [
      `update ${RESPONSE} set button = 'reject'`,
      `update ${RESPONSE} set inputs = '{"a":1}'`,
      `delete from ${RESPONSE}`,
    ]) {
      expectCode(await attempt(actor, statement), INSUFFICIENT_PRIVILEGE, statement);
    }
    expect(await responsesOf(asked.tenantId)).toEqual(before);
  });

  it.each([
    { who: 'with no tenant', actsAs: () => app() },
    { who: 'as another tenant', actsAs: () => app(newTenantId()) },
  ])('$who, tayzu_app reaches no answer', async ({ actsAs }) => {
    const victim = await seedAsked();
    await seed(RESPONSE, responseRow(victim));
    for (const [statement, params] of [
      [`select * from ${RESPONSE}`, []],
      [`select * from ${RESPONSE} where tenant_id = $1`, [victim.tenantId]],
    ] as const) {
      expect(await attempt(actsAs(), statement, params), statement).toMatchObject({
        code: undefined,
        rowCount: 0,
      });
    }
    // The node run exists and nobody answered as `user-2`, so only the policy can refuse it.
    const forged = responseRow(victim, { responder_id: 'user-2' });
    expectCode(await insert(actsAs(), RESPONSE, forged), INSUFFICIENT_PRIVILEGE, 'insert');
    expect(await responsesOf(victim.tenantId)).toHaveLength(1);
  });

  it('an answer never references a node run of another organization', async () => {
    const victim = await seedAsked();
    const tenantId = newTenantId();
    const row = responseRow({ tenantId, nodeRunId: victim.nodeRunId });
    expect(await insert(app(tenantId), RESPONSE, row)).toMatchObject({
      code: FOREIGN_KEY_VIOLATION,
      constraint: 'workflow_response_node_run_fk',
    });
  });

  it.each<{ who: string; what: string; actsAs: (asked: Asked) => Actor; run?: Row }>([
    { who: 'tayzu_app', what: 'workflow_run', actsAs: ({ tenantId }) => app(tenantId) },
    { who: 'tayzu_app', what: 'workflow', actsAs: ({ tenantId }) => app(tenantId) },
    {
      who: 'tayzu_workflows',
      what: 'workflow_run',
      actsAs: () => WORKER,
      run: { state: 'succeeded', finished_at: new Date(Date.now() - 91 * DAY_MS) },
    },
  ])('an answer goes with its run when $who deletes the $what', async ({ what, actsAs, run }) => {
    const asked = await seedAsked(newTenantId(), run);
    const kept = await seedAsked(asked.tenantId);
    await seed(RESPONSE, responseRow(asked));
    await seed(RESPONSE, responseRow(kept, { responder_id: 'user-2' }));
    const id = what === 'workflow' ? asked.workflowId : asked.runId;
    expectDone(await attempt(actsAs(asked), `delete from ${what} where id = $1`, [id]), what);
    expect(await responsesOf(asked.tenantId)).toMatchObject([{ node_run_id: kept.nodeRunId }]);
  });
});

// ---------------------------------------------------------------------------

describe('what waits for the end of a run (055 task 2.1; design D3, D4 and D6)', () => {
  it('adds exactly the approved columns, and a new run is not concluded', async () => {
    const { rows } = await attempt(
      OWNER,
      `select c.relname::text || '.' || a.attname as name,
              format_type(a.atttypid, a.atttypmod) as type, a.attnotnull as required,
              pg_get_expr(d.adbin, d.adrelid) as default
         from pg_attribute a join pg_class c on c.oid = a.attrelid
         left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
        where (c.oid, a.attname) in (
          (to_regclass('public.workflow_node_run'), 'asks'),
          (to_regclass('public.workflow_run'), 'caused_by'),
          (to_regclass('public.workflow_run'), 'output'),
          (to_regclass('public.workflow_run'), 'concluded'),
          (to_regclass('public.workflow_trigger'), 'source_workflow'))
        order by c.relname collate "C", a.attname collate "C"`,
    );
    const optional = (name: string, type: string): Row => ({
      name,
      type,
      required: false,
      default: null,
    });
    expect(rows).toEqual([
      optional('workflow_node_run.asks', 'jsonb'),
      optional('workflow_run.caused_by', 'jsonb'),
      { name: 'workflow_run.concluded', type: 'boolean', required: true, default: 'false' },
      optional('workflow_run.output', 'jsonb'),
      optional('workflow_trigger.source_workflow', 'text'),
    ]);

    const parent = await seedWorkflow();
    const run = runRow(parent);
    expectDone(await insert(app(parent.tenantId), 'workflow_run', run), 'a new run');
    const read = 'select concluded, caused_by, output from workflow_run where id = $1';
    expect((await attempt(OWNER, read, [run.id])).rows).toEqual([
      { concluded: false, caused_by: null, output: null },
    ]);
  });

  it('a trigger of type `run` has exactly its source, and one of type `workflow` has none', async () => {
    const parent = await seedWorkflow();
    const source = { source_workflow: 'deploy' };
    const event = { blueprint_identifier: 'service', after_seq: 0 };
    const next = { next_at: new Date() };
    for (const shape of [{ type: 'run', ...source }, { type: 'workflow' }]) {
      const inserted = await insert(OWNER, 'workflow_trigger', triggerRow(parent, shape));
      expectDone(inserted, JSON.stringify(shape));
    }
    for (const shape of [
      { type: 'run' },
      { type: 'run', ...source, blueprint_identifier: 'service' },
      { type: 'run', ...source, after_seq: 0 },
      { type: 'run', ...source, ...next },
      { type: 'workflow', ...source },
      { type: 'workflow', blueprint_identifier: 'service' },
      { type: 'workflow', after_seq: 0 },
      { type: 'workflow', ...next },
      { type: 'manual', ...source },
      { type: 'event', ...event, ...source },
      { type: 'schedule', ...next, ...source },
    ]) {
      expect(
        await insert(OWNER, 'workflow_trigger', triggerRow(parent, shape)),
        JSON.stringify(shape),
      ).toMatchObject({ code: CHECK_VIOLATION, constraint: 'workflow_trigger_shape_check' });
    }
  });

  it('a run starts by the two new types of trigger, and still by no other', async () => {
    const parent = await seedWorkflow();
    for (const trigger_type of ['workflow', 'run']) {
      const inserted = await insert(OWNER, 'workflow_run', runRow(parent, { trigger_type }));
      expectDone(inserted, trigger_type);
    }
    expect(
      await insert(OWNER, 'workflow_run', runRow(parent, { trigger_type: 'webhook' })),
    ).toMatchObject({ code: CHECK_VIOLATION, constraint: 'workflow_run_trigger_type_check' });
  });

  it('what is looked for in each round has a partial index', async () => {
    const { rows } = await attempt(
      OWNER,
      `select c.relname::text as name, i.indisunique as unique,
              array(select pg_get_indexdef(i.indexrelid, n, true)
                      from generate_series(1, i.indnatts::int) n order by n) as columns,
              pg_get_expr(i.indpred, i.indrelid) as predicate
         from pg_index i join pg_class c on c.oid = i.indexrelid
        where c.relname = any($1) order by c.relname collate "C"`,
      [
        [
          'workflow_node_run_asks_idx',
          'workflow_run_conclude_idx',
          'workflow_run_waiting_idx',
          'workflow_trigger_run_idx',
        ],
      ],
    );
    expect(rows).toEqual([
      {
        name: 'workflow_node_run_asks_idx',
        unique: false,
        columns: ['tenant_id', 'started_at'],
        predicate: "((state = 'waiting'::text) AND (asks IS NOT NULL))",
      },
      {
        name: 'workflow_run_conclude_idx',
        unique: false,
        columns: ['tenant_id', 'finished_at'],
        predicate: '((finished_at IS NOT NULL) AND (NOT concluded))',
      },
      {
        name: 'workflow_run_waiting_idx',
        unique: false,
        columns: ['tenant_id'],
        predicate: "(state = 'waiting'::text)",
      },
      {
        name: 'workflow_trigger_run_idx',
        unique: false,
        columns: ['tenant_id', 'source_workflow'],
        predicate: "((type = 'run'::text) AND published)",
      },
    ]);
  });
});

// ---------------------------------------------------------------------------

describe('what tayzu_workflows reaches of it (055 task 2.1; design D6)', () => {
  it('reads of every organization which runs are not concluded', async () => {
    const tenants = [newTenantId(), newTenantId()].sort();
    for (const tenantId of tenants) await seedAsked(tenantId, { finished_at: new Date() });
    const { rows } = await attempt(
      WORKER,
      `select tenant_id, concluded from workflow_run
        where tenant_id = any($1) and finished_at is not null and not concluded
        order by tenant_id`,
      [tenants],
    );
    expect(rows).toEqual(tenants.map((tenant_id) => ({ tenant_id, concluded: false })));
  });

  it.each([
    ['who caused a run', 'select caused_by from workflow_run'],
    ['the output of a run', 'select output from workflow_run'],
    ['what a node asks', 'select asks from workflow_node_run'],
    ['the source of a trigger', 'select source_workflow from workflow_trigger'],
    ['the answers', `select * from ${RESPONSE}`],
    ['who answered', `select responder_id from ${RESPONSE}`],
    ['a change of an answer', `update ${RESPONSE} set button = 'approve'`],
    ['a deletion of the answers', `delete from ${RESPONSE}`],
    ['a run marked as concluded', 'update workflow_run set concluded = true'],
    ['a change of the output of a run', `update workflow_run set output = '{}'`],
    ['a change of who caused a run', `update workflow_run set caused_by = '[]'`],
  ])('PostgreSQL refuses it %s', async (_, statement) => {
    expectCode(await attempt(WORKER, statement), INSUFFICIENT_PRIVILEGE, statement);
  });

  it('PostgreSQL refuses it a new answer', async () => {
    const asked = await seedAsked();
    const refused = await insert(WORKER, RESPONSE, responseRow(asked));
    expectCode(refused, INSUFFICIENT_PRIVILEGE, 'insert');
    expect(await responsesOf(asked.tenantId)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------

const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));
const read = (...path: string[]): Promise<string> =>
  readFile(join(MIGRATIONS_DIR, ...path), 'utf8');
const upStatements = async (): Promise<string[]> =>
  (await read(`${TAG}.sql`)).split('--> statement-breakpoint');
const downFile = (tag = TAG): Promise<string> => read('down', `${tag}.down.sql`);

describe(`the migration ${TAG} (055 task 2.1)`, () => {
  it('follows 0022 in the journal and in the snapshots', async () => {
    const { entries } = JSON.parse(await read('meta', '_journal.json')) as {
      entries: { idx: number; when: number; tag: string }[];
    };
    const [previous, entry] = entries.slice(22, 24);
    expect(entry).toMatchObject({ idx: 23, tag: TAG });
    // drizzle applies only an entry newer than the last one applied.
    expect(entry?.when).toBeGreaterThan(previous?.when ?? Number.MAX_SAFE_INTEGER);
    const snapshot = async (name: string): Promise<Row> =>
      JSON.parse(await read('meta', `${name}_snapshot.json`)) as Row;
    expect((await snapshot('0023')).prevId).toBe((await snapshot('0022')).id);
  });

  // Each test leaves the scratch database migrated up to this one.
  describe('on a private scratch database', () => {
    const ownerRole = `tayzu_test_owner_${randomUUID().replaceAll('-', '')}`;
    let scratch: Scratch;

    beforeAll(async () => {
      scratch = await createScratch('tayzu_approvals');
      await scratch.pool.query(await downFile(NEXT_TAG));
    }, 120_000);

    afterAll(async () => {
      await scratch.drop();
      // It is cluster-wide. What it owned went with the database.
      await (await getOwnerPool()).query(`drop role if exists ${escapeIdentifier(ownerRole)}`);
    }, 60_000);

    it('goes down, keeping the workflows and their runs, and up again to the same schema', async () => {
      const { pool } = scratch;
      const parent = await seedWorkflow(newTenantId(), pool);
      const run = runRow(parent);
      await seed('workflow_run', run, pool);
      const migrated = await schemaOf(pool);

      await pool.query(await downFile());

      const down = await schemaOf(pool);
      expect(down.filter(({ object }) => object === RESPONSE)).toEqual([]);
      const added =
        /\b(asks|caused_by|output|concluded|source_workflow)\b|_tenant_id_uq\b|_(waiting|conclude|run|asks)_idx\b/;
      const changed = /^constraint workflow_(run_trigger_type|trigger_type|trigger_shape)_check /;
      const touched = ['workflow_run', 'workflow_node_run', 'workflow_trigger'];
      const untouched = (parts: typeof down): typeof down =>
        parts.filter(
          ({ object, definition }) =>
            object !== RESPONSE &&
            !(touched.includes(object) && (added.test(definition) || changed.test(definition))),
        );
      expect(untouched(down), 'the rest is as it was').toEqual(untouched(migrated));
      const checks = down.filter(
        ({ object, definition }) => touched.includes(object) && changed.test(definition),
      );
      expect(checks).toHaveLength(3);
      for (const { definition } of checks) {
        expect(definition).not.toMatch(/'workflow'|'run'|source_workflow/);
      }
      const kept = await pool.query('select id from workflow_run where id = $1', [run.id]);
      expect(kept.rowCount, 'the run stays').toBe(1);

      for (const statement of await upStatements()) await pool.query(statement);
      expect(await schemaOf(pool), 'the same schema as after the first up').toEqual(migrated);
    }, 60_000);

    it.each<{ what: string; table: string; row: (parent: Parent) => Row }>([
      {
        what: 'a trigger of type `workflow`',
        table: 'workflow_trigger',
        row: (parent) => triggerRow(parent, { type: 'workflow' }),
      },
      {
        what: 'a trigger of type `run`',
        table: 'workflow_trigger',
        row: (parent) => triggerRow(parent, { type: 'run', source_workflow: 'deploy' }),
      },
      {
        what: 'a run of type `workflow`',
        table: 'workflow_run',
        row: (parent) => runRow(parent, { trigger_type: 'workflow' }),
      },
      {
        what: 'a run of type `run`',
        table: 'workflow_run',
        row: (parent) => runRow(parent, { trigger_type: 'run' }),
      },
    ])(
      'does not go down, and changes nothing, while there is $what',
      async ({ table, row }) => {
        const { pool } = scratch;
        const parent = await seedWorkflow(newTenantId(), pool);
        await seed(table, row(parent), pool);
        const before = await schemaOf(pool);
        const down = await downFile();
        await expect(pool.query(down)).rejects.toMatchObject({ code: CHECK_VIOLATION });
        expect(await schemaOf(pool)).toEqual(before);
        const deleted = await pool.query('delete from workflow where id = $1', [parent.workflowId]);
        expect(deleted.rowCount).toBe(1);
      },
      60_000,
    );

    // The last one: it leaves the tables to another owner.
    it('concludes the runs of before, applied by an owner that row-level security binds, and no new one', async () => {
      const { pool } = scratch;
      await pool.query(await downFile());
      const parent = await seedWorkflow(newTenantId(), pool);
      const before = [
        runRow(parent, { state: 'succeeded', finished_at: new Date() }),
        runRow(parent, { state: 'running' }),
        runRow(parent, { state: 'queued' }),
      ];
      for (const run of before) await seed('workflow_run', run, pool);

      const role = escapeIdentifier(ownerRole);
      await pool.query(`create role ${role} nologin nosuperuser nobypassrls`);
      await pool.query(`grant ${role} to current_user`);
      await pool.query(`grant usage, create on schema public to ${role}`);
      const { rows: tables } = await pool.query<{ name: string }>(
        `select format('%I', relname) as name from pg_class
          where relnamespace = 'public'::regnamespace and relkind = 'r' and relname like 'workflow%'`,
      );
      expect(tables).toHaveLength(7);
      // `name` comes from pg_catalog, quoted by `format`.
      for (const { name } of tables) await pool.query(`alter table ${name} owner to ${role}`);

      const client = await pool.connect();
      try {
        await client.query('begin');
        await client.query(`set local role ${role}`);
        const visible = await client.query('select id from workflow_run');
        expect(visible.rowCount, 'an UPDATE by this owner would change no run').toBe(0);
        for (const statement of await upStatements()) await client.query(statement);
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally {
        client.release();
      }

      const after = runRow(parent, { state: 'queued' });
      await seed('workflow_run', after, pool);
      const { rows } = await pool.query<{ id: string; concluded: boolean }>(
        'select id, concluded from workflow_run where tenant_id = $1',
        [parent.tenantId],
      );
      expect(Object.fromEntries(rows.map(({ id, concluded }) => [id, concluded]))).toEqual({
        ...Object.fromEntries(before.map(({ id }) => [id, true])),
        [String(after.id)]: false,
      });
    }, 60_000);
  });
});
