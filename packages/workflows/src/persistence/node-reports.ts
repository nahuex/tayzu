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
