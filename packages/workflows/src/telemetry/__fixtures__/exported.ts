/**
 * What the process exported since the last reset, for `otel-smoke-check` (006 task 10.3). Import this
 * file first: it registers the telemetry before `../contract.js` and the worker create their instruments.
 */
import {
  registration,
  type TelemetryTestHarness,
} from '../../../../catalog/src/service/__fixtures__/registered-harness.js';

import { isSpanContextValid, propagation, trace } from '@opentelemetry/api';
import { SeverityNumber } from '@opentelemetry/api-logs';
import { expect } from 'vitest';

import { INSTRUMENTATION_SCOPE_NAME, LOG_EVENTS, METRICS, SPANS } from '../contract.js';

type Attributes = Readonly<Record<string, unknown>>;
type Span = ReturnType<TelemetryTestHarness['spanExporter']['getFinishedSpans']>[number];

const TRACE_PARENT = 'traceparent';

// The harness has no propagator. This one writes the W3C header, as the SDK of the process does.
propagation.setGlobalPropagator({
  inject(context, carrier, setter) {
    const span = trace.getSpanContext(context);
    if (span === undefined || !isSpanContextValid(span)) return;
    setter.set(carrier, TRACE_PARENT, `00-${span.traceId}-${span.spanId}-01`);
  },
  extract: (context) => context,
  fields: () => [TRACE_PARENT],
});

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

/** Of this package: by its scope, or by its name when another scope uses it. */
const isOwn = (scope: string, name = ''): boolean =>
  scope === INSTRUMENTATION_SCOPE_NAME ||
  /^(?:tayzu\.workflows|workflows|workflowSecrets|workflowInputs|catalog\.security\.workflow_\w+$)/.test(
    name,
  );

const ownSpans = (): Span[] =>
  harness()
    .spanExporter.getFinishedSpans()
    .filter(({ name, instrumentationScope }) => isOwn(instrumentationScope.name, name));

const ownMetrics = () =>
  harness()
    .metricExporter.getMetrics()
    .flatMap(({ scopeMetrics }) => scopeMetrics)
    .flatMap(({ scope, metrics }) => metrics.map((metric) => ({ scope: scope.name, metric })))
    .filter(({ scope, metric }) => isOwn(scope, metric.descriptor.name));

const ownLogs = () =>
  [...harness().logExporter.getFinishedLogRecords()].filter(({ eventName, instrumentationScope }) =>
    isOwn(instrumentationScope.name, eventName),
  );

/** The spans with this name, in the order in which they ended. */
export const finished = (name: string): Span[] => ownSpans().filter((span) => span.name === name);

export const spans = (name: string): Attributes[] =>
  finished(name).map(({ attributes }) => attributes);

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

/** The sum of a counter for each value of `keys`, joined, without those that are zero. */
export async function sumBy(
  name: string,
  ...keys: readonly string[]
): Promise<Record<string, number>> {
  const sums: Record<string, number> = {};
  for (const { attributes, value } of await points(name)) {
    const group = keys.map((key) => String(attributes[key])).join(' ');
    if (value !== 0) sums[group] = (sums[group] ?? 0) + Number(value);
  }
  return sums;
}

const unique = (names: readonly string[]): string[] => [...new Set(names)].sort();

/** The names of every signal of this package, once each. */
export async function exportedNames() {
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
const ENTITY_IDENTIFIER_KEYS = [
  'tayzu.catalog.entity.identifier',
  'tayzu.catalog.resource.identifier',
];

const visible = (name: string | undefined, attributes: Attributes = {}): Attributes =>
  name?.startsWith('catalog.') === true
    ? Object.fromEntries(
        Object.entries(attributes).filter(([key]) => !ENTITY_IDENTIFIER_KEYS.includes(key)),
      )
    : attributes;

/**
 * Every text of every signal, of any package and of the driver of the database, without the
 * identifier of an entity where the contract lets it be.
 */
export async function exportedText(): Promise<string> {
  const { spanExporter, metricExporter, logExporter } = harness();
  await harness().forceFlush();
  return JSON.stringify([
    spanExporter.getFinishedSpans().map(({ name, attributes, events, status, links }) => ({
      name,
      attributes: visible(name, attributes),
      events: events.map((event) => [event.name, event.attributes]),
      links: links.map((one) => one.attributes),
      status,
    })),
    metricExporter
      .getMetrics()
      .flatMap(({ scopeMetrics }) => scopeMetrics.flatMap(({ metrics }) => metrics))
      .map(({ descriptor, dataPoints }) => [
        descriptor,
        dataPoints.map(({ attributes }) => attributes),
      ]),
    logExporter.getFinishedLogRecords().map(({ eventName, body, attributes }) => ({
      eventName,
      body,
      attributes: visible(eventName, attributes),
    })),
  ]);
}
