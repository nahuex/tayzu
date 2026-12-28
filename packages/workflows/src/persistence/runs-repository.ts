/** The runs, as the operations create and read them (006 design D4, D12, D13). */
import { type CatalogContext, UUID_PATTERN } from '@tayzu/catalog/pipeline';

import type { Asks } from '../definition/input-node.js';
import { WAKE_CHANNEL } from '../queue/channel.js';
import type { PoolClient } from './database.js';
import type { TriggerType } from './workflows-repository.js';

type Actor = CatalogContext['actor'];

/** A person or a program. */
export type ActorRef = Pick<Actor, 'type' | 'id'>;

export type RunState = 'queued' | 'running' | 'waiting' | 'succeeded' | 'failed';
export type NodeState = 'started' | 'waiting' | 'succeeded' | 'failed';

export interface RunRow {
  readonly id: string;
  readonly workflow: string;
  readonly workflow_title: string;
  readonly version: number;
  readonly trigger: string;
  readonly trigger_type: TriggerType;
  readonly state: RunState;
  readonly reason: string | null;
  readonly failed_node: string | null;
  readonly launched_by_type: Actor['type'] | null;
  readonly launched_by_id: string | null;
  readonly created_at: Date;
  readonly started_at: Date | null;
  readonly finished_at: Date | null;
}

export interface RunWithVersionRow extends RunRow {
  readonly trigger_output: unknown;
  readonly caused_by: readonly ActorRef[] | null;
  /** The run whose node called this one. */
  readonly called_by: string | null;
  /** Of the version that it runs. */
  readonly definition: unknown;
}

export interface NodeRunRow {
  readonly id: string;
  readonly node: string;
  readonly attempt: number;
  readonly state: NodeState;
  readonly output: unknown;
  readonly outlet: string | null;
  readonly request: unknown;
  readonly reason: string | null;
  readonly deadline: Date | null;
  readonly started_at: Date;
  readonly finished_at: Date | null;
  readonly asks: Asks | null;
  /** It called the run with its own id. */
  readonly is_caller: boolean;
}

export interface NewRun {
  readonly id: string;
  readonly workflowId: string;
  readonly version: number;
  readonly trigger: string;
  readonly triggerType: TriggerType;
  readonly triggerOutput: unknown;
  /** Nobody, for an event or a schedule. */
  readonly launchedBy?: ActorRef;
  /** Who cannot answer what it asks (055 design D1). Absent when nobody did it, as in a schedule. */
  readonly causedBy?: readonly ActorRef[] | null;
  readonly traceParent?: string;
  /** Of the change that started it. */
  readonly eventSeq?: string;
  /** The time of the schedule that started it. */
  readonly scheduledFor?: Date;
  /** How many runs came before it. */
  readonly chain?: number;
  /** Why it does not start: it is only stored, so that somebody sees it. */
  readonly failure?: string;
}

/** With this many of one of the two, a tenant starts no other. */
export const MAX_QUEUED_RUNS = 1_000;
export const MAX_WAITING_RUNS = 5_000;
/** Of one launcher, so that nobody fills the ones of all. It does not count what starts by itself. */
export const MAX_WAITING_OF_LAUNCHER = 500;
/** A run with this many before it does not start. */
export const MAX_CHAIN = 5;

const RUN_COLUMNS = `r.id, w.identifier as workflow, w.title as workflow_title, r.version, r.trigger,
  r.trigger_type, r.state, r.reason, r.failed_node, r.launched_by_type, r.launched_by_id,
  r.created_at, r.started_at, r.finished_at`;
const FROM_RUN = `from workflow_run r
  join workflow w on w.tenant_id = r.tenant_id and w.id = r.workflow_id`;

/** The runs launched by hand in the last minute. It stops at the limit. */
export async function countLaunches(
  client: PoolClient,
  tenantId: string,
  limit: number,
): Promise<number> {
  const { rows } = await client.query<{ count: number }>(
    `select count(*)::int as count from (select 1 from workflow_run
       where tenant_id = $1 and trigger_type = 'manual'
         and created_at > now() - interval '1 minute' limit $2) as launched`,
    [tenantId, limit],
  );
  return rows[0]?.count ?? limit;
}

/** How many runs can start before each limit. */
export interface RunRoom {
  readonly queued: number;
  /** For people, a report or another run. */
  readonly waiting: number;
}

export async function selectRoom(client: PoolClient, tenantId: string): Promise<RunRoom> {
  const { rows } = await client.query<RunRoom>(
    `select
       $2::integer - (select count(*)::int from (select 1 from workflow_run
         where tenant_id = $1 and state = 'queued' limit $2::integer) as q) as queued,
       $3::integer - (select count(*)::int from (select 1 from workflow_run
         where tenant_id = $1 and state = 'waiting' limit $3::integer) as w) as waiting`,
    [tenantId, MAX_QUEUED_RUNS, MAX_WAITING_RUNS],
  );
  return rows[0] ?? { queued: 0, waiting: 0 };
}

/** Those of one launcher that wait, also the ones that theirs called. It stops at the limit. */
export async function countWaitingOf(
  client: PoolClient,
  tenantId: string,
  { type, id }: ActorRef,
  limit: number,
): Promise<number> {
  const { rows } = await client.query<{ count: number }>(
    `select count(*)::int as count from (select 1 from workflow_run
       where tenant_id = $1 and state = 'waiting' and launched_by_type = $2 and launched_by_id = $3
       limit $4) as own`,
    [tenantId, type, id, limit],
  );
  return rows[0]?.count ?? limit;
}

/** For who waits with both limits. */
export async function countRoom(client: PoolClient, tenantId: string): Promise<number> {
  const { queued, waiting } = await selectRoom(client, tenantId);
  return Math.min(queued, waiting);
}

/** Call `lockTenantWorkflows` first. */
export async function insertRun(client: PoolClient, tenantId: string, run: NewRun): Promise<void> {
  await client.query(
    `insert into workflow_run (id, tenant_id, workflow_id, version, trigger, trigger_type, state,
       trigger_output, launched_by_type, launched_by_id, trace_parent, event_seq, scheduled_for,
       chain, reason, created_at, finished_at, caused_by)
     values ($1, $2, $3, $4, $5, $6, case when $14::text is null then 'queued' else 'failed' end,
       $7, $8, $9, $10, $11, $12, $13, $14, now(), case when $14::text is not null then now() end,
       $15)`,
    [
      run.id,
      tenantId,
      run.workflowId,
      run.version,
      run.trigger,
      run.triggerType,
      JSON.stringify(run.triggerOutput),
      run.launchedBy?.type,
      run.launchedBy?.id,
      run.traceParent,
      run.eventSeq,
      run.scheduledFor,
      run.chain ?? 0,
      run.failure,
      run.causedBy && JSON.stringify(run.causedBy),
    ],
  );
  // At the commit, once for all the runs of the transaction.
  await client.query(`select pg_notify($1, '')`, [WAKE_CHANNEL]);
}

export async function hasRunInProgress(
  client: PoolClient,
  tenantId: string,
  workflowId: string,
): Promise<boolean> {
  const { rows } = await client.query<{ found: boolean }>(
    `select exists (select 1 from workflow_run
       where tenant_id = $1 and workflow_id = $2
         and state in ('queued', 'running', 'waiting')) as found`,
    [tenantId, workflowId],
  );
  return rows[0]?.found === true;
}

export interface RunsPage {
  /** The identifier of a workflow. */
  readonly workflow?: string;
  readonly launchedBy?: ActorRef;
  /** The last run of the page before. When it expired, the older ones did too. */
  readonly after?: string;
  readonly limit: number;
}

/** The newest first. */
export async function selectRuns(
  client: PoolClient,
  tenantId: string,
  { workflow, launchedBy, after, limit }: RunsPage,
): Promise<RunRow[]> {
  const { rows } = await client.query<RunRow>(
    `select ${RUN_COLUMNS} ${FROM_RUN}
     where r.tenant_id = $1
       and ($2::text is null or w.identifier = $2)
       and ($3::text is null or (r.launched_by_type = $3 and r.launched_by_id = $4))
       and ($5::uuid is null or (r.created_at, r.id) <
         (select l.created_at, l.id from workflow_run l where l.tenant_id = $1 and l.id = $5))
     order by r.created_at desc, r.id desc limit $6`,
    [tenantId, workflow, launchedBy?.type, launchedBy?.id, after, limit],
  );
  return rows;
}

export async function selectRun(
  client: PoolClient,
  tenantId: string,
  id: string,
): Promise<RunWithVersionRow | undefined> {
  if (!UUID_PATTERN.test(id)) return undefined;
  const { rows } = await client.query<RunWithVersionRow>(
    `select ${RUN_COLUMNS}, r.trigger_output, r.caused_by, v.definition,
       (select c.run_id from workflow_node_run c
         where c.tenant_id = r.tenant_id and c.id = r.id) as called_by
     ${FROM_RUN}
     join workflow_version v
       on v.tenant_id = r.tenant_id and v.workflow_id = r.workflow_id and v.version = r.version
     where r.tenant_id = $1 and r.id = $2`,
    [tenantId, id],
  );
  return rows[0];
}

/** Undefined when there is no such run. */
export async function wasLaunchedBy(
  client: PoolClient,
  tenantId: string,
  id: string,
  { type, id: actorId }: ActorRef,
): Promise<boolean | undefined> {
  if (!UUID_PATTERN.test(id)) return undefined;
  const { rows } = await client.query<{ is_own: boolean }>(
    `select coalesce(launched_by_type = $3 and launched_by_id = $4, false) as is_own
     from workflow_run where tenant_id = $1 and id = $2`,
    [tenantId, id, type, actorId],
  );
  return rows[0]?.is_own;
}

/** Without a report that nobody masked yet (design D10). */
export async function selectNodeRuns(
  client: PoolClient,
  tenantId: string,
  runId: string,
): Promise<NodeRunRow[]> {
  const { rows } = await client.query<NodeRunRow>(
    `select n.id, n.node, n.attempt, n.state, n.output, n.outlet, n.request, n.reason, n.deadline,
       n.started_at, n.finished_at, n.asks, exists (select 1 from workflow_run r
         where r.tenant_id = n.tenant_id and r.id = n.id) as is_caller
     from workflow_node_run n where n.tenant_id = $1 and n.run_id = $2
     order by n.started_at, n.id`,
    [tenantId, runId],
  );
  return rows;
}
