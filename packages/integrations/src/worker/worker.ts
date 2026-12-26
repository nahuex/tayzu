/**
 * The worker: it takes the full syncs and the live events from the queue, one of each at a time (004
 * design D1, D7).
 */
import { type Logger, SeverityNumber } from '@opentelemetry/api-logs';

import type { Listener } from '../queue/listen.js';
import { logger as ownLogger, observeQueueAge } from '../telemetry/instruments.js';
import { type Loop, startLoop, type TurnResult } from './loop.js';
import { processBatch } from './process-batch.js';
import { processRun, type TurnOptions } from './process-run.js';

const EVENTS_PER_BATCH = 50;

export interface WorkerIntervals {
  /** To look for work that no notification told about. */
  readonly lookMs: number;
  readonly leaseMs: number;
  /** To look for the hourly runs that are due. */
  readonly hourlyMs: number;
  readonly cleanMs: number;
  /** After this long with no sign of a turn, the worker is not healthy. */
  readonly stalledMs: number;
  /** The longest run. */
  readonly runMs: number;
  /** After this long, a batch of events starts no other one. */
  readonly batchMs: number;
}

const DEFAULT_INTERVALS: WorkerIntervals = {
  lookMs: 15_000,
  leaseMs: 120_000,
  hourlyMs: 60_000,
  cleanMs: 3_600_000,
  stalledMs: 180_000,
  runMs: 1_800_000,
  batchMs: 120_000,
};

export interface WorkerOptions extends Pick<
  TurnOptions,
  'queue' | 'appPool' | 'sources' | 'entities' | 'evaluatorFactory'
> {
  readonly logger?: Pick<Logger, 'emit'>;
  readonly intervals?: Partial<WorkerIntervals>;
}

export interface Worker {
  /** Rejects when the database does not answer. */
  start(): Promise<void>;
  /** Takes nothing more, and resolves when what was under way was given back. */
  stop(): Promise<void>;
  /** False when a loop is stuck, so that the process can be started again. */
  health(): boolean;
}

function deadlineAfter(ms: number): () => boolean {
  const endsAt = performance.now() + ms;
  return () => performance.now() >= endsAt;
}

export function createWorker(options: WorkerOptions): Worker {
  const { queue, logger = ownLogger } = options;
  const intervals = { ...DEFAULT_INTERVALS, ...options.intervals };
  const { leaseMs } = intervals;
  const stopping = new AbortController();
  const { signal } = stopping;
  let loops: readonly Loop[] = [];
  /** Those that a notification wakes. */
  let wakeable: readonly Loop[] = [];
  let starting: Promise<void> | undefined;
  let stopped: Promise<void> | undefined;
  let listener: Listener | undefined;
  let stopObserving: (() => void) | undefined;

  /** Only the type: a message can have a text of the tenant or of the source. */
  const logError = (error: unknown): void => {
    logger.emit({
      eventName: 'integrations.internal_error',
      severityNumber: SeverityNumber.ERROR,
      attributes: { 'exception.type': error instanceof Error ? error.name : typeof error },
    });
  };

  const startTurns = (waitMs: number, turn: (beat: () => void) => Promise<TurnResult>): Loop =>
    startLoop({ waitMs, turn, onError: logError, signal });
  const startSchedule = (waitMs: number, work: () => Promise<void>): Loop =>
    startTurns(waitMs, async () => {
      await work();
      return 'idle';
    });

  function startLoops(): void {
    const turnOptions = (beat: () => void, longestMs: number): TurnOptions => ({
      ...options,
      deadline: deadlineAfter(longestMs),
      leaseMs,
      signal,
      beat,
      onUnexpected: logError,
    });
    const events = startTurns(intervals.lookMs, async (beat) => {
      const batch = await queue.takeEvents({ leaseMs, limit: EVENTS_PER_BATCH });
      return batch === null ? 'idle' : processBatch(batch, turnOptions(beat, intervals.batchMs));
    });
    const runs = startTurns(intervals.lookMs, async (beat) => {
      const run = await queue.takeRun({ leaseMs });
      if (run === null) return 'idle';
      try {
        return await processRun(run, turnOptions(beat, intervals.runMs));
      } finally {
        // The end of a run locks its integration, and the queue skips the events of a locked one.
        events.wake();
      }
    });
    loops = [
      events,
      runs,
      startSchedule(intervals.hourlyMs, () => queue.requestHourly()),
      startSchedule(intervals.cleanMs, () => queue.clean()),
    ];
    wakeable = [events, runs];
    stopObserving = observeQueueAge(() => queue.ages(), logError);
  }

  return {
    start() {
      starting ??= (async () => {
        listener = await queue.listen(() => {
          for (const loop of wakeable) loop.wake();
        });
        if (!signal.aborted) startLoops();
      })();
      return starting;
    },
    stop() {
      stopped ??= (async () => {
        stopping.abort();
        // Its failure is of who started it.
        await starting?.catch(() => undefined);
        stopObserving?.();
        await listener?.close();
        await Promise.all(loops.map(({ ended }) => ended));
      })();
      return stopped;
    },
    health: () => loops.length > 0 && loops.every((loop) => !loop.isStalled(intervals.stalledMs)),
  };
}
