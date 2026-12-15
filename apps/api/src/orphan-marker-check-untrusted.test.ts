/**
 * Task 10a.3 of `046-azure-deployment-and-first-release` (design D19, Resolved decisions Q96 and
 * Q99): the orphan-marker check treats the Log Analytics answer as untrusted, and a failed query
 * is contained. This file sits beside `orphan-marker-check-job.test.ts` (task 10a.2, frozen).
 *
 * D19, quoted where it binds this file:
 *
 * - Queries: "two fixed KQL texts, with no input interpolated, sent to the Log Analytics query API
 *   (`https://api.loganalytics.azure.com/v1/workspaces/<id>/query`, timespan `P16D`) with a token
 *   for `https://api.loganalytics.azure.com/.default`".
 * - Output: "A failed query records `failed` and the job exits non-zero."
 * - Untrusted response: "the body is parsed into null-prototype objects, `__proto__`,
 *   `constructor` and `prototype` are rejected at every depth, the row count is capped at 10 000
 *   and every tenant id is checked against the tenant-id format before any event is emitted; no
 *   response text, workspace id or token reaches a signal or an error."
 *
 * The Observability contract: the span `identity.organization.orphan_marker_check` (`INTERNAL`,
 * no required attribute, conditional `error.type` `query_failed` on failure); the counter
 * `tayzu.identity.orphan_marker_checks` with exactly `tayzu.identity.orphan_marker_check.outcome`
 * (`completed` | `failed`); the event `catalog.security.org_deletion_orphan_marker`.
 *
 * Choices this file makes, where the design leaves the form open:
 *
 * - "Exits non-zero": like every other job (`runPruneRateLimit`, `runPurgeWarning`), the run
 *   function rejects and the entry point (`main`, task 10a.4) sets `process.exitCode = 1`. So a
 *   failed run here is a rejected `runOrphanMarkerCheck`, with exactly one span, failed with
 *   `error.type` `query_failed` (its only attributes), exactly one counter point `failed`, and no
 *   orphan event at all.
 * - Every rule refusal (a forbidden key, the row cap, a tenant id out of format, a body of the
 *   wrong shape) is a failed query: the contract has one failure value, `query_failed`.
 * - The rules hold on two seams. `createLogAnalyticsQueryClient` (new here) owns the HTTP part:
 *   POST, bearer token, timeout, non-2xx, JSON parsing into null-prototype objects with the three
 *   keys refused at every depth. The job's table reader owns the rest, and it refuses the three
 *   keys too, because `OrphanMarkerQueryClient.query` resolves to `unknown` (the 10a.2 fake, or
 *   any client): the hostile-body cases run through both seams.
 * - "Before any event": the bad row is the last one, after valid orphan rows, and the hostile
 *   answer is tried in either query, so emitting the valid orphans first, or reading the request
 *   answer lazily, would show.
 * - The row cap: 10 000 rows in one answer complete, 10 001 rows in either answer fail. Whether
 *   the cap counts per answer or across both is left open (the 10 000 case pairs with an empty
 *   answer); it counts rows, not distinct ids (the rows repeat one id).
 * - The tenant-id format is the platform's, `^[A-Za-z0-9_-]{1,64}$`: 64 characters pass, 65 fail.
 * - The client also sends `Content-Type: application/json`: the query API reads a JSON body, and
 *   a bare string body would go out as `text/plain`.
 * - Leaks are checked with unique marker values in every hostile payload, network error, token
 *   and workspace id, searched in every exported span (name, attributes, status, events, links),
 *   log record (event name, body, attributes), metric (descriptor, point attributes) and in the
 *   rejection (message, stack, `cause` and every own property, recursively).
 *
 * ## Production symbols expected
 *
 * ```ts
 * // apps/api/scripts/orphan-marker-check-job.ts (beside 10a.2's symbols)
 * export interface LogAnalyticsQueryClientOptions {
 *   readonly workspaceId: string; // the workspace's customer id (ORPHAN_CHECK_WORKSPACE_ID)
 *   readonly getToken: () => Promise<string>; // 10a.4 wires it to @azure/identity
 *   readonly fetch: typeof globalThis.fetch;
 *   readonly timeoutMs: number;
 * }
 * export function createLogAnalyticsQueryClient(
 *   options: LogAnalyticsQueryClientOptions,
 * ): OrphanMarkerQueryClient;
 * ```
 *
 * ## Why this fails right now
 *
 * `createLogAnalyticsQueryClient` does not exist yet (the client seam is missing), and the 10a.2
 * job's reader does not apply the rules: it skips non-string cells, accepts any row count and any
 * string as a tenant id, ignores forbidden keys, and fails a malformed body with `error.type`
 * `internal` instead of `query_failed`, recording no `failed` outcome.
 */
// Load-bearing import order (design D1 of `043`): the telemetry harness registers before
// `../scripts/orphan-marker-check-job.js` (and `@tayzu/auth`, which it loads) obtains its logger,
// tracer and meter.
import { registration, type TelemetryTestHarness } from './__fixtures__/link-telemetry.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

import { api } from '@opentelemetry/sdk-node';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  createLogAnalyticsQueryClient,
  runOrphanMarkerCheck,
  type OrphanMarkerQueryClient,
} from '../scripts/orphan-marker-check-job.js';
import {
  answerText,
  createFakeFetch,
  hangUntilAborted,
  routeByQuery,
  type FakeFetch,
  type FetchResponder,
} from './__fixtures__/log-analytics-fetch.js';
import {
  DELETION_REQUESTED_EVENT,
  logAnalyticsBody,
  MARKER_SEEN_EVENT,
  TENANT_COLUMN,
} from './__fixtures__/log-analytics-query.js';
import type { Telemetry } from './telemetry.js';

const ORPHAN_EVENT = 'catalog.security.org_deletion_orphan_marker';
const CHECK_SPAN = 'identity.organization.orphan_marker_check';
const CHECKS_METRIC = 'tayzu.identity.orphan_marker_checks';
const CHECK_OUTCOME = 'tayzu.identity.orphan_marker_check.outcome';
const TENANT_ATTRIBUTE = 'tayzu.tenant.id';

const QUERY_URL_PREFIX = 'https://api.loganalytics.azure.com/v1/workspaces/';
const ROW_CAP = 10_000;
const TENANT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** The client timeout of every case that is not about the timeout. */
const RELAXED_TIMEOUT_MS = 5_000;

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
// Secrets and markers: every value that must never reach a signal or an error.

interface Secrets {
  readonly workspaceId: string;
  readonly token: string;
  readonly markers: string[];
  /**
   * A fresh marker, recorded for the leak checks. It is in the tenant-id format, so a marker can
   * also stand for a valid orphan tenant id that a failed run must never report.
   */
  marker(label: string): string;
}

function newSecrets(): Secrets {
  const markers: string[] = [];
  return {
    workspaceId: randomUUID(),
    token: `test-token-${randomBytes(16).toString('hex')}`,
    markers,
    marker(label: string): string {
      const value = `MARKER_${label}_${randomBytes(6).toString('hex')}`;
      markers.push(value);
      return value;
    },
  };
}

/** A tenant id in the platform format that is not a marker (a completed run may report it). */
function validTenantId(): string {
  return randomUUID();
}

// ---------------------------------------------------------------------------
// Bodies. Hostile keys are own properties, as `JSON.parse` (and so `response.json()`) yields them;
// every body reaches the job as JSON text (HTTP) or as `JSON.parse` of that text (the seam).

/** An object with `entries` as own enumerable properties, in order, `__proto__` included. */
function own(entries: readonly (readonly [string, unknown])[]): Record<string, unknown> {
  const target: Record<string, unknown> = {};
  for (const [key, value] of entries) {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return target;
}

const TENANT_COLUMNS: readonly unknown[] = [{ name: TENANT_COLUMN, type: 'string' }];

function table(rows: readonly unknown[], columns: readonly unknown[] = TENANT_COLUMNS) {
  return own([
    ['name', 'PrimaryResult'],
    ['columns', columns],
    ['rows', rows],
  ]);
}

function tenantRows(ids: readonly unknown[]): unknown[][] {
  return ids.map((id) => [id]);
}

/** A well-formed body with arbitrary `rows` under the one `tenantId` column. */
function logAnalyticsBodyWithRows(rows: readonly unknown[][]): unknown {
  return { tables: [table(rows)] };
}

/** A well-formed answer's JSON text, one row per id. */
function wellFormedText(ids: readonly string[]): string {
  return JSON.stringify(logAnalyticsBody(ids));
}

interface HostileBodyCase {
  readonly name: string;
  /** The forbidden key the body carries, for a sanity check on the JSON text. */
  readonly key?: string;
  /** A hostile body whose naive reading reports `ids` as orphans; `m` is a marker. */
  readonly build: (ids: readonly string[], m: string) => unknown;
}

/** `__proto__`, `constructor` and `prototype`, nested at several depths. */
const FORBIDDEN_KEY_CASES: readonly HostileBodyCase[] = [
  {
    name: '__proto__ beside tables, at the top level',
    key: '__proto__',
    build: (ids, m) =>
      own([
        ['tables', [table(tenantRows(ids))]],
        ['__proto__', { polluted: m }],
      ]),
  },
  {
    name: '__proto__ carrying the tables, at the top level',
    key: '__proto__',
    build: (ids) => own([['__proto__', { tables: [table(tenantRows(ids))] }]]),
  },
  {
    name: 'constructor.prototype at the top level',
    key: 'constructor',
    build: (ids, m) =>
      own([
        ['constructor', { prototype: { polluted: m } }],
        ['tables', [table(tenantRows(ids))]],
      ]),
  },
  {
    name: 'prototype on the table',
    key: 'prototype',
    build: (ids, m) => ({
      tables: [
        own([
          ['name', 'PrimaryResult'],
          ['columns', TENANT_COLUMNS],
          ['rows', tenantRows(ids)],
          ['prototype', m],
        ]),
      ],
    }),
  },
  {
    name: '__proto__ on the tenantId column',
    key: '__proto__',
    build: (ids, m) => ({
      tables: [
        table(tenantRows(ids), [
          own([
            ['name', TENANT_COLUMN],
            ['type', 'string'],
            ['__proto__', { name: m }],
          ]),
        ]),
      ],
    }),
  },
  {
    name: 'constructor inside a dynamic cell of every row',
    key: 'constructor',
    build: (ids, m) => ({
      tables: [
        table(
          ids.map((id) => [id, { detail: { constructor: { name: m } } }]),
          [
            { name: TENANT_COLUMN, type: 'string' },
            { name: 'detail', type: 'dynamic' },
          ],
        ),
      ],
    }),
  },
  {
    name: 'prototype deep in a branch the job does not read',
    key: 'prototype',
    build: (ids, m) => ({
      tables: [table(tenantRows(ids))],
      statistics: { query: { steps: [{ detail: { prototype: { polluted: m } } }] } },
    }),
  },
  {
    name: '__proto__ inside a second table',
    key: '__proto__',
    build: (ids, m) => ({
      tables: [
        table(tenantRows(ids)),
        own([
          ['name', 'Extra'],
          ['columns', []],
          ['rows', []],
          ['meta', own([['__proto__', m]])],
        ]),
      ],
    }),
  },
];

/** Bodies of the wrong shape: an invalid body. */
const SHAPE_CASES: readonly HostileBodyCase[] = [
  { name: 'a body without tables', build: (_ids, m) => ({ error: { code: m, message: m } }) },
  { name: 'an empty tables array', build: () => ({ tables: [] }) },
  { name: 'tables that is not an array', build: (ids) => ({ tables: { PrimaryResult: ids } }) },
  {
    name: 'a table without the tenantId column',
    build: (ids, m) => ({ tables: [table(tenantRows(ids), [{ name: m, type: 'string' }])] }),
  },
  {
    name: 'a table without rows',
    build: () => ({
      tables: [
        own([
          ['name', 'PrimaryResult'],
          ['columns', TENANT_COLUMNS],
        ]),
      ],
    }),
  },
  { name: 'a body that is a JSON string', build: (_ids, m) => m },
  { name: 'a null body', build: () => null },
];

interface BadTenantCase {
  readonly name: string;
  readonly value: (m: string) => unknown;
}

/** Tenant ids out of `^[A-Za-z0-9_-]{1,64}$`. */
const BAD_TENANT_CASES: readonly BadTenantCase[] = [
  { name: 'a tenant id with a space', value: (m) => `${m} x` },
  { name: 'a tenant id of 65 characters', value: (m) => m.padEnd(65, 'a') },
  { name: 'a numeric tenant id', value: () => 4242 },
  { name: 'an object tenant id', value: (m) => ({ id: m }) },
  { name: 'a null tenant id', value: () => null },
  { name: 'an empty tenant id', value: () => '' },
];

// ---------------------------------------------------------------------------
// Query clients: the `unknown` seam and the HTTP client over a fake fetch.

type Via = 'the query client seam' | 'the HTTP client';
const VIAS: readonly Via[] = ['the query client seam', 'the HTTP client'];

type Position = 'the marker answer' | 'the request answer';
const POSITIONS: readonly Position[] = ['the marker answer', 'the request answer'];

/** A query client answering `JSON.parse` of each text, routed as `createFakeQueryClient`. */
function seamClient(markerSeen: string, deletionRequested: string): OrphanMarkerQueryClient {
  return {
    query(kql: string): Promise<unknown> {
      const marker = kql.includes(MARKER_SEEN_EVENT);
      const requested = kql.includes(DELETION_REQUESTED_EVENT);
      if (marker && !requested) return Promise.resolve(JSON.parse(markerSeen) as unknown);
      if (requested && !marker) return Promise.resolve(JSON.parse(deletionRequested) as unknown);
      return Promise.reject(new Error('seam client: the text names neither or both events'));
    },
  };
}

interface HttpClient {
  readonly client: OrphanMarkerQueryClient;
  readonly fake: FakeFetch;
}

function httpClient(
  secrets: Secrets,
  responders: { readonly markerSeen: FetchResponder; readonly deletionRequested: FetchResponder },
  options: { readonly timeoutMs?: number; readonly getToken?: () => Promise<string> } = {},
): HttpClient {
  const fake = createFakeFetch(routeByQuery(responders));
  const client = createLogAnalyticsQueryClient({
    workspaceId: secrets.workspaceId,
    getToken: options.getToken ?? (() => Promise.resolve(secrets.token)),
    fetch: fake.fetch,
    timeoutMs: options.timeoutMs ?? RELAXED_TIMEOUT_MS,
  });
  return { client, fake };
}

/** A client of either seam answering the two JSON texts with 200. */
function clientFor(
  via: Via,
  secrets: Secrets,
  markerSeen: string,
  deletionRequested: string,
): OrphanMarkerQueryClient {
  if (via === 'the query client seam') return seamClient(markerSeen, deletionRequested);
  return httpClient(secrets, {
    markerSeen: () => answerText(200, markerSeen),
    deletionRequested: () => answerText(200, deletionRequested),
  }).client;
}

/**
 * The two answers of a run where `hostile` sits at `position`. Every id is a marker: the other
 * answer is well-formed, and the marker answer always holds orphans a naive run would report.
 */
function placeHostile(
  secrets: Secrets,
  position: Position,
  hostile: (ids: readonly string[]) => string,
): { readonly markerSeen: string; readonly deletionRequested: string } {
  const orphans = [secrets.marker('orphan_a'), secrets.marker('orphan_b')];
  if (position === 'the marker answer') {
    return { markerSeen: hostile(orphans), deletionRequested: wellFormedText([]) };
  }
  return {
    markerSeen: wellFormedText(orphans),
    deletionRequested: hostile([secrets.marker('requested')]),
  };
}

// ---------------------------------------------------------------------------
// Telemetry reads and leak checks.

interface Point {
  readonly value: number;
  readonly attributes: Readonly<Record<string, unknown>>;
}

function points(harness: TelemetryTestHarness, name: string): Point[] {
  const collected: Point[] = [];
  for (const resourceMetrics of harness.metricExporter.getMetrics()) {
    for (const scopeMetrics of resourceMetrics.scopeMetrics) {
      for (const metric of scopeMetrics.metrics) {
        if (metric.descriptor.name !== name) continue;
        for (const point of metric.dataPoints) {
          collected.push({ value: Number(point.value), attributes: point.attributes });
        }
      }
    }
  }
  return collected;
}

function spansNamed(harness: TelemetryTestHarness, name: string) {
  return harness.spanExporter.getFinishedSpans().filter((span) => span.name === name);
}

function logRecords(harness: TelemetryTestHarness, name: string) {
  return harness.logExporter.getFinishedLogRecords().filter((record) => record.eventName === name);
}

/** Every string, number and property key reachable from `value`, errors' messages and stacks too. */
function collectStrings(value: unknown, out: string[], seen: Set<object> = new Set()): string[] {
  if (typeof value === 'string') {
    out.push(value);
    return out;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    out.push(String(value));
    return out;
  }
  if (typeof value !== 'object' || value === null || seen.has(value)) return out;
  seen.add(value);
  if (value instanceof Error) {
    out.push(value.name, value.message, value.stack ?? '', String(value));
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === 'string') out.push(key);
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor !== undefined && 'value' in descriptor) {
      collectStrings(descriptor.value, out, seen);
    }
  }
  return out;
}

/** Every text of every exported span, log record and metric so far. */
function exportedTexts(harness: TelemetryTestHarness): string[] {
  const out: string[] = [];
  for (const span of harness.spanExporter.getFinishedSpans()) {
    collectStrings(
      {
        name: span.name,
        attributes: span.attributes,
        status: span.status,
        events: span.events.map((event) => ({ name: event.name, attributes: event.attributes })),
        links: span.links.map((link) => link.attributes),
      },
      out,
    );
  }
  for (const record of harness.logExporter.getFinishedLogRecords()) {
    collectStrings(
      {
        eventName: record.eventName,
        body: record.body,
        attributes: record.attributes,
        severityText: record.severityText,
      },
      out,
    );
  }
  for (const resourceMetrics of harness.metricExporter.getMetrics()) {
    for (const scopeMetrics of resourceMetrics.scopeMetrics) {
      for (const metric of scopeMetrics.metrics) {
        collectStrings(
          {
            descriptor: metric.descriptor,
            points: metric.dataPoints.map((point) => point.attributes),
          },
          out,
        );
      }
    }
  }
  return out;
}

/** The secrets of `secrets` found in `texts`, labelled. */
function leaks(texts: readonly string[], secrets: Secrets): string[] {
  const needles: [string, string][] = [
    ['workspace id', secrets.workspaceId],
    ['token', secrets.token],
    ...secrets.markers.map((marker): [string, string] => ['response text', marker]),
  ];
  return needles
    .filter(([, needle]) => texts.some((text) => text.includes(needle)))
    .map(([label, needle]) => `${label}: ${needle}`);
}

// ---------------------------------------------------------------------------
// Runs.

type Settled = { readonly settled: 'resolved' } | { readonly settled: 'rejected'; error: unknown };

async function settle(promise: Promise<unknown>): Promise<Settled> {
  return promise.then(
    (): Settled => ({ settled: 'resolved' }),
    (error: unknown): Settled => ({ settled: 'rejected', error }),
  );
}

async function run(
  harness: TelemetryTestHarness,
  queryClient: OrphanMarkerQueryClient,
): Promise<Settled> {
  const result = await settle(
    runOrphanMarkerCheck({ queryClient, telemetry: harnessTelemetry(harness) }),
  );
  await harness.forceFlush();
  return result;
}

/**
 * The failed run of D19: the run rejects (the entry point's non-zero exit); one span, ERROR,
 * `error.type` `query_failed` and nothing else; one counter point `failed`; no orphan event; no
 * secret in any exported signal or in the rejection.
 */
async function expectFailedRun(
  harness: TelemetryTestHarness,
  queryClient: OrphanMarkerQueryClient,
  secrets: Secrets,
): Promise<void> {
  const result = await run(harness, queryClient);
  expect(result.settled, 'the run rejects (non-zero exit)').toBe('rejected');
  const error = result.settled === 'rejected' ? result.error : undefined;
  expect(error, 'the rejection is an Error').toBeInstanceOf(Error);

  const spans = spansNamed(harness, CHECK_SPAN);
  expect(spans, 'one span per run').toHaveLength(1);
  for (const span of spans) {
    expect(span.kind, 'INTERNAL').toBe(api.SpanKind.INTERNAL);
    expect(span.status.code, 'failed').toBe(api.SpanStatusCode.ERROR);
    expect(span.attributes, 'error.type query_failed alone').toEqual({
      'error.type': 'query_failed',
    });
  }

  expect(
    points(harness, CHECKS_METRIC).map((point) => point.attributes),
    'one failed run counted, nothing completed',
  ).toEqual([{ [CHECK_OUTCOME]: 'failed' }]);
  expect(
    points(harness, CHECKS_METRIC).reduce((sum, point) => sum + point.value, 0),
    'counted once',
  ).toBe(1);

  expect(logRecords(harness, ORPHAN_EVENT), 'no orphan event, not even a partial one').toEqual([]);

  expect(leaks(exportedTexts(harness), secrets), 'no secret in any exported signal').toEqual([]);
  expect(leaks(collectStrings(error, []), secrets), 'no secret in the rejection').toEqual([]);
}

/** A completed run's signals: one `completed` point, the span not failed. */
function expectCompletedRun(harness: TelemetryTestHarness, result: Settled): void {
  expect(result.settled, 'the run resolves').toBe('resolved');
  const spans = spansNamed(harness, CHECK_SPAN);
  expect(spans).toHaveLength(1);
  expect(spans[0]?.status.code, 'not failed').not.toBe(api.SpanStatusCode.ERROR);
  expect(points(harness, CHECKS_METRIC).map((point) => point.attributes)).toEqual([
    { [CHECK_OUTCOME]: 'completed' },
  ]);
}

function orphanTenants(harness: TelemetryTestHarness): unknown[] {
  return logRecords(harness, ORPHAN_EVENT).map((record) => record.attributes[TENANT_ATTRIBUTE]);
}

// ---------------------------------------------------------------------------
// The job: hostile answers.

describe('orphan-marker-check-job: the response is untrusted and failures are contained (046 task 10a.3)', () => {
  let harness: TelemetryTestHarness;
  let secrets: Secrets;

  beforeEach(async () => {
    harness = registeredHarness();
    await harness.reset();
    secrets = newSecrets();
  });

  describe.each(VIAS)('through %s', (via) => {
    describe.each(POSITIONS)(
      'a hostile answer in %s (the other answer well-formed)',
      (position) => {
        it.each(FORBIDDEN_KEY_CASES)(
          'refuses $name: the run fails with query_failed and emits no orphan event',
          async ({ build, key }) => {
            const answers = placeHostile(secrets, position, (ids) => {
              const text = JSON.stringify(build(ids, secrets.marker('hostile')));
              expect(text, 'the forbidden key is in the JSON text').toContain(`"${String(key)}"`);
              return text;
            });

            await expectFailedRun(
              harness,
              clientFor(via, secrets, answers.markerSeen, answers.deletionRequested),
              secrets,
            );
          },
        );

        it.each(BAD_TENANT_CASES)(
          'refuses $name after valid rows: the whole run fails and no partial event is emitted',
          async ({ value }) => {
            const answers = placeHostile(secrets, position, (ids) => {
              const bad = value(secrets.marker('bad'));
              expect(typeof bad === 'string' && TENANT_ID_PATTERN.test(bad), 'out of format').toBe(
                false,
              );
              return JSON.stringify(logAnalyticsBodyWithRows([...tenantRows(ids), [bad]]));
            });

            await expectFailedRun(
              harness,
              clientFor(via, secrets, answers.markerSeen, answers.deletionRequested),
              secrets,
            );
          },
        );

        it('refuses an answer of 10 001 rows: the run fails and emits no orphan event', async () => {
          const answers = placeHostile(secrets, position, (ids) =>
            wellFormedText(
              Array.from({ length: ROW_CAP + 1 }, (_, index) => ids[index % ids.length] ?? ''),
            ),
          );

          await expectFailedRun(
            harness,
            clientFor(via, secrets, answers.markerSeen, answers.deletionRequested),
            secrets,
          );
        });

        it.each(SHAPE_CASES)(
          'refuses $name: the run fails with query_failed and emits no orphan event',
          async ({ build }) => {
            const answers = placeHostile(secrets, position, (ids) =>
              JSON.stringify(build(ids, secrets.marker('shape'))),
            );

            await expectFailedRun(
              harness,
              clientFor(via, secrets, answers.markerSeen, answers.deletionRequested),
              secrets,
            );
          },
        );
      },
    );

    it('accepts an answer of exactly 10 000 rows and reports its orphan once', async () => {
      const orphan = validTenantId();
      const result = await run(
        harness,
        clientFor(
          via,
          secrets,
          wellFormedText(Array.from({ length: ROW_CAP }, () => orphan)),
          wellFormedText([]),
        ),
      );

      expectCompletedRun(harness, result);
      expect(orphanTenants(harness)).toEqual([orphan]);
    });

    it('accepts tenant ids at the edges of the format: 64 characters, dashes and underscores', async () => {
      const longest = `${'A'.repeat(30)}_${'z'.repeat(30)}-09`;
      const shortest = 'x';
      expect(longest).toHaveLength(64);
      for (const id of [longest, shortest]) expect(id).toMatch(TENANT_ID_PATTERN);

      const result = await run(
        harness,
        clientFor(via, secrets, wellFormedText([longest, shortest]), wellFormedText([])),
      );

      expectCompletedRun(harness, result);
      expect(orphanTenants(harness).toSorted()).toEqual([longest, shortest].toSorted());
    });
  });

  // -------------------------------------------------------------------------
  // HTTP-level failures, through the HTTP client.

  describe.each(POSITIONS)('an HTTP failure on the query of %s', (position) => {
    /** The responders, with `failing` on `position` and a well-formed answer with orphans on the other. */
    function responders(failing: FetchResponder) {
      const orphans = [secrets.marker('orphan_a'), secrets.marker('orphan_b')];
      const wellFormed: FetchResponder = () =>
        answerText(200, wellFormedText(position === 'the marker answer' ? [] : orphans));
      return position === 'the marker answer'
        ? { markerSeen: failing, deletionRequested: wellFormed }
        : {
            markerSeen: () => answerText(200, wellFormedText(orphans)),
            deletionRequested: failing,
          };
    }

    it.each([403, 429, 500])(
      'a %i answer whose body carries response text records failed with query_failed',
      async (status) => {
        const m = secrets.marker('status');
        const failing: FetchResponder = () =>
          answerText(status, JSON.stringify({ error: { code: m, message: m, details: [m] } }));

        await expectFailedRun(harness, httpClient(secrets, responders(failing)).client, secrets);
      },
    );

    it('a request that outlives the timeout is aborted and records failed with query_failed', async () => {
      const m = secrets.marker('timeout');
      const failing: FetchResponder = (call) =>
        hangUntilAborted(call, new Error(`request to ${call.url} aborted: ${m}`));

      await expectFailedRun(
        harness,
        httpClient(secrets, responders(failing), { timeoutMs: 50 }).client,
        secrets,
      );
    });

    it('a body that is not valid JSON records failed with query_failed', async () => {
      const m = secrets.marker('json');
      const failing: FetchResponder = () => answerText(200, `{"tables": [{"rows": [["${m}"]`);

      await expectFailedRun(harness, httpClient(secrets, responders(failing)).client, secrets);
    });

    it('a network failure that quotes the URL records failed with query_failed', async () => {
      const m = secrets.marker('network');
      const failing: FetchResponder = (call) =>
        Promise.reject(new TypeError(`fetch failed: ${call.url} ${m}`));

      await expectFailedRun(harness, httpClient(secrets, responders(failing)).client, secrets);
    });
  });

  it('both queries failing still count one failed run and end one span', async () => {
    const m = secrets.marker('both');
    const failing: FetchResponder = () => answerText(500, m);

    await expectFailedRun(
      harness,
      httpClient(secrets, { markerSeen: failing, deletionRequested: failing }).client,
      secrets,
    );
  });

  it('a token that cannot be obtained records failed with query_failed', async () => {
    const m = secrets.marker('token');
    const answer: FetchResponder = () => answerText(200, wellFormedText([]));

    await expectFailedRun(
      harness,
      httpClient(
        secrets,
        { markerSeen: answer, deletionRequested: answer },
        { getToken: () => Promise.reject(new Error(`credential unavailable: ${m}`)) },
      ).client,
      secrets,
    );
  });

  it('a well-formed run through the HTTP client reports its orphan, with no workspace id or token in any signal', async () => {
    const orphan = validTenantId();
    const requested = validTenantId();
    const { client, fake } = httpClient(secrets, {
      markerSeen: () => answerText(200, wellFormedText([orphan, requested])),
      deletionRequested: () => answerText(200, wellFormedText([requested])),
    });

    const result = await run(harness, client);

    expectCompletedRun(harness, result);
    expect(orphanTenants(harness)).toEqual([orphan]);
    expect(fake.calls, 'two queries').toHaveLength(2);
    expect(leaks(exportedTexts(harness), secrets), 'no secret in any signal').toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The HTTP client on its own.

describe('createLogAnalyticsQueryClient: the Log Analytics query API, untrusted (046 task 10a.3)', () => {
  let secrets: Secrets;

  beforeEach(() => {
    secrets = newSecrets();
  });

  function client(respond: FetchResponder, timeoutMs = RELAXED_TIMEOUT_MS) {
    const fake = createFakeFetch(respond);
    const queryClient = createLogAnalyticsQueryClient({
      workspaceId: secrets.workspaceId,
      getToken: () => Promise.resolve(secrets.token),
      fetch: fake.fetch,
      timeoutMs,
    });
    return { queryClient, fake };
  }

  /** The rejection of `promise`, checked to carry no secret. */
  async function expectContainedRejection(promise: Promise<unknown>): Promise<void> {
    const result = await settle(promise);
    expect(result.settled, 'the query rejects').toBe('rejected');
    const error = result.settled === 'rejected' ? result.error : undefined;
    expect(error, 'the rejection is an Error').toBeInstanceOf(Error);
    expect(leaks(collectStrings(error, []), secrets), 'a fixed message').toEqual([]);
  }

  const KQL = 'AppTraces\n| where tostring(Properties["event.name"]) == "x"\n| take 1';

  it('POSTs { query, timespan } as JSON to the workspace query URL with the bearer token', async () => {
    const { queryClient, fake } = client(() => answerText(200, wellFormedText([])));

    await queryClient.query(KQL, 'P16D');

    expect(fake.calls).toHaveLength(1);
    const call = fake.calls[0];
    expect(call?.url).toBe(`${QUERY_URL_PREFIX}${secrets.workspaceId}/query`);
    expect(call?.method).toBe('POST');
    expect(call?.headers.get('authorization')).toBe(`Bearer ${secrets.token}`);
    expect(call?.headers.get('content-type')).toMatch(/^application\/json(?:;|$)/);
    expect(JSON.parse(call?.body ?? '') as unknown).toEqual({ query: KQL, timespan: 'P16D' });
    expect(call?.signal, 'an abort signal for the timeout').toBeInstanceOf(AbortSignal);
  });

  it('resolves to the parsed body as null-prototype objects at every depth', async () => {
    const text = JSON.stringify({
      tables: [
        {
          name: 'PrimaryResult',
          columns: [
            { name: TENANT_COLUMN, type: 'string' },
            { name: 'detail', type: 'dynamic' },
          ],
          rows: [[validTenantId(), { nested: { deeper: [{ leaf: 'x' }] } }]],
        },
      ],
      statistics: { query: { executionTime: 0.1 } },
    });
    const { queryClient } = client(() => answerText(200, text));

    const body = await queryClient.query(KQL, 'P16D');

    expect(JSON.stringify(body), 'the same content, in order').toBe(text);
    const objects: unknown[] = [];
    const walk = (value: unknown): void => {
      if (typeof value !== 'object' || value === null) return;
      if (Array.isArray(value)) {
        value.forEach(walk);
        return;
      }
      objects.push(value);
      Object.values(value).forEach(walk);
    };
    walk(body);
    expect(objects.length, 'every object visited').toBe(9);
    for (const object of objects) {
      expect(Object.getPrototypeOf(object), 'a null-prototype object').toBeNull();
    }
  });

  it.each(FORBIDDEN_KEY_CASES)('refuses a body with $name', async ({ build }) => {
    const text = JSON.stringify(build([validTenantId()], secrets.marker('hostile')));
    const { queryClient } = client(() => answerText(200, text));

    await expectContainedRejection(queryClient.query(KQL, 'P16D'));
  });

  it.each([400, 401, 403, 404, 429, 500, 503])(
    'rejects a %i answer with a fixed message',
    async (status) => {
      const m = secrets.marker('status');
      const { queryClient } = client(() =>
        answerText(status, JSON.stringify({ error: { message: m, innererror: { message: m } } })),
      );

      await expectContainedRejection(queryClient.query(KQL, 'P16D'));
    },
  );

  it('rejects a body that is not valid JSON with a fixed message', async () => {
    const m = secrets.marker('json');
    const { queryClient } = client(() => answerText(200, `{"tables": [["${m}"`));

    await expectContainedRejection(queryClient.query(KQL, 'P16D'));
  });

  it('rejects a network failure that quotes the URL with a fixed message', async () => {
    const m = secrets.marker('network');
    const { queryClient } = client((call) =>
      Promise.reject(new TypeError(`fetch failed: ${call.url} ${m}`)),
    );

    await expectContainedRejection(queryClient.query(KQL, 'P16D'));
  });

  it('aborts a request that outlives timeoutMs and rejects with a fixed message', async () => {
    const timeoutMs = 100;
    const m = secrets.marker('timeout');
    const { queryClient, fake } = client(
      (call) => hangUntilAborted(call, new Error(`request to ${call.url} aborted: ${m}`)),
      timeoutMs,
    );

    const started = performance.now();
    await expectContainedRejection(queryClient.query(KQL, 'P16D'));
    const elapsed = performance.now() - started;

    expect(elapsed, 'not before timeoutMs').toBeGreaterThanOrEqual(timeoutMs - 5);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.signal?.aborted, 'the request signal is aborted').toBe(true);
  });

  it('answers a request that completes within timeoutMs', async () => {
    const tenantId = validTenantId();
    const { queryClient } = client(
      () =>
        new Promise<Response>((resolve) => {
          setTimeout(() => {
            resolve(new Response(wellFormedText([tenantId]), { status: 200 }));
          }, 20);
        }),
      1_000,
    );

    const body = await queryClient.query(KQL, 'P16D');

    expect(JSON.stringify(body)).toBe(wellFormedText([tenantId]));
  });
});
