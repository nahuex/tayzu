/** What the webhook does with the queue: it stores an event (004 design D6). */
import { randomUUID } from 'node:crypto';

import type { LiveEvent } from '../adapters/types.js';
import type { Pool } from './database.js';
import { WAKE_CHANNEL } from './listen.js';

export interface DeliveredEvent extends LiveEvent {
  /** The kind of its source. */
  readonly kind: string;
  /** Unique: a repeated delivery is stored once. */
  readonly deliveryId: string;
}

/**
 * Stores it and wakes the worker. As `tayzu_app`, which may insert an event and not read one: so
 * the conflict names no column, and nobody knows here if the delivery was a repeated one.
 */
export async function storeEvent(pool: Pool, event: DeliveredEvent): Promise<void> {
  const { deliveryId, kind, externalId, type, action, object } = event;
  await pool.query(
    `with stored as (
       insert into integration_event (id, delivery_id, kind, external_id, type, action, object,
         received_at)
       values ($1, $2, $3, $4, $5, $6, $7, now())
       on conflict do nothing
     )
     select pg_notify($8, '')`,
    [
      randomUUID(),
      deliveryId,
      kind,
      externalId,
      type,
      action,
      JSON.stringify(object),
      WAKE_CHANNEL,
    ],
  );
}
