/**
 * The queue of the worker, as rows of PostgreSQL (004 design D7). The worker takes work across
 * all tenants as `tayzu_integrations`; `requestRun` and `saveReport` run as `tayzu_app`.
 */
import { createTurns, listen, type Listener, type Turns } from '@tayzu/db/worker';

import type { IntegrationState } from '../adapters/types.js';
import { type QueueAges, readAges } from './age.js';
import type { IntegrationRef, LeaseOptions, Pool, QueueContext } from './database.js';
import {
  type BatchOptions,
  type EventBatch,
  finishEvent,
  postponeEvent,
  renewEvents,
  retryEvent,
  type RetryAnswer,
  type TakenEvent,
  takeEvents,
} from './events.js';
import { WAKE_CHANNEL } from './listen.js';
import {
  type FinalState,
  finish,
  postponeRun,
  release,
  renew,
  type RunToDo,
  type TakenRun,
  takeRun,
} from './runs.js';
import { clean, requestHourly, requestSync, setState } from './schedule.js';

export type { IntegrationRef, LeaseOptions } from './database.js';
export type { BatchOptions, EventBatch, RetryAnswer, TakenEvent } from './events.js';
export {
  type FinalState,
  requestRun,
  type RunProblem,
  type RunReport,
  type RunRequest,
  type RunToDo,
  saveReport,
  type TakenRun,
} from './runs.js';

export interface QueueOptions {
  readonly pool: Pool;
  /** The time of the database when absent. */
  readonly now?: () => Date;
}

export interface Queue {
  takeRun(options: LeaseOptions): Promise<RunToDo | null>;
  renew(run: TakenRun, options: LeaseOptions): Promise<boolean>;
  finish(run: TakenRun, state: FinalState, reason?: string): Promise<boolean>;
  release(run: TakenRun): Promise<boolean>;
  postponeRun(run: TakenRun, until: Date): Promise<boolean>;
  takeEvents(options: BatchOptions): Promise<EventBatch | null>;
  renewEvents(batch: EventBatch, options: LeaseOptions): Promise<boolean>;
  finishEvent(event: TakenEvent): Promise<boolean>;
  retryEvent(event: TakenEvent): Promise<RetryAnswer>;
  postponeEvent(event: TakenEvent, until: Date): Promise<boolean>;
  requestSync(integration: IntegrationRef): Promise<void>;
  setState(integration: IntegrationRef, state: IntegrationState): Promise<void>;
  requestHourly(): Promise<void>;
  clean(): Promise<void>;
  ages(): Promise<QueueAges>;
  listen(onWake: () => void): Promise<Listener>;
}

async function inTurn<Work extends { readonly tenantId: string }>(
  { past, took }: Turns,
  take: (past: readonly string[]) => Promise<Work | null>,
): Promise<Work | null> {
  const work = await take(past());
  if (work !== null) took(work.tenantId);
  return work;
}

/** One for each worker: it knows whose turn is next. */
export function createQueue({ pool, now }: QueueOptions): Queue {
  const context: QueueContext = { pool, time: () => now?.() ?? null };
  const [runTurns, eventTurns] = [createTurns(), createTurns()];
  return {
    takeRun: (options) => inTurn(runTurns, (past) => takeRun(context, options, past)),
    renew: (run, options) => renew(context, run, options),
    finish: (run, state, reason) => finish(context, run, state, reason),
    release: (run) => release(context, run),
    postponeRun: (run, until) => postponeRun(context, run, until),
    takeEvents: (options) => inTurn(eventTurns, (past) => takeEvents(context, options, past)),
    renewEvents: (batch, options) => renewEvents(context, batch, options),
    finishEvent: (event) => finishEvent(context, event),
    retryEvent: (event) => retryEvent(context, event),
    postponeEvent: (event, until) => postponeEvent(context, event, until),
    requestSync: (integration) => requestSync(context, integration),
    setState: (integration, state) => setState(context, integration, state),
    requestHourly: () => requestHourly(context),
    clean: () => clean(context),
    ages: () => readAges(context),
    listen: (onWake) => listen({ pool, channel: WAKE_CHANNEL, onWake }),
  };
}
