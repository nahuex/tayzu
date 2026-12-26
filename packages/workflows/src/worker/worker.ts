/** The worker of the workflows: some places that execute runs at once (006 design D4). */
import { type Logger, SeverityNumber } from '@opentelemetry/api-logs';
import { type Listener, type Loop, startLoop, type TurnResult } from '@tayzu/db/worker';

import { type ExecuteOptions, executeRun } from '../engine/execute-run.js';
import type { RunQueue } from '../queue/run-queue.js';
import { logger as ownLogger } from '../telemetry/instruments.js';

export interface WorkerIntervals {
  /** To look for a run that no notification told about. */
  readonly lookMs: number;
  readonly leaseMs: number;
  /** After this long with no sign of a turn, the worker is not healthy. */
  readonly stalledMs: number;
  /** To look for the runs that ended their worker twice. */
  readonly diedMs: number;
}

const DEFAULT_INTERVALS: WorkerIntervals = {
  lookMs: 15_000,
  leaseMs: 120_000,
  stalledMs: 180_000,
  diedMs: 30_000,
};

export interface WorkflowWorkerOptions extends Pick<
  ExecuteOptions,
  'store' | 'executors' | 'jqFactory'
> {
  readonly queue: RunQueue;
  readonly listen: (onWake: () => void) => Promise<Listener>;
  /** The runs at once. */
  readonly places?: number;
  /** Of the same tenant. */
  readonly perTenant?: number;
  readonly intervals?: Partial<WorkerIntervals>;
  readonly logger?: Pick<Logger, 'emit'>;
}

export interface WorkflowWorker {
  /** Rejects when the database does not answer. */
  start(): Promise<void>;
  /** Takes nothing more, and resolves when what was under way was given back. */
  stop(): Promise<void>;
  /** False when a loop is stuck, so that the process can be started again. */
  health(): boolean;
}

export function createWorkflowWorker(options: WorkflowWorkerOptions): WorkflowWorker {
  const { queue, store, places = 8, perTenant = 2, logger = ownLogger } = options;
  const intervals = { ...DEFAULT_INTERVALS, ...options.intervals };
  const { leaseMs } = intervals;
  const stopping = new AbortController();
  const { signal } = stopping;
  let loops: readonly Loop[] = [];
  /** Those that a notification wakes. */
  let runLoops: readonly Loop[] = [];
  let starting: Promise<void> | undefined;
  let stopped: Promise<void> | undefined;
  let listener: Listener | undefined;

  /** Only the type: a message can have a text of the tenant or of a receiver. */
  const logError = (error: unknown): void => {
    logger.emit({
      eventName: 'workflows.internal_error',
      severityNumber: SeverityNumber.ERROR,
      attributes: { 'exception.type': error instanceof Error ? error.name : typeof error },
    });
  };
  const wake = (): void => {
    for (const loop of runLoops) loop.wake();
  };

  async function takeRun(beat: () => void): Promise<TurnResult> {
    const run = await queue.take({ leaseMs, perTenant });
    if (run === null) return 'idle';
    try {
      await executeRun(run, { ...options, leaseMs, signal, beat, onUnexpected: logError });
    } finally {
      queue.leave(run);
      // The tenant has a place again, and those that found it full wait.
      wake();
    }
    return 'worked';
  }

  async function failDied(): Promise<TurnResult> {
    for (const run of await queue.failDied()) await store.closeNodes(run, 'worker_died');
    return 'idle';
  }

  function startLoops(): void {
    const start = (waitMs: number, turn: (beat: () => void) => Promise<TurnResult>): Loop =>
      startLoop({ waitMs, turn, onError: logError, signal });
    runLoops = Array.from({ length: places }, () => start(intervals.lookMs, takeRun));
    loops = [...runLoops, start(intervals.diedMs, failDied)];
  }

  return {
    start() {
      starting ??= (async () => {
        listener = await options.listen(wake);
        if (!signal.aborted) startLoops();
      })();
      return starting;
    },
    stop() {
      stopped ??= (async () => {
        stopping.abort();
        // Its failure is of who started it.
        await starting?.catch(() => undefined);
        await listener?.close();
        await Promise.all(loops.map(({ ended }) => ended));
      })();
      return stopped;
    },
    health: () => loops.length > 0 && loops.every((loop) => !loop.isStalled(intervals.stalledMs)),
  };
}
