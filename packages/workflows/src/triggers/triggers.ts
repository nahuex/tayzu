/** The turns of the tenants whose catalog changed, or whose schedules are due (006 design D4, D5). */
import { createTurns } from '@tayzu/db/worker';

import type { Pool } from '../persistence/database.js';
import {
  selectTenantsWithEvents,
  selectTenantsWithSchedules,
} from '../persistence/triggers-repository.js';
import { observeEvents } from '../telemetry/instruments.js';
import { fireSchedules } from './fire-schedules.js';
import { readEvents, type ReadEventsOptions, type ReadEventsResult } from './read-events.js';

export interface TriggersOptions extends ReadEventsOptions {
  /** As `tayzu_workflows`: which tenants have something to do. */
  readonly workerPool: Pool;
}

export interface RoundOptions {
  /** The worker is alive. */
  readonly beat?: () => void;
  readonly signal: AbortSignal;
  /** Of one tenant: the others go on. */
  readonly onError: (error: unknown) => void;
  readonly onRead?: (tenantId: string, result: ReadEventsResult) => void;
}

export interface Triggers {
  /** One turn for each tenant. True when there can be more to read now. */
  readEvents(options: RoundOptions): Promise<boolean>;
  fireSchedules(options: RoundOptions): Promise<void>;
}

/** One for each process: it knows whose turn is next. */
export function createTriggers({ workerPool, ...options }: TriggersOptions): Triggers {
  const turns = createTurns();

  async function forEach(
    tenants: readonly string[],
    { beat, signal, onError }: RoundOptions,
    work: (tenantId: string) => Promise<void>,
  ): Promise<void> {
    for (const tenantId of tenants) {
      if (signal.aborted) return;
      beat?.();
      try {
        await work(tenantId);
      } catch (error: unknown) {
        onError(error);
      }
    }
  }

  return {
    async readEvents(round) {
      let hasMore = false;
      const tenants = await selectTenantsWithEvents(workerPool, turns.past());
      await forEach(tenants, round, async (tenantId) => {
        turns.took(tenantId);
        const result = await observeEvents(tenantId, async (tell) => {
          const read = await readEvents(tenantId, options);
          tell(read.outcome);
          return read;
        });
        if (result.outcome === 'read') hasMore = true;
        round.onRead?.(tenantId, result);
      });
      return hasMore;
    },

    async fireSchedules(round) {
      const tenants = await selectTenantsWithSchedules(workerPool, options.now?.());
      await forEach(tenants, round, async (tenantId) => {
        await fireSchedules(tenantId, options);
      });
    },
  };
}
