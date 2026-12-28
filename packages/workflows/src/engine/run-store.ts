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
import type { NodeState } from '../persistence/runs-repository.js';
import type { TriggerType } from '../persistence/workflows-repository.js';
import type { RunRef, TakenRun } from '../queue/run-queue.js';

type Actor = CatalogContext['actor'];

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
  readonly traceParent?: string;
  readonly createdAt: Date;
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
}

export interface RunEnd {
  readonly state: 'succeeded' | 'failed';
  readonly reason?: string;
  readonly failedNode?: string;
  /** For the run that called it. */
  readonly output?: unknown;
}

export interface RunStore {
  /** Undefined when the worker lost it. */
  load(run: TakenRun): Promise<StoredRun | undefined>;
  /** The id of the node in this run. A node that executes again keeps the one it had. */
  startNode(run: TakenRun, node: string): Promise<string>;
  /** With `end`, both in one transaction. */
  saveNode(run: TakenRun, change: NodeChange, end?: RunEnd): Promise<void>;
  finish(run: TakenRun, end: RunEnd): Promise<void>;
  /** Until a report arrives, or that time. One that already arrived puts the run in the queue. */
  wait(run: TakenRun, until: Date): Promise<void>;
}

/** Another worker has the run, or it is gone. */
export class RunLostError extends Error {
  constructor() {
    super('The run is not of this worker any more');
    this.name = 'RunLostError';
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
  client: PoolClient,
  run: TakenRun,
  { state, reason, failedNode, output }: RunEnd,
  time: Date | undefined,
): Promise<void> {
  await closeOpenNodes(client, run, 'run_ended');
  await client.query(
    `update workflow_run set state = $3, reason = $4, failed_node = $5,
       output = $7,
       finished_at = coalesce($6::timestamptz, now()), lease_id = null, lease_until = null
     where tenant_id = $1 and id = $2`,
    [run.tenantId, run.id, state, reason, failedNode, time, json(output)],
  );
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

  async function isHeld(client: PoolClient, run: TakenRun): Promise<boolean> {
    const { rowCount } = await client.query(
      `select 1 from workflow_run
       where tenant_id = $1 and id = $2 and lease_id = $3 and state = 'running' for update`,
      [run.tenantId, run.id, run.leaseId],
    );
    return rowCount === 1;
  }

  /** A transaction of the worker that has the run. */
  function whileHeld<Result>(
    run: TakenRun,
    work: (client: PoolClient) => Promise<Result>,
  ): Promise<Result> {
    return inTenant(run, async (client) => {
      if (!(await isHeld(client, run))) throw new RunLostError();
      return work(client);
    });
  }

  return {
    load: (run) =>
      inTenant(run, async (client) => {
        const { tenantId, id } = run;
        if (!(await isHeld(client, run))) return undefined;
        await client.query(
          `update workflow_run set started_at = coalesce(started_at, $3::timestamptz, now())
           where tenant_id = $1 and id = $2`,
          [tenantId, id, now?.()],
        );
        const { rows } = await client.query<StoredRow>(
          `select w.identifier, w.title, r.version, v.definition, r.trigger, r.trigger_type,
             r.trigger_output, r.launched_by_type, r.launched_by_id, r.trace_parent, r.created_at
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
          `select id, node, state, output, outlet, reason, report, reported_at as "reportedAt",
             deadline, coalesce(deadline <= coalesce($3::timestamptz, now()), false) as "isOverdue"
           from workflow_node_run where tenant_id = $1 and run_id = $2 order by started_at, id`,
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
          ...(row.trace_parent !== null && { traceParent: row.trace_parent }),
          createdAt: row.created_at,
          nodeRuns,
        };
      }),

    startNode: (run, node) =>
      whileHeld(run, async (client) => {
        const { rows } = await client.query<{ id: string }>(
          `insert into workflow_node_run (id, tenant_id, run_id, node, state, started_at)
           values ($1, $2, $3, $4, 'started', now())
           on conflict (tenant_id, run_id, node, attempt) do update set started_at = now()
           returning id`,
          [randomUUID(), run.tenantId, run.id, node],
        );
        const [row] = rows;
        if (row === undefined) throw new Error('The node could not be started');
        return row.id;
      }),

    saveNode: (run, change, end) =>
      whileHeld(run, async (client) => {
        // The report of a receiver that answers at once can be here before the node waits.
        await client.query(
          `update workflow_node_run set state = $3, output = $4, outlet = $5, reason = $6,
             request = coalesce($7, request), deadline = coalesce($8, deadline),
             asks = coalesce($9, asks),
             report = case when $3 = 'waiting' then report end,
             finished_at = case when $3 = 'waiting' then null else now() end
           where tenant_id = $1 and id = $2`,
          [
            run.tenantId,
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
        if (end !== undefined) await endRun(client, run, end, now?.());
      }),

    finish: (run, end) => whileHeld(run, (client) => endRun(client, run, end, now?.())),

    wait: (run, until) =>
      whileHeld(run, async (client) => {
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
