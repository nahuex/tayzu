/**
 * Unit tests for task 10.3 of 006-workflow-engine-core: `./contract.ts` says exactly what
 * "Observability contract" of the designs of 006, 007 and 055 declares. `otel-smoke-check` compares it with what the worker
 * emits. Its form is that of `packages/integrations/src/telemetry/contract.ts`.
 */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  attributeKeys,
  INSTRUMENTATION_SCOPE_NAME,
  LOG_EVENTS,
  METRICS,
  SPANS,
} from './contract.js';

const TENANT = 'tayzu.tenant.id';
const RUN_ID = 'tayzu.workflow.run.id';
const NODE_RUN_ID = 'tayzu.workflow.node_run.id';
const TRIGGER_TYPE = 'tayzu.workflow.trigger_type';
const NODE_TYPE = 'tayzu.workflow.node_type';
const OUTCOME = 'tayzu.workflow.outcome';
const REASON = 'tayzu.workflow.reason';
const QUEUE = 'tayzu.workflow.queue';
const COUNT = 'tayzu.workflow.count';
const LOG_OUTCOME = 'tayzu.workflows.log.outcome';
const FORM_EXPRESSIONS = 'tayzu.workflow.form.expressions';
const ACTOR = [TENANT, 'tayzu.actor.type', 'tayzu.actor.id'];

const DESIGN_SPANS = [
  ...[
    'workflows.list',
    'workflows.get',
    'workflows.create',
    'workflows.update',
    'workflows.delete',
    'workflows.run',
    'workflows.listRuns',
    'workflows.getRun',
    'workflows.cancelRun',
    'workflows.retryRun',
    'workflows.listRunLogs',
    'workflows.listEntityRuns',
    'workflowSecrets.list',
    'workflowSecrets.set',
    'workflowSecrets.delete',
    'workflowSecrets.rotateSigningKey',
    'workflowInputs.list',
    'workflowInputs.respond',
  ].map((name) => ({
    name,
    kind: 'operation',
    requiredAttributes: [...ACTOR, 'tayzu.catalog.operation'],
  })),
  {
    name: 'workflows.getForm',
    kind: 'operation',
    requiredAttributes: [...ACTOR, 'tayzu.catalog.operation', FORM_EXPRESSIONS],
  },
  {
    name: 'workflows.run.execute',
    kind: 'worker',
    requiredAttributes: [TENANT, RUN_ID, TRIGGER_TYPE, OUTCOME],
  },
  { name: 'workflows.node', kind: 'worker', requiredAttributes: [NODE_TYPE, OUTCOME] },
  { name: 'workflows.events', kind: 'worker', requiredAttributes: [TENANT, OUTCOME] },
  { name: 'workflows.conclude', kind: 'worker', requiredAttributes: [TENANT, OUTCOME] },
  { name: 'workflows.logs', kind: 'worker', requiredAttributes: [TENANT, OUTCOME] },
  { name: 'workflows.callback', kind: 'callback', requiredAttributes: [OUTCOME] },
];

const DESIGN_METRICS = [
  {
    name: 'tayzu.workflows.runs',
    instrumentType: 'counter',
    unit: '{run}',
    attributes: [TRIGGER_TYPE, OUTCOME],
  },
  {
    name: 'tayzu.workflows.run.duration',
    instrumentType: 'histogram',
    unit: 's',
    attributes: [TRIGGER_TYPE, OUTCOME],
  },
  {
    name: 'tayzu.workflows.nodes',
    instrumentType: 'counter',
    unit: '{node}',
    attributes: [NODE_TYPE, OUTCOME],
  },
  {
    name: 'tayzu.workflows.queue.age',
    instrumentType: 'gauge',
    unit: 's',
    attributes: [QUEUE],
  },
  {
    name: 'tayzu.workflows.webhook.requests',
    instrumentType: 'counter',
    unit: '{request}',
    attributes: [OUTCOME],
  },
  {
    name: 'tayzu.workflows.responses',
    instrumentType: 'counter',
    unit: '{response}',
    attributes: [OUTCOME],
  },
  {
    name: 'tayzu.workflows.form.failures',
    instrumentType: 'counter',
    unit: '{form}',
    attributes: [REASON],
  },
  {
    name: 'tayzu.workflows.form.refusals',
    instrumentType: 'counter',
    unit: '{launch}',
    attributes: [REASON],
  },
  {
    name: 'tayzu.workflows.log.lines',
    instrumentType: 'counter',
    unit: '{line}',
    attributes: [LOG_OUTCOME],
  },
];

const DESIGN_LOG_EVENTS = [
  ...[
    'workflow_changed',
    'workflow_deleted',
    'workflow_launched',
    'workflow_secret_set',
    'workflow_secret_deleted',
    'workflow_signing_key_rotated',
  ].map((name) => ({ name: `catalog.security.${name}`, severity: 'INFO', attributes: ACTOR })),
  {
    name: 'catalog.security.workflow_input_answered',
    severity: 'INFO',
    attributes: [...ACTOR, RUN_ID, NODE_RUN_ID],
  },
  ...['cancelled', 'retried'].map((name) => ({
    name: `catalog.security.workflow_run_${name}`,
    severity: 'INFO',
    attributes: [...ACTOR, RUN_ID],
  })),
  {
    name: 'catalog.security.workflow_address_refused',
    severity: 'WARN',
    attributes: [TENANT, RUN_ID],
  },
  { name: 'workflows.callback_rejected', severity: 'WARN', attributes: [] },
  {
    name: 'workflows.run_failed',
    severity: 'WARN',
    attributes: [TENANT, RUN_ID, TRIGGER_TYPE, REASON],
  },
  { name: 'workflows.events_skipped', severity: 'WARN', attributes: [TENANT, COUNT] },
  { name: 'workflows.chain_too_long', severity: 'WARN', attributes: [TENANT, COUNT] },
  { name: 'workflows.logs_dropped', severity: 'WARN', attributes: [TENANT, REASON, COUNT] },
  { name: 'workflows.internal_error', severity: 'ERROR', attributes: ['exception.type'] },
];

interface Declared {
  readonly name: string;
  readonly attributes?: readonly string[];
  readonly requiredAttributes?: readonly string[];
}

/** The order of a list says nothing. */
function sorted(entries: readonly Declared[]): Declared[] {
  return entries
    .map((entry) => ({
      ...entry,
      ...(entry.attributes && { attributes: [...entry.attributes].sort() }),
      ...(entry.requiredAttributes && { requiredAttributes: [...entry.requiredAttributes].sort() }),
    }))
    .sort((one, other) => one.name.localeCompare(other.name));
}

describe('the telemetry contract is the one of the design (10.3)', () => {
  it('has the scope of the package', () => {
    expect(INSTRUMENTATION_SCOPE_NAME).toBe('@tayzu/workflows');
  });

  it('adds only these attributes', () => {
    expect(Object.values(attributeKeys).sort()).toEqual(
      [
        RUN_ID,
        NODE_RUN_ID,
        TRIGGER_TYPE,
        NODE_TYPE,
        OUTCOME,
        REASON,
        QUEUE,
        COUNT,
        LOG_OUTCOME,
        FORM_EXPRESSIONS,
      ].sort(),
    );
  });

  it('declares exactly the spans, with who emits each one', () => {
    expect(sorted(SPANS)).toEqual(sorted(DESIGN_SPANS));
  });

  it('declares exactly the metrics, with their type, unit and attributes', () => {
    expect(sorted(METRICS)).toEqual(sorted(DESIGN_METRICS));
  });

  it('declares exactly the log events, with their level', () => {
    expect(sorted(LOG_EVENTS)).toEqual(sorted(DESIGN_LOG_EVENTS));
  });

  it('otel-smoke-check runs the check of this package', () => {
    const file = new URL('../../package.json', import.meta.url);
    const { scripts } = JSON.parse(readFileSync(file, 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(scripts['otel-smoke-check']).toBe(
      'vitest run src/telemetry/otel-smoke-check.int.test.ts',
    );
  });
});
