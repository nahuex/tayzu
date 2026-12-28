/** The runs, as the operations create and read them (006 design D4, D12, D13). */
import { type CatalogContext, UUID_PATTERN } from '@tayzu/catalog/pipeline';

import type { Asks } from '../definition/input-node.js';
import { WAKE_CHANNEL } from '../queue/channel.js';
import type { PoolClient } from './database.js';
import type { StoredLinks } from './logs-repository.js';
import type { TriggerType } from './workflows-repository.js';

type Actor = CatalogContext['actor'];

/** A person or a program. */
export type ActorRef = Pick<Actor, 'type' | 'id'>;

export const RUN_STATES = [
  'queued',
  'running',
  'waiting',
  'succeeded',
  'failed',
  'cancelled',
] as const;
export type RunState = (typeof RUN_STATES)[number];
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
  readonly cancel_requested_at: Date | null;
  readonly retries: number;
}

export interface RunWithVersionRow extends RunRow {
  readonly trigger_output: unknown;
  readonly caused_by: readonly ActorRef[] | null;
  readonly cause_unknown: boolean;
  readonly cancelled_by_type: Actor['type'] | null;
  readonly cancelled_by_id: string | null;
  /** Too long ago from its first end. */
  readonly is_too_late: boolean;
  /** What follows its end is done. */
  readonly concluded: boolean;
  /** The one of its workflow today. */
  readonly current_version: number;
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
  readonly links: StoredLinks | null;
  /** And that one did not end. */
  readonly calls_open_run: boolean;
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
  /** One of the runs before it says so. */
  readonly causeUnknown?: boolean;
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
/** For one that failed, from its first end. */
export const RETRY_DAYS = 7;
/** A run with this many before it does not start. */
export const MAX_CHAIN = 5;

const RUN_COLUMNS = `r.id, w.identifier as workflow, w.title as workflow_title, r.version, r.trigger,
  r.trigger_type, r.state, r.reason, r.failed_node, r.launched_by_type, r.launched_by_id,
  r.created_at, r.started_at, r.finished_at, r.cancel_requested_at, r.retries`;
const FROM_RUN = `from workflow_run r
  join workflow w on w.tenant_id = r.tenant_id and w.id = r.workflow_id`;

/**
 * The runs launched by hand in the last minute. It stops at the limit. Those that were tried again
 * have no index: only another try counts them.
 */
export async function countLaunches(
  client: PoolClient,
  tenantId: string,
  limit: number,
  { withRetries = false }: { readonly withRetries?: boolean } = {},
): Promise<number> {
  const retried = `union all select 1 from workflow_run
         where tenant_id = $1 and last_retry_at > now() - interval '1 minute'`;
  const { rows } = await client.query<{ count: number }>(
    `select count(*)::int as count from (select 1 from workflow_run
         where tenant_id = $1 and trigger_type = 'manual'
           and created_at > now() - interval '1 minute'
       ${withRetries ? retried : ''} limit $2) as launched`,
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
       chain, reason, created_at, finished_at, caused_by,
       cause_unknown)
     values ($1, $2, $3, $4, $5, $6, case when $14::text is null then 'queued' else 'failed' end,
       $7, $8, $9, $10, $11, $12, $13, $14, now(), case when $14::text is not null then now() end,
       $15, $16)`,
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
      run.causeUnknown ?? false,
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
  readonly state?: RunState;
  readonly triggerType?: TriggerType;
  /** When it was created. */
  readonly from?: Date;
  /** Not included. */
  readonly to?: Date;
  /** The last run of the page before. When it expired, the older ones did too. */
  readonly after?: string;
  readonly limit: number;
}

/** The newest first. */
export async function selectRuns(
  client: PoolClient,
  tenantId: string,
  { workflow, launchedBy, state, triggerType, from, to, after, limit }: RunsPage,
): Promise<RunRow[]> {
  const { rows } = await client.query<RunRow>(
    `select ${RUN_COLUMNS} ${FROM_RUN}
     where r.tenant_id = $1
       and ($2::text is null or w.identifier = $2)
       and ($3::text is null or (r.launched_by_type = $3 and r.launched_by_id = $4))
       and ($5::uuid is null or (r.created_at, r.id) <
         (select l.created_at, l.id from workflow_run l where l.tenant_id = $1 and l.id = $5))
       and ($7::text is null or r.state = $7)
       and ($8::text is null or r.trigger_type = $8)
       and ($9::timestamptz is null or r.created_at >= $9)
       and ($10::timestamptz is null or r.created_at < $10)
     order by r.created_at desc, r.id desc limit $6`,
    [
      tenantId,
      workflow,
      launchedBy?.type,
      launchedBy?.id,
      after,
      limit,
      state,
      triggerType,
      from,
      to,
    ],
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
    `select ${RUN_COLUMNS}, r.trigger_output, r.caused_by, r.cause_unknown, r.cancelled_by_type,
       r.cancelled_by_id, r.concluded,
       coalesce(coalesce(r.first_finished_at, r.finished_at)
         < now() - $3::integer * interval '1 day', false) as is_too_late, w.version as current_version, v.definition,
       (select c.run_id from workflow_node_run c
         where c.tenant_id = r.tenant_id and c.id = r.id) as called_by
     ${FROM_RUN}
     join workflow_version v
       on v.tenant_id = r.tenant_id and v.workflow_id = r.workflow_id and v.version = r.version
     where r.tenant_id = $1 and r.id = $2`,
    [tenantId, id, RETRY_DAYS],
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
       n.started_at, n.finished_at, n.asks, n.links, c.id is not null as is_caller,
       c.id is not null and c.finished_at is null as calls_open_run
     from workflow_node_run n
     left join workflow_run c on c.tenant_id = n.tenant_id and c.id = n.id
     where n.tenant_id = $1 and n.run_id = $2
     order by n.started_at, n.id`,
    [tenantId, runId],
  );
  return rows;
}

/**
 * Back to the queue, with its inputs and its version. Call `lockTenantWorkflows` and `lockRun` first,
 * and check that it can be. Its steps stay as they are: the worker sees which ones to repeat.
 */
export async function requeueRun(
  client: PoolClient,
  tenantId: string,
  id: string,
  {
    causedBy,
    causeUnknown,
  }: { readonly causedBy: readonly ActorRef[] | null; readonly causeUnknown: boolean },
): Promise<void> {
  await client.query(
    `update workflow_run set state = 'queued', reason = null, failed_node = null, output = null,
       first_finished_at = coalesce(first_finished_at, finished_at), finished_at = null,
       concluded = false, attempts = 0, lease_id = null, lease_until = null, wait_until = null,
       not_before = now(), retries = retries + 1, last_retry_at = now(), caused_by = $3,
       cause_unknown = $4
     where tenant_id = $1 and id = $2`,
    [tenantId, id, JSON.stringify(causedBy), causeUnknown],
  );
  await client.query(`select pg_notify($1, '')`, [WAKE_CHANNEL]);
}

/** Of the last changes of an entity, those that a run made. */
const CHANGES_OF_ENTITY = 1_000;

export interface EntityRunRow {
  readonly id: string;
  readonly workflow_title: string;
  readonly state: RunState;
  readonly is_own: boolean;
  /** Its last change of the entity. */
  readonly changed_at: Date;
}

/** The last one first. A run that is gone is not in it. */
export async function selectRunsOfEntity(
  client: PoolClient,
  tenantId: string,
  {
    blueprint,
    entity,
    caller,
  }: { readonly blueprint: string; readonly entity: string; readonly caller: ActorRef },
  limit: number,
): Promise<readonly EntityRunRow[]> {
  const { rows } = await client.query<EntityRunRow>(
    `select r.id, w.title as workflow_title, r.state, c.changed_at,
       coalesce(r.launched_by_type = $6 and r.launched_by_id = $7, false) as is_own
     from (
       select run_id, max(occurred_at) as changed_at, max(seq) as last from (
         -- The id of a workflow's actor is '<workflow>:<run>'.
         select case when actor_type = 'workflow' then split_part(actor_id, ':', 2)::uuid end
           as run_id, occurred_at, seq
         from catalog_change_event
         where tenant_id = $1 and blueprint_identifier = $2 and resource_identifier = $3
           and resource_kind = 'entity'
         order by seq desc limit $4
       ) as changes where run_id is not null group by run_id
     ) as c
     join workflow_run r on r.tenant_id = $1 and r.id = c.run_id
     join workflow w on w.tenant_id = r.tenant_id and w.id = r.workflow_id
     order by c.last desc limit $5`,
    [tenantId, blueprint, entity, CHANGES_OF_ENTITY, limit, caller.type, caller.id],
  );
  return rows;
}
