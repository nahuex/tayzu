/** The turns of the tenants whose catalog changed, or whose schedules are due (006 design D4, D5). */
import {
  type Calculations,
  CALCULATIONS_TURN_MS,
  closeRuleResults,
  createRuleDeadlines,
  createRuleNotices,
  createRuleResults,
  createTimers,
} from '@tayzu/catalog/pipeline';
import { withTenantTransaction } from '@tayzu/db';
import { createTurns } from '@tayzu/db/worker';

import { lockTenantWorkflows, type Pool } from '../persistence/database.js';
import {
  hasNoticeTrigger,
  hasResultTrigger,
  hasUnreadResults,
  selectTenantsWithCalculations,
  selectTenantsWithDeadlines,
  selectTenantsWithEvents,
  selectTenantsWithNotices,
  selectTenantsWithResults,
  selectTenantsWithSchedules,
  selectTenantsWithTimers,
} from '../persistence/triggers-repository.js';
import { observeEvents } from '../telemetry/instruments.js';
import { fireSchedules } from './fire-schedules.js';
import { readEvents, type ReadEventsOptions, type ReadEventsResult } from './read-events.js';

/** For the results of the rules of one tenant; the rest is for its next turn (013 design D2). */
const RESULTS_TURN_MS = 5_000;
/** For the timers of one tenant that ended. */
const TIMERS_TURN_MS = 5_000;
/** For the dates of the rules of one tenant, and for their notices. */
const DEADLINES_TURN_MS = 5_000;
/** With so many changes of results to read, no more are written: other triggers would wait too. */
const MAX_UNREAD_RESULTS = 1_000;

export interface TriggersOptions extends ReadEventsOptions {
  /** As `tayzu_workflows`: which tenants have something to do. */
  readonly workerPool: Pool;
  readonly calculations: Pick<Calculations, 'refresh'>;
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
  /** Finds the results of rules that changed. True when there can be more now. */
  refreshResults(options: RoundOptions): Promise<boolean>;
  /** Works out the calculations of what changed (011 design D4). True when there can be more now. */
  refreshCalculations(options: RoundOptions): Promise<boolean>;
  /** Writes the end of the timers whose date came (060 design D2). True when there can be more now. */
  endTimers(options: RoundOptions): Promise<boolean>;
  /** Keeps until when each rule has to be passed (057 design D2). True when there can be more now. */
  refreshDeadlines(options: RoundOptions): Promise<boolean>;
  /** Writes the reminders and the dates that came (057 design D3). True when there can be more now. */
  tellDeadlines(options: RoundOptions): Promise<boolean>;
}

export async function forEachTenant(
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

/** One for each process: it knows whose turn is next. */
export function createTriggers({
  workerPool,
  calculations,
  ...options
}: TriggersOptions): Triggers {
  const turns = createTurns();
  const resultTurns = createTurns();
  const calculationTurns = createTurns();
  const timerTurns = createTurns();
  const deadlineTurns = createTurns();
  const noticeTurns = createTurns();
  const { pool, now } = options;
  const timers = createTimers({ pool, ...(now && { now }) });
  const results = createRuleResults({ pool, ...(now && { now }) });
  const deadlines = createRuleDeadlines({ pool, ...(now && { now }) });
  const notices = createRuleNotices({ pool, ...(now && { now }) });

  /** What a step of `tenantId` is. Without a trigger, everything that was kept goes. */
  function nextStep(tenantId: string): Promise<'refresh' | 'wait' | 'closing' | 'closed'> {
    return withTenantTransaction(pool, { tenantId }, async (client) => {
      if (!(await hasResultTrigger(client, tenantId))) {
        // Nobody publishes one meanwhile.
        await lockTenantWorkflows(client, tenantId);
        if (!(await hasResultTrigger(client, tenantId))) {
          return (await closeRuleResults(client, tenantId)) ? 'closed' : 'closing';
        }
      }
      return (await hasUnreadResults(client, tenantId, MAX_UNREAD_RESULTS)) ? 'wait' : 'refresh';
    });
  }

  /** True when there can be more. */
  async function refreshTenant(tenantId: string, { beat, signal }: RoundOptions): Promise<boolean> {
    const startedAt = performance.now();
    while (!signal.aborted && performance.now() - startedAt < RESULTS_TURN_MS) {
      beat?.();
      const step = await nextStep(tenantId);
      if (step === 'wait' || step === 'closed') return false;
      if (step === 'refresh' && (await results.refresh(tenantId)).outcome === 'idle') return false;
    }
    return true;
  }

  /** True when there can be more. */
  async function calculateTenant(
    tenantId: string,
    { beat, signal }: RoundOptions,
  ): Promise<boolean> {
    const endBy = performance.now() + CALCULATIONS_TURN_MS;
    while (!signal.aborted && performance.now() < endBy) {
      beat?.();
      const { outcome } = await calculations.refresh(tenantId, { endBy });
      // Another worker has it when it is lost.
      if (outcome === 'idle' || outcome === 'lost') return false;
      if (outcome === 'late') return true;
    }
    return true;
  }

  /** True when there can be more. */
  async function endTimersOf(tenantId: string, { beat, signal }: RoundOptions): Promise<boolean> {
    const endBy = performance.now() + TIMERS_TURN_MS;
    while (!signal.aborted && performance.now() < endBy) {
      beat?.();
      // Somebody is writing what is left when it is lost: it is for the next look.
      if ((await timers.end(tenantId)).outcome !== 'ended') return false;
    }
    return true;
  }

  /** Without a trigger nobody is told. With too many changes to read, they wait in their table. */
  function whoIsTold(tenantId: string): Promise<'nobody' | 'wait' | 'workflows'> {
    return withTenantTransaction(pool, { tenantId }, async (client) => {
      if (!(await hasNoticeTrigger(client, tenantId))) return 'nobody';
      const isFull = await hasUnreadResults(client, tenantId, MAX_UNREAD_RESULTS);
      return isFull ? 'wait' : 'workflows';
    });
  }

  /** True when there can be more. */
  async function tellDeadlinesOf(
    tenantId: string,
    { beat, signal }: RoundOptions,
  ): Promise<boolean> {
    const endBy = performance.now() + DEADLINES_TURN_MS;
    while (!signal.aborted && performance.now() < endBy) {
      beat?.();
      const who = await whoIsTold(tenantId);
      if (who === 'wait') return false;
      const { outcome } = await notices.tell(tenantId, { isTold: who === 'workflows' });
      if (outcome !== 'told') return false;
    }
    return true;
  }

  /** True when there can be more. */
  async function refreshDeadlinesOf(
    tenantId: string,
    { beat, signal }: RoundOptions,
  ): Promise<boolean> {
    const endBy = performance.now() + DEADLINES_TURN_MS;
    while (!signal.aborted && performance.now() < endBy) {
      beat?.();
      // Somebody else has it when it is lost.
      if ((await deadlines.refresh(tenantId)).outcome !== 'moved') return false;
    }
    return true;
  }

  return {
    async readEvents(round) {
      let hasMore = false;
      const tenants = await selectTenantsWithEvents(workerPool, turns.past());
      await forEachTenant(tenants, round, async (tenantId) => {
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
      await forEachTenant(tenants, round, async (tenantId) => {
        await fireSchedules(tenantId, options);
      });
    },

    async refreshResults(round) {
      let hasMore = false;
      const tenants = await selectTenantsWithResults(workerPool, resultTurns.past(), now?.());
      await forEachTenant(tenants, round, async (tenantId) => {
        resultTurns.took(tenantId);
        if (await refreshTenant(tenantId, round)) hasMore = true;
      });
      return hasMore;
    },

    async refreshCalculations(round) {
      let hasMore = false;
      const past = calculationTurns.past();
      const tenants = await selectTenantsWithCalculations(workerPool, past, now?.());
      await forEachTenant(tenants, round, async (tenantId) => {
        calculationTurns.took(tenantId);
        if (await calculateTenant(tenantId, round)) hasMore = true;
      });
      return hasMore;
    },

    async endTimers(round) {
      let hasMore = false;
      const tenants = await selectTenantsWithTimers(workerPool, timerTurns.past(), now?.());
      await forEachTenant(tenants, round, async (tenantId) => {
        timerTurns.took(tenantId);
        if (await endTimersOf(tenantId, round)) hasMore = true;
      });
      return hasMore;
    },

    async refreshDeadlines(round) {
      let hasMore = false;
      const tenants = await selectTenantsWithDeadlines(workerPool, deadlineTurns.past(), now?.());
      await forEachTenant(tenants, round, async (tenantId) => {
        deadlineTurns.took(tenantId);
        if (await refreshDeadlinesOf(tenantId, round)) hasMore = true;
      });
      return hasMore;
    },

    async tellDeadlines(round) {
      let hasMore = false;
      const tenants = await selectTenantsWithNotices(workerPool, noticeTurns.past(), now?.());
      await forEachTenant(tenants, round, async (tenantId) => {
        noticeTurns.took(tenantId);
        if (await tellDeadlinesOf(tenantId, round)) hasMore = true;
      });
      return hasMore;
    },
  };
}
