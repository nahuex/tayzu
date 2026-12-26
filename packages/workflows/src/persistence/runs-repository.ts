/** The runs, as the operations create and read them (006 design D4, D12, D13). */
import { type CatalogContext, UUID_PATTERN } from '@tayzu/catalog/pipeline';

import { WAKE_CHANNEL } from '../queue/channel.js';
import type { PoolClient } from './database.js';
import type { TriggerType } from './workflows-repository.js';

type Actor = CatalogContext['actor'];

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
  /** Of the version that it runs. */
  readonly definition: unknown;
}

export interface NodeRunRow {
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
}

export interface NewRun {
  readonly id: string;
  readonly workflowId: string;
  readonly version: number;
  readonly trigger: string;
  readonly triggerType: TriggerType;
  readonly triggerOutput: unknown;
  /** Nobody, for an event or a schedule. */
  readonly launchedBy?: Pick<Actor, 'type' | 'id'>;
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

/** With this many, a tenant starts no other. */
export const MAX_QUEUED_RUNS = 1_000;

const RUN_COLUMNS = `r.id, w.identifier as workflow, w.title as workflow_title, r.version, r.trigger,
  r.trigger_type, r.state, r.reason, r.failed_node, r.launched_by_type, r.launched_by_id,
  r.created_at, r.started_at, r.finished_at`;
const FROM_RUN = `from workflow_run r
  join workflow w on w.tenant_id = r.tenant_id and w.id = r.workflow_id`;

export interface RunLoad {
  /** Of the last minute, by hand. */
  readonly launched: number;
  readonly queued: number;
}

/** Each number stops at its limit. */
export async function selectRunLoad(
  client: PoolClient,
  tenantId: string,
  limits: RunLoad,
): Promise<RunLoad> {
  const { rows } = await client.query<RunLoad>(
    `select
       (select count(*)::int from (select 1 from workflow_run
         where tenant_id = $1 and trigger_type = 'manual'
           and created_at > now() - interval '1 minute' limit $2) as a) as launched,
       (select count(*)::int from (select 1 from workflow_run
         where tenant_id = $1 and state = 'queued' limit $3) as b) as queued`,
    [tenantId, limits.launched, limits.queued],
  );
  return rows[0] ?? limits;
}

/** It stops at the limit. */
export async function selectQueuedCount(client: PoolClient, tenantId: string): Promise<number> {
  const { rows } = await client.query<{ count: number }>(
    `select count(*)::int as count from (select 1 from workflow_run
       where tenant_id = $1 and state = 'queued' limit $2) as queued`,
    [tenantId, MAX_QUEUED_RUNS],
  );
  return rows[0]?.count ?? MAX_QUEUED_RUNS;
}

/** Call `lockTenantWorkflows` first. */
export async function insertRun(client: PoolClient, tenantId: string, run: NewRun): Promise<void> {
  await client.query(
    `insert into workflow_run (id, tenant_id, workflow_id, version, trigger, trigger_type, state,
       trigger_output, launched_by_type, launched_by_id, trace_parent, event_seq, scheduled_for,
       chain, reason, created_at, finished_at)
     values ($1, $2, $3, $4, $5, $6, case when $14::text is null then 'queued' else 'failed' end,
       $7, $8, $9, $10, $11, $12, $13, $14, now(), case when $14::text is not null then now() end)`,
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
  readonly launchedBy?: Pick<Actor, 'type' | 'id'>;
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
    `select ${RUN_COLUMNS}, r.trigger_output, v.definition ${FROM_RUN}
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
  { type, id: actorId }: Pick<Actor, 'type' | 'id'>,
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
    `select node, attempt, state, output, outlet, request, reason, deadline, started_at, finished_at
     from workflow_node_run where tenant_id = $1 and run_id = $2
     order by started_at, id`,
    [tenantId, runId],
  );
  return rows;
}
