/**
 * Every span, metric and log event of this package (006 and 055 designs, "Observability contract").
 * `otel-smoke-check` compares it with what the worker emits. It is data only: the instruments are in
 * `./instruments.ts`.
 */
import { sharedAttributeKeys } from '@tayzu/observability/semconv';

/** The tracer, the meter and the logger. */
export const INSTRUMENTATION_SCOPE_NAME = '@tayzu/workflows';

/** The attributes that this package adds. */
export const attributeKeys = {
  runId: 'tayzu.workflow.run.id',
  nodeRunId: 'tayzu.workflow.node_run.id',
  triggerType: 'tayzu.workflow.trigger_type',
  nodeType: 'tayzu.workflow.node_type',
  outcome: 'tayzu.workflow.outcome',
  logOutcome: 'tayzu.workflows.log.outcome',
  reason: 'tayzu.workflow.reason',
  queue: 'tayzu.workflow.queue',
  count: 'tayzu.workflow.count',
  formExpressions: 'tayzu.workflow.form.expressions',
} as const;

const { tenantId, actorType, actorId } = sharedAttributeKeys;
const {
  runId,
  nodeRunId,
  triggerType,
  nodeType,
  outcome,
  logOutcome,
  reason,
  queue,
  count,
  formExpressions,
} = attributeKeys;

export interface SpanContract {
  readonly name: string;
  /** Who emits it: the shared pipeline of the API, the worker, or the route of the reports. */
  readonly kind: 'operation' | 'worker' | 'callback';
  readonly requiredAttributes: readonly string[];
}

const operation = (name: string, ...others: readonly string[]): SpanContract => ({
  name,
  kind: 'operation',
  requiredAttributes: [tenantId, actorType, actorId, 'tayzu.catalog.operation', ...others],
});

export const SPANS: readonly SpanContract[] = [
  ...[
    'list',
    'get',
    'create',
    'update',
    'delete',
    'run',
    'listRuns',
    'getRun',
    'cancelRun',
    'retryRun',
    'listRunLogs',
    'listEntityRuns',
  ].map((name) => operation(`workflows.${name}`)),
  // `workflows.run` has it too, when its form has something to work out.
  operation('workflows.getForm', formExpressions),
  ...['list', 'set', 'delete', 'rotateSigningKey'].map((name) =>
    operation(`workflowSecrets.${name}`),
  ),
  ...['list', 'respond'].map((name) => operation(`workflowInputs.${name}`)),
  {
    name: 'workflows.run.execute',
    kind: 'worker',
    requiredAttributes: [tenantId, runId, triggerType, outcome],
  },
  { name: 'workflows.node', kind: 'worker', requiredAttributes: [nodeType, outcome] },
  { name: 'workflows.events', kind: 'worker', requiredAttributes: [tenantId, outcome] },
  { name: 'workflows.conclude', kind: 'worker', requiredAttributes: [tenantId, outcome] },
  { name: 'workflows.logs', kind: 'worker', requiredAttributes: [tenantId, outcome] },
  { name: 'workflows.callback', kind: 'callback', requiredAttributes: [outcome] },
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
    name: 'tayzu.workflows.runs',
    instrumentType: 'counter',
    unit: '{run}',
    attributes: [triggerType, outcome],
  },
  {
    name: 'tayzu.workflows.run.duration',
    instrumentType: 'histogram',
    unit: 's',
    attributes: [triggerType, outcome],
  },
  {
    name: 'tayzu.workflows.nodes',
    instrumentType: 'counter',
    unit: '{node}',
    attributes: [nodeType, outcome],
  },
  {
    name: 'tayzu.workflows.queue.age',
    instrumentType: 'gauge',
    unit: 's',
    attributes: [queue],
  },
  {
    name: 'tayzu.workflows.webhook.requests',
    instrumentType: 'counter',
    unit: '{request}',
    attributes: [outcome],
  },
  {
    name: 'tayzu.workflows.log.lines',
    instrumentType: 'counter',
    unit: '{line}',
    attributes: [logOutcome],
  },
  {
    name: 'tayzu.workflows.responses',
    instrumentType: 'counter',
    unit: '{response}',
    attributes: [outcome],
  },
  {
    name: 'tayzu.workflows.form.failures',
    instrumentType: 'counter',
    unit: '{form}',
    attributes: [reason],
  },
  {
    name: 'tayzu.workflows.form.refusals',
    instrumentType: 'counter',
    unit: '{launch}',
    attributes: [reason],
  },
];

export interface LogEventContract {
  readonly name: string;
  readonly severity: 'INFO' | 'WARN' | 'ERROR';
  readonly attributes: readonly string[];
}

const securityEvent = (name: string, ...others: readonly string[]): LogEventContract => ({
  name: `catalog.security.workflow_${name}`,
  severity: 'INFO',
  attributes: [tenantId, actorType, actorId, ...others],
});

export const LOG_EVENTS: readonly LogEventContract[] = [
  ...['changed', 'deleted', 'launched', 'secret_set', 'secret_deleted', 'signing_key_rotated'].map(
    (name) => securityEvent(name),
  ),
  securityEvent('input_answered', runId, nodeRunId),
  securityEvent('run_cancelled', runId),
  securityEvent('run_retried', runId),
  {
    name: 'catalog.security.workflow_address_refused',
    severity: 'WARN',
    attributes: [tenantId, runId],
  },
  { name: 'workflows.callback_rejected', severity: 'WARN', attributes: [] },
  {
    name: 'workflows.run_failed',
    severity: 'WARN',
    attributes: [tenantId, runId, triggerType, reason],
  },
  { name: 'workflows.events_skipped', severity: 'WARN', attributes: [tenantId, count] },
  { name: 'workflows.chain_too_long', severity: 'WARN', attributes: [tenantId, count] },
  { name: 'workflows.logs_dropped', severity: 'WARN', attributes: [tenantId, reason, count] },
  { name: 'workflows.internal_error', severity: 'ERROR', attributes: ['exception.type'] },
];
