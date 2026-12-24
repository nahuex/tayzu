/** The full syncs as rows of `integration_run` (004 design D7). */
import { randomUUID } from 'node:crypto';

import type { CatalogContext } from '@tayzu/catalog/pipeline';

import { countRun, type ObservedRun } from '../telemetry/instruments.js';
import {
  type LeaseOptions,
  NOW,
  notBeingDeleted,
  type PoolClient,
  type QueueContext,
  transaction,
} from './database.js';
import { WAKE_CHANNEL } from './listen.js';

/** A run that ends the process twice would do it again (design D4). */
const MAX_ATTEMPTS = 2;
const WORKER_DIED = 'worker_died';
const MAX_PROBLEMS = 100;
const MAX_REQUEST_TRIES = 5;

export interface TakenRun {
  readonly id: string;
  readonly tenantId: string;
  readonly integrationId: string;
  readonly type: 'full';
  /** This one included. */
  readonly attempts: number;
  readonly leaseId: string;
}

/** As it is taken. */
export interface RunToDo extends TakenRun {
  /** Of its integration. */
  readonly kind: string;
  /** Whether it went back to the queue once, for the limit of the source. */
  readonly hasWaited: boolean;
}

export type FinalState = 'succeeded' | 'with_problems' | 'failed' | 'aborted';

export interface RunProblem {
  readonly kind: string;
  readonly blueprint?: string;
  /** None when the problem is of the whole resource, or the object could not be identified. */
  readonly object?: string;
  readonly field?: string;
  readonly reason: string;
}

export interface RunReport {
  /** By kind of object, and then by result. */
  readonly counts: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly problems: readonly RunProblem[];
}

export interface RunRequest {
  readonly tenantId: string;
  readonly integrationId: string;
  readonly requestedBy: CatalogContext['actor'];
  readonly acceptDeletions?: boolean;
}

/**
 * A run that is ready or whose worker died, or null. The tenant whose last run ended longest ago goes
 * first, so one with many integrations, or with long runs, does not hold back the others.
 */
export async function takeRun(
  { pool, time }: QueueContext,
  { leaseMs }: LeaseOptions,
): Promise<RunToDo | null> {
  const now = time();
  let died: readonly ObservedRun[] = [];
  const taken = await transaction(pool, async (client) => {
    ({ rows: died } = await client.query<ObservedRun>(
      `update integration_run r
          set state = 'failed', reason = '${WORKER_DIED}', finished_at = ${NOW},
              lease_id = null, lease_until = null
         from integration i
        where i.tenant_id = r.tenant_id and i.id = r.integration_id
          and r.id in (
            select id from integration_run
             where state = 'running' and lease_until <= ${NOW} and attempts >= $2
               for update skip locked)
        returning r.tenant_id as "tenantId", i.kind, r.type`,
      [now, MAX_ATTEMPTS],
    ));

    const { rows } = await client.query<Omit<RunToDo, 'attempts' | 'leaseId'> & { state: string }>(
      `select r.id, r.tenant_id as "tenantId", r.integration_id as "integrationId", r.type, r.state,
              i.kind, r.not_before > r.created_at as "hasWaited"
         from integration_run r
         join integration i on i.tenant_id = r.tenant_id and i.id = r.integration_id
        where ((r.state = 'queued' and r.not_before <= ${NOW})
            or (r.state = 'running' and r.lease_until <= ${NOW} and r.attempts < $2))
          and i.state = 'active'
          and ${notBeingDeleted('r.tenant_id')}
        order by (select max(ended.finished_at) from integration_run ended
                   where ended.tenant_id = r.tenant_id) nulls first,
              r.created_at
        limit 1
          for update of r skip locked`,
      [now, MAX_ATTEMPTS],
    );
    const [picked] = rows;
    if (picked === undefined) return null;

    const { state, ...run } = picked;
    const leaseId = randomUUID();
    // The role cannot read `started_at`, so SQL cannot keep the first value by itself.
    const started = state === 'queued' ? `started_at = ${NOW},` : '';
    const { rows: updated } = await client.query<{ attempts: number }>(
      `update integration_run
          set state = 'running', ${started} attempts = attempts + 1, lease_id = $2,
              lease_until = ${NOW} + $3::double precision * interval '1 millisecond'
        where tenant_id = $4 and id = $5
        returning attempts`,
      [now, leaseId, leaseMs, run.tenantId, run.id],
    );
    const [row] = updated;
    return row === undefined ? null : { ...run, leaseId, attempts: row.attempts };
  });
  // No worker has these, so nobody else tells their end.
  for (const run of died) countRun(run, 'failed', WORKER_DIED);
  return taken;
}

/** False when the worker must stop: it lost the run, or the organization is being deleted. */
export async function renew(
  { pool, time }: QueueContext,
  run: TakenRun,
  { leaseMs }: LeaseOptions,
): Promise<boolean> {
  const { rowCount } = await pool.query(
    `update integration_run r
        set lease_until = ${NOW} + $2::double precision * interval '1 millisecond'
      where r.tenant_id = $3 and r.id = $4 and r.lease_id = $5 and r.state = 'running'
        and ${notBeingDeleted('r.tenant_id')}`,
    [time(), leaseMs, run.tenantId, run.id, run.leaseId],
  );
  return rowCount === 1;
}

/**
 * Back to the queue, for a worker that stops. The attempt does not count, or two deploys would fail
 * the run. False when the worker had lost it.
 */
export async function release({ pool }: QueueContext, run: TakenRun): Promise<boolean> {
  const { rowCount } = await pool.query(
    `update integration_run
        set state = 'queued', attempts = greatest(attempts - 1, 0), started_at = null,
            lease_id = null, lease_until = null
      where tenant_id = $1 and id = $2 and lease_id = $3 and state = 'running'`,
    [run.tenantId, run.id, run.leaseId],
  );
  return rowCount === 1;
}

/**
 * Back to the queue until the time that the source gives. The attempt does not count, and
 * `hasWaited` is true from now on. False when the worker had lost it.
 */
export async function postponeRun(
  { pool }: QueueContext,
  run: TakenRun,
  until: Date,
): Promise<boolean> {
  const { rowCount } = await pool.query(
    `update integration_run
        set state = 'queued', attempts = greatest(attempts - 1, 0), started_at = null,
            lease_id = null, lease_until = null, not_before = $4
      where tenant_id = $1 and id = $2 and lease_id = $3 and state = 'running'`,
    [run.tenantId, run.id, run.leaseId, until],
  );
  return rowCount === 1;
}

/** `reason` is a code, never a text of the source. False when the worker lost the run. */
export async function finish(
  { pool, time }: QueueContext,
  run: TakenRun,
  state: FinalState,
  reason?: string,
): Promise<boolean> {
  const { rowCount } = await pool.query(
    `update integration_run
        set state = $2, reason = $3, finished_at = ${NOW}, lease_id = null, lease_until = null
      where tenant_id = $4 and id = $5 and lease_id = $6 and state = 'running'`,
    [time(), state, reason ?? null, run.tenantId, run.id, run.leaseId],
  );
  return rowCount === 1;
}

/**
 * Before `finish`, as `tayzu_app` in the tenant of the run: a report can hold a tenant's text,
 * which the role of the worker never reads. False when the worker lost the run.
 */
export async function saveReport(
  client: PoolClient,
  run: TakenRun,
  { counts, problems }: RunReport,
): Promise<boolean> {
  const { rowCount } = await client.query(
    `update integration_run set counts = $1, problems = $2
      where tenant_id = $3 and id = $4 and lease_id = $5 and state = 'running'`,
    [
      JSON.stringify(counts),
      JSON.stringify(problems.slice(0, MAX_PROBLEMS)),
      run.tenantId,
      run.id,
      run.leaseId,
    ],
  );
  return rowCount === 1;
}

/**
 * As `tayzu_app`, in the transaction of the caller. The answer is the active run if there is one:
 * `acceptDeletions` changes it, and who asked for it, while it waits and never when it is running.
 */
export async function requestRun(
  client: PoolClient,
  { tenantId, integrationId, requestedBy, acceptDeletions = false }: RunRequest,
): Promise<{ readonly runId: string; readonly alreadyActive: boolean }> {
  // The run that stops the insert can finish before it is read: then there is room for a new one.
  for (let tries = 0; tries < MAX_REQUEST_TRIES; tries += 1) {
    const runId = randomUUID();
    const { rowCount } = await client.query(
      `insert into integration_run (id, tenant_id, integration_id, type, state, accept_deletions,
         requested_by_type, requested_by_id, created_at)
       values ($1, $2, $3, 'full', 'queued', $4, $5, $6, now())
       on conflict (tenant_id, integration_id) where state in ('queued', 'running') do nothing`,
      [runId, tenantId, integrationId, acceptDeletions, requestedBy.type, requestedBy.id],
    );
    if (rowCount === 1) {
      await client.query(`select pg_notify($1, '')`, [WAKE_CHANNEL]);
      return { runId, alreadyActive: false };
    }

    if (acceptDeletions) {
      await client.query(
        `update integration_run
            set accept_deletions = true, requested_by_type = $3, requested_by_id = $4
          where tenant_id = $1 and integration_id = $2 and state = 'queued'`,
        [tenantId, integrationId, requestedBy.type, requestedBy.id],
      );
    }
    const { rows } = await client.query<{ id: string }>(
      `select id from integration_run
        where tenant_id = $1 and integration_id = $2 and state in ('queued', 'running')`,
      [tenantId, integrationId],
    );
    const [active] = rows;
    if (active !== undefined) return { runId: active.id, alreadyActive: true };
  }
  throw new Error('The run could not be requested');
}
