/**
 * The instruments of this package, and the only place that uses them (004 design, "Observability
 * contract"). It has only the names of `./contract.js`, and takes no text of a tenant or of a source.
 *
 * The API of the metrics has no proxy: a process starts its telemetry before it loads this module.
 */
import { metrics, type ObservableResult, SpanStatusCode, trace } from '@opentelemetry/api';
import { logs, SeverityNumber } from '@opentelemetry/api-logs';
import { sharedAttributeKeys } from '@tayzu/observability/semconv';

import type { QueueAges } from '../queue/age.js';
import { attributeKeys, ENTITY_RESULTS, INSTRUMENTATION_SCOPE_NAME } from './contract.js';

const VERSION = '0.0.0';
const TENANT = sharedAttributeKeys.tenantId;
const KEYS = attributeKeys;

const tracer = trace.getTracer(INSTRUMENTATION_SCOPE_NAME, VERSION);
const meter = metrics.getMeter(INSTRUMENTATION_SCOPE_NAME, VERSION);
export const logger = logs.getLogger(INSTRUMENTATION_SCOPE_NAME, VERSION);

const runs = meter.createCounter('tayzu.integrations.runs', { unit: '{run}' });
const runDuration = meter.createHistogram('tayzu.integrations.run.duration', { unit: 's' });
const entities = meter.createCounter('tayzu.integrations.entities', { unit: '{entity}' });
const events = meter.createCounter('tayzu.integrations.events', { unit: '{event}' });
const sourceRequests = meter.createCounter('tayzu.integrations.source.requests', {
  unit: '{request}',
});
const queueAge = meter.createObservableGauge('tayzu.integrations.queue.age', { unit: 's' });

/** The outcome of work that did not end here: it was given back, lost, or an error stopped it. */
const INTERRUPTED = 'interrupted';

/** An active span with the outcome that `work` tells. */
function withOutcome<Result>(
  name: string,
  attributes: Readonly<Record<string, string>>,
  work: (tell: (outcome: string) => void) => Promise<Result>,
): Promise<Result> {
  return tracer.startActiveSpan(name, { attributes }, async (span) => {
    let outcome = INTERRUPTED;
    try {
      return await work((told) => {
        outcome = told;
      });
    } finally {
      span.setAttribute(KEYS.outcome, outcome);
      if (outcome === 'failed') span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
    }
  });
}

export interface ObservedRun {
  readonly tenantId: string;
  /** Of the integration. */
  readonly kind: string;
  readonly type: string;
}

/** Once the queue has the end of the run. `reason` is a code. */
export function countRun(
  { tenantId, kind, type }: ObservedRun,
  state: string,
  reason?: string,
): void {
  runs.add(1, { [KEYS.kind]: kind, [KEYS.runType]: type, [KEYS.outcome]: state });
  if (reason === undefined) return;
  logger.emit({
    // A run that did not fail and has a reason is one that deleted nothing.
    eventName:
      state === 'failed' ? 'integrations.run_failed' : 'integrations.reconciliation_skipped',
    severityNumber: SeverityNumber.WARN,
    attributes: { [TENANT]: tenantId, [KEYS.kind]: kind, [KEYS.reason]: reason },
  });
}

/** `work` calls `ended` as `countRun` is called. */
export function observeRun<Result>(
  run: ObservedRun,
  work: (ended: (state: string, reason?: string) => void) => Promise<Result>,
): Promise<Result> {
  const startedAt = performance.now();
  const measured = { [KEYS.kind]: run.kind, [KEYS.runType]: run.type };
  return withOutcome('integrations.run', { [TENANT]: run.tenantId, ...measured }, (tell) =>
    work((state, reason) => {
      tell(state);
      countRun(run, state, reason);
      runDuration.record((performance.now() - startedAt) / 1000, measured);
    }),
  );
}

/** `read` gives false when it could not read everything. */
export function observeResource(
  objectKind: string,
  read: () => Promise<boolean>,
): Promise<boolean> {
  return withOutcome('integrations.resource', { [KEYS.objectKind]: objectKind }, async (tell) => {
    const isComplete = await read();
    tell(isComplete ? 'succeeded' : 'failed');
    return isComplete;
  });
}

export type EventOutcome = 'processed' | 'retried' | 'postponed' | 'given_up' | 'lost';

/**
 * For the events of one batch, which are processed one after another: the span of each one starts
 * where the one before ended.
 */
export function eventObserver({
  tenantId,
  kind,
}: Pick<ObservedRun, 'tenantId' | 'kind'>): (type: string, outcome: EventOutcome) => void {
  let startTime = Date.now();
  return (type, outcome) => {
    const measured = { [KEYS.kind]: kind, [KEYS.outcome]: outcome };
    const attributes = { [TENANT]: tenantId, [KEYS.eventType]: type, ...measured };
    tracer.startSpan('integrations.event', { startTime, attributes }).end();
    events.add(1, measured);
    startTime = Date.now();
  };
}

/** For a `ReportBuilder`. What a run held is not a result. */
export function entityCounter(kind: string): (result: string, amount: number) => void {
  const results: readonly string[] = ENTITY_RESULTS;
  return (result, amount) => {
    if (results.includes(result)) {
      entities.add(amount, { [KEYS.kind]: kind, [KEYS.result]: result });
    }
  };
}

/** `status` is undefined when the source gave no answer. */
export function countSourceRequest(kind: string, status: number | undefined): void {
  const statusClass = status === undefined ? 'none' : `${String(Math.floor(status / 100))}xx`;
  sourceRequests.add(1, { [KEYS.kind]: kind, [KEYS.statusClass]: statusClass });
}

/**
 * Asks for the ages at each export, until the function that it returns is called. When it cannot know
 * them it exports none, and the other metrics go on.
 */
export function observeQueueAge(
  read: () => Promise<QueueAges>,
  onError: (error: unknown) => void,
): () => void {
  let isStopped = false;
  const observe = async (result: ObservableResult): Promise<void> => {
    try {
      const ages = await read();
      result.observe(ages.runs, { [KEYS.queue]: 'runs' });
      result.observe(ages.events, { [KEYS.queue]: 'events' });
    } catch (error: unknown) {
      if (!isStopped) onError(error);
    }
  };
  queueAge.addCallback(observe);
  return () => {
    isStopped = true;
    queueAge.removeCallback(observe);
  };
}
