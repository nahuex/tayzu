/**
 * Task 8.4 of `openspec/changes/archive/2026-11-30-048-production-hardening` (design D9, Resolved decisions Q10
 * and Q26): "`POST /v1/csp-reports` answers `204` and counts (design D9). Verify:
 * `apps/api/src/csp-reports.http.int.test.ts` covers "A report is counted by its directive
 * only" (the marker in no signal and no log record), "A Reporting API batch is counted per
 * violation", "A malformed, hostile or oversized report still answers 204" and "The report
 * route is public and reads no session"."
 *
 * Spec `specs/catalog-ui-core/spec.md`, requirement "Content Security Policy violation reports
 * are counted without their content" (quoted from the file):
 *
 * > #### Scenario: A report is counted by its directive only
 * >
 * > - **WHEN** a browser posts a `csp-report` whose `effective-directive` is `script-src-elem`
 * >   and whose `document-uri`, `blocked-uri` and `script-sample` hold a marker string
 * > - **THEN** the answer is `204`, `tayzu.web.csp_violations` is incremented once with the
 * >   directive `script-src`, and the marker appears in no exported span, metric or log
 * >   attribute and in no log record
 *
 * > #### Scenario: A Reporting API batch is counted per violation
 * >
 * > - **WHEN** a browser posts an `application/reports+json` array with two `csp-violation`
 * >   reports and one report of another type
 * > - **THEN** the answer is `204` and the counter is incremented twice, once per violation's
 * >   directive
 *
 * > #### Scenario: A malformed, hostile or oversized report still answers 204
 * >
 * > - **WHEN** a report is not JSON, holds a `__proto__`, `constructor` or `prototype` key at
 * >   any depth, or exceeds 8 KiB
 * > - **THEN** the answer is `204`, nothing is counted, and no internal error is logged
 *
 * > #### Scenario: The report route is public and reads no session
 * >
 * > - **WHEN** the reviewed public-route list and the route are checked
 * > - **THEN** `POST /v1/csp-reports` is on the list with its reason, and a request with a
 * >   session cookie is counted the same way as one without
 *
 * The requirement text adds: "It MUST answer `204` with no body to every report it accepts,
 * whether the body is well formed, malformed or larger than its 8 KiB limit", "check the size
 * limit before parsing", "Each report MUST increment the `tayzu.web.csp_violations` counter
 * once", and "The route MUST write no log record per report".
 *
 * Design D9: the route scope "registers a string parser for those two types with
 * `bodyLimit: 8192`; its error handler maps the body-limit and parse errors to `204`" (so an
 * oversized body is never a `413`), and "The handler never reads a cookie or a header other
 * than the media type". Signal: `tayzu.web.csp_violations` (Counter, `{report}`), one
 * attribute, `tayzu.web.csp.directive`, recorded through `recordIdentityMetric`; "No log
 * record per report".
 *
 * ## Not covered here
 *
 * - "Other media types are refused like any `/v1` body", "A flood from one address is
 *   dropped" and the bucket's bounded memory are task 8.5, in the second half of this file;
 *   the allowlist entry with its reason (the first half of the last scenario's THEN) is
 *   task 8.5's case of `route-auth-allowlist.int.test.ts`.
 * - "An unknown directive is counted as other" is covered by task 8.3's unit test.
 *
 * ## Harness
 *
 * The real server (`createApp`, `app.inject`, never a listener) over the in-memory telemetry
 * harness, registered by `./__fixtures__/link-telemetry.js` as the first same-package import
 * (the OTel metrics API has no proxy meter provider). `harness.reset()` runs before every case,
 * so each case reads only its own signals (delta temporality). Every request carries a fresh
 * random `x-forwarded-for` (trusted under the test list of 048 D2), so the per-address budget
 * of Q26 never interferes. Requests carry no `Origin` and no CSRF header, like a browser's
 * report.
 *
 * ## Production symbols expected (the red phase)
 *
 * `createApp` (`./server.js`) mounts `POST /v1/csp-reports`. Until it does, the `/v1`
 * media-type hook answers `415` to both report media types, so every `204` assertion fails.
 */
import { randomInt, randomUUID } from 'node:crypto';

import { registration, type TelemetryTestHarness } from './__fixtures__/link-telemetry.js';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  bootstrapTestTenant,
  testAppPool,
  type BootstrappedTenant,
} from '../../../packages/auth/src/__fixtures__/admin-user.js';
import { TEST_PASSWORD, TEST_SECRET } from '../../../packages/auth/src/__fixtures__/test-secret.js';
import { harnessPools } from './__fixtures__/pools.js';
import {
  CSP_REPORT_BUDGET,
  createCspReportBudget,
  type CspReportBudget,
} from './csp-reports-route.js';
import { createApp, type App } from './server.js';
import { createTrustProxy } from './trust-proxy.js';

const ORIGIN = 'https://app.tayzu.test';
const ROUTE = '/v1/csp-reports';
const CSP_REPORT = 'application/csp-report';
const REPORTS_JSON = 'application/reports+json';
const METRIC = 'tayzu.web.csp_violations';
const DIRECTIVE = 'tayzu.web.csp.directive';
/** D9: the route scope's `bodyLimit`, 8 KiB. */
const BODY_LIMIT = 8192;

type Attributes = Readonly<Record<string, unknown>>;

interface CounterPoint {
  readonly attributes: Attributes;
  readonly value: number;
}

function randomIp(): string {
  const octet = (): string => randomInt(1, 255).toString(10);
  return `10.${octet()}.${octet()}.${octet()}`;
}

function registeredHarness(): TelemetryTestHarness {
  if ('error' in registration) {
    throw new Error(
      `the telemetry test harness failed to register while the module graph loaded: ${String(registration.error)}`,
      { cause: registration.error },
    );
  }
  return registration.harness;
}

/** A legacy `csp-report` body of exactly `bytes` bytes (ASCII), whose directive is readable. */
function legacyReportOfSize(bytes: number): string {
  const base = JSON.stringify({
    'csp-report': { 'effective-directive': 'img-src', 'script-sample': '' },
  });
  const padding = 'a'.repeat(bytes - base.length);
  const body = JSON.stringify({
    'csp-report': { 'effective-directive': 'img-src', 'script-sample': padding },
  });
  if (Buffer.byteLength(body) !== bytes) {
    throw new Error(
      `fixture error: built ${String(Buffer.byteLength(body))} bytes, not ${String(bytes)}`,
    );
  }
  return body;
}

/** A `reports+json` body of exactly `bytes` bytes (ASCII), with one readable violation. */
function reportingBatchOfSize(bytes: number): string {
  const build = (sample: string): string =>
    JSON.stringify([
      {
        type: 'csp-violation',
        age: 0,
        url: 'https://app.tayzu.test/',
        user_agent: 'test',
        body: { effectiveDirective: 'img-src', sample },
      },
    ]);
  const body = build('a'.repeat(bytes - build('').length));
  if (Buffer.byteLength(body) !== bytes) {
    throw new Error(
      `fixture error: built ${String(Buffer.byteLength(body))} bytes, not ${String(bytes)}`,
    );
  }
  return body;
}

describe('POST /v1/csp-reports answers 204 and counts (048 task 8.4, design D9)', () => {
  let harness: TelemetryTestHarness;
  let app: App;
  let owner: BootstrappedTenant;

  beforeAll(async () => {
    harness = registeredHarness();
    app = await createApp({
      ...(await harnessPools()),
      authSecret: TEST_SECRET,
      cerbosAddress: 'localhost:3593',
      allowedOrigins: [ORIGIN],
    });
    const id = randomUUID();
    owner = await bootstrapTestTenant(app.auth, {
      pool: testAppPool(),
      name: `Csp Report Owner ${id}`,
      email: `csp-report-owner-${id}@example.test`,
      password: TEST_PASSWORD,
      organizationName: `Csp Report Org ${id}`,
      organizationSlug: `csp-report-${id}`,
      ip: randomIp(),
    });
  }, 120_000);

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    await harness.reset();
  });

  function post(contentType: string, payload: string, extraHeaders: Record<string, string> = {}) {
    return app.app.inject({
      method: 'POST',
      url: ROUTE,
      headers: { 'content-type': contentType, 'x-forwarded-for': randomIp(), ...extraHeaders },
      payload,
    });
  }

  /** The `tayzu.web.csp_violations` points exported since the last `reset()`. */
  async function counterPoints(): Promise<CounterPoint[]> {
    await harness.forceFlush();
    const points: CounterPoint[] = [];
    for (const resourceMetrics of harness.metricExporter.getMetrics()) {
      for (const scopeMetrics of resourceMetrics.scopeMetrics) {
        for (const metric of scopeMetrics.metrics) {
          if (metric.descriptor.name !== METRIC) continue;
          for (const point of metric.dataPoints) {
            points.push({ attributes: point.attributes, value: Number(point.value) });
          }
        }
      }
    }
    return points;
  }

  /** The total counted per directive since the last `reset()`. */
  async function countsByDirective(): Promise<Record<string, number>> {
    const totals: Record<string, number> = {};
    for (const point of await counterPoints()) {
      const directive = String(point.attributes[DIRECTIVE]);
      totals[directive] = (totals[directive] ?? 0) + point.value;
    }
    return totals;
  }

  /** Every exported span, metric point and log record since the last `reset()`, serialized. */
  async function exportedSignals(): Promise<string[]> {
    await harness.forceFlush();
    const serialized: string[] = [];
    for (const span of harness.spanExporter.getFinishedSpans()) {
      serialized.push(
        JSON.stringify({
          span: span.name,
          attributes: span.attributes,
          status: span.status,
          events: span.events.map((event) => ({ name: event.name, attributes: event.attributes })),
          links: span.links.map((link) => link.attributes),
        }),
      );
    }
    for (const resourceMetrics of harness.metricExporter.getMetrics()) {
      for (const scopeMetrics of resourceMetrics.scopeMetrics) {
        for (const metric of scopeMetrics.metrics) {
          for (const point of metric.dataPoints) {
            serialized.push(
              JSON.stringify({ metric: metric.descriptor.name, attributes: point.attributes }),
            );
          }
        }
      }
    }
    for (const record of harness.logExporter.getFinishedLogRecords()) {
      serialized.push(
        JSON.stringify({
          log: record.eventName,
          severity: record.severityText,
          body: record.body,
          attributes: record.attributes,
        }),
      );
    }
    return serialized;
  }

  async function logRecordCount(): Promise<number> {
    await harness.forceFlush();
    return harness.logExporter.getFinishedLogRecords().length;
  }

  describe('Scenario: A report is counted by its directive only', () => {
    it('answers 204, counts once with only the directive script-src, and the marker reaches no span, metric or log record', async () => {
      const marker = `CspReportMarker-${randomUUID()}`;
      const response = await post(
        CSP_REPORT,
        JSON.stringify({
          'csp-report': {
            'document-uri': `https://app.tayzu.test/catalog/${marker}`,
            referrer: `https://app.tayzu.test/${marker}`,
            'violated-directive': 'script-src-elem',
            'effective-directive': 'script-src-elem',
            'original-policy': "script-src 'self'; report-uri /v1/csp-reports",
            disposition: 'enforce',
            'blocked-uri': `https://evil.example.test/${marker}.js`,
            'source-file': `https://app.tayzu.test/assets/${marker}.js`,
            'script-sample': `alert("${marker}")`,
            'status-code': 200,
          },
        }),
      );

      expect(response.statusCode, response.body).toBe(204);
      expect(response.body).toBe('');

      const points = await counterPoints();
      expect(points, 'exactly one data point, with only the mapped directive').toEqual([
        { attributes: { [DIRECTIVE]: 'script-src' }, value: 1 },
      ]);

      const signals = await exportedSignals();
      const leaking = signals.filter((entry) => entry.includes(marker));
      expect(leaking, 'the marker must appear in no exported span, metric or log record').toEqual(
        [],
      );
      expect(await logRecordCount(), 'the route writes no log record per report').toBe(0);
      expect(JSON.stringify(response.headers)).not.toContain(marker);
    });
  });

  describe('Scenario: A Reporting API batch is counted per violation', () => {
    it('answers 204 and counts the two csp-violation reports once each, by their directives, and not the report of another type', async () => {
      const marker = `CspBatchMarker-${randomUUID()}`;
      const response = await post(
        REPORTS_JSON,
        JSON.stringify([
          {
            type: 'csp-violation',
            age: 10,
            url: `https://app.tayzu.test/catalog/${marker}`,
            user_agent: `Mozilla/5.0 ${marker}`,
            body: {
              documentURL: `https://app.tayzu.test/catalog/${marker}`,
              blockedURL: `https://evil.example.test/${marker}.png`,
              effectiveDirective: 'img-src',
              originalPolicy: "img-src 'self'",
              sample: marker,
              disposition: 'enforce',
              statusCode: 200,
            },
          },
          {
            type: 'deprecation',
            age: 10,
            url: `https://app.tayzu.test/catalog/${marker}`,
            user_agent: `Mozilla/5.0 ${marker}`,
            body: { id: 'SomeDeprecation', message: marker, effectiveDirective: 'font-src' },
          },
          {
            type: 'csp-violation',
            age: 12,
            url: `https://app.tayzu.test/catalog/${marker}`,
            user_agent: `Mozilla/5.0 ${marker}`,
            body: {
              documentURL: `https://app.tayzu.test/catalog/${marker}`,
              blockedURL: `https://evil.example.test/${marker}`,
              effectiveDirective: 'connect-src',
              originalPolicy: "connect-src 'self'",
              sample: marker,
              disposition: 'enforce',
              statusCode: 200,
            },
          },
        ]),
      );

      expect(response.statusCode, response.body).toBe(204);
      expect(response.body).toBe('');

      expect(await countsByDirective()).toEqual({ 'img-src': 1, 'connect-src': 1 });
      for (const point of await counterPoints()) {
        expect(Object.keys(point.attributes), 'one attribute only').toEqual([DIRECTIVE]);
      }
      const leaking = (await exportedSignals()).filter((entry) => entry.includes(marker));
      expect(leaking, 'no field but the directive reaches a signal').toEqual([]);
    });
  });

  describe('Scenario: A malformed, hostile or oversized report still answers 204', () => {
    const cases: readonly (readonly [label: string, contentType: string, payload: string])[] = [
      ['a csp-report that is not JSON', CSP_REPORT, 'this is not json at all'],
      ['a truncated csp-report', CSP_REPORT, '{"csp-report":{"effective-directive":"img-src"'],
      ['a reports+json body that is not JSON', REPORTS_JSON, '[{"type":"csp-violation",'],
      [
        'a csp-report with a top-level __proto__ key',
        CSP_REPORT,
        '{"__proto__":{"effective-directive":"img-src"},"csp-report":{"effective-directive":"img-src"}}',
      ],
      [
        'a csp-report with a nested __proto__ key',
        CSP_REPORT,
        '{"csp-report":{"effective-directive":"img-src","x":{"y":{"__proto__":{"polluted":true}}}}}',
      ],
      [
        'a csp-report with a constructor key',
        CSP_REPORT,
        '{"csp-report":{"effective-directive":"img-src","constructor":{"prototype":{"polluted":true}}}}',
      ],
      [
        'a csp-report with a nested prototype key',
        CSP_REPORT,
        '{"csp-report":{"effective-directive":"img-src","a":[{"prototype":{}}]}}',
      ],
      [
        'a reports+json entry with a __proto__ key in its body',
        REPORTS_JSON,
        '[{"type":"csp-violation","body":{"effectiveDirective":"img-src","__proto__":{"polluted":true}}}]',
      ],
      [
        'a reports+json entry with a constructor key',
        REPORTS_JSON,
        '[{"type":"csp-violation","constructor":{},"body":{"effectiveDirective":"img-src"}}]',
      ],
      ['a csp-report of 8 KiB and one byte', CSP_REPORT, legacyReportOfSize(BODY_LIMIT + 1)],
      ['a csp-report of 64 KiB', CSP_REPORT, legacyReportOfSize(64 * 1024)],
      [
        'a reports+json body of 8 KiB and one byte',
        REPORTS_JSON,
        reportingBatchOfSize(BODY_LIMIT + 1),
      ],
    ];

    it.each(cases)(
      '%s answers 204 with no body, counts nothing and logs nothing',
      async (_label, contentType, payload) => {
        const response = await post(contentType, payload);

        expect(response.statusCode, response.body).toBe(204);
        expect(response.body).toBe('');
        expect(await counterPoints(), 'nothing is counted').toEqual([]);
        expect(await logRecordCount(), 'no internal error (no record at all) is logged').toBe(0);
        expect(({} as Record<string, unknown>)['polluted'], 'no prototype was polluted').toBe(
          undefined,
        );
      },
    );

    it('the limit is 8 KiB: a well-formed report of exactly 8192 bytes is still counted, in both formats', async () => {
      const legacy = await post(CSP_REPORT, legacyReportOfSize(BODY_LIMIT));
      expect(legacy.statusCode, legacy.body).toBe(204);
      const batch = await post(REPORTS_JSON, reportingBatchOfSize(BODY_LIMIT));
      expect(batch.statusCode, batch.body).toBe(204);

      expect(await countsByDirective()).toEqual({ 'img-src': 2 });
    });
  });

  describe('Scenario: The report route is public and reads no session', () => {
    it('a request without a cookie and one with a valid session cookie both answer 204 with no body, are counted the same way, and no session is looked up', async () => {
      const api = app.auth.api as { getSession(args: unknown): Promise<unknown> };
      const getSession = vi.spyOn(api, 'getSession');
      const report = JSON.stringify({
        'csp-report': { 'effective-directive': 'frame-ancestors' },
      });

      const anonymous = await post(CSP_REPORT, report);
      const withSession = await post(CSP_REPORT, report, {
        cookie: owner.cookie,
        authorization: 'Bearer not-a-real-token',
      });

      for (const [label, response] of [
        ['without a cookie', anonymous],
        ['with a session cookie', withSession],
      ] as const) {
        expect(response.statusCode, `${label}: ${response.body}`).toBe(204);
        expect(response.body, label).toBe('');
      }
      expect(getSession, 'the route never looks a session up').not.toHaveBeenCalled();

      const points = await counterPoints();
      expect(await countsByDirective()).toEqual({ 'frame-ancestors': 2 });
      for (const point of points) {
        expect(point.attributes, 'no tenant or actor even with a session').toEqual({
          [DIRECTIVE]: 'frame-ancestors',
        });
      }

      // The spy does observe a session lookup: the same cookie on `GET /v1/me` is read.
      const me = await app.app.inject({
        method: 'GET',
        url: '/v1/me',
        headers: { cookie: owner.cookie, 'x-forwarded-for': randomIp() },
      });
      expect(me.statusCode, me.body).toBe(200);
      expect(
        getSession,
        'control: /v1/me reads the session through the spied API',
      ).toHaveBeenCalled();
    });
  });
});

/*
 * Task 8.5 of `openspec/changes/archive/2026-11-30-048-production-hardening` (design D9, Resolved decision Q26):
 * "The route's media types, size and budget (design D9, Q26). Verify:
 * `apps/api/src/csp-reports.http.int.test.ts` covers "Other media types are refused like any
 * `/v1` body" (`application/json` and `text/plain` each answer the hook's exact `415` body and
 * count nothing), "A flood from one address is dropped" (keyed on `request.ip` under the
 * configured trust), the bucket's bounded memory (many distinct addresses keep the store at its
 * configured cap, design D9), and the `/v1` media-type hook unchanged for every other path".
 *
 * Spec `specs/catalog-ui-core/spec.md` (quoted from the file):
 *
 * > #### Scenario: Other media types are refused like any `/v1` body
 * >
 * > - **WHEN** a client posts `application/json` or `text/plain` to `/v1/csp-reports`
 * > - **THEN** the answer is the same `415` as for any other non-JSON body under `/v1`, and
 * >   nothing is counted
 *
 * > #### Scenario: A flood from one address is dropped
 * >
 * > - **WHEN** one address sends more reports than its per-address budget
 * > - **THEN** every answer is still `204`, and only the reports within the budget are counted
 *
 * The requirement adds: "those two media types MUST be the only non-JSON bodies this route
 * accepts", "It MUST answer `204` with no body to every report it accepts, [...] whether or not
 * the caller's address is over its per-address budget", and "a report over the budget [...]
 * MUST be dropped without being counted".
 *
 * Design D9 (excerpts): "the scope refuses every media type except its two, `application/json`
 * included, with the hook's exact `415` body, before any parsing or counting"; "**Budget.** An
 * in-process per-address bucket of 60 reports per 60 seconds (`clientIpKey(request.ip)`, so it
 * relies on D2), checked before parsing. Its memory is bounded [...] an LRU [...] or another
 * store with an explicit cap, so a sender that rotates addresses (an IPv6 prefix) evicts old
 * keys instead of growing the map. A request over the budget is answered `204` and not counted,
 * and emits no rate-limit event". Q26: "60 reports per 60 seconds per address, at most 20
 * entries counted per `reports+json` body, fixed in code, over-budget reports dropped with no
 * event."
 *
 * ## Production symbols expected (the red phase)
 *
 * D9 names the mechanism (an LRU or another store with an explicit cap) but no API through
 * which a test can observe the cap, so this file fixes the minimal one, in
 * `./csp-reports-route.js`:
 *
 * ```ts
 * export interface CspReportBudget {
 *   // Spends one report from `key`'s bucket: true within the budget, false over it.
 *   take(key: string): boolean;
 *   // How many keys the store holds now; never above `maxEntries`.
 *   readonly size: number;
 * }
 * export function createCspReportBudget(options: {
 *   readonly max: number;        // reports per window per key
 *   readonly windowMs: number;   // the window
 *   readonly maxEntries: number; // the LRU cap on keys
 * }): CspReportBudget;
 * // Q26, fixed in code: { max: 60, windowMs: 60_000, maxEntries: <a positive integer> }.
 * export const CSP_REPORT_BUDGET: { readonly max: number; readonly windowMs: number; readonly maxEntries: number };
 * ```
 *
 * and `CreateAppOptions.cspReportBudget?: CspReportBudget` (`./server.js`), a test seam:
 * omitted, each app builds its own `createCspReportBudget(CSP_REPORT_BUDGET)`. The route spends
 * one unit per request (D9 "checked before parsing") under the key `clientIpKey(request.ip)`.
 * The window is read from `Date.now()` or `performance.now()` (both are faked below).
 *
 * The `415` route-scope refusal of `application/json` is missing too: today the scope inherits
 * Fastify's JSON parser and answers `204`.
 *
 * ## Harness
 *
 * Two apps over the same in-memory telemetry harness. The default app (the test trust list,
 * loopback peer trusted, the default budget) covers the scenarios as shipped. A second app,
 * built with the production `createTrustProxy` (one hop, one ingress address) and a small
 * budget through the seam, covers the keying under the configured trust and the memory cap.
 * Each case uses fresh random addresses, so the buckets of one case never meet another's.
 */

const UNSUPPORTED_MEDIA_TYPE_BODY = {
  code: 'UNSUPPORTED_MEDIA_TYPE',
  status: 415,
  message: 'Unsupported media type',
} as const;

/** A well-formed legacy report: counted under `img-src` whenever it is accepted and in budget. */
const IMG_REPORT = JSON.stringify({ 'csp-report': { 'effective-directive': 'img-src' } });

/** An address outside loopback, link-local and unique-local: an untrusted peer in both apps. */
function randomPublicIp(): string {
  return `198.${String(randomInt(18, 20))}.${String(randomInt(0, 256))}.${String(randomInt(1, 255))}`;
}

/** A random IPv6 /64 prefix in the documentation range, as four groups. */
function randomIpv6Prefix(): string {
  const group = (): string => randomInt(0, 0x10000).toString(16);
  return `2001:db8:${group()}:${group()}`;
}

async function cspCounterTotals(harness: TelemetryTestHarness): Promise<Record<string, number>> {
  await harness.forceFlush();
  const totals: Record<string, number> = {};
  for (const resourceMetrics of harness.metricExporter.getMetrics()) {
    for (const scopeMetrics of resourceMetrics.scopeMetrics) {
      for (const metric of scopeMetrics.metrics) {
        if (metric.descriptor.name !== METRIC) continue;
        for (const point of metric.dataPoints) {
          const directive = String(point.attributes[DIRECTIVE]);
          totals[directive] = (totals[directive] ?? 0) + Number(point.value);
        }
      }
    }
  }
  return totals;
}

async function logRecordsSinceReset(harness: TelemetryTestHarness): Promise<number> {
  await harness.forceFlush();
  return harness.logExporter.getFinishedLogRecords().length;
}

/** Span events, metric names and log event names since the last reset that name a rate limit. */
async function rateLimitSignals(harness: TelemetryTestHarness): Promise<string[]> {
  await harness.forceFlush();
  const rateLimit = /rate[._ -]?limit/i;
  const found: string[] = [];
  for (const span of harness.spanExporter.getFinishedSpans()) {
    for (const event of span.events) {
      if (rateLimit.test(event.name)) found.push(`span event ${event.name}`);
    }
    if (rateLimit.test(JSON.stringify(span.attributes))) found.push(`span ${span.name}`);
  }
  for (const resourceMetrics of harness.metricExporter.getMetrics()) {
    for (const scopeMetrics of resourceMetrics.scopeMetrics) {
      for (const metric of scopeMetrics.metrics) {
        if (rateLimit.test(metric.descriptor.name)) found.push(`metric ${metric.descriptor.name}`);
      }
    }
  }
  for (const record of harness.logExporter.getFinishedLogRecords()) {
    found.push(`log ${String(record.eventName)}`);
  }
  return found;
}

describe("POST /v1/csp-reports: the route's media types and budget (048 task 8.5, design D9, Q26)", () => {
  let harness: TelemetryTestHarness;
  let app: App;

  beforeAll(async () => {
    harness = registeredHarness();
    app = await createApp({
      ...(await harnessPools()),
      authSecret: TEST_SECRET,
      cerbosAddress: 'localhost:3593',
      allowedOrigins: [ORIGIN],
    });
  }, 120_000);

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    await harness.reset();
  });

  function postTo(
    url: string,
    contentType: string | undefined,
    payload: string,
    extraHeaders: Record<string, string> = {},
  ) {
    return app.app.inject({
      method: 'POST',
      url,
      headers: {
        ...(contentType === undefined ? {} : { 'content-type': contentType }),
        'x-forwarded-for': randomIp(),
        ...extraHeaders,
      },
      payload,
    });
  }

  /** The `/v1` media-type hook's own `415`, from a path that is not the report route. */
  async function referenceRefusal(contentType: string) {
    const response = await postTo(`/v1/not-a-route-${randomUUID()}`, contentType, IMG_REPORT);
    expect(response.statusCode, `reference ${contentType}: ${response.body}`).toBe(415);
    expect(response.json(), 'the reference is the hook body').toEqual(UNSUPPORTED_MEDIA_TYPE_BODY);
    return response;
  }

  describe('Scenario: Other media types are refused like any `/v1` body', () => {
    it.each(['application/json', 'text/plain'])(
      '%s to /v1/csp-reports answers the same 415 as a non-JSON body to any other /v1 path, and nothing is counted',
      async (contentType) => {
        const reference = await referenceRefusal('text/plain');
        await harness.reset();

        const response = await postTo(ROUTE, contentType, IMG_REPORT);

        expect(response.statusCode, response.body).toBe(415);
        expect(response.json()).toEqual(reference.json());
        expect(response.json()).toEqual(UNSUPPORTED_MEDIA_TYPE_BODY);
        expect(response.headers['content-type']).toBe(reference.headers['content-type']);
        expect(await cspCounterTotals(harness), 'nothing is counted').toEqual({});
      },
    );

    const otherTypes: readonly (readonly [label: string, contentType: string | undefined])[] = [
      ['application/json with a charset', 'application/json; charset=utf-8'],
      ['text/plain with a charset', 'text/plain;charset=UTF-8'],
      ['a form body', 'application/x-www-form-urlencoded'],
      ['a multipart body', 'multipart/form-data; boundary=x'],
      ['application/xml', 'application/xml'],
      ['the near miss application/reports', 'application/reports'],
      ['the near miss application/csp-reports', 'application/csp-reports'],
      ['the near miss application/csp-report+json', 'application/csp-report+json'],
      ['a body without a content type', undefined],
    ];

    it.each(otherTypes)(
      '%s is refused with the same 415 before any parsing or counting (D9: every type but the two)',
      async (_label, contentType) => {
        const response = await postTo(ROUTE, contentType, IMG_REPORT);

        expect(response.statusCode, response.body).toBe(415);
        expect(response.json()).toEqual(UNSUPPORTED_MEDIA_TYPE_BODY);
        expect(await cspCounterTotals(harness), 'nothing is counted').toEqual({});
      },
    );
  });

  describe('the /v1 media-type hook is unchanged for every other path', () => {
    const otherPaths = [
      () => `/v1/not-a-route-${randomUUID()}`,
      () => '/v1/me',
      () => '/v1/csp-reports/',
      () => '/v1/csp-reports/extra',
      () => '/v1/csp-reports-x',
      () => '/v1/csp-report',
      () => '/v1/CSP-REPORTS',
      () => '/v1/auth/token',
      () => '/v1',
    ] as const;
    const cases = otherPaths.flatMap((path) =>
      [CSP_REPORT, REPORTS_JSON, 'text/plain'].map((contentType) => [path(), contentType] as const),
    );

    it.each(cases)('POST %s with %s still answers the hook 415', async (path, contentType) => {
      const payload = contentType === REPORTS_JSON ? '[]' : IMG_REPORT;
      const response = await postTo(path, contentType, payload);

      expect(response.statusCode, response.body).toBe(415);
      expect(response.json()).toEqual(UNSUPPORTED_MEDIA_TYPE_BODY);
      expect(await cspCounterTotals(harness), 'nothing is counted').toEqual({});
    });

    it('application/json to any other /v1 path still passes the hook', async () => {
      const response = await postTo(`/v1/not-a-route-${randomUUID()}`, 'application/json', '{}');

      expect(response.statusCode, response.body).not.toBe(415);
    });
  });

  describe('Scenario: A flood from one address is dropped', () => {
    it('the budget is the fixed one of Q26: 60 reports per 60 seconds', () => {
      expect(CSP_REPORT_BUDGET.max).toBe(60);
      expect(CSP_REPORT_BUDGET.windowMs).toBe(60_000);
    });

    it('one address: the first 60 reports are counted; the 61st and later still answer 204 with no body, are not counted and emit no event; another address still counts', async () => {
      const flooder = randomIp();
      for (let index = 0; index < 60; index += 1) {
        const response = await postTo(ROUTE, CSP_REPORT, IMG_REPORT, {
          'x-forwarded-for': flooder,
        });
        expect(response.statusCode, `report ${String(index + 1)}: ${response.body}`).toBe(204);
      }
      expect(await cspCounterTotals(harness), 'the 60 within the budget are counted').toEqual({
        'img-src': 60,
      });
      await harness.reset();

      for (let index = 0; index < 5; index += 1) {
        const over = await postTo(ROUTE, CSP_REPORT, IMG_REPORT, { 'x-forwarded-for': flooder });
        expect(over.statusCode, `over-budget report ${String(index + 1)}: ${over.body}`).toBe(204);
        expect(over.body).toBe('');
      }
      expect(await cspCounterTotals(harness), 'over the budget, nothing is counted').toEqual({});
      expect(await logRecordsSinceReset(harness), 'no log record for a dropped report').toBe(0);
      expect(await rateLimitSignals(harness), 'no rate-limit event').toEqual([]);

      const other = await postTo(ROUTE, CSP_REPORT, IMG_REPORT, { 'x-forwarded-for': randomIp() });
      expect(other.statusCode, other.body).toBe(204);
      expect(await cspCounterTotals(harness), 'another address has its own budget').toEqual({
        'img-src': 1,
      });
    });

    it('the budget is checked before parsing: 60 malformed reports spend it, and a well-formed 61st is not counted', async () => {
      const sender = randomIp();
      for (let index = 0; index < 60; index += 1) {
        const response = await postTo(ROUTE, CSP_REPORT, 'not json', {
          'x-forwarded-for': sender,
        });
        expect(response.statusCode, response.body).toBe(204);
      }
      const wellFormed = await postTo(ROUTE, CSP_REPORT, IMG_REPORT, {
        'x-forwarded-for': sender,
      });

      expect(wellFormed.statusCode, wellFormed.body).toBe(204);
      expect(await cspCounterTotals(harness)).toEqual({});
    });

    it('a spoofed X-Forwarded-For from an untrusted peer picks no bucket: fresh forwarded addresses still share the peer budget', async () => {
      const peer = randomPublicIp();
      const spoofed = (): Promise<Awaited<ReturnType<typeof postTo>>> =>
        app.app.inject({
          method: 'POST',
          url: ROUTE,
          remoteAddress: peer,
          headers: { 'content-type': CSP_REPORT, 'x-forwarded-for': randomIp() },
          payload: IMG_REPORT,
        });
      for (let index = 0; index < 60; index += 1) {
        expect((await spoofed()).statusCode).toBe(204);
      }
      expect(await cspCounterTotals(harness)).toEqual({ 'img-src': 60 });
      await harness.reset();

      const over = await spoofed();

      expect(over.statusCode, over.body).toBe(204);
      expect(await cspCounterTotals(harness), 'the peer is over its budget').toEqual({});
    });
  });
});

describe('the CSP report budget under the configured trust, and its bounded memory (048 task 8.5, design D9)', () => {
  /** The one ingress address `createTrustProxy` trusts in this app. */
  const INGRESS = '192.0.2.10';
  const SEAM_MAX = 5;
  const SEAM_CAP = 20;
  let harness: TelemetryTestHarness;
  // Undefined when `beforeAll` fails, so `afterAll` reports only the first failure.
  let app: App | undefined;
  let budget: CspReportBudget;

  beforeAll(async () => {
    harness = registeredHarness();
    budget = createCspReportBudget({ max: SEAM_MAX, windowMs: 60_000, maxEntries: SEAM_CAP });
    app = await createApp({
      ...(await harnessPools()),
      authSecret: TEST_SECRET,
      cerbosAddress: 'localhost:3593',
      allowedOrigins: [ORIGIN],
      trustProxy: createTrustProxy({ hops: 1, cidrs: [`${INGRESS}/32`] }),
      // Spread so this file type-checks before `CreateAppOptions.cspReportBudget` exists.
      ...{ cspReportBudget: budget },
    });
  }, 120_000);

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    await harness.reset();
  });

  function report(peer: string, forwardedFor?: string) {
    if (app === undefined) throw new Error('the app failed to start');
    return app.app.inject({
      method: 'POST',
      url: ROUTE,
      remoteAddress: peer,
      headers: {
        'content-type': CSP_REPORT,
        ...(forwardedFor === undefined ? {} : { 'x-forwarded-for': forwardedFor }),
      },
      payload: IMG_REPORT,
    });
  }

  async function sendAll(count: number, send: () => ReturnType<typeof report>): Promise<void> {
    for (let index = 0; index < count; index += 1) {
      const response = await send();
      expect(response.statusCode, `report ${String(index + 1)}: ${response.body}`).toBe(204);
      expect(response.body).toBe('');
    }
  }

  it('through the trusted ingress, the bucket is the forwarded address: over its budget it is dropped, and another forwarded address still counts', async () => {
    const client = randomPublicIp();
    await sendAll(SEAM_MAX, () => report(INGRESS, client));
    expect(await cspCounterTotals(harness)).toEqual({ 'img-src': SEAM_MAX });
    await harness.reset();

    await sendAll(1, () => report(INGRESS, client));
    expect(await cspCounterTotals(harness), 'over budget: not counted').toEqual({});

    await sendAll(1, () => report(INGRESS, randomPublicIp()));
    expect(await cspCounterTotals(harness), 'the ingress itself is not the key').toEqual({
      'img-src': 1,
    });
  });

  it('from an untrusted peer, a spoofed X-Forwarded-For is ignored: fresh forwarded addresses share the peer budget, and another peer still counts', async () => {
    const peer = randomPublicIp();
    await sendAll(SEAM_MAX, () => report(peer, randomPublicIp()));
    expect(await cspCounterTotals(harness)).toEqual({ 'img-src': SEAM_MAX });
    await harness.reset();

    await sendAll(1, () => report(peer, randomPublicIp()));
    expect(await cspCounterTotals(harness), 'a fresh spoofed address picks no bucket').toEqual({});

    await sendAll(1, () => report(randomPublicIp(), randomPublicIp()));
    expect(await cspCounterTotals(harness)).toEqual({ 'img-src': 1 });
  });

  it('the key is clientIpKey(request.ip): IPv6 peers in one /64 share a bucket, another /64 has its own', async () => {
    const prefix = randomIpv6Prefix();
    let host = 0;
    await sendAll(SEAM_MAX, () => {
      host += 1;
      return report(`${prefix}::${host.toString(16)}`);
    });
    expect(await cspCounterTotals(harness)).toEqual({ 'img-src': SEAM_MAX });
    await harness.reset();

    await sendAll(1, () => report(`${prefix}::ffff:1234`));
    expect(await cspCounterTotals(harness), 'a rotated address in the same /64 is over').toEqual(
      {},
    );

    await sendAll(1, () => report(`${randomIpv6Prefix()}::1`));
    expect(await cspCounterTotals(harness)).toEqual({ 'img-src': 1 });
  });

  it('many distinct addresses keep the store at its configured cap, evicting old keys instead of growing', async () => {
    const exhausted = randomPublicIp();
    await sendAll(SEAM_MAX + 1, () => report(INGRESS, exhausted));
    expect(budget.size).toBeLessThanOrEqual(SEAM_CAP);
    await harness.reset();

    const rotations = SEAM_CAP * 3;
    await sendAll(rotations, () => report(INGRESS, randomPublicIp()));

    expect(budget.size, 'the store stays at its cap').toBe(SEAM_CAP);
    expect(await cspCounterTotals(harness), 'every fresh address is within its budget').toEqual({
      'img-src': rotations,
    });
    await harness.reset();

    // The exhausted address was evicted, so it starts a fresh bucket.
    await sendAll(1, () => report(INGRESS, exhausted));
    expect(await cspCounterTotals(harness)).toEqual({ 'img-src': 1 });
    expect(budget.size).toBe(SEAM_CAP);
  });
});

describe('createCspReportBudget: the per-address bucket and its LRU cap (048 task 8.5, design D9, Q26)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('CSP_REPORT_BUDGET caps its store explicitly', () => {
    expect(Number.isSafeInteger(CSP_REPORT_BUDGET.maxEntries)).toBe(true);
    expect(CSP_REPORT_BUDGET.maxEntries).toBeGreaterThan(0);
  });

  it('many distinct addresses keep the store at its configured cap', () => {
    const store = createCspReportBudget({ max: 60, windowMs: 60_000, maxEntries: 100 });
    for (let index = 0; index < 10_000; index += 1) {
      expect(store.take(`10.0.${String(index >> 8)}.${String(index & 0xff)}`)).toBe(true);
      expect(store.size).toBeLessThanOrEqual(100);
    }
    expect(store.size).toBe(100);
  });

  it('the least recently used address is evicted first, and an evicted address starts a fresh budget', () => {
    const store = createCspReportBudget({ max: 1, windowMs: 60_000, maxEntries: 3 });
    expect(store.take('a')).toBe(true);
    expect(store.take('b')).toBe(true);
    expect(store.take('c')).toBe(true);
    expect(store.size).toBe(3);

    expect(store.take('a'), 'a is over its budget, and now the most recently used').toBe(false);
    expect(store.take('d'), 'a new key evicts the least recently used, b').toBe(true);
    expect(store.size).toBe(3);

    expect(store.take('a'), 'a was kept: still over its budget').toBe(false);
    expect(store.take('b'), 'b was evicted: a fresh budget').toBe(true);
    expect(store.size).toBe(3);
  });

  it('60 reports per 60 seconds: the 61st is refused until the window has passed', () => {
    vi.useFakeTimers({
      toFake: ['Date', 'performance'],
      now: new Date('2026-01-01T00:00:00.000Z'),
    });
    const store = createCspReportBudget(CSP_REPORT_BUDGET);
    for (let index = 0; index < 60; index += 1) {
      expect(store.take('198.51.100.7'), `report ${String(index + 1)}`).toBe(true);
    }
    expect(store.take('198.51.100.7')).toBe(false);
    expect(store.take('198.51.100.8'), 'another address has its own budget').toBe(true);

    vi.advanceTimersByTime(59_000);
    expect(store.take('198.51.100.7'), 'still inside the window').toBe(false);

    vi.advanceTimersByTime(1_001);
    expect(store.take('198.51.100.7'), 'a new window').toBe(true);
  });
});
