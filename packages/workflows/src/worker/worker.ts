/** The worker of the workflows: some places that execute runs at once (006 design D4). */
import type { ShowLogs } from '../logs/show-logs.js';
import { type Listener, type Loop, startLoop, type TurnResult } from '@tayzu/db/worker';

import type { Conclusions } from '../engine/conclusions.js';
import { type ExecuteOptions, executeRun } from '../engine/execute-run.js';
import type { QueueAges } from '../queue/age.js';
import type { CleanedRun, RunQueue, RunRef } from '../queue/run-queue.js';
import {
  countRun,
  emitChainTooLong,
  emitEventsSkipped,
  emitInternalError,
  observeQueueAge,
} from '../telemetry/instruments.js';
import type { ReadEventsResult } from '../triggers/read-events.js';
import type { RoundOptions, Triggers } from '../triggers/triggers.js';

export interface WorkerIntervals {
  /** To look for a run that no notification told about. */
  readonly lookMs: number;
  readonly leaseMs: number;
  /** After this long with no sign of a turn, the worker is not healthy. */
  readonly stalledMs: number;
  /** To look for the runs that ended their worker twice. */
  readonly diedMs: number;
  /** To read the changes of the catalog, which tell nobody. */
  readonly eventsMs: number;
  readonly schedulesMs: number;
  /** To find the results of rules that changed. */
  readonly resultsMs: number;
  /** To work out the calculations of the entities that changed. */
  readonly calculationsMs: number;
  /** To write the end of the timers whose date came. */
  readonly timersMs: number;
  /** Between two looks for the dates of the rules that can have changed. */
  readonly deadlinesMs: number;
  /** Between two looks for the ones that came. */
  readonly noticesMs: number;
  /** To look for the runs that ended and nobody concluded. */
  readonly conclusionsMs: number;
  /** To hide the secrets of what the receivers say, so that it can be seen. */
  readonly logsMs: number;
  readonly cleanMs: number;
}

const DEFAULT_INTERVALS: WorkerIntervals = {
  lookMs: 15_000,
  leaseMs: 120_000,
  stalledMs: 180_000,
  diedMs: 30_000,
  eventsMs: 2_000,
  schedulesMs: 10_000,
  resultsMs: 5_000,
  calculationsMs: 2_000,
  timersMs: 10_000,
  deadlinesMs: 2_000,
  noticesMs: 10_000,
  conclusionsMs: 5_000,
  logsMs: 2_000,
  cleanMs: 3_600_000,
};

export interface WorkflowWorkerOptions extends Pick<
  ExecuteOptions,
  'store' | 'executors' | 'jqFactory'
> {
  readonly queue: RunQueue;
  readonly triggers: Triggers;
  readonly conclusions: Conclusions;
  readonly showLogs: ShowLogs;
  /** Deletes the versions that only the runs that were cleaned had. */
  readonly cleanVersions: (runs: readonly CleanedRun[]) => Promise<void>;
  readonly readAges: () => Promise<QueueAges>;
  readonly listen: (onWake: () => void) => Promise<Listener>;
  /** The runs at once. */
  readonly places?: number;
  /** Of the same tenant. */
  readonly perTenant?: number;
  readonly intervals?: Partial<WorkerIntervals>;
  readonly onError?: (error: unknown) => void;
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
  const { queue, triggers, conclusions, places = 8, perTenant = 2 } = options;
  const { onError = emitInternalError } = options;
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
  let stopAges: (() => void) | undefined;

  const wake = (): void => {
    for (const loop of runLoops) loop.wake();
  };

  /** One that fails is for the next round. */
  async function conclude(run: RunRef): Promise<void> {
    try {
      await conclusions.conclude(run);
    } catch (error: unknown) {
      onError(error);
    }
  }

  async function takeRun(beat: () => void): Promise<TurnResult> {
    const run = await queue.take({ leaseMs, perTenant });
    if (run === null) return 'idle';
    try {
      // It was told to stop in the meantime.
      if (signal.aborted) {
        await queue.release(run);
        return 'idle';
      }
      const runOptions = { ...options, leaseMs, signal, beat, onUnexpected: onError };
      if (await executeRun(run, runOptions)) await conclude(run);
    } finally {
      queue.leave(run);
      // The tenant has a place again, and those that found it full wait.
      wake();
    }
    return 'worked';
  }

  async function failDied(): Promise<TurnResult> {
    for (const run of await queue.failDied()) {
      countRun(run, { state: run.state, reason: 'worker_died' });
      await conclude(run);
    }
    return 'idle';
  }

  async function concludeOthers(beat: () => void): Promise<TurnResult> {
    await conclusions.round(round(beat));
    return 'idle';
  }

  const round = (beat: () => void): RoundOptions => ({ beat, signal, onError });

  function onRead(tenantId: string, { skipped, tooLong }: ReadEventsResult): void {
    if (skipped > 0) emitEventsSkipped(tenantId, skipped);
    if (tooLong > 0) emitChainTooLong(tenantId, tooLong);
  }

  async function readEvents(beat: () => void): Promise<TurnResult> {
    return (await triggers.readEvents({ ...round(beat), onRead })) ? 'worked' : 'idle';
  }

  async function fireSchedules(beat: () => void): Promise<TurnResult> {
    await triggers.fireSchedules(round(beat));
    return 'idle';
  }

  async function refreshResults(beat: () => void): Promise<TurnResult> {
    return (await triggers.refreshResults(round(beat))) ? 'worked' : 'idle';
  }

  async function refreshCalculations(beat: () => void): Promise<TurnResult> {
    return (await triggers.refreshCalculations(round(beat))) ? 'worked' : 'idle';
  }

  async function endTimers(beat: () => void): Promise<TurnResult> {
    return (await triggers.endTimers(round(beat))) ? 'worked' : 'idle';
  }

  async function refreshDeadlines(beat: () => void): Promise<TurnResult> {
    return (await triggers.refreshDeadlines(round(beat))) ? 'worked' : 'idle';
  }

  async function tellDeadlines(beat: () => void): Promise<TurnResult> {
    return (await triggers.tellDeadlines(round(beat))) ? 'worked' : 'idle';
  }

  async function showLogs(beat: () => void): Promise<TurnResult> {
    return (await options.showLogs(round(beat))) ? 'worked' : 'idle';
  }

  async function clean(): Promise<TurnResult> {
    const runs = await queue.clean();
    if (runs.length === 0) return 'idle';
    await options.cleanVersions(runs);
    return 'worked';
  }

  function startLoops(): void {
    const start = (waitMs: number, turn: (beat: () => void) => Promise<TurnResult>): Loop =>
      startLoop({ waitMs, turn, onError, signal });
    runLoops = Array.from({ length: places }, () => start(intervals.lookMs, takeRun));
    loops = [
      ...runLoops,
      start(intervals.diedMs, failDied),
      start(intervals.eventsMs, readEvents),
      start(intervals.schedulesMs, fireSchedules),
      start(intervals.resultsMs, refreshResults),
      start(intervals.calculationsMs, refreshCalculations),
      start(intervals.timersMs, endTimers),
      start(intervals.deadlinesMs, refreshDeadlines),
      start(intervals.noticesMs, tellDeadlines),
      start(intervals.conclusionsMs, concludeOthers),
      start(intervals.logsMs, showLogs),
      start(intervals.cleanMs, clean),
    ];
    stopAges = observeQueueAge(options.readAges, onError);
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
        stopAges?.();
        await listener?.close();
        await Promise.all(loops.map(({ ended }) => ended));
      })();
      return stopped;
    },
    health: () => loops.length > 0 && loops.every((loop) => !loop.isStalled(intervals.stalledMs)),
  };
}
