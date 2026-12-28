/** What the steps say while they work, one row for each request (007 design D4). */
import { notBeingDeleted } from '@tayzu/db/worker';

import { isLink, type LogContent, MAX_LINKS } from '../logs/lines.js';
import type { Pool, PoolClient } from './database.js';

/** Of what a receiver sends in one try. A request with only links counts as a line. */
export const MAX_STEP_LINES = 2_000;
export const MAX_STEP_BYTES = 1024 * 1024;

export async function selectLogSize(
  client: PoolClient,
  tenantId: string,
  nodeRunId: string,
): Promise<{ readonly lines: number; readonly bytes: number }> {
  const { rows } = await client.query<{ lines: number; bytes: number }>(
    `select coalesce(sum(greatest(jsonb_array_length(content -> 'lines'), 1)), 0)::int as lines,
       coalesce(sum(octet_length(content::text)), 0)::int as bytes
     from workflow_node_log where tenant_id = $1 and node_run_id = $2`,
    [tenantId, nodeRunId],
  );
  return rows[0] ?? { lines: 0, bytes: 0 };
}

/** Lock the run first, so that its rows have the order in which they arrived. */
export async function insertLog(
  client: PoolClient,
  tenantId: string,
  nodeRunId: string,
  { content, shown }: { readonly content: LogContent; readonly shown: boolean },
): Promise<void> {
  await client.query(
    `insert into workflow_node_log (tenant_id, node_run_id, seq, received_at, content, shown)
     select $1, $2, coalesce(max(seq), 0) + 1, clock_timestamp(), $3, $4
     from workflow_node_log where tenant_id = $1 and node_run_id = $2`,
    [tenantId, nodeRunId, JSON.stringify(content), shown],
  );
}

/** Up to three of the step, and three of its receiver. */
export interface StoredLinks {
  readonly own?: readonly string[];
  readonly received?: readonly string[];
}

/** Those of the step replace the ones that it had, and those of its receiver join them. */
export async function saveLinks(
  client: PoolClient,
  tenantId: string,
  nodeRunId: string,
  { own, received = [] }: StoredLinks,
): Promise<void> {
  if (own === undefined && received.length === 0) return;
  const { rows } = await client.query<{ links: StoredLinks | null }>(
    'select links from workflow_node_run where tenant_id = $1 and id = $2 for update',
    [tenantId, nodeRunId],
  );
  const [row] = rows;
  if (row === undefined) return;
  const before = row.links ?? {};
  const links: StoredLinks = {
    own: own ?? before.own ?? [],
    received: [...new Set([...(before.received ?? []), ...received])]
      .filter(isLink)
      .slice(0, MAX_LINKS),
  };
  await client.query('update workflow_node_run set links = $3 where tenant_id = $1 and id = $2', [
    tenantId,
    nodeRunId,
    JSON.stringify(links),
  ]);
}

export interface HiddenLogRow {
  readonly nodeRunId: string;
  readonly seq: number;
  readonly content: LogContent;
  readonly node: string;
  readonly definition: unknown;
  /** When the first try with the same `webhook-id` started. */
  readonly since: Date;
}

/** Those that wait for the worker. The oldest first. */
export async function selectHiddenLogs(
  client: PoolClient,
  tenantId: string,
  limit: number,
): Promise<readonly HiddenLogRow[]> {
  const { rows } = await client.query<HiddenLogRow>(
    `select l.node_run_id as "nodeRunId", l.seq, l.content, n.node, v.definition,
       (select min(t.started_at) from workflow_node_run t
         where t.tenant_id = n.tenant_id and t.run_id = n.run_id and t.node = n.node
           and coalesce(t.webhook_id, t.id) = coalesce(n.webhook_id, n.id)) as since
     from (select * from workflow_node_log where tenant_id = $1 and not shown
       order by received_at limit $2) as l
     join workflow_node_run n on n.tenant_id = l.tenant_id and n.id = l.node_run_id
     join workflow_run r on r.tenant_id = n.tenant_id and r.id = n.run_id
     join workflow_version v on v.tenant_id = r.tenant_id and v.workflow_id = r.workflow_id
       and v.version = r.version
     order by l.received_at, l.node_run_id, l.seq`,
    [tenantId, limit],
  );
  return rows;
}

/** False when another worker did it. */
export async function showLog(
  client: PoolClient,
  tenantId: string,
  { nodeRunId, seq }: Pick<HiddenLogRow, 'nodeRunId' | 'seq'>,
  content: LogContent,
): Promise<boolean> {
  const { rowCount } = await client.query(
    `update workflow_node_log set content = $4, shown = true
     where tenant_id = $1 and node_run_id = $2 and seq = $3 and not shown`,
    [tenantId, nodeRunId, seq, JSON.stringify(content)],
  );
  return rowCount === 1;
}

/** Where a page ends: when it arrived, in microseconds, and which row of that moment. */
export interface LogPosition {
  readonly micros: string;
  readonly nodeRunId: string;
  readonly seq: number;
}

export interface ShownLogRow extends LogPosition {
  readonly node: string;
  readonly attempt: number;
  readonly received_at: Date;
  readonly content: LogContent;
}

/**
 * In the order in which they arrived. It stops at the first one that waits for the worker: a page
 * that went past it would never have it. The limit is in lines, and there is one row more when there
 * is another page. One with only links counts as a line.
 */
export async function selectShownLogs(
  client: PoolClient,
  tenantId: string,
  runId: string,
  { after, limit }: { readonly after?: LogPosition; readonly limit: number },
): Promise<readonly ShownLogRow[]> {
  const { rows } = await client.query<ShownLogRow>(
    `with logs as (
       select n.node, n.attempt, l.node_run_id, l.seq, l.received_at, l.content, l.shown,
         (extract(epoch from l.received_at) * 1000000)::bigint as micros
       from workflow_node_run n
       join workflow_node_log l on l.tenant_id = n.tenant_id and l.node_run_id = n.id
       where n.tenant_id = $1 and n.run_id = $2
     ), page as (
       select * from logs
       where shown and micros < coalesce((select min(micros) from logs where not shown), 'infinity'::float8)
         and ($3::bigint is null or (micros, node_run_id, seq) > ($3, $4::uuid, $5::int))
       order by micros, node_run_id, seq limit $6 + 1
     ), counted as (
       select *, sum(greatest(jsonb_array_length(content -> 'lines'), 1))
         over (order by micros, node_run_id, seq rows unbounded preceding exclude current row) as before
       from page
     )
     select node, attempt, received_at, content, node_run_id as "nodeRunId", seq,
       micros::text as micros
     from counted where coalesce(before, 0) <= $6
     order by counted.micros, node_run_id, seq`,
    [tenantId, runId, after?.micros, after?.nodeRunId, after?.seq, limit],
  );
  return rows;
}

const MAX_TENANTS = 200;

/** As `tayzu_workflows`, which sees no line. Those of `past` had their turn, and go last. */
export async function selectTenantsWithHiddenLogs(
  pool: Pool,
  past: readonly string[],
): Promise<readonly string[]> {
  const { rows } = await pool.query<{ tenant_id: string }>(
    `select l.tenant_id from workflow_node_log l
     where not l.shown and ${notBeingDeleted('l.tenant_id')}
     group by l.tenant_id
     order by array_position($1::text[], l.tenant_id) nulls first, l.tenant_id
     limit ${String(MAX_TENANTS)}`,
    [past],
  );
  return rows.map(({ tenant_id }) => tenant_id);
}
