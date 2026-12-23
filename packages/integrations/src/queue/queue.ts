/**
 * The queue of the worker, as rows of PostgreSQL (004 design D7). The worker takes work across
 * all tenants as `tayzu_integrations`; `requestRun` and `saveReport` run as `tayzu_app`.
 */
import type { Pool, QueueContext } from './database.js';
import {
  type BatchOptions,
  type EventBatch,
  finishEvent,
  retryEvent,
  type RetryAnswer,
  type TakenEvent,
  takeEvents,
} from './events.js';
import { listen, type Listener } from './listen.js';
import {
  type FinalState,
  finish,
  type LeaseOptions,
  renew,
  type TakenRun,
  takeRun,
} from './runs.js';
import { clean, requestHourly } from './schedule.js';

export type { BatchOptions, EventBatch, RetryAnswer, TakenEvent } from './events.js';
export type { Listener } from './listen.js';
export {
  type FinalState,
  type LeaseOptions,
  requestRun,
  type RunProblem,
  type RunReport,
  type RunRequest,
  saveReport,
  type TakenRun,
} from './runs.js';

export interface QueueOptions {
  readonly pool: Pool;
  /** The time of the database when absent. */
  readonly now?: () => Date;
}

export interface Queue {
  takeRun(options: LeaseOptions): Promise<TakenRun | null>;
  renew(run: TakenRun, options: LeaseOptions): Promise<boolean>;
  finish(run: TakenRun, state: FinalState, reason?: string): Promise<boolean>;
  takeEvents(options: BatchOptions): Promise<EventBatch | null>;
  finishEvent(event: TakenEvent): Promise<boolean>;
  retryEvent(event: TakenEvent): Promise<RetryAnswer>;
  requestHourly(): Promise<void>;
  clean(): Promise<void>;
  listen(onWake: () => void): Promise<Listener>;
}

export function createQueue({ pool, now }: QueueOptions): Queue {
  const context: QueueContext = { pool, time: () => now?.() ?? null };
  return {
    takeRun: (options) => takeRun(context, options),
    renew: (run, options) => renew(context, run, options),
    finish: (run, state, reason) => finish(context, run, state, reason),
    takeEvents: (options) => takeEvents(context, options),
    finishEvent: (event) => finishEvent(context, event),
    retryEvent: (event) => retryEvent(context, event),
    requestHourly: () => requestHourly(context),
    clean: () => clean(context),
    listen: (onWake) => listen(pool, onWake),
  };
}
