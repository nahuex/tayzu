/**
 * Unit tests for task 9.2 of openspec/changes/archive/2026-12-26-004-integrations-sdk-core: `./contract.ts` says exactly
 * what "Observability contract" of `design.md` declares. `otel-smoke-check` compares it with what the
 * worker emits.
 *
 * The shape is that of `packages/catalog/src/telemetry/contract.ts`, with three differences: a gauge is
 * a type of metric, `kind` says who emits a span, and a worker span has all of its attributes always.
 *
 * ```ts
 * export const INSTRUMENTATION_SCOPE_NAME = '@tayzu/integrations';
 * export interface SpanContract {
 *   readonly name: string;
 *   readonly kind: 'operation' | 'worker' | 'webhook';
 *   readonly requiredAttributes: readonly string[];
 * }
 * export interface MetricContract {
 *   readonly name: string;
 *   readonly instrumentType: 'counter' | 'histogram' | 'gauge';
 *   readonly unit: string;
 *   readonly attributes: readonly string[];
 * }
 * export interface LogEventContract {
 *   readonly name: string;
 *   readonly severity: 'INFO' | 'WARN' | 'ERROR';
 *   readonly attributes: readonly string[];
 * }
 * export const SPANS: readonly SpanContract[];
 * export const METRICS: readonly MetricContract[];
 * export const LOG_EVENTS: readonly LogEventContract[];
 * // The results of `tayzu.integrations.entities`.
 * export const ENTITY_RESULTS: readonly string[];
 * ```
 *
 * The design names the attributes of the spans. For a metric it says "kind", "run type", "outcome",
 * "result", "queue" and "status class", which are written here with the same prefix.
 */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  ENTITY_RESULTS,
  INSTRUMENTATION_SCOPE_NAME,
  LOG_EVENTS,
  METRICS,
  SPANS,
} from './contract.js';

const TENANT = 'tayzu.tenant.id';
const KIND = 'tayzu.integration.kind';
const RUN_TYPE = 'tayzu.integration.run.type';
const OUTCOME = 'tayzu.integration.outcome';
const REASON = 'tayzu.integration.reason';
const ACTOR = [TENANT, 'tayzu.actor.type', 'tayzu.actor.id'];

const OPERATIONS = [
  'list',
  'get',
  'startConnection',
  'finishConnection',
  'updateMapping',
  'sync',
  'acceptDeletions',
  'listRuns',
  'disconnect',
].map((operation) => ({
  name: `integrations.${operation}`,
  kind: 'operation',
  requiredAttributes: [...ACTOR, 'tayzu.catalog.operation'],
}));

const DESIGN_SPANS = [
  ...OPERATIONS,
  {
    name: 'integrations.run',
    kind: 'worker',
    requiredAttributes: [TENANT, KIND, RUN_TYPE, OUTCOME],
  },
  {
    name: 'integrations.resource',
    kind: 'worker',
    requiredAttributes: ['tayzu.integration.object_kind', OUTCOME],
  },
  {
    name: 'integrations.event',
    kind: 'worker',
    requiredAttributes: [TENANT, KIND, 'tayzu.integration.event_type', OUTCOME],
  },
  { name: 'integrations.webhook', kind: 'webhook', requiredAttributes: [KIND, OUTCOME] },
];

const DESIGN_METRICS = [
  {
    name: 'tayzu.integrations.runs',
    instrumentType: 'counter',
    unit: '{run}',
    attributes: [KIND, RUN_TYPE, OUTCOME],
  },
  {
    name: 'tayzu.integrations.run.duration',
    instrumentType: 'histogram',
    unit: 's',
    attributes: [KIND, RUN_TYPE],
  },
  {
    name: 'tayzu.integrations.entities',
    instrumentType: 'counter',
    unit: '{entity}',
    attributes: [KIND, 'tayzu.integration.result'],
  },
  {
    name: 'tayzu.integrations.events',
    instrumentType: 'counter',
    unit: '{event}',
    attributes: [KIND, OUTCOME],
  },
  {
    name: 'tayzu.integrations.queue.age',
    instrumentType: 'gauge',
    unit: 's',
    attributes: ['tayzu.integration.queue'],
  },
  {
    name: 'tayzu.integrations.source.requests',
    instrumentType: 'counter',
    unit: '{request}',
    attributes: [KIND, 'tayzu.integration.status_class'],
  },
];

const DESIGN_LOG_EVENTS = [
  { name: 'catalog.security.integration_connected', severity: 'INFO', attributes: ACTOR },
  { name: 'catalog.security.integration_mapping_changed', severity: 'INFO', attributes: ACTOR },
  { name: 'catalog.security.integration_disconnected', severity: 'INFO', attributes: ACTOR },
  {
    name: 'catalog.security.integration_deletions_accepted',
    severity: 'INFO',
    attributes: ACTOR,
  },
  { name: 'catalog.security.integration_connection_refused', severity: 'WARN', attributes: ACTOR },
  { name: 'integrations.webhook_rejected', severity: 'WARN', attributes: [KIND] },
  { name: 'integrations.run_failed', severity: 'WARN', attributes: [TENANT, KIND, REASON] },
  {
    name: 'integrations.reconciliation_skipped',
    severity: 'WARN',
    attributes: [TENANT, KIND, REASON],
  },
  { name: 'integrations.internal_error', severity: 'ERROR', attributes: ['exception.type'] },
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

describe('the telemetry contract is the one of the design (9.2)', () => {
  it('has the scope of the package', () => {
    expect(INSTRUMENTATION_SCOPE_NAME).toBe('@tayzu/integrations');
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

  it('what a run held is not a result of the entities', () => {
    expect([...ENTITY_RESULTS].sort()).toEqual([
      'created',
      'deleted',
      'failed',
      'unchanged',
      'updated',
    ]);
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
