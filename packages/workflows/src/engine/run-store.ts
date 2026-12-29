/**
 * What the engine reads and saves of a run, as `tayzu_app` in its tenant (006 design D4). Every write
 * first locks the row of the run and checks the lease, so a worker that lost it changes nothing.
 */
import { randomUUID } from 'node:crypto';

import type { CatalogContext } from '@tayzu/catalog/pipeline';
import { withTenantTransaction } from '@tayzu/db';

import type { Asks } from '../definition/nodes.js';
import type { WorkflowDefinition } from '../definition/parse.js';
import type { Pool, PoolClient } from '../persistence/database.js';
import type { LogLine } from '../logs/lines.js';
import { insertLog, saveLinks } from '../persistence/logs-repository.js';
import type { NodeState } from '../persistence/runs-repository.js';
import type { TriggerType } from '../persistence/workflows-repository.js';
import type { RunRef, TakenRun } from '../queue/run-queue.js';
import type { Cause } from './cause.js';
import { repeatsRequest } from './repeat.js';

type Actor = CatalogContext['actor'];

/** The last try of a node. */
export interface StoredNodeRun {
  readonly id: string;
  readonly node: string;
  readonly state: NodeState;
  readonly output: unknown;
  readonly outlet: string | null;
  readonly reason: string | null;
  readonly report: unknown;
  readonly reportedAt: Date | null;
  readonly deadline: Date | null;
  /** When the run was loaded. */
  readonly isOverdue: boolean;
}

export interface StoredRun {
  readonly id: string;
  readonly tenantId: string;
  readonly workflow: {
    readonly identifier: string;
    readonly title: string;
    /** The one that this run executes. */
    readonly version: number;
  };
  /** As it was saved. */
  readonly definition: unknown;
  readonly trigger: string;
  readonly triggerType: TriggerType;
  readonly triggerOutput: unknown;
  /** Nobody, for an event or a schedule. */
  readonly launchedBy?: Pick<Actor, 'type' | 'id'>;
  readonly cause: Cause;
  readonly traceParent?: string;
  readonly createdAt: Date;
  /** One for each node. */
  readonly nodeRuns: readonly StoredNodeRun[];
}

export type LoadedRun = Omit<StoredRun, 'definition' | 'nodeRuns'> & {
  readonly definition: WorkflowDefinition;
};

export interface NodeChange {
  readonly nodeRunId: string;
  readonly state: Exclude<NodeState, 'started'>;
  readonly output?: unknown;
  readonly outlet?: string;
  readonly reason?: string;
  readonly request?: unknown;
  readonly deadline?: Date;
  readonly asks?: Asks;
  readonly links?: readonly string[];
  readonly receivedLinks?: readonly string[];
  /** Of Tayzu. */
  readonly lines?: readonly LogLine[];
}

/** One try of a node (007 design D2). */
export interface StartedNode {
  readonly id: string;
  /** From 1. */
  readonly attempt: number;
  /** The one of the try before, when nobody knows if its request arrived. */
  readonly webhookId: string;
  /** When the first try with that `webhookId` started. */
  readonly since: Date;
}

export type EndState = 'succeeded' | 'failed' | 'cancelled';

export interface RunEnd {
  readonly state: EndState;
  readonly reason?: string;
  readonly failedNode?: string;
  /** For the run that called it. */
  readonly output?: unknown;
}

export interface RunStore {
  /** Undefined when the worker lost it. */
  load(run: TakenRun): Promise<StoredRun | undefined>;
  /**
   * One that executes again keeps its try, and one that ended gets another. Rejects with a
   * `RunCancelledError` when somebody asked to cancel the run.
   */
  startNode(run: TakenRun, node: string): Promise<StartedNode>;
  saveNode(run: TakenRun, change: NodeChange): Promise<void>;
  /** Both in one transaction. How it ended, as `finish`. */
  saveLastNode(run: TakenRun, change: NodeChange, end: RunEnd): Promise<EndState>;
  /** How it ended: one that fails after somebody asked to cancel it is cancelled. */
  finish(run: TakenRun, end: RunEnd): Promise<EndState>;
  /**
   * Until a report arrives, or that time. One that already arrived puts the run in the queue. It
   * rejects as `startNode`.
   */
  wait(run: TakenRun, until: Date): Promise<void>;
}

/** Another worker has the run, or it is gone. */
export class RunLostError extends Error {
  constructor() {
    super('The run is not of this worker any more');
    this.name = 'RunLostError';
  }
}

/** Somebody asked to cancel the run, and its worker does nothing more of it. */
export class RunCancelledError extends Error {
  constructor() {
    super('The run was cancelled');
    this.name = 'RunCancelledError';
  }
}

interface StoredRow {
  readonly identifier: string;
  readonly title: string;
  readonly version: number;
  readonly definition: unknown;
  readonly trigger: string;
  readonly trigger_type: TriggerType;
  readonly trigger_output: unknown;
  readonly launched_by_type: Actor['type'] | null;
  readonly launched_by_id: string | null;
  readonly trace_parent: string | null;
  readonly created_at: Date;
  readonly caused_by: Cause['causedBy'];
  readonly cause_unknown: boolean;
}

/** Null in place of what is absent: `jsonb` has no undefined. */
const json = (value: unknown) => (value === undefined ? null : JSON.stringify(value));

/** The nodes that did not end, of a run that did. */
export async function closeOpenNodes(
  client: PoolClient,
  { tenantId, id }: RunRef,
  reason: string,
): Promise<void> {
  // Nobody read their report, so a secret that comes back in it was never hidden.
  await client.query(
    `update workflow_node_run set state = 'failed', reason = $3, report = null, finished_at = now()
     where tenant_id = $1 and run_id = $2 and state in ('started', 'waiting')`,
    [tenantId, id, reason],
  );
}

async function endRun(
  { client, isCancelled }: Held,
  run: TakenRun,
  end: RunEnd,
  time: Date | undefined,
): Promise<EndState> {
  const { state, reason, failedNode, output }: RunEnd =
    isCancelled && end.state === 'failed' ? { state: 'cancelled' } : end;
  await closeOpenNodes(client, run, state === 'cancelled' ? 'run_cancelled' : 'run_ended');
  await client.query(
    `update workflow_run set state = $3, reason = $4, failed_node = $5,
       output = $7,
       finished_at = coalesce($6::timestamptz, now()), lease_id = null, lease_until = null
     where tenant_id = $1 and id = $2`,
    [run.tenantId, run.id, state, reason, failedNode, time, json(output)],
  );
  return state;
}

/** The transaction of the worker that has the run. */
interface Held {
  readonly client: PoolClient;
  /** Somebody asked for it. */
  readonly isCancelled: boolean;
}

interface Try {
  readonly id: string;
  readonly attempt: number;
  readonly state: NodeState;
  readonly reason: string | null;
  readonly webhook_id: string | null;
}

/** The one that is open, or a new one. */
async function openTry(client: PoolClient, { tenantId, id }: RunRef, node: string): Promise<Try> {
  const own = 'id, attempt, state, reason, webhook_id';
  const { rows: tries } = await client.query<Try>(
    `select ${own} from workflow_node_run where tenant_id = $1 and run_id = $2 and node = $3
     order by attempt desc limit 1`,
    [tenantId, id, node],
  );
  const [last] = tries;
  // It keeps its start: its request went out after it, with the secrets of that moment.
  if (last?.state === 'started' || last?.state === 'waiting') return last;
  const webhookId = last && repeatsRequest(last.reason) ? (last.webhook_id ?? last.id) : null;
  const { rows } = await client.query<Try>(
    `insert into workflow_node_run (id, tenant_id, run_id, node, attempt, state, webhook_id,
       started_at)
     values ($1, $2, $3, $4, $5, 'started', $6, now()) returning ${own}`,
    [randomUUID(), tenantId, id, node, (last?.attempt ?? 0) + 1, webhookId],
  );
  const [started] = rows;
  if (started === undefined) throw new Error('The node could not be started');
  return started;
}

export interface RunStoreOptions {
  readonly pool: Pool;
  /** The time of the database when absent, as in the queue. */
  readonly now?: () => Date;
}

export function createRunStore({ pool, now }: RunStoreOptions): RunStore {
  function inTenant<Result>(
    { tenantId }: RunRef,
    work: (client: PoolClient) => Promise<Result>,
  ): Promise<Result> {
    return withTenantTransaction(pool, { tenantId }, work);
  }

  /** Undefined when the worker lost it. */
  async function hold(client: PoolClient, run: TakenRun): Promise<Held | undefined> {
    const { rows } = await client.query<{ is_cancelled: boolean }>(
      `select cancel_requested_at is not null as is_cancelled from workflow_run
       where tenant_id = $1 and id = $2 and lease_id = $3 and state = 'running' for update`,
      [run.tenantId, run.id, run.leaseId],
    );
    const [row] = rows;
    return row && { client, isCancelled: row.is_cancelled };
  }

  /** A transaction of the worker that has the run. */
  function whileHeld<Result>(
    run: TakenRun,
    work: (held: Held) => Promise<Result>,
  ): Promise<Result> {
    return inTenant(run, async (client) => {
      const held = await hold(client, run);
      if (held === undefined) throw new RunLostError();
      return work(held);
    });
  }

  /** The same, for what a run that was cancelled does not do. */
  function whileWanted<Result>(
    run: TakenRun,
    work: (client: PoolClient) => Promise<Result>,
  ): Promise<Result> {
    return whileHeld(run, ({ client, isCancelled }) => {
      if (isCancelled) throw new RunCancelledError();
      return work(client);
    });
  }

  async function saveChange(
    client: PoolClient,
    { tenantId }: RunRef,
    change: NodeChange,
  ): Promise<void> {
    // The report of a receiver that answers at once can be here before the node waits.
    await client.query(
      `update workflow_node_run set state = $3, output = $4, outlet = $5, reason = $6,
         request = coalesce($7, request), deadline = coalesce($8, deadline),
         asks = coalesce($9, asks),
         report = case when $3 = 'waiting' then report end,
         finished_at = case when $3 = 'waiting' then null else now() end
       where tenant_id = $1 and id = $2`,
      [
        tenantId,
        change.nodeRunId,
        change.state,
        json(change.output),
        change.outlet,
        change.reason,
        json(change.request),
        change.deadline,
        json(change.asks),
      ],
    );
    const { links: own, receivedLinks: received = [], lines = [] } = change;
    await saveLinks(client, tenantId, change.nodeRunId, { ...(own && { own }), received });
    if (lines.length > 0) {
      const content = { source: 'tayzu', lines } as const;
      await insertLog(client, tenantId, change.nodeRunId, { content, shown: true });
    }
  }

  return {
    load: (run) =>
      inTenant(run, async (client) => {
        const { tenantId, id } = run;
        if ((await hold(client, run)) === undefined) return undefined;
        await client.query(
          `update workflow_run set started_at = coalesce(started_at, $3::timestamptz, now())
           where tenant_id = $1 and id = $2`,
          [tenantId, id, now?.()],
        );
        const { rows } = await client.query<StoredRow>(
          `select w.identifier, w.title, r.version, v.definition, r.trigger, r.trigger_type,
             r.trigger_output, r.launched_by_type, r.launched_by_id, r.trace_parent, r.created_at,
             r.caused_by, r.cause_unknown
           from workflow_run r
           join workflow w on w.tenant_id = r.tenant_id and w.id = r.workflow_id
           join workflow_version v on v.tenant_id = r.tenant_id
             and v.workflow_id = r.workflow_id and v.version = r.version
           where r.tenant_id = $1 and r.id = $2`,
          [tenantId, id],
        );
        const [row] = rows;
        if (row === undefined) return undefined;
        const { rows: nodeRuns } = await client.query<StoredNodeRun>(
          `select n.* from (
             select distinct on (node) id, node, state, output, outlet, reason, report,
               reported_at as "reportedAt", deadline, started_at,
               coalesce(deadline <= coalesce($3::timestamptz, now()), false) as "isOverdue"
             from workflow_node_run where tenant_id = $1 and run_id = $2
             order by node, attempt desc
           ) as n order by n.started_at, n.id`,
          [tenantId, id, now?.()],
        );
        const { launched_by_type: type, launched_by_id: actorId } = row;
        return {
          id,
          tenantId,
          workflow: { identifier: row.identifier, title: row.title, version: row.version },
          definition: row.definition,
          trigger: row.trigger,
          triggerType: row.trigger_type,
          triggerOutput: row.trigger_output,
          ...(type !== null && actorId !== null && { launchedBy: { type, id: actorId } }),
          cause: { causedBy: row.caused_by, causeUnknown: row.cause_unknown },
          ...(row.trace_parent !== null && { traceParent: row.trace_parent }),
          createdAt: row.created_at,
          nodeRuns,
        };
      }),

    startNode: (run, node) =>
      whileWanted(run, async (client) => {
        const { id, attempt, webhook_id: repeated } = await openTry(client, run, node);
        const webhookId = repeated ?? id;
        const { rows } = await client.query<{ since: Date }>(
          `select min(started_at) as since from workflow_node_run
           where tenant_id = $1 and run_id = $2 and node = $3 and coalesce(webhook_id, id) = $4`,
          [run.tenantId, run.id, node, webhookId],
        );
        const [first] = rows;
        if (first === undefined) throw new Error('The node could not be started');
        return { id, attempt, webhookId, since: first.since };
      }),

    saveNode: (run, change) => whileHeld(run, ({ client }) => saveChange(client, run, change)),

    saveLastNode: (run, change, end) =>
      whileHeld(run, async (held) => {
        await saveChange(held.client, run, change);
        return endRun(held, run, end, now?.());
      }),

    finish: (run, end) => whileHeld(run, (held) => endRun(held, run, end, now?.())),

    wait: (run, until) =>
      whileWanted(run, async (client) => {
        // After the lock: a report that was arriving is seen here, or finds the run waiting.
        await client.query(
          `update workflow_run r set lease_id = null, lease_until = null, attempts = 0,
             wait_until = $3, not_before = coalesce($4::timestamptz, now()),
             state = case when exists (select 1 from workflow_node_run n
               where n.tenant_id = r.tenant_id and n.run_id = r.id and n.state = 'waiting'
                 and n.reported_at is not null) then 'queued' else 'waiting' end
           where r.tenant_id = $1 and r.id = $2`,
          [run.tenantId, run.id, until, now?.()],
        );
      }),
  };
}
