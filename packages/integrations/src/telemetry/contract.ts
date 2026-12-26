/**
 * Every span, metric and log event of this package (004 design, "Observability contract").
 * `otel-smoke-check` compares it with what the worker emits. It is data only: the instruments are in
 * `./instruments.ts`.
 */
import { sharedAttributeKeys } from '@tayzu/observability/semconv';

/** The tracer, the meter and the logger. */
export const INSTRUMENTATION_SCOPE_NAME = '@tayzu/integrations';

/** The attributes that this package adds. */
export const attributeKeys = {
  kind: 'tayzu.integration.kind',
  runType: 'tayzu.integration.run.type',
  outcome: 'tayzu.integration.outcome',
  reason: 'tayzu.integration.reason',
  objectKind: 'tayzu.integration.object_kind',
  eventType: 'tayzu.integration.event_type',
  result: 'tayzu.integration.result',
  queue: 'tayzu.integration.queue',
  statusClass: 'tayzu.integration.status_class',
} as const;

const { tenantId, actorType, actorId } = sharedAttributeKeys;
const { kind, runType, outcome, reason, objectKind, eventType, result, queue, statusClass } =
  attributeKeys;

export interface SpanContract {
  readonly name: string;
  /** Who emits it: the shared pipeline of the API, the worker, or the route of the webhook. */
  readonly kind: 'operation' | 'worker' | 'webhook';
  readonly requiredAttributes: readonly string[];
}

const operation = (name: string): SpanContract => ({
  name: `integrations.${name}`,
  kind: 'operation',
  requiredAttributes: [tenantId, actorType, actorId, 'tayzu.catalog.operation'],
});

export const SPANS: readonly SpanContract[] = [
  operation('list'),
  operation('get'),
  operation('startConnection'),
  operation('finishConnection'),
  operation('updateMapping'),
  operation('sync'),
  operation('acceptDeletions'),
  operation('listRuns'),
  operation('disconnect'),
  {
    name: 'integrations.run',
    kind: 'worker',
    requiredAttributes: [tenantId, kind, runType, outcome],
  },
  { name: 'integrations.resource', kind: 'worker', requiredAttributes: [objectKind, outcome] },
  {
    name: 'integrations.event',
    kind: 'worker',
    requiredAttributes: [tenantId, kind, eventType, outcome],
  },
  { name: 'integrations.webhook', kind: 'webhook', requiredAttributes: [kind, outcome] },
];

export interface MetricContract {
  readonly name: string;
  readonly instrumentType: 'counter' | 'histogram' | 'gauge';
  readonly unit: string;
  /** The complete set: no other attribute may appear. */
  readonly attributes: readonly string[];
}

export const METRICS: readonly MetricContract[] = [
  {
    name: 'tayzu.integrations.runs',
    instrumentType: 'counter',
    unit: '{run}',
    attributes: [kind, runType, outcome],
  },
  {
    name: 'tayzu.integrations.run.duration',
    instrumentType: 'histogram',
    unit: 's',
    attributes: [kind, runType],
  },
  {
    name: 'tayzu.integrations.entities',
    instrumentType: 'counter',
    unit: '{entity}',
    attributes: [kind, result],
  },
  {
    name: 'tayzu.integrations.events',
    instrumentType: 'counter',
    unit: '{event}',
    attributes: [kind, outcome],
  },
  {
    name: 'tayzu.integrations.queue.age',
    instrumentType: 'gauge',
    unit: 's',
    attributes: [queue],
  },
  {
    name: 'tayzu.integrations.source.requests',
    instrumentType: 'counter',
    unit: '{request}',
    attributes: [kind, statusClass],
  },
];

/** The results of `tayzu.integrations.entities`. */
export const ENTITY_RESULTS = ['created', 'updated', 'unchanged', 'deleted', 'failed'] as const;

export interface LogEventContract {
  readonly name: string;
  readonly severity: 'INFO' | 'WARN' | 'ERROR';
  readonly attributes: readonly string[];
}

const securityEvent = (name: string, severity: 'INFO' | 'WARN'): LogEventContract => ({
  name: `catalog.security.integration_${name}`,
  severity,
  attributes: [tenantId, actorType, actorId],
});

export const LOG_EVENTS: readonly LogEventContract[] = [
  securityEvent('connected', 'INFO'),
  securityEvent('mapping_changed', 'INFO'),
  securityEvent('deletions_accepted', 'INFO'),
  securityEvent('disconnected', 'INFO'),
  securityEvent('connection_refused', 'WARN'),
  { name: 'integrations.webhook_rejected', severity: 'WARN', attributes: [kind] },
  { name: 'integrations.run_failed', severity: 'WARN', attributes: [tenantId, kind, reason] },
  {
    name: 'integrations.reconciliation_skipped',
    severity: 'WARN',
    attributes: [tenantId, kind, reason],
  },
  { name: 'integrations.internal_error', severity: 'ERROR', attributes: ['exception.type'] },
];
