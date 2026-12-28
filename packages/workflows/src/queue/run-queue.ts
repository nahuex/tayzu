/**
 * The runs as rows of a queue (006 design D4). It takes work across all tenants, as
 * `tayzu_workflows`, which reads no text of a tenant. What a run does is in `../engine/`.
 */
import { randomUUID } from 'node:crypto';

import { createTurns, NOW, notBeingDeleted, transaction } from '@tayzu/db/worker';

import type { Pool } from '../persistence/database.js';
import type { TriggerType } from '../persistence/workflows-repository.js';

/** A run that ends the process twice would do it again. */
const MAX_ATTEMPTS = 2;
/** The policy of the role checks the same limit with the clock of the database. */
const KEEP_DAYS = 90;
const CLEAN_AT_ONCE = 1_000;

export interface RunRef {
  readonly id: string;
  readonly tenantId: string;
}

export interface QueuedRun extends RunRef {
  readonly triggerType: TriggerType;
}

export interface TakenRun extends QueuedRun {
  readonly leaseId: string;
  /** This one included. */
  readonly attempts: number;
}

/** One that ended its worker twice. */
export interface DiedRun extends QueuedRun {
  /** `cancelled` when somebody had asked for it. */
  readonly state: 'failed' | 'cancelled';
}

export interface CleanedRun {
  readonly tenantId: string;
  readonly workflowId: string;
}

export interface TakeOptions {
  readonly leaseMs: number;
  /** The most places of one tenant. */
  readonly perTenant: number;
}

export interface RunQueue {
  /** It holds a place of its tenant until `leave`. */
  take(options: TakeOptions): Promise<TakenRun | null>;
  leave(run: TakenRun): void;
  /** False when the worker must stop: it lost the run, or the organization is being deleted. */
  renew(run: TakenRun, options: Pick<TakeOptions, 'leaseMs'>): Promise<boolean>;
  /** Back to the queue. The attempt does not count, or two deploys would fail the run. */
  release(run: TakenRun): Promise<boolean>;
  /** Ends the runs that ended their worker twice. */
  failDied(): Promise<readonly DiedRun[]>;
  /** Deletes some of the runs that ended long ago, and says of which workflows: one for each run. */
  clean(): Promise<readonly CleanedRun[]>;
}

export interface RunQueueOptions {
  readonly pool: Pool;
  /** The time of the database when absent, so that the clocks of two workers never disagree. */
  readonly now?: () => Date;
}

/** One for each process: it knows whose turn is next, and the places of each tenant. */
export function createRunQueue({ pool, now }: RunQueueOptions): RunQueue {
  const time = () => now?.() ?? null;
  const turns = createTurns();
  const places = new Map<string, number>();
  let lastTake: Promise<unknown> = Promise.resolve();

  async function takeNext({ leaseMs, perTenant }: TakeOptions): Promise<TakenRun | null> {
    const full = [...places].filter(([, count]) => count >= perTenant).map(([tenant]) => tenant);
    const run = await transaction(pool, async (client) => {
      const { rows } = await client.query<QueuedRun>(
        `select r.id, r.tenant_id as "tenantId", r.trigger_type as "triggerType"
           from workflow_run r
          where ((r.state = 'queued' and r.not_before <= ${NOW})
              or (r.state = 'running' and r.lease_until <= ${NOW} and r.attempts < $2)
              or (r.state = 'waiting' and r.wait_until <= ${NOW}))
            and r.tenant_id <> all($3::text[])
            and ${notBeingDeleted('r.tenant_id')}
          order by array_position($4::text[], r.tenant_id) nulls first, r.created_at, r.id
          limit 1
            for update of r skip locked`,
        [time(), MAX_ATTEMPTS, full, turns.past()],
      );
      const [picked] = rows;
      if (picked === undefined) return null;
      const leaseId = randomUUID();
      const { rows: updated } = await client.query<{ attempts: number }>(
        `update workflow_run
            set state = 'running', attempts = attempts + 1, lease_id = $2, wait_until = null,
                lease_until = ${NOW} + $3::double precision * interval '1 millisecond'
          where tenant_id = $4 and id = $5
          returning attempts`,
        [time(), leaseId, leaseMs, picked.tenantId, picked.id],
      );
      const [row] = updated;
      return row === undefined ? null : { ...picked, leaseId, attempts: row.attempts };
    });
    if (run !== null) {
      turns.took(run.tenantId);
      places.set(run.tenantId, (places.get(run.tenantId) ?? 0) + 1);
    }
    return run;
  }

  return {
    take(options) {
      // One after another, so that two never give the last place of a tenant.
      const take = lastTake.then(() => takeNext(options));
      lastTake = take.catch(() => undefined);
      return take;
    },

    leave({ tenantId }) {
      const count = (places.get(tenantId) ?? 0) - 1;
      if (count > 0) places.set(tenantId, count);
      else places.delete(tenantId);
    },

    async renew(run, { leaseMs }) {
      const { rowCount } = await pool.query(
        `update workflow_run r
            set lease_until = ${NOW} + $2::double precision * interval '1 millisecond'
          where r.tenant_id = $3 and r.id = $4 and r.lease_id = $5 and r.state = 'running'
            and ${notBeingDeleted('r.tenant_id')}`,
        [time(), leaseMs, run.tenantId, run.id, run.leaseId],
      );
      return rowCount === 1;
    },

    async release(run) {
      const { rowCount } = await pool.query(
        `update workflow_run
            set state = 'queued', attempts = greatest(attempts - 1, 0), lease_id = null,
                lease_until = null, not_before = ${NOW}
          where tenant_id = $2 and id = $3 and lease_id = $4 and state = 'running'`,
        [time(), run.tenantId, run.id, run.leaseId],
      );
      return rowCount === 1;
    },

    async failDied() {
      const { rows } = await pool.query<DiedRun>(
        `update workflow_run
            set state = case when cancel_requested_at is null then 'failed' else 'cancelled' end,
                reason = case when cancel_requested_at is null then 'worker_died' end, finished_at = ${NOW}, lease_id = null,
                lease_until = null
          where id in (
            select id from workflow_run
             where state = 'running' and lease_until <= ${NOW} and attempts >= $2
               for update skip locked)
          returning id, tenant_id as "tenantId", trigger_type as "triggerType", state`,
        [time(), MAX_ATTEMPTS],
      );
      return rows;
    },

    async clean() {
      const { rows } = await pool.query<CleanedRun>(
        `delete from workflow_run
          where id in (
            select id from workflow_run
             where state in ('succeeded', 'failed', 'cancelled')
               and finished_at < ${NOW} - $2::integer * interval '1 day'
             order by finished_at limit $3)
          returning tenant_id as "tenantId", workflow_id as "workflowId"`,
        [time(), KEEP_DAYS, CLEAN_AT_ONCE],
      );
      return rows;
    },
  };
}
