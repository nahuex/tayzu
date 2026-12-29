/**
 * The instruments of this package, and the only place that uses them (006 design, "Observability
 * contract"). It has only the names of `./contract.js`, and takes no text of a tenant.
 *
 * The API of the metrics has no proxy: a process starts its telemetry before it loads this module.
 */
import {
  type Context,
  context,
  metrics,
  type ObservableResult,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';
import { logs, SeverityNumber } from '@opentelemetry/api-logs';
import { sharedAttributeKeys } from '@tayzu/observability/semconv';

import type { QueueAges } from '../queue/age.js';
import type { QueuedRun } from '../queue/run-queue.js';
import type { Form } from '../service/form.js';
import type { RefusalReason } from '../service/launch-form.js';
import { attributeKeys, INSTRUMENTATION_SCOPE_NAME } from './contract.js';

const VERSION = '0.0.0';
const TENANT = sharedAttributeKeys.tenantId;
const KEYS = attributeKeys;

const tracer = trace.getTracer(INSTRUMENTATION_SCOPE_NAME, VERSION);
const meter = metrics.getMeter(INSTRUMENTATION_SCOPE_NAME, VERSION);
export const logger = logs.getLogger(INSTRUMENTATION_SCOPE_NAME, VERSION);

const runs = meter.createCounter('tayzu.workflows.runs', { unit: '{run}' });
const runDuration = meter.createHistogram('tayzu.workflows.run.duration', { unit: 's' });
const nodes = meter.createCounter('tayzu.workflows.nodes', { unit: '{node}' });
const requests = meter.createCounter('tayzu.workflows.webhook.requests', { unit: '{request}' });
const responses = meter.createCounter('tayzu.workflows.responses', { unit: '{response}' });
const logLines = meter.createCounter('tayzu.workflows.log.lines', { unit: '{line}' });
const formFailures = meter.createCounter('tayzu.workflows.form.failures', { unit: '{form}' });
const formRefusals = meter.createCounter('tayzu.workflows.form.refusals', { unit: '{launch}' });
const queueAge = meter.createObservableGauge('tayzu.workflows.queue.age', { unit: 's' });

/** An error stopped the work, or another worker has it. */
const INTERRUPTED = 'interrupted';

type FormTelemetry = Pick<Form, 'expressions' | 'failure'>;

type Tell<Outcome extends string> = (outcome: Outcome) => void;

/** An active span with the outcome that `work` tells. */
function withOutcome<Outcome extends string, Result>(
  {
    name,
    attributes,
    parent = context.active(),
  }: {
    readonly name: string;
    readonly attributes: Readonly<Record<string, string>>;
    readonly parent?: Context;
  },
  work: (tell: Tell<Outcome>) => Promise<Result>,
): Promise<Result> {
  return tracer.startActiveSpan(name, { attributes }, parent, async (span) => {
    let outcome: string = INTERRUPTED;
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

/** The span of who launched the run, that wrote its `traceparent`. */
function parentOf(traceParent: string | undefined): Context {
  const [, traceId, spanId, flags] =
    /^00-([\da-f]{32})-([\da-f]{16})-([\da-f]{2})$/.exec(traceParent ?? '') ?? [];
  if (traceId === undefined || spanId === undefined || flags === undefined) return context.active();
  const traceFlags = Number.parseInt(flags, 16);
  return trace.setSpanContext(context.active(), { traceId, spanId, traceFlags, isRemote: true });
}

export type RunOutcome = 'succeeded' | 'failed' | 'cancelled' | 'waiting' | 'released';

export interface ObservedRun extends QueuedRun {
  readonly traceParent?: string;
}

/** Each time that a worker takes it. */
export function observeRun<Result>(
  { id, tenantId, triggerType, traceParent }: ObservedRun,
  work: (tell: Tell<RunOutcome>) => Promise<Result>,
): Promise<Result> {
  const attributes = { [TENANT]: tenantId, [KEYS.runId]: id, [KEYS.triggerType]: triggerType };
  return withOutcome(
    { name: 'workflows.run.execute', attributes, parent: parentOf(traceParent) },
    work,
  );
}

/** Once the end of the run is saved. `reason` is a code. */
export function countRun(
  { id, tenantId, triggerType }: QueuedRun,
  {
    state,
    reason,
    createdAt,
  }: {
    readonly state: 'succeeded' | 'failed' | 'cancelled';
    readonly reason?: string;
    readonly createdAt?: Date;
  },
): void {
  const measured = { [KEYS.triggerType]: triggerType, [KEYS.outcome]: state };
  runs.add(1, measured);
  if (createdAt !== undefined) {
    // The clock of the database wrote it, and can be some milliseconds ahead.
    runDuration.record(Math.max(0, Date.now() - createdAt.getTime()) / 1000, measured);
  }
  if (state !== 'failed') return;
  logger.emit({
    eventName: 'workflows.run_failed',
    severityNumber: SeverityNumber.WARN,
    attributes: {
      [TENANT]: tenantId,
      [KEYS.runId]: id,
      [KEYS.triggerType]: triggerType,
      ...(reason !== undefined && { [KEYS.reason]: reason }),
    },
  });
}

export type NodeOutcome = 'succeeded' | 'failed' | 'waiting';

export function observeNode<Result>(
  nodeType: string,
  work: (tell: Tell<NodeOutcome>) => Promise<Result>,
): Promise<Result> {
  return withOutcome<NodeOutcome, Result>(
    { name: 'workflows.node', attributes: { [KEYS.nodeType]: nodeType } },
    (tell) =>
      work((outcome) => {
        tell(outcome);
        nodes.add(1, { [KEYS.nodeType]: nodeType, [KEYS.outcome]: outcome });
      }),
  );
}

/** The changes of one tenant. */
export function observeEvents<Result>(
  tenantId: string,
  work: (tell: Tell<'read' | 'full' | 'idle'>) => Promise<Result>,
): Promise<Result> {
  return withOutcome({ name: 'workflows.events', attributes: { [TENANT]: tenantId } }, work);
}

/** What follows the end of one run. */
export function observeConclusion<Result>(
  tenantId: string,
  work: (tell: Tell<'concluded' | 'full' | 'idle'>) => Promise<Result>,
): Promise<Result> {
  return withOutcome({ name: 'workflows.conclude', attributes: { [TENANT]: tenantId } }, work);
}

/** The lines of the receivers of one tenant. `dropped`: also when it is only some of them. */
export function observeLogs<Result>(
  tenantId: string,
  work: (tell: Tell<'shown' | 'dropped'>) => Promise<Result>,
): Promise<Result> {
  return withOutcome({ name: 'workflows.logs', attributes: { [TENANT]: tenantId } }, work);
}

export function countLogLines(outcome: 'shown' | 'dropped', count: number): void {
  if (count > 0) logLines.add(count, { [KEYS.logOutcome]: outcome });
}

/** `decided`: the run goes on with it. */
export function countResponse(outcome: 'counted' | 'decided'): void {
  responses.add(1, { [KEYS.outcome]: outcome });
}

/** `isOperation`: the active span is the one of an operation, that has how many there were. */
export function tellForm({ expressions, failure }: FormTelemetry, isOperation: boolean): void {
  if (isOperation) trace.getActiveSpan()?.setAttribute(KEYS.formExpressions, expressions);
  if (failure !== null) formFailures.add(1, { [KEYS.reason]: failure });
}

/** Each reason once for a launch. */
export function countFormRefusals(reasons: ReadonlySet<RefusalReason>): void {
  for (const reason of reasons) formRefusals.add(1, { [KEYS.reason]: reason });
}

function warn(eventName: string, attributes: Readonly<Record<string, string | number>>): void {
  logger.emit({ eventName, severityNumber: SeverityNumber.WARN, attributes });
}

export function emitEventsSkipped(tenantId: string, count: number): void {
  warn('workflows.events_skipped', { [TENANT]: tenantId, [KEYS.count]: count });
}

/** `reason` is a code. */
export function emitLogsDropped(
  tenantId: string,
  { reason, count }: { readonly reason: string; readonly count: number },
): void {
  warn('workflows.logs_dropped', {
    [TENANT]: tenantId,
    [KEYS.reason]: reason,
    [KEYS.count]: count,
  });
}

export function emitChainTooLong(tenantId: string, count: number): void {
  warn('workflows.chain_too_long', { [TENANT]: tenantId, [KEYS.count]: count });
}

/** The address is not there: it can have a secret. */
export function emitAddressRefused(tenantId: string, runId: string): void {
  warn('catalog.security.workflow_address_refused', { [TENANT]: tenantId, [KEYS.runId]: runId });
}

/** For the route of the reports, in `apps/api`. */
export function emitCallbackRejected(): void {
  warn('workflows.callback_rejected', {});
}

/** Only the type: a message can have a text of the tenant or of a receiver. */
export function emitInternalError(error: unknown): void {
  logger.emit({
    eventName: 'workflows.internal_error',
    severityNumber: SeverityNumber.ERROR,
    attributes: { 'exception.type': error instanceof Error ? error.name : typeof error },
  });
}

/** Why a request had no answer. One that never went out is not counted. */
const REQUEST_OUTCOMES: Readonly<Record<string, string>> = {
  address_refused: 'refused_address',
  request_timeout: 'timeout',
  request_failed: 'network',
  response_too_large: 'too_large',
};

/** `answer` is the status, or the reason of the failure. */
export function countRequest(answer: number | string): void {
  const outcome =
    typeof answer === 'number' ? `${String(Math.floor(answer / 100))}xx` : REQUEST_OUTCOMES[answer];
  if (outcome !== undefined) requests.add(1, { [KEYS.outcome]: outcome });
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
      for (const [queue, age] of Object.entries<number>({ ...(await read()) })) {
        result.observe(age, { [KEYS.queue]: queue });
      }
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
