/**
 * Task 10a.2 of `046-azure-deployment-and-first-release` (design D19, Resolved decisions Q95,
 * Q96 and Q99): the daily orphan-marker check reports every tenant whose deletion marker has no
 * deletion request in the workspace.
 *
 * Spec scenario (`specs/platform-deployment/spec.md`, quoted):
 *
 * > #### Scenario: An orphan deletion marker is detected
 * >
 * > - **WHEN** the warning job reports a deletion marker for a tenant with no deletion request
 * >   recorded in the workspace in the last 15 days
 * > - **THEN** the daily orphan-marker check emits a security event for that tenant, a severity 1
 * >   alert fires on it, and the check's own missed or failed runs are alerted
 *
 * This file covers the check's part of the THEN clause: "emits a security event for that
 * tenant". The Sev 1 alert on the event and the alerts on missed and failed runs are IaC
 * (design D11, D19 "Alerts"; the alert tests), and a failed run's signals are task 10a.3's.
 *
 * D19, quoted where it binds this file:
 *
 * - "two fixed KQL texts, with no input interpolated, sent to the Log Analytics query API (...,
 *   timespan `P16D`) ... The first lists the distinct tenant ids of
 *   `catalog.audit.org_deletion_marker_seen` in `AppTraces` over the last 26 hours, the second
 *   those of `catalog.audit.org_deletion_requested` over the last 15 days, both by
 *   `Properties["event.name"]` (Q95). The job subtracts the second set from the first in code".
 * - "one `catalog.security.org_deletion_orphan_marker` (ERROR, `tayzu.tenant.id`) per orphan
 *   tenant, the run counter with its outcome, and one span."
 *
 * The Observability contract: the span `identity.organization.orphan_marker_check` ("one per
 * check run, `INTERNAL`", no required attribute, `error.type` only on failure); the counter
 * `tayzu.identity.orphan_marker_checks` (`{run}`) with exactly
 * `tayzu.identity.orphan_marker_check.outcome` (`completed` | `failed`); the event
 * `catalog.security.org_deletion_orphan_marker` (ERROR) with exactly `tayzu.tenant.id`.
 *
 * Choices this file makes, where the design leaves the form open:
 *
 * - "Distinct" and "subtracts in code": the fake answers duplicate rows anyway, so the job must
 *   collapse them itself (one event per orphan tenant, never one per row).
 * - Each query projects the tenant id into the column `tenantId`, read from
 *   `Properties["tayzu.tenant.id"]` (the warning job's and the deletion request's attribute), so
 *   the fake's body (`__fixtures__/log-analytics-query.ts`) carries one `tenantId` column.
 * - Each text starts with `AppTraces`, filters with `==` on the event name (an exact match, not
 *   `has` or `contains`), and bounds `TimeGenerated` with `ago(26h)` or `ago(15d)`.
 * - "No input interpolated": two runs over different data send byte-identical texts, and no
 *   tenant id ever appears in a text.
 * - Tenant ids are in the platform's format, `^[A-Za-z0-9_-]{1,64}$` (`packages/catalog`'s
 *   `context.ts`, `src/config.ts`, `scripts/cancel-org-deletion.ts`): a dashed UUID and a
 *   32-character Better Auth style id. Hostile bodies are task 10a.3's.
 *
 * ## Production symbols expected
 *
 * ```ts
 * // apps/api/scripts/orphan-marker-check-job.ts
 * export interface OrphanMarkerQueryClient {
 *   // Sends one KQL text to the workspace's query API with `timespan` (ISO 8601 duration) and
 *   // resolves to the API's JSON body, as `response.json()` gives it (untrusted).
 *   query(kql: string, timespan: string): Promise<unknown>;
 * }
 * export interface RunOrphanMarkerCheckOptions {
 *   readonly queryClient: OrphanMarkerQueryClient;
 *   // Forwarded to `runScript` (its final flush), as the other jobs' `telemetry` option.
 *   readonly telemetry?: Telemetry;
 * }
 * // One check run: one span, the two queries, one event per orphan tenant, the counter.
 * export function runOrphanMarkerCheck(options: RunOrphanMarkerCheckOptions): Promise<unknown>;
 * ```
 *
 * ## Why this fails right now
 *
 * `scripts/orphan-marker-check-job.ts` does not exist, so this file cannot load the module under
 * test; that module is the behaviour.
 */
// Load-bearing import order (design D1 of `043`): the telemetry harness registers before
// `../scripts/orphan-marker-check-job.js` (and `@tayzu/auth`, which it loads) obtains its logger,
// tracer and meter.
import { registration, type TelemetryTestHarness } from './__fixtures__/link-telemetry.js';
import { randomBytes, randomUUID } from 'node:crypto';

import { api } from '@opentelemetry/sdk-node';
import { beforeEach, describe, expect, it } from 'vitest';

import { runOrphanMarkerCheck } from '../scripts/orphan-marker-check-job.js';
import {
  createFakeQueryClient,
  DELETION_REQUESTED_EVENT,
  MARKER_SEEN_EVENT,
  type FakeLogAnalyticsData,
  type LogAnalyticsQueryCall,
} from './__fixtures__/log-analytics-query.js';
import type { Telemetry } from './telemetry.js';

const ORPHAN_EVENT = 'catalog.security.org_deletion_orphan_marker';
const CHECK_SPAN = 'identity.organization.orphan_marker_check';
const CHECKS_METRIC = 'tayzu.identity.orphan_marker_checks';
const CHECK_OUTCOME = 'tayzu.identity.orphan_marker_check.outcome';
const TENANT_ATTRIBUTE = 'tayzu.tenant.id';

/** `SeverityNumber.ERROR` of `@opentelemetry/api-logs`. */
const SEVERITY_NUMBER_ERROR = 17;

/** The platform's tenant-id format (`packages/catalog/src/domain/context.ts`). */
const TENANT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** A dashed UUID. */
function uuidTenantId(): string {
  return randomUUID();
}

/** A 32-character alphanumeric id, the shape of a Better Auth organization id. */
function alphanumericTenantId(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return [...randomBytes(32)].map((byte) => alphabet[byte % alphabet.length]).join('');
}

function registeredHarness(): TelemetryTestHarness {
  if ('error' in registration) {
    throw new Error(`createTelemetryTestHarness() failed: ${String(registration.error)}`, {
      cause: registration.error,
    });
  }
  return registration.harness;
}

/** `runScript`'s final flush: the harness's, so no SDK starts. */
function harnessTelemetry(harness: TelemetryTestHarness): Telemetry {
  return { shutdown: () => harness.forceFlush() };
}

// ---------------------------------------------------------------------------
// Telemetry reads.

interface Point {
  readonly value: number;
  readonly unit: string;
  readonly attributes: Readonly<Record<string, unknown>>;
}

/** Every data point of `name` exported so far (a counter's SUM points). */
function points(harness: TelemetryTestHarness, name: string): Point[] {
  const collected: Point[] = [];
  for (const resourceMetrics of harness.metricExporter.getMetrics()) {
    for (const scopeMetrics of resourceMetrics.scopeMetrics) {
      for (const metric of scopeMetrics.metrics) {
        if (metric.descriptor.name !== name) continue;
        for (const point of metric.dataPoints) {
          collected.push({
            value: Number(point.value),
            unit: metric.descriptor.unit,
            attributes: point.attributes,
          });
        }
      }
    }
  }
  return collected;
}

function total(list: readonly Point[]): number {
  return list.reduce((sum, point) => sum + point.value, 0);
}

function spansNamed(harness: TelemetryTestHarness, name: string) {
  return harness.spanExporter.getFinishedSpans().filter((span) => span.name === name);
}

function logRecords(harness: TelemetryTestHarness, name: string) {
  return harness.logExporter.getFinishedLogRecords().filter((record) => record.eventName === name);
}

/** The tenant id of each orphan event, in emission order. */
function orphanTenants(harness: TelemetryTestHarness): unknown[] {
  return logRecords(harness, ORPHAN_EVENT).map((record) => record.attributes[TENANT_ATTRIBUTE]);
}

function stringsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  return [];
}

/** Every log record, of any name, that carries `tenantId` in an attribute or its body. */
function logRecordsCarrying(harness: TelemetryTestHarness, tenantId: string): string[] {
  return harness.logExporter
    .getFinishedLogRecords()
    .filter((record) =>
      [
        ...stringsIn(record.body),
        ...Object.values(record.attributes).flatMap((value) => stringsIn(value)),
      ].some((text) => text.includes(tenantId)),
    )
    .map((record) => record.eventName ?? '(no event name)');
}

// ---------------------------------------------------------------------------
// Runs and query texts.

async function runCheck(
  harness: TelemetryTestHarness,
  data: FakeLogAnalyticsData,
): Promise<LogAnalyticsQueryCall[]> {
  const queryClient = createFakeQueryClient(data);
  await runOrphanMarkerCheck({ queryClient, telemetry: harnessTelemetry(harness) });
  await harness.forceFlush();
  return queryClient.calls;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** `Properties["<key>"]`, optionally inside `tostring(...)`, either quote style. */
function propertyPattern(key: string): string {
  return `(?:tostring\\(\\s*)?Properties\\[\\s*["']${escapeRegExp(key)}["']\\s*\\](?:\\s*\\))?`;
}

/** An exact (`==`) match of `Properties["event.name"]` against `eventName`. */
function eventNameFilter(eventName: string): RegExp {
  return new RegExp(`${propertyPattern('event.name')}\\s*==\\s*["']${escapeRegExp(eventName)}["']`);
}

/** The tenant id projected into the `tenantId` column from `Properties["tayzu.tenant.id"]`. */
const TENANT_PROJECTION = new RegExp(`\\btenantId\\s*=\\s*${propertyPattern(TENANT_ATTRIBUTE)}`);

const READS_APP_TRACES = /^\s*AppTraces\b/;
const LAST_26_HOURS = /\bTimeGenerated\s*>=?\s*ago\(\s*26h\s*\)/;
const LAST_15_DAYS = /\bTimeGenerated\s*>=?\s*ago\(\s*15d\s*\)/;
const ANY_26_HOURS = /\bago\(\s*26h\s*\)/;
const ANY_15_DAYS = /\bago\(\s*15d\s*\)/;

/** The one call whose text names `eventName`. */
function callNaming(calls: readonly LogAnalyticsQueryCall[], eventName: string) {
  const matching = calls.filter((call) => call.kql.includes(eventName));
  expect(matching, `exactly one query names ${eventName}`).toHaveLength(1);
  return matching[0] as LogAnalyticsQueryCall;
}

describe('orphan-marker-check-job: An orphan deletion marker is detected (046 task 10a.2)', () => {
  let harness: TelemetryTestHarness;

  beforeEach(async () => {
    harness = registeredHarness();
    await harness.reset();
  });

  it('emits one catalog.security.org_deletion_orphan_marker per tenant whose marker has no request, duplicates collapsed, and none for a tenant with a request', async () => {
    // GIVEN two tenants whose markers have no request (one of them reported twice), a tenant
    // whose marker has a request (reported twice on both sides), and a tenant with a request
    // and no marker.
    const orphanA = uuidTenantId();
    const orphanB = alphanumericTenantId();
    const requested = uuidTenantId();
    const requestOnly = alphanumericTenantId();
    for (const tenantId of [orphanA, orphanB, requested, requestOnly]) {
      expect(tenantId).toMatch(TENANT_ID_PATTERN);
    }

    // WHEN the check runs
    await runCheck(harness, {
      markerSeen: [orphanA, requested, orphanB, orphanA, requested],
      deletionRequested: [requestOnly, requested, requested],
    });

    // THEN one event per orphan tenant, each ERROR with the tenant id alone
    const events = logRecords(harness, ORPHAN_EVENT);
    expect(orphanTenants(harness).toSorted()).toEqual([orphanA, orphanB].toSorted());
    for (const record of events) {
      expect(record.severityText, 'severity text').toBe('ERROR');
      expect(record.severityNumber, 'severity number').toBe(SEVERITY_NUMBER_ERROR);
      expect(Object.keys(record.attributes), 'the tenant id alone').toEqual([TENANT_ATTRIBUTE]);
    }

    // AND no event, of any name, for the tenant whose marker has a request, nor for the tenant
    // with a request only
    expect(logRecordsCarrying(harness, requested), 'tenant with a request').toEqual([]);
    expect(logRecordsCarrying(harness, requestOnly), 'tenant with a request only').toEqual([]);
  });

  it('records the completed outcome on tayzu.identity.orphan_marker_checks', async () => {
    await runCheck(harness, {
      markerSeen: [uuidTenantId()],
      deletionRequested: [],
    });

    const checks = points(harness, CHECKS_METRIC);
    expect(total(checks), 'one run counted').toBe(1);
    for (const point of checks) {
      expect(point.unit, 'unit').toBe('{run}');
      expect(point.attributes, 'the outcome alone').toEqual({ [CHECK_OUTCOME]: 'completed' });
    }
  });

  it('records one identity.organization.orphan_marker_check span per run', async () => {
    const orphan = uuidTenantId();
    const data: FakeLogAnalyticsData = { markerSeen: [orphan, orphan], deletionRequested: [] };

    await runCheck(harness, data);
    expect(spansNamed(harness, CHECK_SPAN), 'after one run').toHaveLength(1);

    await runCheck(harness, data);
    const spans = spansNamed(harness, CHECK_SPAN);
    expect(spans, 'after two runs').toHaveLength(2);
    for (const span of spans) {
      expect(span.kind, 'INTERNAL').toBe(api.SpanKind.INTERNAL);
      expect(span.status.code, 'not failed').not.toBe(api.SpanStatusCode.ERROR);
      expect(span.attributes, 'no required attribute, no error.type').toEqual({});
      expect(span.events, 'no exception event').toEqual([]);
    }
    expect(total(points(harness, CHECKS_METRIC)), 'two runs counted').toBe(2);
    expect(points(harness, CHECKS_METRIC).map((point) => point.attributes)).not.toContainEqual({
      [CHECK_OUTCOME]: 'failed',
    });
  });

  it('emits no event when every marker has a request, and the run still completes', async () => {
    const tenantA = uuidTenantId();
    const tenantB = alphanumericTenantId();

    await runCheck(harness, {
      markerSeen: [tenantA, tenantB],
      deletionRequested: [tenantB, tenantA],
    });

    expect(logRecords(harness, ORPHAN_EVENT), 'no orphan').toEqual([]);
    expect(spansNamed(harness, CHECK_SPAN)).toHaveLength(1);
    expect(points(harness, CHECKS_METRIC).map((point) => point.attributes)).toEqual([
      { [CHECK_OUTCOME]: 'completed' },
    ]);
  });

  it('sends the two fixed query texts over AppTraces by Properties["event.name"], timespan P16D', async () => {
    const calls = await runCheck(harness, {
      markerSeen: [uuidTenantId()],
      deletionRequested: [uuidTenantId()],
    });

    expect(calls, 'two queries per run').toHaveLength(2);
    for (const call of calls) {
      expect(call.timespan, 'timespan').toBe('P16D');
      expect(call.kql, 'reads AppTraces').toMatch(READS_APP_TRACES);
      expect(call.kql, 'projects the tenant id').toMatch(TENANT_PROJECTION);
    }

    // The markers the warning job saw in the last 26 hours.
    const markers = callNaming(calls, MARKER_SEEN_EVENT);
    expect(markers.kql).toMatch(eventNameFilter(MARKER_SEEN_EVENT));
    expect(markers.kql).toMatch(LAST_26_HOURS);
    expect(markers.kql).not.toMatch(ANY_15_DAYS);
    expect(markers.kql).not.toContain(DELETION_REQUESTED_EVENT);

    // The deletion requests of the last 15 days.
    const requests = callNaming(calls, DELETION_REQUESTED_EVENT);
    expect(requests.kql).toMatch(eventNameFilter(DELETION_REQUESTED_EVENT));
    expect(requests.kql).toMatch(LAST_15_DAYS);
    expect(requests.kql).not.toMatch(ANY_26_HOURS);
    expect(requests.kql).not.toContain(MARKER_SEEN_EVENT);
  });

  it('sends exactly the same query texts on every run, whatever the data', async () => {
    const firstData: FakeLogAnalyticsData = {
      markerSeen: [uuidTenantId(), alphanumericTenantId()],
      deletionRequested: [uuidTenantId()],
    };
    const secondData: FakeLogAnalyticsData = { markerSeen: [], deletionRequested: [] };
    const thirdOrphan = alphanumericTenantId();
    const thirdData: FakeLogAnalyticsData = {
      markerSeen: [thirdOrphan, thirdOrphan],
      deletionRequested: [uuidTenantId(), uuidTenantId()],
    };

    const texts = async (data: FakeLogAnalyticsData) =>
      (await runCheck(harness, data)).map((call) => `${call.timespan}\n${call.kql}`).toSorted();

    const first = await texts(firstData);
    const second = await texts(secondData);
    const third = await texts(thirdData);
    expect(first).toHaveLength(2);
    expect(second, 'second run').toEqual(first);
    expect(third, 'third run').toEqual(first);

    // No tenant id of any run reaches a text.
    const tenantIds = [firstData, secondData, thirdData].flatMap((data) => [
      ...data.markerSeen,
      ...data.deletionRequested,
    ]);
    for (const text of first) {
      for (const tenantId of tenantIds) expect(text).not.toContain(tenantId);
    }
  });
});
