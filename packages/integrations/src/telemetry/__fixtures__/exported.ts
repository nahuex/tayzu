/**
 * What the worker exported since the last reset, for `otel-smoke-check` (004 task 9.2). Import this file
 * first: it registers the telemetry before `../contract.js` and the worker create their instruments.
 */
import {
  registration,
  type TelemetryTestHarness,
} from '../../../../catalog/src/service/__fixtures__/registered-harness.js';

import { SeverityNumber } from '@opentelemetry/api-logs';
import { expect } from 'vitest';

import { INSTRUMENTATION_SCOPE_NAME, LOG_EVENTS, METRICS, SPANS } from '../contract.js';

type Attributes = Readonly<Record<string, unknown>>;

export function harness(): TelemetryTestHarness {
  if ('error' in registration) {
    throw new Error('the telemetry harness did not register', { cause: registration.error });
  }
  return registration.harness;
}

export interface Point {
  readonly attributes: Attributes;
  /** The number of a counter or of a gauge, and the data of a histogram. */
  readonly value: unknown;
}

/** The stable values of `DataPointType` in `@opentelemetry/sdk-metrics`. */
const POINT_TYPES = { histogram: 0, gauge: 2, counter: 3 } as const;

const own = (name: string): boolean => /^(?:tayzu\.)?integrations\./.test(name);

/** Of this package: by its scope, or by its name when another scope uses it. */
function ownMetrics() {
  return harness()
    .metricExporter.getMetrics()
    .flatMap(({ scopeMetrics }) => scopeMetrics)
    .flatMap(({ scope, metrics }) => metrics.map((metric) => ({ scope: scope.name, metric })))
    .filter(
      ({ scope, metric }) => scope === INSTRUMENTATION_SCOPE_NAME || own(metric.descriptor.name),
    );
}

function ownLogs() {
  return [...harness().logExporter.getFinishedLogRecords()].filter(
    ({ eventName, instrumentationScope }) =>
      instrumentationScope.name === INSTRUMENTATION_SCOPE_NAME || own(eventName ?? ''),
  );
}

function ownSpans() {
  return harness()
    .spanExporter.getFinishedSpans()
    .filter(
      ({ name, instrumentationScope }) =>
        instrumentationScope.name === INSTRUMENTATION_SCOPE_NAME || own(name),
    );
}

/** The attributes of each span with this name, in the order in which they ended. */
export const spans = (name: string): Attributes[] =>
  ownSpans()
    .filter((span) => span.name === name)
    .map(({ attributes }) => attributes);

export const logs = (name: string): Attributes[] =>
  ownLogs()
    .filter(({ eventName }) => eventName === name)
    .map(({ attributes }) => attributes);

/** Every point of a metric. The exports are deltas, so a counter can have more than one. */
export async function points(name: string): Promise<Point[]> {
  await harness().forceFlush();
  return ownMetrics()
    .filter(({ metric }) => metric.descriptor.name === name)
    .flatMap(({ metric }) =>
      metric.dataPoints.map(({ attributes, value }) => ({ attributes, value })),
    );
}

/** The sum of a counter for each value of `key`, without those that are zero. */
export async function sumBy(name: string, key: string): Promise<Record<string, number>> {
  const sums: Record<string, number> = {};
  for (const { attributes, value } of await points(name)) {
    const group = String(attributes[key]);
    if (value !== 0) sums[group] = (sums[group] ?? 0) + Number(value);
  }
  return sums;
}

export interface SignalNames {
  readonly spans: string[];
  readonly metrics: string[];
  readonly logs: string[];
}

const unique = (names: readonly string[]): string[] => [...new Set(names)].sort();

/** The names of every signal of this package, once each. */
export async function exportedNames(): Promise<SignalNames> {
  await harness().forceFlush();
  return {
    spans: unique(ownSpans().map(({ name }) => name)),
    metrics: unique(
      ownMetrics()
        .filter(({ metric }) => metric.dataPoints.length > 0)
        .map(({ metric }) => metric.descriptor.name),
    ),
    logs: unique(ownLogs().map(({ eventName }) => eventName ?? '')),
  };
}

const keysOf = (attributes: Attributes): string[] => Object.keys(attributes).sort();

/** Every signal of this package is in the contract, with its type, unit, level and attributes. */
export async function expectOnlyDeclared(): Promise<void> {
  await harness().forceFlush();
  for (const { name, attributes } of ownSpans()) {
    const declared = SPANS.find((span) => span.name === name);
    expect(declared, `the span ${name} is not declared`).toBeDefined();
    const required = [...(declared?.requiredAttributes ?? [])].sort();
    // The pipeline of the catalog adds others to an operation, and its own check has them.
    const expected: unknown =
      declared?.kind === 'operation' ? expect.arrayContaining(required) : required;
    expect(keysOf(attributes), name).toEqual(expected);
  }
  for (const { scope, metric } of ownMetrics()) {
    const { name, unit } = metric.descriptor;
    const declared = METRICS.find((one) => one.name === name);
    if (declared === undefined) throw new Error(`the metric ${name} is not declared`);
    expect(scope, name).toBe(INSTRUMENTATION_SCOPE_NAME);
    expect(unit, name).toBe(declared.unit);
    expect(metric.dataPointType, name).toBe(POINT_TYPES[declared.instrumentType]);
    if (declared.instrumentType === 'counter') expect(metric).toMatchObject({ isMonotonic: true });
    for (const { attributes } of metric.dataPoints) {
      expect(keysOf(attributes), name).toEqual([...declared.attributes].sort());
    }
  }
  for (const { eventName, severityNumber, attributes, body } of ownLogs()) {
    const declared = LOG_EVENTS.find((event) => event.name === eventName);
    if (declared === undefined) {
      throw new Error(`the log event ${String(eventName)} is not declared`);
    }
    expect(severityNumber, eventName).toBe(SeverityNumber[declared.severity]);
    expect(keysOf(attributes), eventName).toEqual([...declared.attributes].sort());
    // A text in the body would be out of the contract.
    expect(body, eventName).toBeUndefined();
  }
}

/** The identifier of an entity, which the contract lets the catalog have. */
const ENTITY_IDENTIFIER_KEYS = new Set([
  'tayzu.catalog.entity.identifier',
  'tayzu.catalog.resource.identifier',
]);

const withoutIdentifiers = (name: string | undefined, attributes: Attributes = {}): Attributes =>
  name?.startsWith('catalog.') === true
    ? Object.fromEntries(
        Object.entries(attributes).filter(([key]) => !ENTITY_IDENTIFIER_KEYS.has(key)),
      )
    : attributes;

/**
 * Every text of every signal, of any package and of the driver of the database. Without `all`, the
 * identifier of an entity is not there when it is where the contract lets it be. It has no times.
 */
export async function exportedText({ all = false } = {}): Promise<string> {
  const exported = harness();
  await exported.forceFlush();
  const visible = all
    ? (_name: unknown, attributes?: Attributes) => attributes
    : withoutIdentifiers;
  return JSON.stringify([
    exported.spanExporter.getFinishedSpans().map(({ name, attributes, events, status }) => ({
      name,
      attributes: visible(name, attributes),
      events: events.map((event) => [event.name, event.attributes]),
      status,
    })),
    exported.metricExporter
      .getMetrics()
      .flatMap(({ scopeMetrics }) => scopeMetrics.flatMap(({ metrics }) => metrics))
      .map(({ descriptor, dataPoints }) => [
        descriptor,
        dataPoints.map(({ attributes }) => attributes),
      ]),
    exported.logExporter.getFinishedLogRecords().map(({ eventName, body, attributes }) => ({
      eventName,
      body,
      attributes: visible(eventName, attributes),
    })),
  ]);
}
