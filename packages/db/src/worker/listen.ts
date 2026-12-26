/** `LISTEN`, so a worker does not wait for its next look (004 design D7). */
import { setTimeout as sleep } from 'node:timers/promises';

import type { Pool } from 'pg';

const FIRST_WAIT_MS = 500;
const MAX_WAIT_MS = 30_000;

/** It goes in the text of the query. */
const CHANNEL = /^[a-z_]+$/;

export interface ListenOptions {
  readonly pool: Pool;
  /** Every role of the database can read it, so its notifications are empty. */
  readonly channel: string;
  readonly onWake: () => void;
}

export interface Listener {
  close(): Promise<void>;
}

interface Connection {
  readonly ended: Promise<void>;
  end(): void;
}

async function connect({ pool, channel, onWake }: ListenOptions): Promise<Connection> {
  const client = await pool.connect();
  let resolve: () => void;
  const ended = new Promise<void>((settle) => {
    resolve = settle;
  });
  let open = true;
  const end = (): void => {
    if (!open) return;
    open = false;
    client.off('notification', onWake);
    // Closed, not reused: it would still listen.
    client.release(true);
    resolve();
  };
  // Never removed: without it, a late error would end the process.
  client.on('error', end);
  client.on('end', end);
  client.on('notification', onWake);
  try {
    // `listen` takes no parameter.
    await client.query(`listen ${channel}`);
  } catch (error) {
    end();
    throw error;
  }
  return { ended, end };
}

/** Rejects only when the first connection fails. After that it connects again by itself. */
export async function listen({ pool, channel, onWake }: ListenOptions): Promise<Listener> {
  if (!CHANNEL.test(channel)) throw new Error('Is not the name of a channel');
  const stop = new AbortController();
  const { signal } = stop;
  const wake = (): void => {
    if (!signal.aborted) onWake();
  };
  let connection = await connect({ pool, channel, onWake: wake });

  const reconnect = async (): Promise<void> => {
    let wait = FIRST_WAIT_MS;
    while (!signal.aborted) {
      try {
        await sleep(wait, undefined, { signal });
        connection = await connect({ pool, channel, onWake: wake });
        break;
      } catch {
        wait = Math.min(wait * 2, MAX_WAIT_MS);
      }
    }
    // `close` could not end a connection that was still opening.
    if (signal.aborted) connection.end();
    // What was asked for meanwhile gave no notification.
    wake();
  };
  const keep = async (): Promise<void> => {
    while (!signal.aborted) {
      await connection.ended;
      await reconnect();
    }
  };
  void keep();

  return {
    close() {
      stop.abort();
      connection.end();
      return Promise.resolve();
    },
  };
}
