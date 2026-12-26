/**
 * Task 23.13 (design Q41, D14): outside test, startup fails when no OTLP
 * endpoint is configured, unless `TAYZU_TELEMETRY_DISABLED=true` is set
 * explicitly (which logs exactly one startup warning). No spec scenario; the
 * Verify clause is the contract.
 *
 * ## Production symbols expected
 *
 * ```ts
 * // apps/api/src/telemetry.ts
 * startTelemetry(env): Telemetry | undefined
 * ```
 *
 * - Outside test (`env.NODE_ENV ?? process.env.NODE_ENV` is not `test`), with
 *   no OTLP endpoint variable set and `TAYZU_TELEMETRY_DISABLED` not `true`,
 *   it THROWS an `Error` that names `OTEL_EXPORTER_OTLP_ENDPOINT` and
 *   `TAYZU_TELEMETRY_DISABLED`.
 * - With an endpoint it starts the SDK and returns a `Telemetry`.
 * - With `TAYZU_TELEMETRY_DISABLED=true` (and no endpoint) it returns
 *   `undefined` and emits exactly ONE warning (through `console.warn`,
 *   `process.stderr.write` or `process.emitWarning`) that mentions
 *   `TAYZU_TELEMETRY_DISABLED`.
 * - In test (`NODE_ENV=test`) the existing behavior is unchanged: no endpoint
 *   returns `undefined` without throwing (otel-export.int.test.ts).
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

import { api } from '@opentelemetry/sdk-node';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { startTelemetry } from './telemetry.js';

type Env = Record<string, string | undefined>;

const ENDPOINT = 'http://127.0.0.1:1';

function prod(overrides: Env = {}): Env {
  return { NODE_ENV: 'production', ...overrides };
}

/** Counts the warnings emitted through any of the plausible channels. */
function captureWarnings(): () => string[] {
  const seen: string[] = [];
  const record = (chunk: unknown): void => {
    seen.push(typeof chunk === 'string' ? chunk : chunk instanceof Error ? chunk.message : '');
  };
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    record(args.map(String).join(' '));
  });
  vi.spyOn(process, 'emitWarning').mockImplementation((warning: string | Error) => {
    record(warning);
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
    record(chunk);
    return true;
  });
  return () => seen.filter((line) => line.includes('TAYZU_TELEMETRY_DISABLED'));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('startup requires an OTLP endpoint outside test (Q41, D14)', () => {
  it('fails startup when no endpoint is configured outside test', () => {
    vi.stubEnv('NODE_ENV', 'production');
    let caught: unknown;
    try {
      startTelemetry(prod());
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toContain('OTEL_EXPORTER_OTLP_ENDPOINT');
    expect(message).toContain('TAYZU_TELEMETRY_DISABLED');
  });

  it('fails when the flag is set to anything but the exact value true', () => {
    vi.stubEnv('NODE_ENV', 'production');
    for (const value of ['false', '1', 'TRUE', 'yes', '']) {
      expect(() => startTelemetry(prod({ TAYZU_TELEMETRY_DISABLED: value }))).toThrow(
        /TAYZU_TELEMETRY_DISABLED/,
      );
    }
  });

  it('passes with an endpoint configured, and starts the SDK', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const warnings = captureWarnings();
    const telemetry = startTelemetry(prod({ OTEL_EXPORTER_OTLP_ENDPOINT: ENDPOINT }));
    try {
      expect(telemetry).toBeDefined();
      expect(warnings()).toHaveLength(0);
    } finally {
      await telemetry?.shutdown().catch(() => undefined);
    }
  });

  it('passes with the explicit disable flag and logs exactly one startup warning', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const warnings = captureWarnings();
    expect(startTelemetry(prod({ TAYZU_TELEMETRY_DISABLED: 'true' }))).toBeUndefined();
    expect(warnings()).toHaveLength(1);
  });

  it('does not fail in test without an endpoint', () => {
    vi.stubEnv('NODE_ENV', 'test');
    expect(startTelemetry({ NODE_ENV: 'test' })).toBeUndefined();
  });
});

/**
 * Task 3.5c of change 046 (design D8, Resolved decision Q100): "`apps/api/src/telemetry.test.ts`
 * (or the file that already tests `startTelemetry`) covers the OTLP metric exporter selecting
 * delta temporality for counters and histograms and cumulative for up-down counters".
 *
 * D8, metrics pipeline: "Counters and histograms arrive with delta temporality (Q100): the
 * workloads' OTLP metric exporter prefers delta". The contract row "Delta temporality (Q100)":
 * "exported as deltas at the source (`temporalityPreference: delta` in
 * `apps/api/src/telemetry.ts` ...); the collector converts nothing; up-down counters and gauges
 * stay as they are". Q100: the `azure_monitor` exporter writes each point's value to
 * `AppMetrics` unchanged and the alert queries sum the points of a window, so a cumulative
 * counter would fire every alert on every evaluation after its first increment.
 *
 * ## How the exporter is reached
 *
 * Through its observable effect, with no new seam: `startTelemetry` starts the SDK with its
 * OTLP endpoint at an in-process receiver (as the test above and `otel-export.int.test.ts` do),
 * the test records one value on each instrument kind through the global meter the SDK
 * registers, and `shutdown` collects and exports once. The receiver reads each metric's
 * `aggregationTemporality` from the OTLP/HTTP JSON body: `1` is `AGGREGATION_TEMPORALITY_DELTA`
 * and `2` is `AGGREGATION_TEMPORALITY_CUMULATIVE`.
 *
 * - The SDK registers its meter provider globally, and an earlier `startTelemetry` of this file
 *   leaves its (shut down) provider registered, so the global meter API is disabled first.
 * - `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE` is removed from the process environment,
 *   so the preference comes from `telemetry.ts` alone (D8: "at the source").
 *
 * ## Why this fails right now
 *
 * `telemetry.ts` builds `new OTLPMetricExporter({ url })` with no `temporalityPreference`, so
 * the SDK's default (cumulative) applies to every instrument: the counter and the histogram
 * arrive with `aggregationTemporality` 2 instead of 1.
 */
describe('The OTLP metric exporter prefers delta temporality (046 task 3.5c, design D8, Q100)', () => {
  /** OTLP `AggregationTemporality`, as the OTLP/HTTP JSON body encodes it. */
  const AGGREGATION_TEMPORALITY_DELTA = 1;
  const AGGREGATION_TEMPORALITY_CUMULATIVE = 2;
  const METER = '@tayzu/api-telemetry-test';

  interface Receiver {
    readonly endpoint: string;
    readonly received: { readonly path: string; readonly body: string }[];
    close(): Promise<void>;
  }

  async function startReceiver(): Promise<Receiver> {
    const received: { path: string; body: string }[] = [];
    const server: Server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const raw = Buffer.concat(chunks);
        const body = request.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw;
        received.push({ path: request.url ?? '', body: body.toString('utf8') });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    return {
      endpoint: `http://127.0.0.1:${String(port)}`,
      received,
      close: () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => {
            resolve();
          });
        }),
    };
  }

  interface ExportedMetric {
    readonly kind: 'sum' | 'histogram' | 'other';
    readonly temporality: unknown;
    readonly isMonotonic: unknown;
  }

  interface JsonAggregation {
    aggregationTemporality?: number | string;
    isMonotonic?: boolean;
  }

  /** Every metric of `METER` in the received OTLP/HTTP JSON metric exports, by name. */
  function exportedMetrics(received: Receiver['received']): Map<string, ExportedMetric[]> {
    const out = new Map<string, ExportedMetric[]>();
    for (const item of received.filter((r) => r.path.endsWith('/v1/metrics'))) {
      const parsed = JSON.parse(item.body) as {
        resourceMetrics?: {
          scopeMetrics?: {
            scope?: { name?: string };
            metrics?: { name?: string; sum?: JsonAggregation; histogram?: JsonAggregation }[];
          }[];
        }[];
      };
      for (const rm of parsed.resourceMetrics ?? []) {
        for (const sm of rm.scopeMetrics ?? []) {
          if (sm.scope?.name !== METER) continue;
          for (const metric of sm.metrics ?? []) {
            const aggregation = metric.sum ?? metric.histogram;
            const kind = metric.sum ? 'sum' : metric.histogram ? 'histogram' : 'other';
            const list = out.get(metric.name ?? '') ?? [];
            list.push({
              kind,
              temporality: aggregation?.aggregationTemporality,
              isMonotonic: aggregation?.isMonotonic,
            });
            out.set(metric.name ?? '', list);
          }
        }
      }
    }
    return out;
  }

  it('the OTLP metric exporter selects delta temporality for counters and histograms and cumulative for up-down counters', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE', undefined);
    const receiver = await startReceiver();
    // The SDK registers its meter provider globally; drop any earlier registration first.
    api.metrics.disable();
    const telemetry = startTelemetry(prod({ OTEL_EXPORTER_OTLP_ENDPOINT: receiver.endpoint }));
    try {
      expect(telemetry, 'the SDK started').toBeDefined();
      // GIVEN the SDK started by startTelemetry, WHEN one value is recorded on each instrument
      // kind ...
      const meter = api.metrics.getMeter(METER);
      meter.createCounter('telemetry_test.counter').add(3);
      meter.createHistogram('telemetry_test.histogram').record(5);
      meter.createUpDownCounter('telemetry_test.up_down_counter').add(2);
      meter
        .createObservableUpDownCounter('telemetry_test.observable_up_down_counter')
        .addCallback((result) => {
          result.observe(4);
        });
    } finally {
      // ... AND the SDK shuts down, which collects and exports once.
      await telemetry?.shutdown();
      api.metrics.disable();
      await receiver.close();
    }

    const exported = exportedMetrics(receiver.received);
    const only = (name: string): ExportedMetric | undefined => {
      const list = exported.get(name) ?? [];
      expect(list, `${name} exported once`).toHaveLength(1);
      return list[0];
    };

    // THEN the counter and the histogram arrive as deltas ...
    const counter = only('telemetry_test.counter');
    expect(counter?.kind, 'telemetry_test.counter is a sum').toBe('sum');
    expect(counter?.isMonotonic, 'telemetry_test.counter is monotonic').toBe(true);
    expect(counter?.temporality, 'temporality of the counter').toBe(AGGREGATION_TEMPORALITY_DELTA);

    const histogram = only('telemetry_test.histogram');
    expect(histogram?.kind, 'telemetry_test.histogram is a histogram').toBe('histogram');
    expect(histogram?.temporality, 'temporality of the histogram').toBe(
      AGGREGATION_TEMPORALITY_DELTA,
    );

    // ... AND the up-down counters, synchronous and observable, stay cumulative.
    for (const name of [
      'telemetry_test.up_down_counter',
      'telemetry_test.observable_up_down_counter',
    ]) {
      const upDown = only(name);
      expect(upDown?.kind, `${name} is a sum`).toBe('sum');
      expect(upDown?.isMonotonic, `${name} is not monotonic`).toBe(false);
      expect(upDown?.temporality, `temporality of ${name}`).toBe(
        AGGREGATION_TEMPORALITY_CUMULATIVE,
      );
    }
  }, 20_000);
});

/**
 * Task 10.3 of 006-workflow-engine-core (design, "Observability contract"): the address of a webhook
 * can have a secret in its path, so the worker of the workflows makes no span of an outgoing request:
 * `startTelemetry(env, { outgoingRequests: false })`. Every other process keeps them.
 */
describe('the spans of the outgoing requests (006 task 10.3)', () => {
  const SECRET_PATH = 'secret-in-the-path-51c8';
  const SPAN_KIND_CLIENT = 3;

  interface ExportedSpans {
    readonly resourceSpans?: readonly {
      readonly scopeSpans?: readonly {
        readonly spans?: readonly { readonly name: string; readonly kind: number }[];
      }[];
    }[];
  }

  /** What a process with these options exports of a request by http and another one by https. */
  async function exportedWith(...options: readonly string[]) {
    const bodies: string[] = [];
    const collector = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        if (request.url === '/v1/traces') bodies.push(Buffer.concat(chunks).toString('utf8'));
        response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      });
    }).listen(0, '127.0.0.1');
    await once(collector, 'listening');
    const { port } = collector.address() as AddressInfo;
    const script = fileURLToPath(new URL('./__fixtures__/outgoing-requests.ts', import.meta.url));
    const child = spawn(process.execPath, ['--import', 'tsx', script, ...options], {
      env: {
        PATH: process.env['PATH'],
        NODE_ENV: 'production',
        OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${String(port)}`,
        TEST_PATH: `/${SECRET_PATH}`,
      },
      stdio: 'ignore',
    });
    const [code] = (await once(child, 'exit')) as [number | null];
    collector.closeAllConnections();
    collector.close();
    expect(code).toBe(0);
    const spans = bodies
      .flatMap((body) => (JSON.parse(body) as ExportedSpans).resourceSpans ?? [])
      .flatMap(({ scopeSpans }) => scopeSpans ?? [])
      .flatMap((scope) => scope.spans ?? []);
    // The export works, whatever the requests did.
    expect(spans.map(({ name }) => name)).toContain('of-the-test');
    return { text: bodies.join(), clients: spans.filter(({ kind }) => kind === SPAN_KIND_CLIENT) };
  }

  it('there are none when they are off, so no address is exported', async () => {
    const { text, clients } = await exportedWith(JSON.stringify({ outgoingRequests: false }));

    expect(clients).toEqual([]);
    expect(text).not.toContain(SECRET_PATH);
  }, 30_000);

  it('they stay for every other process', async () => {
    expect((await exportedWith()).clients.length).toBeGreaterThan(0);
  }, 30_000);
});
