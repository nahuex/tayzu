/** The live events as rows of `integration_event` (004 design D6 and D7). */
import { randomUUID } from 'node:crypto';

import {
  type LeaseOptions,
  NOW,
  notBeingDeleted,
  type QueueContext,
  transaction,
} from './database.js';

export const MAX_ATTEMPTS = 5;
/** Four times longer after each attempt: 30 seconds, 2, 8 and 32 minutes. */
const FIRST_WAIT_SECONDS = 30;

export interface BatchOptions extends LeaseOptions {
  readonly limit: number;
}

export interface TakenEvent {
  readonly id: string;
  readonly type: string;
  readonly action: string | null;
  /** The ids that the webhook stored. */
  readonly object: unknown;
  /** This one included. */
  readonly attempts: number;
  readonly leaseId: string;
}

export interface EventBatch {
  readonly tenantId: string;
  readonly integrationId: string;
  readonly externalId: string;
  /** The oldest first. */
  readonly events: readonly TakenEvent[];
}

export type RetryAnswer = 'waiting' | 'given_up' | 'lost';

/** Without a lease, or with one that was lost. */
export const isWaiting = (maxAttempts: string): string =>
  `(processed_at is null and not_before <= ${NOW} and attempts < ${maxAttempts}
    and (lease_until is null or lease_until <= ${NOW}))`;

/**
 * The events of one installation, or null: of a tenant with no turn yet, and then by `past`, and of
 * the one that waits longest. A suspended integration too: one
 * of its events can say that it is active again.
 */
export async function takeEvents(
  { pool, time }: QueueContext,
  { leaseMs, limit }: BatchOptions,
  past: readonly string[],
): Promise<EventBatch | null> {
  const now = time();
  return transaction(pool, async (client) => {
    // Again only when another worker took the batch meanwhile, and then it is not a candidate.
    for (;;) {
      // Not `for update`: that would stop the inserts that reference the integration.
      const { rows } = await client.query<Omit<EventBatch, 'events'>>(
        `select i.tenant_id as "tenantId", i.id as "integrationId", i.external_id as "externalId"
           from integration i
           join (select external_id, min(received_at) filter (where ${isWaiting('$2')}) as since
                   from integration_event
                  where processed_at is null
                  group by external_id
                 having not coalesce(bool_or(lease_until > ${NOW}), false)) e
             on e.external_id = i.external_id
          where e.since is not null and ${notBeingDeleted('i.tenant_id')}
          order by array_position($3::text[], i.tenant_id) nulls first, e.since
          limit 1
            for no key update of i skip locked`,
        [now, MAX_ATTEMPTS, past],
      );
      const [target] = rows;
      if (target === undefined) return null;

      // The first query can be older than the lock, so only this one knows if a batch is held.
      const leaseId = randomUUID();
      const { rows: events } = await client.query<TakenEvent>(
        `with picked as (
           select id from integration_event
            where external_id = $3 and ${isWaiting('$2')}
              and not exists (select 1 from integration_event held
                where held.external_id = $3 and held.processed_at is null
                  and held.lease_until > ${NOW})
            order by received_at, id
            limit $4
              for update skip locked
         ), taken as (
           update integration_event e
              set attempts = e.attempts + 1, lease_id = $5,
                  lease_until = ${NOW} + $6::double precision * interval '1 millisecond'
             from picked
            where e.id = picked.id
           returning e.*
         )
         select id, type, action, object, attempts, lease_id as "leaseId"
           from taken order by received_at, id`,
        [now, MAX_ATTEMPTS, target.externalId, limit, leaseId, leaseMs],
      );
      if (events.length > 0) return { ...target, events };
    }
  });
}

/**
 * For the events of the batch that did not end. False when the worker must stop: it lost the batch,
 * the integration was disconnected, or the organization is being deleted.
 */
export async function renewEvents(
  { pool, time }: QueueContext,
  { tenantId, integrationId, events }: EventBatch,
  { leaseMs }: LeaseOptions,
): Promise<boolean> {
  const { rowCount } = await pool.query(
    `update integration_event e
        set lease_until = ${NOW} + $2::double precision * interval '1 millisecond'
       from integration i
      where i.tenant_id = $3 and i.id = $4 and ${notBeingDeleted('i.tenant_id')}
        and e.external_id = i.external_id and e.id = any($5::uuid[]) and e.lease_id = $6
        and e.processed_at is null`,
    [time(), leaseMs, tenantId, integrationId, events.map(({ id }) => id), events[0]?.leaseId],
  );
  return (rowCount ?? 0) > 0;
}

/** It stays stored, so the same delivery is not stored again. False when the lease was lost. */
export async function finishEvent(
  { pool, time }: QueueContext,
  event: TakenEvent,
): Promise<boolean> {
  const { rowCount } = await pool.query(
    `update integration_event set processed_at = ${NOW}, lease_id = null, lease_until = null
      where id = $2 and lease_id = $3 and processed_at is null`,
    [time(), event.id, event.leaseId],
  );
  return rowCount === 1;
}

/** Not before `until`, and the attempt does not count. False when the lease was lost. */
export async function postponeEvent(
  { pool }: QueueContext,
  event: TakenEvent,
  until: Date,
): Promise<boolean> {
  const { rowCount } = await pool.query(
    `update integration_event
        set lease_id = null, lease_until = null, not_before = $1,
            attempts = greatest(attempts - 1, 0)
      where id = $2 and lease_id = $3 and processed_at is null`,
    [until, event.id, event.leaseId],
  );
  return rowCount === 1;
}

/** After the last attempt it is given up, and the next full sync does its work. */
export async function retryEvent(
  { pool, time }: QueueContext,
  event: TakenEvent,
): Promise<RetryAnswer> {
  const { rows } = await pool.query<{ givenUp: boolean }>(
    `update integration_event
        set lease_id = null, lease_until = null,
            not_before = ${NOW}
              + $4::double precision * power(4, attempts - 1) * interval '1 second',
            processed_at = case when attempts >= $5 then ${NOW} end
      where id = $2 and lease_id = $3 and processed_at is null
      returning processed_at is not null as "givenUp"`,
    [time(), event.id, event.leaseId, FIRST_WAIT_SECONDS, MAX_ATTEMPTS],
  );
  const [row] = rows;
  if (row === undefined) return 'lost';
  return row.givenUp ? 'given_up' : 'waiting';
}
