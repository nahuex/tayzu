/** What arrives from outside for a node that waits: a report, an answer or the end of a run. */
import { WAKE_CHANNEL } from '../queue/channel.js';
import type { PoolClient } from './database.js';

/**
 * Locks the run, as its worker does, so that one of the two always sees the other. False when it is
 * gone.
 */
export async function lockRun(client: PoolClient, tenantId: string, id: string): Promise<boolean> {
  const { rowCount } = await client.query(
    'select 1 from workflow_run where tenant_id = $1 and id = $2 for update',
    [tenantId, id],
  );
  return rowCount === 1;
}

export interface NodeReport {
  readonly tenantId: string;
  readonly runId: string;
  readonly nodeRunId: string;
  readonly report: unknown;
  /** The time of the database when absent. */
  readonly now?: Date;
}

/**
 * The open try that a token is good for: its own, or a later one that sent the same `webhook-id`
 * (007 design D2). Call `lockRun` first.
 */
export async function selectOpenTry(
  client: PoolClient,
  tenantId: string,
  runId: string,
  nodeRunId: string,
): Promise<string | undefined> {
  const { rows } = await client.query<{ id: string }>(
    `select o.id from workflow_node_run t
     join workflow_node_run o on o.tenant_id = t.tenant_id and o.run_id = t.run_id
       and o.node = t.node and o.state in ('started', 'waiting')
       and coalesce(o.webhook_id, o.id) = coalesce(t.webhook_id, t.id)
     where t.tenant_id = $1 and t.run_id = $2 and t.id = $3`,
    [tenantId, runId, nodeRunId],
  );
  return rows[0]?.id;
}

/**
 * Call `lockRun` first. False when it is late: the node ended, its time too, or it has a report. The
 * time is the one after the lock, or a worker that saw the node overdue would disagree.
 */
export async function storeNodeReport(
  client: PoolClient,
  { tenantId, runId, nodeRunId, report, now }: NodeReport,
): Promise<boolean> {
  const { rowCount } = await client.query(
    `update workflow_node_run set report = $4, reported_at = coalesce($5::timestamptz, now())
     where tenant_id = $1 and run_id = $2 and id = $3 and state in ('started', 'waiting')
       and reported_at is null
       and (deadline is null or deadline > coalesce($5::timestamptz, clock_timestamp()))`,
    [tenantId, runId, nodeRunId, JSON.stringify(report), now],
  );
  if (rowCount !== 1) return false;
  await client.query(
    `update workflow_run set state = 'queued', wait_until = null,
       not_before = coalesce($3::timestamptz, now())
     where tenant_id = $1 and id = $2 and state = 'waiting'`,
    [tenantId, runId, now],
  );
  await client.query(`select pg_notify($1, '')`, [WAKE_CHANNEL]);
  return true;
}
