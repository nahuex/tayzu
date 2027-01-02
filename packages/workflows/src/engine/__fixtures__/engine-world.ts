/**
 * What the tests of the queue, the engine and the worker share (006 tasks 5.2 to 5.6): a private,
 * migrated database for one test file, rows of workflows and runs, and executors that are not real.
 *
 * The queue takes work across all tenants, so in the shared database it would take the runs of
 * another test file, and a random tenant would not help.
 */
import { randomUUID } from 'node:crypto';

import { vi } from 'vitest';

import type * as Harness from '../../../../db/src/harness.js';
import { graph, link, trigger, type Json } from '../../definition/__fixtures__/definition.js';
import type { NodeContext, NodeExecutors, NodeResult } from '../node-executor.js';

export type Pool = Harness.TestDatabase['pool'];

const MINUTE = 60_000;
export const minutes = (count: number): number => count * MINUTE;
export const after = (from: Date, ms: number): Date => new Date(from.getTime() + ms);
export const before = (from: Date, ms: number): Date => new Date(from.getTime() - ms);

/** A clock that only moves when the test moves it. */
export interface Clock {
  at: Date;
  readonly now: () => Date;
}

export function clockAt(at: Date): Clock {
  const clock: Clock = { at, now: () => clock.at };
  return clock;
}

/** Holds whoever passes until the test opens it. */
export interface Gate {
  /** Somebody waits at the gate. */
  readonly reached: Promise<void>;
  readonly pass: () => Promise<void>;
  readonly open: () => void;
}

export function gate(): Gate {
  let reach: () => void;
  let open: () => void;
  const reached = new Promise<void>((resolve) => {
    reach = resolve;
  });
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return {
    reached,
    pass: () => {
      reach();
      return opened;
    },
    open: () => {
      open();
    },
  };
}

/** A manual trigger `form` that leads to each of these nodes, one after the other. */
export function chain(...nodes: readonly Json[]): Json {
  const names = ['form', ...nodes.map(({ identifier }) => identifier as string)];
  const links = names.slice(1).map((name, index) => link(names[index] ?? '', name));
  return graph([trigger('form'), ...nodes], links);
}

export function entity(identifier: string, config: Json = {}): Json {
  return {
    identifier,
    config: {
      type: 'UPSERT_ENTITY',
      blueprintIdentifier: 'service',
      mapping: { identifier: 'api' },
      ...config,
    },
  };
}

export type RunState = 'queued' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'cancelled';
export type NodeState = 'started' | 'waiting' | 'succeeded' | 'failed';

export interface SeededWorkflow {
  readonly tenantId: string;
  readonly workflowId: string;
}

export interface Person {
  readonly type: string;
  readonly id: string;
}

/** Who cancels, unless a test says another. */
export const CANCELLER: Person = { type: 'user', id: 'u-cancels' };

export interface RunSeed {
  readonly state?: RunState;
  readonly createdAt: Date;
  /** `createdAt` when absent. */
  readonly notBefore?: Date;
  readonly attempts?: number;
  readonly leaseUntil?: Date;
  readonly waitUntil?: Date;
  readonly version?: number;
  readonly triggerType?: 'manual' | 'event' | 'schedule';
  readonly triggerOutput?: unknown;
  readonly launchedBy?: Person;
  /** Who asked to cancel it. `CANCELLER` when it is cancelled and this is absent. */
  readonly cancelledBy?: Person;
}

export interface NodeSeed {
  readonly state: NodeState;
  readonly output?: unknown;
  readonly deadline?: Date;
  readonly reason?: string;
  /** 1 when absent. */
  readonly attempt?: number;
  /** The one of an earlier try. Its own id when absent. */
  readonly webhookId?: string;
}

export interface RunRow {
  readonly id: string;
  readonly tenant_id: string;
  readonly state: RunState;
  readonly reason: string | null;
  readonly failed_node: string | null;
  readonly attempts: number;
  readonly lease_id: string | null;
  readonly lease_until: Date | null;
  readonly wait_until: Date | null;
  readonly created_at: Date;
  readonly started_at: Date | null;
  readonly finished_at: Date | null;
  readonly cancelled_by_type: string | null;
  readonly cancelled_by_id: string | null;
  readonly cancel_requested_at: Date | null;
}

export interface NodeRow {
  readonly id: string;
  readonly node: string;
  readonly attempt: number;
  readonly state: NodeState;
  readonly output: unknown;
  readonly outlet: string | null;
  readonly request: unknown;
  readonly report: unknown;
  readonly reason: string | null;
  readonly deadline: Date | null;
  readonly webhook_id: string | null;
  readonly started_at: Date;
  readonly finished_at: Date | null;
}

export interface EngineDatabase {
  /** Two pools as `tayzu_workflows`: the workers of two processes. */
  readonly workers: readonly [Pool, Pool];
  /** As `tayzu_app`, under row-level security. */
  readonly app: Pool;
  /** Past row-level security: it seeds and reads back. */
  readonly owner: Pool;
  /** Leaves no workflow, run or deletion marker. */
  empty(): Promise<void>;
  /** `graph`, of a new tenant, unless one is given. The definition is stored as it comes. */
  workflow(options?: {
    readonly tenantId?: string;
    readonly definition?: Json;
    readonly version?: number;
    /** Of the workflow: `graph` unless one is given, and only one of each in a tenant. */
    readonly identifier?: string;
  }): Promise<SeededWorkflow>;
  /** Another version, that is the current one from now on. */
  addVersion(target: SeededWorkflow, version: number, definition: Json): Promise<void>;
  /** The marker of an organization that is being deleted, or whose deletion was cancelled. */
  deletionMarker(tenantId: string, state: 'pending' | 'cancelled'): Promise<void>;
  /** Returns their ids, the oldest first: each one is a millisecond after the one before. */
  runs(target: SeededWorkflow, count: number, seed: RunSeed): Promise<readonly string[]>;
  run(target: SeededWorkflow, seed: RunSeed): Promise<string>;
  runRow(id: string): Promise<RunRow>;
  /** Returns the id of the run of the node. */
  node(target: SeededWorkflow, runId: string, node: string, seed: NodeSeed): Promise<string>;
  /** By the identifier of the node, when none was tried again. */
  nodesOf(runId: string): Promise<Readonly<Record<string, NodeRow>>>;
  /** Every try of each node, the first one first. */
  triesOf(runId: string): Promise<Readonly<Record<string, readonly NodeRow[]>>>;
  /** As `cancelRun` leaves a run that a worker has: it only says who asked for it, and when. */
  askToCancel(runId: string, by?: Person): Promise<void>;
  /** As `cancelRun` leaves a run that waits. */
  cancel(runId: string, by?: Person): Promise<void>;
  /** As `retryRun` leaves a run that failed. `by` joins its causes. */
  retry(
    runId: string,
    options?: { readonly by?: Person; readonly isCauseUnknown?: boolean },
  ): Promise<void>;
  /** What the receiver of a webhook does: it stores the report, and queues a run that waits. */
  report(nodeRunId: string, report: unknown): Promise<void>;
  close(): Promise<void>;
}

/** A copy of the harness with no pool yet, whose pools go to `url`. */
async function harnessOn<T>(url: string, use: (harness: typeof Harness) => Promise<T>): Promise<T> {
  const previous = process.env.DATABASE_URL;
  vi.resetModules();
  process.env.DATABASE_URL = url;
  try {
    return await use(await import('../../../../db/src/harness.js'));
  } finally {
    process.env.DATABASE_URL = previous;
  }
}

function urlOf(base: string, database: string): string {
  const url = new URL(base);
  url.pathname = `/${database}`;
  url.searchParams.delete('database');
  url.searchParams.delete('dbname');
  return url.href;
}

export async function openEngineDatabase(): Promise<EngineDatabase> {
  const base = process.env.DATABASE_URL;
  if (base === undefined || base.trim() === '') throw new Error('DATABASE_URL is not set.');

  // Only letters, digits and underscores: `create database` takes no bind parameter.
  const name = `tayzu_engine_${randomUUID().replaceAll('-', '')}`;
  const url = urlOf(base, name);
  const admin = await harnessOn(base, (harness) => harness.getOwnerPool());
  await admin.query(`create database ${name}`);

  const { first, app, owner } = await harnessOn(url, async (harness) => ({
    first: (await harness.getWorkflowsTestDatabase()).pool,
    app: (await harness.getTestDatabase()).pool,
    owner: await harness.getOwnerPool(),
  }));
  const second = await harnessOn(
    url,
    async (harness) => (await harness.getWorkflowsTestDatabase()).pool,
  );
  const pools = [first, second, app, owner];
  for (const pool of pools) {
    pool.on('error', () => {
      // Dropping the database ends connections. A query on one still fails in its test.
    });
  }

  async function insertVersion(
    { tenantId, workflowId }: SeededWorkflow,
    version: number,
    definition: Json,
  ): Promise<void> {
    await owner.query(
      `insert into workflow_version (tenant_id, workflow_id, version, definition, created_at,
         created_by_type, created_by_id)
       values ($1, $2, $3, $4, now(), 'user', 'u-seed')`,
      [tenantId, workflowId, version, JSON.stringify(definition)],
    );
  }

  async function runs(
    { tenantId, workflowId }: SeededWorkflow,
    count: number,
    seed: RunSeed,
  ): Promise<readonly string[]> {
    const ids = Array.from({ length: count }, () => randomUUID());
    const state = seed.state ?? 'queued';
    const cancelledBy = seed.cancelledBy ?? (state === 'cancelled' ? CANCELLER : undefined);
    await owner.query(
      `insert into workflow_run (id, tenant_id, workflow_id, version, trigger, trigger_type, state,
         trigger_output, launched_by_type, launched_by_id, attempts, lease_id, lease_until,
         not_before, wait_until, created_at, started_at, finished_at
         ${cancelledBy ? ', cancelled_by_type, cancelled_by_id, cancel_requested_at' : ''})
       select id, $2, $3, $4, 'form', $5, $6::text, $7, $8, $9, $10, $11, $12, $13, $14, at,
              case when $6::text <> 'queued' then at end,
              case when $6::text in ('succeeded', 'failed', 'cancelled') then at end
              ${cancelledBy ? ', $16, $17, at' : ''}
         from unnest($1::uuid[]) with ordinality as given(id, place),
              lateral (select $15::timestamptz + (place - 1) * interval '1 millisecond' as at) as m`,
      [
        ids,
        tenantId,
        workflowId,
        seed.version ?? 1,
        seed.triggerType ?? 'manual',
        state,
        JSON.stringify(seed.triggerOutput ?? { replicas: 3 }),
        seed.launchedBy?.type ?? null,
        seed.launchedBy?.id ?? null,
        seed.attempts ?? 0,
        seed.leaseUntil === undefined ? null : randomUUID(),
        seed.leaseUntil ?? null,
        seed.notBefore ?? seed.createdAt,
        seed.waitUntil ?? null,
        seed.createdAt,
        ...(cancelledBy ? [cancelledBy.type, cancelledBy.id] : []),
      ],
    );
    return ids;
  }

  /** Changes one run, and fails when it is not in one of these states. */
  async function change(
    runId: string,
    states: readonly RunState[],
    set: string,
    values: readonly unknown[],
  ): Promise<void> {
    // `set` is a literal of this file.
    const { rowCount } = await owner.query(
      `update workflow_run set ${set} where id = $1 and state = any($2::text[])`,
      [runId, states, ...values],
    );
    if (rowCount !== 1) throw new Error(`the run is not ${states.join(' or ')}`);
  }

  async function askToCancel(runId: string, by = CANCELLER): Promise<void> {
    await change(
      runId,
      ['running'],
      `cancelled_by_type = $3, cancelled_by_id = $4, cancel_requested_at = now(),
         caused_by = coalesce(caused_by, '[]') || $5::jsonb`,
      [by.type, by.id, JSON.stringify([by])],
    );
  }

  return {
    workers: [first, second],
    app,
    owner,
    runs,

    async empty() {
      await owner.query('delete from workflow');
      await owner.query('delete from tenant_deletion_marker');
    },

    async workflow({
      tenantId = `t-${randomUUID()}`,
      definition = chain(entity('a')),
      version = 1,
      identifier = 'graph',
    } = {}) {
      const target = { tenantId, workflowId: randomUUID() };
      await owner.query(
        `insert into workflow (id, tenant_id, identifier, title, version, created_at,
           created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
         values ($1, $2, $4, 'Graph', $3, now(), 'user', 'u-seed', now(), 'user', 'u-seed')`,
        [target.workflowId, tenantId, version, identifier],
      );
      await insertVersion(target, version, definition);
      return target;
    },

    async addVersion(target, version, definition) {
      await insertVersion(target, version, definition);
      await owner.query('update workflow set version = $2 where id = $1', [
        target.workflowId,
        version,
      ]);
    },

    async deletionMarker(tenantId, state) {
      await owner.query(
        `insert into tenant_deletion_marker (tenant_id, purge_after, requested_by, state)
         values ($1, now() + interval '8 days', 'u-1', $2)`,
        [tenantId, state],
      );
    },

    async run(target, seed) {
      const [id] = await runs(target, 1, seed);
      if (id === undefined) throw new Error('no run was seeded');
      return id;
    },

    async runRow(id) {
      const { rows } = await owner.query<RunRow>('select * from workflow_run where id = $1', [id]);
      const [row] = rows;
      if (row === undefined) throw new Error('the run does not exist');
      return row;
    },

    async node(
      { tenantId },
      runId,
      node,
      { state, output, deadline, reason, attempt = 1, webhookId },
    ) {
      const id = randomUUID();
      await owner.query(
        `insert into workflow_node_run (id, tenant_id, run_id, node, state, output, deadline,
           reason, attempt, started_at, finished_at ${webhookId === undefined ? '' : ', webhook_id'})
         values ($1, $2, $3, $4, $5::text, $6, $7, $8, $9, now(),
           case when $5::text in ('succeeded', 'failed') then now() end
           ${webhookId === undefined ? '' : ', $10'})`,
        [
          id,
          tenantId,
          runId,
          node,
          state,
          output === undefined ? null : JSON.stringify(output),
          deadline ?? null,
          reason ?? null,
          attempt,
          ...(webhookId === undefined ? [] : [webhookId]),
        ],
      );
      return id;
    },

    async triesOf(runId) {
      const { rows } = await owner.query<NodeRow>(
        'select * from workflow_node_run where run_id = $1 order by attempt',
        [runId],
      );
      const tries: Record<string, NodeRow[]> = {};
      for (const row of rows) (tries[row.node] ??= []).push(row);
      return tries;
    },

    askToCancel,

    async cancel(runId, by = CANCELLER) {
      await change(
        runId,
        ['queued', 'waiting'],
        `state = 'cancelled', finished_at = now(), wait_until = null, cancelled_by_type = $3,
           cancelled_by_id = $4, cancel_requested_at = now(),
           caused_by = coalesce(caused_by, '[]') || $5::jsonb`,
        [by.type, by.id, JSON.stringify([by])],
      );
      await owner.query(
        `update workflow_node_run set state = 'failed', reason = 'run_cancelled', report = null,
           finished_at = now() where run_id = $1 and state in ('started', 'waiting')`,
        [runId],
      );
    },

    async retry(runId, { by, isCauseUnknown = false } = {}) {
      await change(
        runId,
        ['failed'],
        `state = 'queued', reason = null, failed_node = null, first_finished_at =
           coalesce(first_finished_at, finished_at), finished_at = null, output = null,
           wait_until = null, lease_id = null, lease_until = null, attempts = 0, not_before = now(),
           concluded = false, retries = retries + 1, last_retry_at = now(), cause_unknown = $3,
           caused_by = case when $4::jsonb is null then caused_by
                            else coalesce(caused_by, '[]') || $4::jsonb end`,
        [isCauseUnknown, by === undefined ? null : JSON.stringify([by])],
      );
    },

    async nodesOf(runId) {
      const { rows } = await owner.query<NodeRow>(
        'select * from workflow_node_run where run_id = $1 order by started_at, id',
        [runId],
      );
      const nodes = Object.fromEntries(rows.map((row) => [row.node, row]));
      if (Object.keys(nodes).length !== rows.length) throw new Error('a node has two rows');
      return nodes;
    },

    async report(nodeRunId, report) {
      const { rows } = await owner.query<{ run_id: string }>(
        `update workflow_node_run set report = $2, reported_at = now() where id = $1
         returning run_id`,
        [nodeRunId, JSON.stringify(report)],
      );
      if (rows.length !== 1) throw new Error('the node that is reported does not exist');
      await owner.query(
        `update workflow_run set state = 'queued', wait_until = null
          where id = $1 and state = 'waiting'`,
        [rows[0]?.run_id],
      );
    },

    async close() {
      // First, so a connection that a failed test kept does not leave the database behind. Not
      // `with (force)`: it also signals an autovacuum, which has no user, and that is refused.
      await admin.query(
        `select pg_terminate_backend(pid) from pg_stat_activity
          where datname = $1 and usename is not null`,
        [name],
      );
      await Promise.all(pools.map((pool) => pool.end()));
      await admin.query(`drop database if exists ${name}`);
      await admin.end();
    },
  };
}

/** What a node that waited gets when it goes on. */
export interface Waited {
  readonly report?: unknown;
  readonly output: unknown;
  readonly deadline: Date | null;
}

export interface Call {
  readonly node: string;
  readonly step: 'start' | 'resume';
  readonly context: NodeContext;
  readonly waited?: Waited;
}

export type Answer = NodeResult | ((call: Call) => NodeResult | Promise<NodeResult>);

export interface FakeExecutors {
  readonly executors: NodeExecutors;
  /** Every call, in order. */
  readonly calls: readonly Call[];
  /** The nodes that were called, in order: `a` started, and `a (resumed)` went on. */
  readonly names: () => readonly string[];
  /** The calls of one node. */
  readonly of: (node: string) => readonly Call[];
}

/** The output of a node that has no answer of its own. */
export const outputOf = (node: string): Json => ({ from: node });

/** A webhook whose receiver answers later. */
export function waitsUntil(deadline: Date, output: unknown = { accepted: true }): NodeResult {
  return { state: 'waiting', deadline, output, request: { method: 'POST' } };
}

function resumed({ report }: Waited): NodeResult {
  return report === undefined
    ? { state: 'failed', reason: 'timeout' }
    : { state: 'succeeded', output: report };
}

/**
 * Executors that record what they receive. `answers` has what each node answers when it starts, by
 * its identifier. A node that waited ends with its report, or with `timeout`.
 */
export function fakeExecutors(answers: Readonly<Record<string, Answer>> = {}): FakeExecutors {
  const calls: Call[] = [];

  const start = async (
    { identifier }: { readonly identifier: string },
    context: NodeContext,
  ): Promise<NodeResult> => {
    const call: Call = { node: identifier, step: 'start', context };
    calls.push(call);
    const answer = answers[identifier] ?? { state: 'succeeded', output: outputOf(identifier) };
    return typeof answer === 'function' ? answer(call) : answer;
  };
  const resume = (
    { identifier }: { readonly identifier: string },
    context: NodeContext,
    waited: Waited,
  ) => {
    calls.push({ node: identifier, step: 'resume', context, waited });
    const result = resumed(waited);
    if (result.state === 'waiting') throw new Error('a node waits only once');
    return Promise.resolve(result);
  };

  return {
    executors: {
      CONDITION: { repeatable: true, start },
      WEBHOOK: { repeatable: false, start, resume },
      UPSERT_ENTITY: { repeatable: true, start },
      INPUT: { repeatable: true, start, resume },
      EXECUTE_WORKFLOW: { repeatable: true, start, resume },
    },
    calls,
    names: () => calls.map(({ node, step }) => (step === 'start' ? node : `${node} (resumed)`)),
    of: (node) => calls.filter((call) => call.node === node),
  };
}
