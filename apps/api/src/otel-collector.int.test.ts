/**
 * The platform's telemetry collector (change 046, design D8 and D15; Resolved decisions Q43,
 * Q44 and Q56; Q43 amends `048` Q40). Group 3 of `tasks.md`; this file starts with task 3.1,
 * and tasks 3.2 to 3.5 add their `describe` blocks below, reusing the harness (3.5a nests in
 * 3.5's block, 3.5b in 3.3's).
 *
 * Task 3.1: "`apps/api/src/otel-collector.int.test.ts` starts the pinned collector image with
 * `config/otel-collector/config.yaml` and the file-exporter overlay
 * `apps/api/src/__fixtures__/otel-collector-overlay.yaml`, and covers 'Third-party error text
 * never leaves the platform': spans of the `better-auth` and `@opentelemetry/instrumentation-pg`
 * scopes, each with an error status message and an `exception` event carrying a marker, export
 * with `error.type` kept and neither the message nor the event, the marker in no exported
 * record, and a span of a `@tayzu/*` scope keeping its status message."
 *
 * Scenario (`specs/platform-deployment/spec.md`), "Third-party error text never leaves the
 * platform":
 *
 * - GIVEN the pinned collector running the platform's configuration
 * - WHEN it receives spans of the authentication library's scope and of the database
 *   instrumentation's scope, each with an error status message and an exception event carrying
 *   a marker
 * - THEN the exported spans keep their error type but have no status message and no exception
 *   event, the marker appears in no exported record, and a span of a platform tracer keeps its
 *   status message
 *
 * The Observability contract's "Collector processing rules" add: "No sampling, no drop | logs,
 * metrics, every span not matched above | exported unchanged", and D8 drops the `exception`
 * events "of those spans" only, so the `@tayzu/*` span is also checked to keep its events.
 *
 * ## The harness
 *
 * - The image is the `otel-collector` stage of `scripts/ci/Dockerfile.images` (task 1.2), read
 *   from that file and never written here.
 * - The container runs as the caller's uid and gid with two host directories mounted (see the
 *   overlay): the file exporter's output and the `file_storage` directory. Its OTLP/HTTP port
 *   4318 is published on a free loopback port (`-p 127.0.0.1::4318`, read back with
 *   `docker port`).
 * - Spans are sent with the SDK exporter the API already depends on
 *   (`@opentelemetry/exporter-trace-otlp-http`, D15), through a `BasicTracerProvider` whose
 *   tracer names are the instrumentation scopes, as the real libraries do (`better-auth`
 *   1.7.7 calls `recordException` and `setStatus` with the error's message).
 * - Docker is required: `beforeAll` fails with an explicit message when `docker info` fails.
 *
 * ## What the production file must provide (for the implementer)
 *
 * - `config/otel-collector/config.yaml`, loadable by the pinned contrib image together with the
 *   overlay (the collector merges `--config` files: later maps merge, later lists replace).
 * - An `otlp` receiver with the HTTP protocol listening on `0.0.0.0:4318` (D6: OTLP/HTTP).
 * - `service.pipelines` named `traces`, `metrics` and `logs` (the overlay replaces each
 *   pipeline's `exporters` list and nothing else), each exporting to `azure_monitor`.
 * - A `file_storage` extension (the queue storage of Q44 and Q56); the overlay points its
 *   `directory` at a mounted directory and starts only that extension.
 * - Block-style YAML for `service` (this file reads it with the YAML subset reader of
 *   `__fixtures__/workflow-yaml.ts`).
 * - Observable effect only: third-party spans lose status message and `exception` events and
 *   keep `error.type`; `@tayzu/*` spans pass unchanged. The processors' names and internals
 *   are not asserted.
 *
 * ## Why this fails right now
 *
 * `config/otel-collector/config.yaml` does not exist (task 3.1 creates it), so the harness and
 * the overlay check fail on its absence, after Docker and the pinned image are found.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import {
  AggregationTemporalityPreference,
  OTLPMetricExporter,
} from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { api, logs, metrics, resources, tracing } from '@opentelemetry/sdk-node';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import * as authContract from '../../../packages/auth/src/telemetry/contract.js';
import { TEST_SECRET } from '../../../packages/auth/src/__fixtures__/test-secret.js';
import * as identityContract from '../../../packages/auth/src/telemetry/identity-contract.js';
import * as authzContract from '../../../packages/authz/src/telemetry/contract.js';
import * as catalogContract from '../../../packages/catalog/src/telemetry/contract.js';
import { harnessPools } from './__fixtures__/pools.js';
import {
  child,
  indentOf,
  isSkippable,
  listOf,
  parseYaml,
  type YamlNode,
} from './__fixtures__/workflow-yaml.js';

/**
 * Task 3.4 starts the real API in this process (`start` of `main.ts`, as
 * `otel-export.int.test.ts` does), so `@tayzu/db`'s `createPool` hands out the harness pools.
 * The auth pool is switchable (see `authPoolTarget` in the task 3.4 block): the real harness
 * pool, a broken pool, or a pool that sends a marked value to PostgreSQL as a uuid. The other
 * blocks of this file never build a pool, so the mock does not touch them.
 */
const poolState = vi.hoisted(() => ({
  pools: new Map<string, unknown>(),
  /** Which auth pool the API's auth pool forwards to: a key of `pools`. */
  authTarget: 'auth',
}));

vi.mock('@tayzu/db', async (importActual) => {
  const actual = await importActual<typeof import('@tayzu/db')>();
  return {
    ...actual,
    createPool: vi.fn((url: string) => {
      const role = url.includes('tayzu_auth') ? 'auth' : 'app';
      const fixed = poolState.pools.get(role) as object;
      // Each property is read from the pool selected at the time of the call.
      return new Proxy(fixed, {
        get(_fixed, prop) {
          if (prop === 'end') return () => Promise.resolve();
          const selected = role === 'auth' ? poolState.pools.get(poolState.authTarget) : undefined;
          const target = typeof selected === 'object' && selected !== null ? selected : fixed;
          const value: unknown = Reflect.get(target, prop, target);
          return typeof value === 'function'
            ? (value as (...args: unknown[]) => unknown).bind(target)
            : value;
        },
      });
    }),
  };
});

import { start, type RunningServer } from './main.js';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const IMAGES_PATH = join(REPO_ROOT, 'scripts', 'ci', 'Dockerfile.images');
const PRODUCTION_CONFIG = join(REPO_ROOT, 'config', 'otel-collector', 'config.yaml');
const OVERLAY = fileURLToPath(
  new URL('./__fixtures__/otel-collector-overlay.yaml', import.meta.url),
);

/** Where the overlay expects the two mounted directories inside the container. */
const CONTAINER_EXPORT_DIR = '/var/lib/tayzu-otelcol-test/export';
const CONTAINER_STORAGE_DIR = '/var/lib/tayzu-otelcol-test/storage';
const CONTAINER_CONFIG = '/etc/tayzu-otelcol/config.yaml';
const CONTAINER_OVERLAY = '/etc/tayzu-otelcol/overlay.yaml';
const OTLP_HTTP_PORT = 4318;

/** The platform's own tracers (design D8: "scope name does not start with `@tayzu/`"). */
const PLATFORM_SCOPE_PREFIX = '@tayzu/';

// ---------------------------------------------------------------------------
// Pinned image and Docker.
// ---------------------------------------------------------------------------

/** The image of the `otel-collector` stage of `scripts/ci/Dockerfile.images` (task 1.2). */
function pinnedCollectorImage(): string {
  const images = readFileSync(IMAGES_PATH, 'utf8');
  const stages = images
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter((words) => words[0] === 'FROM' && words[2] === 'AS' && words[3] === 'otel-collector');
  const [stage, ...others] = stages;
  const image = stage?.[1];
  if (image === undefined || others.length > 0) {
    throw new Error(
      `scripts/ci/Dockerfile.images has ${String(stages.length)} otel-collector stages, expected exactly one`,
    );
  }
  if (!/^otel\/opentelemetry-collector-contrib:[\w.-]+@sha256:[0-9a-f]{64}$/.test(image)) {
    throw new Error(`the otel-collector stage is not a contrib image pinned by digest: ${image}`);
  }
  return image;
}

function docker(args: readonly string[]): string {
  return execFileSync('docker', [...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString('utf8');
}

/** Fails, never skips, when Docker cannot run the collector. */
function requireDocker(): void {
  try {
    docker(['info']);
  } catch {
    throw new Error(
      'Docker is not available: otel-collector.int.test.ts runs the pinned collector image ' +
        '(scripts/ci/Dockerfile.images, stage otel-collector). Start the Docker daemon and rerun.',
    );
  }
}

function requireProductionConfig(): void {
  if (!existsSync(PRODUCTION_CONFIG)) {
    throw new Error(
      'config/otel-collector/config.yaml does not exist: the platform collector configuration ' +
        '(046 design D8) is what this test runs.',
    );
  }
}

/** The container's stdout and stderr (the collector logs to stderr), best effort. */
function containerLogs(name: string): string {
  const result = spawnSync('docker', ['logs', name], { encoding: 'utf8' });
  return `${result.stdout}${result.stderr}`;
}

function isRunning(name: string): boolean {
  try {
    return docker(['inspect', '-f', '{{.State.Running}}', name]).trim() === 'true';
  } catch {
    return false;
  }
}

function hostPort(name: string, containerPort: number): string {
  const output = docker(['port', name, `${String(containerPort)}/tcp`]);
  const match = /:(\d+)\s*$/m.exec(output.trim());
  if (match?.[1] === undefined) {
    throw new Error(`no host port bound for ${String(containerPort)}/tcp: ${output}`);
  }
  return match[1];
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// The collector harness (shared by tasks 3.1 to 3.5).
// ---------------------------------------------------------------------------

interface Collector {
  /** The OTLP/HTTP base URL on the host, e.g. `http://127.0.0.1:49153`. */
  readonly endpoint: string;
  readonly containerName: string;
  /** Host directory of the file exporter's output. */
  readonly exportDir: string;
  /** Host directory of the `file_storage` extension. */
  readonly storageDir: string;
  /** Every exported byte, all files of the export directory concatenated. */
  exportedText(): string;
  /** Every exported OTLP JSON line, parsed. */
  exportedRecords(): Record<string, unknown>[];
  stop(): void;
}

interface CollectorOptions {
  /** Extra `--config` files (host paths), merged after the production file and the overlay. */
  readonly extraConfigs?: readonly string[];
  /** Extra container environment variables. */
  readonly env?: Readonly<Record<string, string>>;
}

async function startCollector(options: CollectorOptions = {}): Promise<Collector> {
  requireDocker();
  const image = pinnedCollectorImage();
  requireProductionConfig();

  const exportDir = mkdtempSync(join(tmpdir(), 'tayzu-otelcol-export-'));
  const storageDir = mkdtempSync(join(tmpdir(), 'tayzu-otelcol-storage-'));
  const containerName = `tayzu-otelcol-test-${randomUUID()}`;
  const user =
    typeof process.getuid === 'function' && typeof process.getgid === 'function'
      ? ['--user', `${String(process.getuid())}:${String(process.getgid())}`]
      : [];
  const extraConfigs = (options.extraConfigs ?? []).map((path, index) => ({
    host: path,
    container: `/etc/tayzu-otelcol/extra-${String(index)}.yaml`,
  }));
  const envArgs = Object.entries(options.env ?? {}).flatMap(([key, value]) => [
    '-e',
    `${key}=${value}`,
  ]);

  docker([
    'run',
    '-d',
    '--name',
    containerName,
    ...user,
    '-p',
    `127.0.0.1::${String(OTLP_HTTP_PORT)}`,
    ...envArgs,
    '-v',
    `${PRODUCTION_CONFIG}:${CONTAINER_CONFIG}:ro`,
    '-v',
    `${OVERLAY}:${CONTAINER_OVERLAY}:ro`,
    ...extraConfigs.flatMap((c) => ['-v', `${c.host}:${c.container}:ro`]),
    '-v',
    `${exportDir}:${CONTAINER_EXPORT_DIR}`,
    '-v',
    `${storageDir}:${CONTAINER_STORAGE_DIR}`,
    image,
    `--config=${CONTAINER_CONFIG}`,
    `--config=${CONTAINER_OVERLAY}`,
    ...extraConfigs.map((c) => `--config=${c.container}`),
  ]);

  const stop = (): void => {
    try {
      execFileSync('docker', ['rm', '-f', containerName], { stdio: 'pipe' });
    } catch {
      // Already gone.
    }
    rmSync(exportDir, { recursive: true, force: true });
    rmSync(storageDir, { recursive: true, force: true });
  };

  try {
    const deadline = Date.now() + 60_000;
    let endpoint: string | undefined;
    for (;;) {
      if (!isRunning(containerName)) {
        throw new Error(
          `the pinned collector exited with the production configuration and the overlay\n${containerLogs(containerName)}`,
        );
      }
      try {
        endpoint ??= `http://127.0.0.1:${hostPort(containerName, OTLP_HTTP_PORT)}`;
        const probe = await fetch(`${endpoint}/v1/traces`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        });
        await probe.arrayBuffer();
        if (probe.ok) break;
      } catch {
        // Not listening yet.
      }
      if (Date.now() > deadline) {
        throw new Error(
          `the collector's OTLP/HTTP receiver did not answer on ${String(OTLP_HTTP_PORT)}\n${containerLogs(containerName)}`,
        );
      }
      await sleep(250);
    }

    const exportedText = (): string =>
      existsSync(exportDir)
        ? readdirSync(exportDir)
            .sort()
            .map((file) => readFileSync(join(exportDir, file), 'utf8'))
            .join('\n')
        : '';

    return {
      endpoint,
      containerName,
      exportDir,
      storageDir,
      exportedText,
      // Only complete lines: the file exporter may be in the middle of writing the last one.
      exportedRecords: () =>
        (existsSync(exportDir) ? readdirSync(exportDir).sort() : [])
          .map((file) => readFileSync(join(exportDir, file), 'utf8'))
          .flatMap((content) => content.slice(0, content.lastIndexOf('\n') + 1).split('\n'))
          .filter((line) => line.trim().startsWith('{'))
          .map((line) => JSON.parse(line) as Record<string, unknown>),
      stop,
    };
  } catch (error) {
    stop();
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Readers of the file exporter's OTLP JSON.
// ---------------------------------------------------------------------------

interface JsonAnyValue {
  stringValue?: string;
  intValue?: string | number;
  boolValue?: boolean;
  doubleValue?: number;
}

interface JsonKeyValue {
  key: string;
  value?: JsonAnyValue;
}

interface JsonEvent {
  name?: string;
  attributes?: JsonKeyValue[];
}

interface JsonSpan {
  traceId?: string;
  spanId?: string;
  name?: string;
  /** OTLP JSON enum, an integer: 2 is `SPAN_KIND_SERVER`, 3 is `SPAN_KIND_CLIENT`. */
  kind?: number | string;
  attributes?: JsonKeyValue[];
  events?: JsonEvent[];
  status?: { message?: string; code?: number | string };
}

interface ExportedSpan {
  readonly scope: string;
  readonly resource: JsonKeyValue[];
  readonly span: JsonSpan;
}

function exportedSpans(records: readonly Record<string, unknown>[]): ExportedSpan[] {
  const out: ExportedSpan[] = [];
  for (const record of records) {
    const resourceSpans = record['resourceSpans'] as
      | {
          resource?: { attributes?: JsonKeyValue[] };
          scopeSpans?: { scope?: { name?: string }; spans?: JsonSpan[] }[];
        }[]
      | undefined;
    for (const rs of resourceSpans ?? []) {
      for (const ss of rs.scopeSpans ?? []) {
        for (const span of ss.spans ?? []) {
          out.push({ scope: ss.scope?.name ?? '', resource: rs.resource?.attributes ?? [], span });
        }
      }
    }
  }
  return out;
}

function stringAttribute(
  attributes: readonly JsonKeyValue[] | undefined,
  key: string,
): string | undefined {
  return attributes?.find((a) => a.key === key)?.value?.stringValue;
}

/** Polls the export directory until `ready` holds for the parsed records, or the deadline. */
async function waitForExport<T>(
  collector: Collector,
  select: (records: Record<string, unknown>[]) => T,
  ready: (selected: T) => boolean,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const selected = select(collector.exportedRecords());
    if (ready(selected) || Date.now() > deadline) return selected;
    await sleep(200);
  }
}

// ---------------------------------------------------------------------------
// Senders (the SDK's OTLP/HTTP exporter, D15).
// ---------------------------------------------------------------------------

/** Starts a tracer provider exporting to the collector; `use` creates and ends the spans. */
async function sendSpans(
  collector: Collector,
  use: (provider: tracing.BasicTracerProvider) => void,
): Promise<void> {
  const provider = new tracing.BasicTracerProvider({
    resource: resources.resourceFromAttributes({
      'service.name': 'tayzu-otel-collector-test',
    }),
    spanProcessors: [
      new tracing.SimpleSpanProcessor(
        new OTLPTraceExporter({ url: `${collector.endpoint}/v1/traces` }),
      ),
    ],
  });
  try {
    use(provider);
    await provider.forceFlush();
  } finally {
    await provider.shutdown();
  }
}

// ---------------------------------------------------------------------------
// The overlay changes no processor.
// ---------------------------------------------------------------------------

/** A mapping node: every child has a key. */
function isMapping(node: YamlNode): boolean {
  return (
    node.value === '' &&
    node.block === undefined &&
    node.children.length > 0 &&
    node.children.every((c) => c.key !== undefined)
  );
}

/**
 * The collector's merge of two `--config` files: maps merge key by key, anything else (a
 * scalar, a list) in the later file replaces the earlier value.
 */
function mergeYaml(base: YamlNode, later: YamlNode): YamlNode {
  if (!isMapping(base) || !isMapping(later)) return later;
  const merged: YamlNode = { ...base, children: [...base.children] };
  for (const node of later.children) {
    const index = merged.children.findIndex((c) => c.key === node.key);
    const existing = index === -1 ? undefined : merged.children[index];
    if (existing === undefined) merged.children.push(node);
    else merged.children[index] = mergeYaml(existing, node);
  }
  return merged;
}

function pipelinesOf(root: YamlNode): YamlNode[] {
  return child(child(root, 'service'), 'pipelines')?.children ?? [];
}

describe('The collector test overlay replaces only the exporters (046 task 3.1, design D8)', () => {
  it('every pipeline keeps the production processors, and only the exporters are replaced by the file exporter', () => {
    requireProductionConfig();
    const production = parseYaml(readFileSync(PRODUCTION_CONFIG, 'utf8'));
    const overlay = parseYaml(readFileSync(OVERLAY, 'utf8'));

    // The overlay defines no receiver, processor or connector of its own.
    for (const key of ['receivers', 'processors', 'connectors']) {
      expect(child(overlay, key), `the overlay must not define ${key}`).toBeUndefined();
    }

    // It overrides exactly the production pipelines, and only their exporters.
    const productionPipelines = pipelinesOf(production);
    const overlayPipelines = pipelinesOf(overlay);
    expect(productionPipelines.map((p) => p.key).sort()).toEqual(
      expect.arrayContaining(['logs', 'metrics', 'traces']),
    );
    expect(overlayPipelines.map((p) => p.key).sort()).toEqual(
      productionPipelines.map((p) => p.key).sort(),
    );
    for (const pipeline of overlayPipelines) {
      expect(pipeline.children.map((c) => c.key)).toEqual(['exporters']);
    }

    // Production exports to azure_monitor (D8); the overlay exports only to its file exporter.
    const overlayExporters = child(overlay, 'exporters')?.children.map((c) => c.key) ?? [];
    for (const pipeline of productionPipelines) {
      expect(listOf(child(pipeline, 'exporters'))).toContain('azure_monitor');
    }

    // The effective configuration: each pipeline's processors are the production file's.
    const merged = mergeYaml(production, overlay);
    for (const pipeline of productionPipelines) {
      const effective = pipelinesOf(merged).find((p) => p.key === pipeline.key);
      expect(effective, `pipeline ${String(pipeline.key)}`).toBeDefined();
      expect(listOf(child(effective, 'processors'))).toEqual(listOf(child(pipeline, 'processors')));
      expect(listOf(child(effective, 'receivers'))).toEqual(listOf(child(pipeline, 'receivers')));
      const exporters = listOf(child(effective, 'exporters'));
      expect(exporters.length).toBeGreaterThan(0);
      for (const exporter of exporters) {
        expect(exporter).toMatch(/^file(\/|$)/);
        expect(overlayExporters).toContain(exporter);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Task 3.1: third-party error text (Q43, amends 048 Q40).
// ---------------------------------------------------------------------------

describe('Third-party error text is removed (046 task 3.1, design D8, Q43)', () => {
  let collector: Collector | undefined;

  beforeAll(async () => {
    collector = await startCollector();
  }, 180_000);

  afterAll(() => {
    collector?.stop();
  });

  const THIRD_PARTY_SCOPES = [
    { scope: 'better-auth', version: '1.7.7', errorType: 'internal' },
    { scope: '@opentelemetry/instrumentation-pg', version: '0.74.0', errorType: '22P02' },
  ] as const;
  const PLATFORM_SCOPE = '@tayzu/catalog';

  it('Third-party error text never leaves the platform', async () => {
    if (collector === undefined) throw new Error('collector not started');
    const running = collector;
    const runId = randomUUID();
    // The marker is in error text only, never in a span name or an attribute that is kept.
    const marker = `marker-${randomUUID()}`;
    const platformStatus = `platform-status-${runId}`;
    const spanName = (scope: string): string => `collector-test ${scope} ${runId}`;

    await sendSpans(running, (provider) => {
      // GIVEN spans of the authentication library's and the database instrumentation's scopes,
      // each with an error status message and an exception event carrying a marker.
      for (const { scope, version, errorType } of THIRD_PARTY_SCOPES) {
        const span = provider
          .getTracer(scope, version)
          .startSpan(spanName(scope), { attributes: { 'error.type': errorType } });
        const error = new Error(`invalid input syntax for type uuid: "${marker}"`);
        expect(error.stack).toContain(marker);
        span.recordException(error);
        span.setStatus({ code: api.SpanStatusCode.ERROR, message: `failed: ${marker}` });
        span.end();
      }
      // AND a span of a platform tracer with an error status message.
      const platform = provider
        .getTracer(PLATFORM_SCOPE)
        .startSpan(spanName(PLATFORM_SCOPE), { attributes: { 'error.type': 'internal' } });
      platform.setStatus({ code: api.SpanStatusCode.ERROR, message: platformStatus });
      platform.end();
    });

    const names = [...THIRD_PARTY_SCOPES.map((s) => s.scope), PLATFORM_SCOPE].map(spanName);
    const spans = await waitForExport(
      running,
      (records) => exportedSpans(records).filter((s) => names.includes(s.span.name ?? '')),
      (selected) => names.every((name) => selected.some((s) => s.span.name === name)),
    );

    // THEN each third-party span is exported, keeps its error type, and has no status message
    // and no exception event.
    for (const { scope, errorType } of THIRD_PARTY_SCOPES) {
      const exported = spans.filter((s) => s.span.name === spanName(scope));
      expect(exported, `span of scope ${scope} exported once`).toHaveLength(1);
      const [only] = exported;
      expect(only?.scope).toBe(scope);
      expect(stringAttribute(only?.span.attributes, 'error.type')).toBe(errorType);
      expect(only?.span.status?.message ?? '', `status message of ${scope}`).toBe('');
      expect(
        (only?.span.events ?? []).filter((e) => e.name === 'exception'),
        `exception events of ${scope}`,
      ).toEqual([]);
    }

    // AND the marker appears in no exported record.
    expect(running.exportedText()).not.toContain(marker);

    // AND the span of a platform tracer keeps its status message.
    const platform = spans.filter((s) => s.span.name === spanName(PLATFORM_SCOPE));
    expect(platform).toHaveLength(1);
    expect(platform[0]?.scope.startsWith(PLATFORM_SCOPE_PREFIX)).toBe(true);
    expect(platform[0]?.span.status?.message).toBe(platformStatus);
  });

  it('a span of a platform tracer is exported unchanged: status message, error type and exception event kept (contract "No sampling, no drop")', async () => {
    if (collector === undefined) throw new Error('collector not started');
    const running = collector;
    const runId = randomUUID();
    const name = `collector-test platform-unchanged ${runId}`;
    const statusMessage = `platform-status-${runId}`;
    const exceptionMessage = `platform-exception-${runId}`;

    await sendSpans(running, (provider) => {
      const span = provider
        .getTracer('@tayzu/auth')
        .startSpan(name, { attributes: { 'error.type': 'internal' } });
      span.addEvent('exception', {
        'exception.type': 'Error',
        'exception.message': exceptionMessage,
      });
      span.setStatus({ code: api.SpanStatusCode.ERROR, message: statusMessage });
      span.end();
    });

    const spans = await waitForExport(
      running,
      (records) => exportedSpans(records).filter((s) => s.span.name === name),
      (selected) => selected.length > 0,
    );
    expect(spans).toHaveLength(1);
    const [only] = spans;
    expect(only?.scope).toBe('@tayzu/auth');
    expect(stringAttribute(only?.span.attributes, 'error.type')).toBe('internal');
    expect(only?.span.status?.message).toBe(statusMessage);
    const exceptions = (only?.span.events ?? []).filter((e) => e.name === 'exception');
    expect(exceptions).toHaveLength(1);
    expect(stringAttribute(exceptions[0]?.attributes, 'exception.message')).toBe(exceptionMessage);
  });
});

// ---------------------------------------------------------------------------
// Task 3.2: client addresses and URL queries (G1).
// ---------------------------------------------------------------------------

/**
 * Task 3.2: "`apps/api/src/otel-collector.int.test.ts` covers 'Client addresses and queries are
 * removed' for `client.address`, `url.query`, `http.client_ip` and `net.sock.peer.addr` on server
 * and client spans."
 *
 * Scenario (`specs/platform-deployment/spec.md`), "Client addresses and queries are removed":
 *
 * - WHEN the collector receives spans that carry a client address or a URL query
 * - THEN no exported span carries either attribute
 *
 * The requirement says the collector "MUST remove the client address and the URL query from
 * every span"; the Observability contract's "Collector processing rules" row is "Delete
 * addresses and queries | every span | `client.address`, `url.query`, `http.client_ip`,
 * `net.sock.peer.addr` deleted (G1)", and "No sampling, no drop" keeps everything else. So the
 * rule is checked on spans of a `@tayzu/*` scope and of third-party scopes alike, server and
 * client, and every other attribute is checked to survive unchanged. Neither the spec nor D8
 * applies this rule to logs or metrics (their pipelines are `memory_limiter` and `batch` only),
 * so they are not covered here.
 */
describe('Client addresses and URL queries are removed (046 task 3.2, design D8, G1)', () => {
  let collector: Collector | undefined;

  beforeAll(async () => {
    collector = await startCollector();
  }, 180_000);

  afterAll(() => {
    collector?.stop();
  });

  /** The four attributes the processing rule deletes (design D8, G1). */
  const REMOVED_KEYS = ['client.address', 'url.query', 'http.client_ip', 'net.sock.peer.addr'];

  /** A platform tracer and third-party instrumentations: the rule applies to every span. */
  const SCOPES = [
    { scope: '@tayzu/api', version: undefined },
    { scope: '@opentelemetry/instrumentation-http', version: '0.208.0' },
    { scope: 'better-auth', version: '1.7.7' },
  ] as const;

  /** OTLP's `SpanKind` enum values, as the file exporter writes them. */
  const KINDS = [
    { kind: api.SpanKind.SERVER, label: 'server', otlp: 2 },
    { kind: api.SpanKind.CLIENT, label: 'client', otlp: 3 },
  ] as const;

  /** Attributes that must pass unchanged (contract "No sampling, no drop"). */
  const CONTROLS = {
    'http.request.method': 'GET',
    'url.path': '/v1/catalog/entities',
    'url.scheme': 'https',
    'http.route': '/v1/catalog/entities',
    'server.address': 'api.tayzu.internal',
    'http.response.status_code': 200,
  } as const;

  function exportedValue(attributes: readonly JsonKeyValue[] | undefined, key: string): unknown {
    const value = attributes?.find((a) => a.key === key)?.value;
    if (value === undefined) return undefined;
    if (value.intValue !== undefined) return Number(value.intValue);
    return value.stringValue ?? value.boolValue ?? value.doubleValue;
  }

  it('Client addresses and queries are removed', async () => {
    if (collector === undefined) throw new Error('collector not started');
    const running = collector;
    const runId = randomUUID();
    // One distinctive marker per removed attribute, in that attribute's value only.
    const markers: Record<string, string> = Object.fromEntries(
      REMOVED_KEYS.map((key) => [key, `${key.replace(/\W/g, '-')}-marker-${randomUUID()}`]),
    );
    const spanName = (scope: string, label: string): string =>
      `collector-test addresses ${label} ${scope} ${runId}`;

    // WHEN the collector receives server and client spans of a platform tracer and of
    // third-party scopes, each carrying a client address (in its current and older names) and a
    // URL query, next to attributes that must survive.
    await sendSpans(running, (provider) => {
      for (const { scope, version } of SCOPES) {
        for (const { kind, label } of KINDS) {
          const span = provider.getTracer(scope, version).startSpan(spanName(scope, label), {
            kind,
            attributes: {
              ...CONTROLS,
              'client.address': markers['client.address'],
              'url.query': `q=${String(markers['url.query'])}`,
              'http.client_ip': markers['http.client_ip'],
              'net.sock.peer.addr': markers['net.sock.peer.addr'],
            },
          });
          span.end();
        }
      }
    });

    const names = SCOPES.flatMap(({ scope }) => KINDS.map(({ label }) => spanName(scope, label)));
    const spans = await waitForExport(
      running,
      (records) => exportedSpans(records).filter((s) => names.includes(s.span.name ?? '')),
      (selected) => names.every((name) => selected.some((s) => s.span.name === name)),
    );

    for (const { scope } of SCOPES) {
      for (const { label, otlp } of KINDS) {
        const name = spanName(scope, label);
        const exported = spans.filter((s) => s.span.name === name);
        // Every span is still exported (nothing is dropped), with its scope and kind.
        expect(exported, `${label} span of ${scope} exported once`).toHaveLength(1);
        const [only] = exported;
        expect(only?.scope).toBe(scope);
        expect(Number(only?.span.kind), `kind of the ${label} span of ${scope}`).toBe(otlp);

        // THEN no exported span carries a client address or a URL query attribute.
        const keys = (only?.span.attributes ?? []).map((a) => a.key);
        for (const removed of REMOVED_KEYS) {
          expect(keys, `${removed} on the ${label} span of ${scope}`).not.toContain(removed);
        }

        // AND every other attribute passes unchanged.
        for (const [key, value] of Object.entries(CONTROLS)) {
          expect(
            exportedValue(only?.span.attributes, key),
            `${key} on the ${label} span of ${scope}`,
          ).toBe(value);
        }
      }
    }

    // AND no marker appears anywhere in the export.
    const text = running.exportedText();
    for (const [key, marker] of Object.entries(markers)) {
      expect(text, `the ${key} marker in the export`).not.toContain(marker);
    }
  });

  it('each attribute is removed on its own: a span carrying only one of them exports without it', async () => {
    if (collector === undefined) throw new Error('collector not started');
    const running = collector;
    const runId = randomUUID();
    const cases = REMOVED_KEYS.flatMap((key) =>
      KINDS.map(({ kind, label, otlp }) => ({
        key,
        kind,
        label,
        otlp,
        marker: `${key.replace(/\W/g, '-')}-alone-${randomUUID()}`,
        name: `collector-test address-alone ${label} ${key} ${runId}`,
      })),
    );

    await sendSpans(running, (provider) => {
      const tracer = provider.getTracer('@opentelemetry/instrumentation-http', '0.208.0');
      for (const { key, kind, marker, name } of cases) {
        tracer
          .startSpan(name, {
            kind,
            attributes: { 'http.request.method': 'POST', [key]: marker },
          })
          .end();
      }
    });

    const names = cases.map((c) => c.name);
    const spans = await waitForExport(
      running,
      (records) => exportedSpans(records).filter((s) => names.includes(s.span.name ?? '')),
      (selected) => names.every((name) => selected.some((s) => s.span.name === name)),
    );

    const text = running.exportedText();
    for (const { key, label, otlp, marker, name } of cases) {
      const exported = spans.filter((s) => s.span.name === name);
      expect(exported, `${label} span carrying only ${key} exported once`).toHaveLength(1);
      const [only] = exported;
      expect(Number(only?.span.kind)).toBe(otlp);
      expect((only?.span.attributes ?? []).map((a) => a.key)).toEqual(['http.request.method']);
      expect(stringAttribute(only?.span.attributes, 'http.request.method')).toBe('POST');
      expect(text, `the ${key} marker in the export`).not.toContain(marker);
    }
  });
});

// ---------------------------------------------------------------------------
// Task 3.3: security and audit signals pass unchanged (G2).
// ---------------------------------------------------------------------------

/**
 * Task 3.3: "`apps/api/src/otel-collector.int.test.ts` covers 'Security and audit signals pass
 * unchanged': one log record for every `auth.security.*`, `catalog.audit.*` and
 * `catalog.security.*` event, `identity.internal_error` and the prune events declared in the
 * contract modules (read from them, not listed by hand), and the T5b and prune counters, each
 * exported exactly once with its attributes unchanged."
 *
 * Scenario (`specs/platform-deployment/spec.md`), "Security and audit signals pass unchanged":
 *
 * - WHEN the collector receives every declared security and audit event, the identity
 *   internal-error event and the T5b counters
 * - THEN each is exported once, unchanged except that a log record's event name is also copied
 *   into the attribute `event.name`
 *
 * The Observability contract's "Collector processing rules" row is "No sampling, no drop | logs,
 * metrics, every span not matched above | exported unchanged (G2)"; D8 adds "the test of D15
 * fails if a future processor drops an exempt name". Its row "Event name (Q95) | every log
 * record with a non-empty event name | the event name copied into the attribute `event.name`
 * ...; every other field and attribute unchanged" is the one change allowed (task 3.5b): each
 * log record's exported attributes are exactly the sent ones plus `event.name`, and the
 * counters' attributes are exactly the sent ones.
 *
 * ## Where the names come from (never listed here)
 *
 * - Log events: the `LOG_EVENTS` of `@tayzu/auth`, `@tayzu/authz` (its mirror) and
 *   `@tayzu/catalog`, and the `IDENTITY_LOG_EVENTS` of `@tayzu/auth`'s identity contract,
 *   selected by name: the prefixes `auth.security.`, `catalog.audit.`, `catalog.security.` and
 *   `auth.rate_limit.prune` (D12's `auth.rate_limit.prune_completed` and
 *   `auth.rate_limit.prune_failed`), and the name `identity.internal_error`. An event declared
 *   in several modules is sent once, with the union of its declared attributes; an identity
 *   event with `forms` is sent once per form, each with that form's attributes and the event's
 *   `conditional` ones.
 * - Counters: the T5b counters are the `@tayzu/catalog` `METRICS` named in its
 *   `SAMPLING_EXEMPT_SIGNALS` (`tayzu.catalog.context.rejections` and
 *   `tayzu.catalog.validation.failures` today); the prune counters are the `@tayzu/auth` and
 *   `@tayzu/authz` `METRICS` whose names start with `tayzu.auth.rate_limit.prune` (D12's
 *   `tayzu.auth.rate_limit.pruned` and `tayzu.auth.rate_limit.prune_runs`).
 * - The prune names belong to group 10 (task 10.x declares them in both auth contracts), which
 *   runs after group 3 and before group 6 (Q63). Until then the contracts declare none, so the
 *   selection holds no prune name; once they land, this test sends them with no edit here.
 *
 * ## Values
 *
 * Every value is synthetic: the first member of the attribute's closed value set when a
 * contract declares one (per metric first, then contract-wide), a random UUID for an `*.id` or
 * `*_id` key, and otherwise a random `synthetic-<uuid>` string. Each record's body is a
 * run-unique label, so a record is matched to its event and form without any extra attribute.
 */
describe('Security and audit signals pass unchanged (046 task 3.3, design D8, G2)', () => {
  let collector: Collector | undefined;

  beforeAll(async () => {
    collector = await startCollector();
  }, 180_000);

  afterAll(() => {
    collector?.stop();
  });

  /** The OTel log data model's severity numbers of the contracts' three severities. */
  const SEVERITY_NUMBERS = { INFO: 9, WARN: 13, ERROR: 17 } as const;
  type Severity = keyof typeof SEVERITY_NUMBERS;

  const EXEMPT_EVENT_PREFIXES = [
    'auth.security.',
    'catalog.audit.',
    'catalog.security.',
    // D12: the prune job's two events (group 10).
    'auth.rate_limit.prune',
  ] as const;
  const IDENTITY_INTERNAL_ERROR = 'identity.internal_error';
  /**
   * Q95: the attribute the collector copies a log record's OTLP event name into, read by the
   * alert queries as `Properties["event.name"]` (contract row "Event name (Q95)").
   */
  const EVENT_NAME_ATTRIBUTE = 'event.name';
  /** D12: the prune job's two counters (group 10). */
  const PRUNE_COUNTER_PREFIX = 'tayzu.auth.rate_limit.prune';

  const AUTH_SCOPE = authContract.INSTRUMENTATION_SCOPE_NAME;
  const CATALOG_SCOPE = catalogContract.INSTRUMENTATION_SCOPE_NAME;

  interface ExemptLogEvent {
    readonly name: string;
    readonly severity: Severity;
    /** The logger name: the package whose logger emits the event. */
    readonly scope: string;
    /** Declared attribute keys per form; an event with a single form has the form `default`. */
    readonly forms: ReadonlyMap<string, readonly string[]>;
  }

  interface ExemptCounter {
    readonly name: string;
    readonly unit: string;
    readonly scope: string;
    readonly attributes: readonly string[];
  }

  function isExemptEventName(name: string): boolean {
    return (
      name === IDENTITY_INTERNAL_ERROR ||
      EXEMPT_EVENT_PREFIXES.some((prefix) => name.startsWith(prefix))
    );
  }

  /** Every exempt log event the contract modules declare, merged by name. */
  function declaredExemptLogEvents(): ExemptLogEvent[] {
    interface Declaration {
      readonly name: string;
      readonly severity: Severity;
      readonly scope: string;
      readonly forms: Readonly<Record<string, readonly string[]>>;
    }
    const declarations: Declaration[] = [
      ...authContract.LOG_EVENTS.map((e) => ({
        name: e.name,
        severity: e.severity,
        scope: AUTH_SCOPE,
        forms: { default: e.attributes },
      })),
      // `@tayzu/authz` has no logger of its own: its `catalog.*` names are the catalog's.
      ...authzContract.LOG_EVENTS.map((e) => ({
        name: e.name,
        severity: e.severity,
        scope: e.name.startsWith('catalog.') ? CATALOG_SCOPE : AUTH_SCOPE,
        forms: { default: e.attributes },
      })),
      ...catalogContract.LOG_EVENTS.map((e) => ({
        name: e.name,
        severity: e.severity,
        scope: CATALOG_SCOPE,
        forms: { default: e.attributes },
      })),
      ...identityContract.IDENTITY_LOG_EVENTS.map((e) => ({
        name: e.name,
        severity: e.severity,
        scope: AUTH_SCOPE,
        forms: Object.fromEntries(
          Object.entries(e.forms ?? { default: e.attributes ?? [] }).map(([form, keys]) => [
            form,
            [...keys, ...(e.conditional ?? [])],
          ]),
        ),
      })),
    ];

    const byName = new Map<
      string,
      { severity: Severity; scope: string; forms: Map<string, Set<string>> }
    >();
    for (const declaration of declarations) {
      if (!isExemptEventName(declaration.name)) continue;
      let entry = byName.get(declaration.name);
      if (entry === undefined) {
        entry = { severity: declaration.severity, scope: declaration.scope, forms: new Map() };
        byName.set(declaration.name, entry);
      }
      for (const [form, keys] of Object.entries(declaration.forms)) {
        const merged = entry.forms.get(form) ?? new Set<string>();
        for (const key of keys) merged.add(key);
        entry.forms.set(form, merged);
      }
    }
    return [...byName.entries()].map(([name, entry]) => ({
      name,
      severity: entry.severity,
      scope: entry.scope,
      forms: new Map([...entry.forms.entries()].map(([form, keys]) => [form, [...keys]])),
    }));
  }

  /** The T5b counters and the prune counters the contract modules declare, merged by name. */
  function declaredExemptCounters(): ExemptCounter[] {
    const t5b = catalogContract.METRICS.filter((m) =>
      catalogContract.SAMPLING_EXEMPT_SIGNALS.includes(m.name),
    ).map((m) => ({ ...m, scope: CATALOG_SCOPE }));
    const prune = [...authContract.METRICS, ...authzContract.METRICS]
      .filter((m) => m.name.startsWith(PRUNE_COUNTER_PREFIX))
      .map((m) => ({ ...m, scope: AUTH_SCOPE }));

    const byName = new Map<string, { unit: string; scope: string; attributes: Set<string> }>();
    for (const metric of [...t5b, ...prune]) {
      // Both are counters (T5b; D12's "Counter"): they are sent as counters.
      expect(metric.instrumentType, `instrument type of ${metric.name}`).toBe('counter');
      let entry = byName.get(metric.name);
      if (entry === undefined) {
        entry = { unit: metric.unit, scope: metric.scope, attributes: new Set() };
        byName.set(metric.name, entry);
      }
      for (const key of metric.attributes) entry.attributes.add(key);
    }
    return [...byName.entries()].map(([name, entry]) => ({
      name,
      unit: entry.unit,
      scope: entry.scope,
      attributes: [...entry.attributes],
    }));
  }

  const CONTRACT_WIDE_VALUES: readonly Readonly<Record<string, readonly string[]>>[] = [
    authContract.ATTRIBUTE_VALUES,
    authzContract.ATTRIBUTE_VALUES,
    identityContract.IDENTITY_ATTRIBUTE_VALUES,
  ];
  const PER_METRIC_VALUES: readonly Readonly<
    Record<string, Readonly<Record<string, readonly string[]>>>
  >[] = [authContract.METRIC_ATTRIBUTE_VALUES, authzContract.METRIC_ATTRIBUTE_VALUES];

  /** A safe synthetic value for a declared attribute key (see "Values" above). */
  function syntheticValue(key: string, metric?: string): string {
    const perMetric =
      metric === undefined
        ? undefined
        : PER_METRIC_VALUES.map((sets) => sets[metric]?.[key]).find((v) => v !== undefined);
    const closed = perMetric ?? CONTRACT_WIDE_VALUES.map((sets) => sets[key]).find(Boolean);
    const first = closed?.[0];
    if (first !== undefined) return first;
    if (/[._]id$/.test(key)) return randomUUID();
    return `synthetic-${randomUUID()}`;
  }

  /** The exported attributes as a plain map: a string value as itself, any other as its JSON. */
  function attributeMap(attributes: readonly JsonKeyValue[] | undefined): Record<string, unknown> {
    return Object.fromEntries(
      (attributes ?? []).map((a) => [a.key, a.value?.stringValue ?? a.value]),
    );
  }

  interface JsonLogRecord {
    eventName?: string;
    severityNumber?: number | string;
    severityText?: string;
    body?: JsonAnyValue;
    attributes?: JsonKeyValue[];
  }

  interface ExportedLogRecord {
    readonly scope: string;
    readonly resource: JsonKeyValue[];
    readonly record: JsonLogRecord;
  }

  function exportedLogRecords(records: readonly Record<string, unknown>[]): ExportedLogRecord[] {
    const out: ExportedLogRecord[] = [];
    for (const record of records) {
      const resourceLogs = record['resourceLogs'] as
        | {
            resource?: { attributes?: JsonKeyValue[] };
            scopeLogs?: { scope?: { name?: string }; logRecords?: JsonLogRecord[] }[];
          }[]
        | undefined;
      for (const rl of resourceLogs ?? []) {
        for (const sl of rl.scopeLogs ?? []) {
          for (const logRecord of sl.logRecords ?? []) {
            out.push({
              scope: sl.scope?.name ?? '',
              resource: rl.resource?.attributes ?? [],
              record: logRecord,
            });
          }
        }
      }
    }
    return out;
  }

  interface JsonNumberDataPoint {
    attributes?: JsonKeyValue[];
    asInt?: string | number;
    asDouble?: number;
  }

  interface JsonMetric {
    name?: string;
    unit?: string;
    sum?: {
      dataPoints?: JsonNumberDataPoint[];
      isMonotonic?: boolean;
      aggregationTemporality?: number | string;
    };
    gauge?: { dataPoints?: JsonNumberDataPoint[] };
    histogram?: { dataPoints?: unknown[] };
  }

  interface ExportedDataPoint {
    readonly scope: string;
    readonly resource: JsonKeyValue[];
    readonly metric: JsonMetric;
    readonly point: JsonNumberDataPoint;
  }

  /** Every number data point of every exported metric (sum and gauge). */
  function exportedDataPoints(records: readonly Record<string, unknown>[]): ExportedDataPoint[] {
    const out: ExportedDataPoint[] = [];
    for (const record of records) {
      const resourceMetrics = record['resourceMetrics'] as
        | {
            resource?: { attributes?: JsonKeyValue[] };
            scopeMetrics?: { scope?: { name?: string }; metrics?: JsonMetric[] }[];
          }[]
        | undefined;
      for (const rm of resourceMetrics ?? []) {
        for (const sm of rm.scopeMetrics ?? []) {
          for (const metric of sm.metrics ?? []) {
            for (const point of [
              ...(metric.sum?.dataPoints ?? []),
              ...(metric.gauge?.dataPoints ?? []),
            ]) {
              out.push({
                scope: sm.scope?.name ?? '',
                resource: rm.resource?.attributes ?? [],
                metric,
                point,
              });
            }
          }
        }
      }
    }
    return out;
  }

  /**
   * Emits the records and exports them in one batch, on `forceFlush`. A simple processor would
   * send one request per record, and the SDK's OTLP exporter drops every export beyond its
   * concurrency limit (30 by default) on the sender's side, before the collector sees it.
   */
  async function sendLogRecords(
    running: Collector,
    serviceName: string,
    use: (provider: logs.LoggerProvider) => void,
  ): Promise<void> {
    const provider = new logs.LoggerProvider({
      resource: resources.resourceFromAttributes({ 'service.name': serviceName }),
      processors: [
        new logs.BatchLogRecordProcessor({
          exporter: new OTLPLogExporter({ url: `${running.endpoint}/v1/logs` }),
          maxQueueSize: 4096,
          maxExportBatchSize: 4096,
          scheduledDelayMillis: 3_600_000,
          exportTimeoutMillis: 10_000,
        }),
      ],
    });
    try {
      use(provider);
      await provider.forceFlush();
    } finally {
      await provider.shutdown();
    }
  }

  /**
   * Records the counters and exports them once: the periodic reader's interval never fires, and
   * `shutdown` collects and exports exactly once (calling `forceFlush` too would export twice).
   * `temporalityPreference` is the sender's exporter option (task 3.5c); left out, the SDK's
   * default applies.
   */
  async function sendCounters(
    running: Collector,
    serviceName: string,
    use: (provider: metrics.MeterProvider) => void,
    temporalityPreference?: AggregationTemporalityPreference,
  ): Promise<void> {
    const provider = new metrics.MeterProvider({
      resource: resources.resourceFromAttributes({ 'service.name': serviceName }),
      readers: [
        new metrics.PeriodicExportingMetricReader({
          exporter: new OTLPMetricExporter({
            url: `${running.endpoint}/v1/metrics`,
            ...(temporalityPreference === undefined ? {} : { temporalityPreference }),
          }),
          exportIntervalMillis: 3_600_000,
          exportTimeoutMillis: 10_000,
        }),
      ],
    });
    try {
      use(provider);
    } finally {
      await provider.shutdown();
    }
  }

  it('the contract modules declare the security and audit events, identity.internal_error and the T5b counters this test sends', () => {
    const events = declaredExemptLogEvents().map((e) => e.name);
    for (const prefix of ['auth.security.', 'catalog.audit.', 'catalog.security.']) {
      expect(
        events.some((name) => name.startsWith(prefix)),
        `a ${prefix}* event is declared`,
      ).toBe(true);
    }
    expect(events).toContain(IDENTITY_INTERNAL_ERROR);
    const counters = declaredExemptCounters().map((c) => c.name);
    expect(counters).toEqual(
      expect.arrayContaining(
        catalogContract.METRICS.map((m) => m.name).filter((name) =>
          catalogContract.SAMPLING_EXEMPT_SIGNALS.includes(name),
        ),
      ),
    );
    expect(counters.length).toBeGreaterThan(0);
  });

  it('Security and audit signals pass unchanged', async () => {
    if (collector === undefined) throw new Error('collector not started');
    const running = collector;
    const runId = randomUUID();
    const serviceName = `tayzu-otel-collector-test-${runId}`;
    const events = declaredExemptLogEvents();
    const counters = declaredExemptCounters();

    // One record per event and form, with every declared attribute and a run-unique body.
    const sentRecords = events.flatMap((event) =>
      [...event.forms.entries()].map(([form, keys]) => ({
        event,
        form,
        body: `collector-test security-audit ${event.name} ${form} ${runId}`,
        attributes: Object.fromEntries(keys.map((key) => [key, syntheticValue(key)])),
      })),
    );
    // One data point per counter, each with a distinct value (the platform creates its counters
    // with the default value type, a double, so the value is read from `asDouble` or `asInt`).
    const sentPoints = counters.map((counter, index) => ({
      counter,
      value: index + 3,
      attributes: Object.fromEntries(
        counter.attributes.map((key) => [key, syntheticValue(key, counter.name)]),
      ),
    }));

    // WHEN the collector receives every declared security and audit event, the identity
    // internal-error event (and the prune events) ...
    await sendLogRecords(running, serviceName, (provider) => {
      for (const { event, body, attributes } of sentRecords) {
        provider.getLogger(event.scope).emit({
          eventName: event.name,
          severityNumber: SEVERITY_NUMBERS[event.severity],
          severityText: event.severity,
          body,
          attributes,
        });
      }
    });
    // ... AND the T5b counters (and the prune counters).
    await sendCounters(running, serviceName, (provider) => {
      for (const { counter, value, attributes } of sentPoints) {
        provider
          .getMeter(counter.scope)
          .createCounter(counter.name, { unit: counter.unit })
          .add(value, attributes);
      }
    });

    const ofThisRun = (resource: readonly JsonKeyValue[]): boolean =>
      stringAttribute(resource, 'service.name') === serviceName;
    const exported = await waitForExport(
      running,
      (records) => ({
        logRecords: exportedLogRecords(records).filter((r) => ofThisRun(r.resource)),
        points: exportedDataPoints(records).filter((p) => ofThisRun(p.resource)),
      }),
      (selected) =>
        selected.logRecords.length >= sentRecords.length &&
        selected.points.length >= sentPoints.length,
    );

    // THEN each log record is exported exactly once, unchanged: event name, severity, body,
    // logger and every attribute with its value, and exactly one attribute added: the event
    // name copied into `event.name` (Q95, task 3.5b).
    for (const { event, form, body, attributes } of sentRecords) {
      const label = `${event.name} (${form})`;
      const matches = exported.logRecords.filter((r) => r.record.body?.stringValue === body);
      expect(matches, `log record ${label} exported once`).toHaveLength(1);
      const [only] = matches;
      expect(only?.record.eventName, `event name of ${label}`).toBe(event.name);
      expect(only?.scope, `logger of ${label}`).toBe(event.scope);
      expect(Number(only?.record.severityNumber), `severity number of ${label}`).toBe(
        SEVERITY_NUMBERS[event.severity],
      );
      expect(only?.record.severityText, `severity text of ${label}`).toBe(event.severity);
      expect(attributeMap(only?.record.attributes), `attributes of ${label}`).toEqual({
        ...attributes,
        [EVENT_NAME_ATTRIBUTE]: event.name,
      });
    }
    // AND nothing else was exported for this run (no record duplicated or invented).
    expect(exported.logRecords).toHaveLength(sentRecords.length);

    // AND each counter is exported exactly once, unchanged: name, unit, meter, value and every
    // attribute with its value.
    for (const { counter, value, attributes } of sentPoints) {
      const matches = exported.points.filter((p) => p.metric.name === counter.name);
      expect(matches, `counter ${counter.name} exported once`).toHaveLength(1);
      const [only] = matches;
      expect(only?.scope, `meter of ${counter.name}`).toBe(counter.scope);
      expect(only?.metric.unit, `unit of ${counter.name}`).toBe(counter.unit);
      expect(only?.metric.sum?.isMonotonic, `${counter.name} is a monotonic sum`).toBe(true);
      expect(Number(only?.point.asDouble ?? only?.point.asInt), `value of ${counter.name}`).toBe(
        value,
      );
      expect(attributeMap(only?.point.attributes), `attributes of ${counter.name}`).toEqual(
        attributes,
      );
    }
    expect(exported.points).toHaveLength(sentPoints.length);
  }, 60_000);

  // -------------------------------------------------------------------------
  // Task 3.5b: the event name reaches Application Insights (D8, Q95).
  // -------------------------------------------------------------------------

  /**
   * Task 3.5b: "`apps/api/src/otel-collector.int.test.ts` covers, with the production file, the
   * overlay and the pinned image, every log record of task 3.3 exported with the attribute
   * `event.name` equal to its event name and every other attribute unchanged, a record without
   * an event name exported with no `event.name` attribute, and spans and metrics without one;
   * the task 3.3 assertions expect exactly that one added attribute."
   *
   * Design D8, logs pipeline: "`memory_limiter` → `transform` (Q95: copy each record's OTLP event
   * name, when not empty, into the attribute `event.name`, because the `azure_monitor` exporter
   * writes only the record's attributes to `AppTraces.Properties` and drops the event name) →
   * `batch`". The contract row "Event name (Q95)" applies to "every log record with a non-empty
   * event name" and leaves "every other field and attribute unchanged". The traces and metrics
   * pipelines gain nothing (D8: metrics stay `memory_limiter` → `batch`).
   *
   * The records are emitted as the services emit them, `logger.emit({ eventName })`, which sets
   * the OTLP record's top-level event name and no attribute. This block shares the 3.3 block's
   * collector (the production file with the overlay, on the pinned image) and its readers.
   */
  describe('The event name reaches Application Insights (046 task 3.5b, design D8, Q95)', () => {
    /** How often each key appears in an exported attribute list (duplicates included). */
    function keyCount(attributes: readonly JsonKeyValue[] | undefined, key: string): number {
      return (attributes ?? []).filter((a) => a.key === key).length;
    }

    /** The exported attributes as a plain map, without `event.name`. */
    function withoutEventName(
      attributes: readonly JsonKeyValue[] | undefined,
    ): Record<string, unknown> {
      return attributeMap((attributes ?? []).filter((a) => a.key !== EVENT_NAME_ATTRIBUTE));
    }

    it('every log record of task 3.3 is exported with the attribute event.name equal to its event name, every other attribute unchanged', async () => {
      if (collector === undefined) throw new Error('collector not started');
      const running = collector;
      const runId = randomUUID();
      const serviceName = `tayzu-otel-collector-test-${runId}`;
      const events = declaredExemptLogEvents();
      expect(events.length, 'declared security and audit events').toBeGreaterThan(0);

      // The records of task 3.3: one per event and form, every declared attribute, a run-unique
      // body.
      const sentRecords = events.flatMap((event) =>
        [...event.forms.entries()].map(([form, keys]) => ({
          event,
          form,
          body: `collector-test event-name ${event.name} ${form} ${runId}`,
          attributes: Object.fromEntries(keys.map((key) => [key, syntheticValue(key)])),
        })),
      );

      // WHEN the collector receives them, each emitted with its OTLP event name only.
      await sendLogRecords(running, serviceName, (provider) => {
        for (const { event, body, attributes } of sentRecords) {
          expect(
            attributes,
            `${event.name} is sent without an event.name attribute`,
          ).not.toHaveProperty([EVENT_NAME_ATTRIBUTE]);
          provider.getLogger(event.scope).emit({
            eventName: event.name,
            severityNumber: SEVERITY_NUMBERS[event.severity],
            severityText: event.severity,
            body,
            attributes,
          });
        }
      });

      const logRecords = await waitForExport(
        running,
        (records) =>
          exportedLogRecords(records).filter(
            (r) => stringAttribute(r.resource, 'service.name') === serviceName,
          ),
        (selected) => selected.length >= sentRecords.length,
      );

      for (const { event, form, body, attributes } of sentRecords) {
        const label = `${event.name} (${form})`;
        const matches = logRecords.filter((r) => r.record.body?.stringValue === body);
        expect(matches, `log record ${label} exported once`).toHaveLength(1);
        const [only] = matches;

        // THEN it carries the attribute event.name, once, equal to its event name ...
        expect(
          keyCount(only?.record.attributes, EVENT_NAME_ATTRIBUTE),
          `${EVENT_NAME_ATTRIBUTE} attributes of ${label}`,
        ).toBe(1);
        expect(
          stringAttribute(only?.record.attributes, EVENT_NAME_ATTRIBUTE),
          `${EVENT_NAME_ATTRIBUTE} of ${label}`,
        ).toBe(event.name);

        // ... AND every other attribute is unchanged, with nothing else added ...
        expect(withoutEventName(only?.record.attributes), `other attributes of ${label}`).toEqual(
          attributes,
        );

        // ... AND every other field is unchanged: the event name itself, logger, severity, body.
        expect(only?.record.eventName, `event name of ${label}`).toBe(event.name);
        expect(only?.scope, `logger of ${label}`).toBe(event.scope);
        expect(Number(only?.record.severityNumber), `severity number of ${label}`).toBe(
          SEVERITY_NUMBERS[event.severity],
        );
        expect(only?.record.severityText, `severity text of ${label}`).toBe(event.severity);

        // The copy is a record attribute, not a resource attribute.
        expect(
          only?.resource.map((a) => a.key),
          `resource attributes of ${label}`,
        ).not.toContain(EVENT_NAME_ATTRIBUTE);
      }
      expect(logRecords).toHaveLength(sentRecords.length);
    }, 60_000);

    it('a log record with any other non-empty event name also carries it in event.name (contract row "Event name (Q95)": every log record with a non-empty event name)', async () => {
      if (collector === undefined) throw new Error('collector not started');
      const running = collector;
      const runId = randomUUID();
      const serviceName = `tayzu-otel-collector-test-${runId}`;
      const eventName = 'collector_test.ordinary_event';
      const body = `collector-test event-name ordinary ${runId}`;
      const attributes = { 'collector_test.kind': 'ordinary' };

      await sendLogRecords(running, serviceName, (provider) => {
        provider.getLogger('@tayzu/api').emit({
          eventName,
          severityNumber: SEVERITY_NUMBERS.INFO,
          severityText: 'INFO',
          body,
          attributes,
        });
      });

      const logRecords = await waitForExport(
        running,
        (records) => exportedLogRecords(records).filter((r) => r.record.body?.stringValue === body),
        (selected) => selected.length > 0,
      );
      expect(logRecords, 'the record exported once').toHaveLength(1);
      const [only] = logRecords;
      expect(only?.record.eventName).toBe(eventName);
      expect(attributeMap(only?.record.attributes)).toEqual({
        ...attributes,
        [EVENT_NAME_ATTRIBUTE]: eventName,
      });
    }, 60_000);

    it('a log record without an event name is exported with no event.name attribute', async () => {
      if (collector === undefined) throw new Error('collector not started');
      const running = collector;
      const runId = randomUUID();
      const serviceName = `tayzu-otel-collector-test-${runId}`;
      // GIVEN records with no event name: one that never sets it, and one that sets it empty
      // (OTLP does not tell an empty name from an absent one; Q95 copies "when not empty").
      const cases = [
        { label: 'no event name', eventName: undefined },
        { label: 'an empty event name', eventName: '' },
      ].map(({ label, eventName }) => ({
        label,
        eventName,
        body: `collector-test event-name none ${label} ${runId}`,
        attributes: {
          'collector_test.kind': 'unnamed',
          'collector_test.run': runId,
        },
      }));

      // WHEN the collector receives them ...
      await sendLogRecords(running, serviceName, (provider) => {
        const logger = provider.getLogger('@tayzu/api');
        for (const { eventName, body, attributes } of cases) {
          logger.emit({
            ...(eventName === undefined ? {} : { eventName }),
            severityNumber: SEVERITY_NUMBERS.INFO,
            severityText: 'INFO',
            body,
            attributes,
          });
        }
      });

      const bodies = cases.map((c) => c.body);
      const logRecords = await waitForExport(
        running,
        (records) =>
          exportedLogRecords(records).filter((r) =>
            bodies.includes(r.record.body?.stringValue ?? ''),
          ),
        (selected) => bodies.every((b) => selected.some((r) => r.record.body?.stringValue === b)),
      );

      for (const { label, body, attributes } of cases) {
        const matches = logRecords.filter((r) => r.record.body?.stringValue === body);
        expect(matches, `the record with ${label} exported once`).toHaveLength(1);
        const [only] = matches;
        // THEN it has no event.name attribute (not even an empty one) ...
        expect(
          (only?.record.attributes ?? []).map((a) => a.key),
          `attribute keys of the record with ${label}`,
        ).not.toContain(EVENT_NAME_ATTRIBUTE);
        // ... AND it is otherwise unchanged: its attributes, and still no event name.
        expect(
          attributeMap(only?.record.attributes),
          `attributes of the record with ${label}`,
        ).toEqual(attributes);
        expect(only?.record.eventName ?? '', `event name of the record with ${label}`).toBe('');
      }
    }, 60_000);

    it('spans and metrics are exported with no event.name attribute they did not have', async () => {
      if (collector === undefined) throw new Error('collector not started');
      const running = collector;
      const runId = randomUUID();
      const serviceName = `tayzu-otel-collector-test-${runId}`;
      const spanAttributes = { 'collector_test.kind': 'span', 'collector_test.run': runId };
      // A span event whose name looks like a security event name: it is still a span event.
      const spanEventName = 'auth.security.collector_test';
      const spanEventAttributes = { 'collector_test.kind': 'span-event' };
      const scopes = ['@tayzu/catalog', 'better-auth'] as const;
      const spanName = (scope: string): string =>
        `collector-test event-name span ${scope} ${runId}`;
      const metricName = `collector_test.event_name.counter`;
      const pointAttributes = { 'collector_test.kind': 'metric', 'collector_test.run': runId };

      // WHEN the collector receives spans of a platform tracer and of a third-party scope, each
      // with a named span event, and a counter data point ...
      await sendSpans(running, (provider) => {
        for (const scope of scopes) {
          const span = provider
            .getTracer(scope)
            .startSpan(spanName(scope), { attributes: spanAttributes });
          span.addEvent(spanEventName, spanEventAttributes);
          span.end();
        }
      });
      await sendCounters(running, serviceName, (provider) => {
        provider.getMeter('@tayzu/catalog').createCounter(metricName).add(5, pointAttributes);
      });

      const names = scopes.map(spanName);
      const exported = await waitForExport(
        running,
        (records) => ({
          spans: exportedSpans(records).filter((s) => names.includes(s.span.name ?? '')),
          points: exportedDataPoints(records).filter(
            (p) => stringAttribute(p.resource, 'service.name') === serviceName,
          ),
        }),
        (selected) =>
          names.every((name) => selected.spans.some((s) => s.span.name === name)) &&
          selected.points.length > 0,
      );

      // THEN each span keeps exactly its attributes, and its span event exactly its own ...
      for (const scope of scopes) {
        const matches = exported.spans.filter((s) => s.span.name === spanName(scope));
        expect(matches, `span of ${scope} exported once`).toHaveLength(1);
        const [only] = matches;
        expect(attributeMap(only?.span.attributes), `attributes of the span of ${scope}`).toEqual(
          spanAttributes,
        );
        const spanEvents = (only?.span.events ?? []).filter((e) => e.name === spanEventName);
        expect(spanEvents, `span event of ${scope}`).toHaveLength(1);
        expect(
          attributeMap(spanEvents[0]?.attributes),
          `attributes of the span event of ${scope}`,
        ).toEqual(spanEventAttributes);
        expect(
          only?.resource.map((a) => a.key),
          `resource attributes of the span of ${scope}`,
        ).not.toContain(EVENT_NAME_ATTRIBUTE);
      }

      // ... AND the counter's data point keeps exactly its attributes.
      expect(exported.points, 'the counter data point exported once').toHaveLength(1);
      const [point] = exported.points;
      expect(point?.metric.name).toBe(metricName);
      expect(attributeMap(point?.point.attributes), 'attributes of the counter').toEqual(
        pointAttributes,
      );
      expect(
        point?.resource.map((a) => a.key),
        'resource attributes of the counter',
      ).not.toContain(EVENT_NAME_ATTRIBUTE);
    }, 60_000);
  });

  // -------------------------------------------------------------------------
  // Task 3.5c: counters keep the temporality they were sent with (D8, Q100).
  // -------------------------------------------------------------------------

  /**
   * Task 3.5c (design D8, Resolved decision Q100). The contract row "Delta temporality (Q100)":
   * counters and histograms are "exported as deltas at the source ...; the collector converts
   * nothing". Q100 rejects the collector's `cumulativetodelta` processor, so a counter leaves the
   * collector with the temporality its sender gave it. This block sends the task 3.3 counters
   * (the T5b and prune counters the contract modules declare) twice, once as deltas, as the
   * workloads send them after Q100, and once as cumulative totals, each under its own
   * `service.name`, and checks each export against what was sent.
   *
   * ## Why this may pass on arrival
   *
   * The metrics pipeline is `memory_limiter` → `batch` (D8) and converts nothing today, so this
   * is a guard: it fails if a later change adds a conversion to the pipeline.
   */
  describe('Counters keep the temporality they were sent with (046 task 3.5c, design D8, Q100)', () => {
    /** OTLP `AggregationTemporality` in the file exporter's JSON (a number or the enum name). */
    function temporalityOf(value: number | string | undefined): string {
      if (value === 1 || value === '1' || value === 'AGGREGATION_TEMPORALITY_DELTA') return 'delta';
      if (value === 2 || value === '2' || value === 'AGGREGATION_TEMPORALITY_CUMULATIVE') {
        return 'cumulative';
      }
      return `unknown (${String(value)})`;
    }

    it('the task 3.3 counters are exported with the temporality they were sent with, delta and cumulative alike: the collector converts nothing', async () => {
      if (collector === undefined) throw new Error('collector not started');
      const running = collector;
      const runId = randomUUID();
      const counters = declaredExemptCounters();
      const sent = [
        { temporality: 'delta', preference: AggregationTemporalityPreference.DELTA },
        { temporality: 'cumulative', preference: AggregationTemporalityPreference.CUMULATIVE },
      ].map(({ temporality, preference }) => ({
        temporality,
        preference,
        serviceName: `tayzu-otel-collector-test-${temporality}-${runId}`,
        points: counters.map((counter, index) => ({
          counter,
          value: index + 3,
          attributes: Object.fromEntries(
            counter.attributes.map((key) => [key, syntheticValue(key, counter.name)]),
          ),
        })),
      }));

      // WHEN the collector receives the task 3.3 counters as deltas, and again as cumulative
      // totals ...
      for (const { serviceName, preference, points } of sent) {
        await sendCounters(
          running,
          serviceName,
          (provider) => {
            for (const { counter, value, attributes } of points) {
              provider
                .getMeter(counter.scope)
                .createCounter(counter.name, { unit: counter.unit })
                .add(value, attributes);
            }
          },
          preference,
        );
      }

      const serviceNames = sent.map((s) => s.serviceName);
      const exported = await waitForExport(
        running,
        (records) =>
          exportedDataPoints(records).filter((p) =>
            serviceNames.includes(stringAttribute(p.resource, 'service.name') ?? ''),
          ),
        (selected) => selected.length >= sent.reduce((n, s) => n + s.points.length, 0),
      );

      // THEN each counter is exported once per sender, a monotonic sum with its value unchanged,
      // AND with the temporality its sender used.
      for (const { temporality, serviceName, points } of sent) {
        const ofSender = exported.filter(
          (p) => stringAttribute(p.resource, 'service.name') === serviceName,
        );
        for (const { counter, value } of points) {
          const label = `${counter.name} sent as ${temporality}`;
          const matches = ofSender.filter((p) => p.metric.name === counter.name);
          expect(matches, `${label} exported once`).toHaveLength(1);
          const [only] = matches;
          expect(only?.metric.sum?.isMonotonic, `${label} is a monotonic sum`).toBe(true);
          expect(Number(only?.point.asDouble ?? only?.point.asInt), `value of ${label}`).toBe(
            value,
          );
          expect(
            temporalityOf(only?.metric.sum?.aggregationTemporality),
            `temporality of ${label}`,
          ).toBe(temporality);
        }
        expect(ofSender, `points exported for the ${temporality} sender`).toHaveLength(
          points.length,
        );
      }
    }, 60_000);
  });
});

// ---------------------------------------------------------------------------
// Task 3.4: the real API through the collector (D15, Q43).
// ---------------------------------------------------------------------------

/**
 * Task 3.4: "`apps/api/src/otel-collector.int.test.ts` covers an API started from source with
 * its OTLP endpoint at the collector, where a forced Better Auth adapter error (a broken auth
 * pool) and 'A value-bearing database error leaves no text' (an invalid-uuid-syntax error whose
 * message carries a marker from the request) leave no error text and no marker in any exported
 * record, and resource attributes carry `service.name` and `deployment.environment.name`."
 *
 * Scenario (`specs/platform-deployment/spec.md`), "A value-bearing database error leaves no
 * text":
 *
 * - GIVEN the API running from source with its telemetry sent to the pinned collector
 * - WHEN a database statement fails with an error whose message carries a marker from the
 *   request
 * - THEN the marker appears in no exported span, event or log record
 *
 * The requirement ("Telemetry is shaped before it leaves the platform") adds that the collector
 * removes the status message and the exception events of every span whose scope is not a
 * platform tracer, "keeping its error type", so that "no third-party library's or database's
 * error text leaves the platform". The Observability contract's "Collector processing rules"
 * add "Resource attributes | every signal | `service.name` and `deployment.environment.name`
 * from the workload (D6)", and D6 sets `OTEL_SERVICE_NAME` per workload and
 * `OTEL_RESOURCE_ATTRIBUTES` with `deployment.environment.name`.
 *
 * ## The harness
 *
 * - The API starts in this process through `start` of `main.ts` (the production bootstrap,
 *   `startTelemetry` then `createAppFromEnv`), as `otel-export.int.test.ts` does, with
 *   `OTEL_EXPORTER_OTLP_ENDPOINT` at the collector of this block. The OTel SDK patches
 *   process-wide state and starts once per process, so one API serves every test of this block,
 *   and the last test shuts it down and checks the whole export after the final flush.
 * - `OTEL_SERVICE_NAME` and `OTEL_RESOURCE_ATTRIBUTES` are set in the process environment, as
 *   the Container Apps deployment of D6 sets them (`main.ts` starts with `process.env`), and in
 *   the environment handed to `start`. The SDK's batch delays are shortened the same way.
 * - The auth pool is the harness's, switched per test through `poolState.authTarget`:
 *   - **broken** (item 1, a forced Better Auth adapter error): a pool to a database that does
 *     not exist, so every connection fails with PostgreSQL's `database "<name>" does not exist`.
 *     The database name is also the pg spans' `db.namespace` attribute, which no rule removes,
 *     so the searched text is the error's known text, the whole sentence, and not the bare name.
 *     Better Auth's first adapter call (its `rateLimit` lookup) fails, and Drizzle's error,
 *     `Failed query: <sql>\nparams: <rate-limit key>`, is what Better Auth records as its span's
 *     status message and `exception` event; its known prefix is searched too. The request's
 *     email marker is checked as well, although this error does not carry it.
 *   - **uuid** (item 2, the scenario): no route lets a request value reach a uuid column before
 *     validation (catalog row ids are validated by `UUID_PATTERN`, identifiers and auth ids are
 *     text), so the pool sends the statement that carries the request's marker to PostgreSQL as
 *     `select $1::uuid` with that value. PostgreSQL raises the real
 *     `invalid input syntax for type uuid: "<marker>..."` (22P02) through the real pg client, so
 *     `@opentelemetry/instrumentation-pg@0.74.0` records it as its span's status message
 *     (`build/src/instrumentation.js`, the promise path) and Better Auth's adapter span records
 *     Drizzle's error, as they would for a route that let the value through.
 * - The request is `POST /api/auth/sign-in/email`, which needs no session, Cerbos or tenant.
 *
 * ## Error type
 *
 * In the promise path `@opentelemetry/instrumentation-pg@0.74.0` sets no `error.type` on its
 * span (only the callback path puts it on the duration metric's attributes), and Better Auth
 * 1.7.7 sets none either, so there is no `error.type` to compare on these spans. What the
 * collector must keep on them, and what is asserted, is the span itself and its error status
 * code; `error.type` survival is task 3.1's synthetic test.
 *
 * ## Why this may pass on arrival
 *
 * Tasks 3.1 and 3.2 built the collector rules, and the SDK reads `OTEL_SERVICE_NAME` and
 * `OTEL_RESOURCE_ATTRIBUTES` from the process environment. If every assertion holds on the
 * first run, this block is a guard test: it is proven to catch a regression by removing the
 * transform or the filter in a scratch overlay (see the task report).
 */
describe('Real API telemetry through the collector (046 task 3.4, design D8, D15, Q43)', () => {
  const RUN_ID = randomUUID();
  /** D6: the workload's `OTEL_SERVICE_NAME` and its `deployment.environment.name`. */
  const SERVICE_NAME = 'tayzu-api';
  const ENVIRONMENT_NAME = 'sandbox';
  const ORIGIN = 'https://app.tayzu.test';
  /** Never real: `createPool` is mocked, and the URLs only select the pool's role. */
  const APP_URL = 'postgres://tayzu_app:pw-app-marker@127.0.0.1:1/tayzu?sslmode=verify-full';
  const AUTH_URL = 'postgres://tayzu_auth:pw-auth-marker@127.0.0.1:1/tayzu?sslmode=verify-full';
  const PG_SCOPE = '@opentelemetry/instrumentation-pg';
  const BETTER_AUTH_SCOPE = 'better-auth';
  /** OTLP JSON `Status.code`: `STATUS_CODE_ERROR` is 2. */
  const STATUS_ERROR = 2;

  /** A database name that does not exist (item 1); the error's known text is searched. */
  const ABSENT_DATABASE = `tayzu_absent_${RUN_ID.replace(/-/g, '')}`;
  const ABSENT_DATABASE_ERROR = `database "${ABSENT_DATABASE}" does not exist`;
  /**
   * The known text of Drizzle's adapter error (`DrizzleQueryError`), which Better Auth records as
   * its span's status message and `exception` event: `Failed query: <sql>\nparams: <values>`.
   */
  const ADAPTER_ERROR_TEXT = 'Failed query:';

  /** Every marker sent by a test, checked once more against the whole export at the end. */
  const sentMarkers: string[] = [];

  let collector: Collector | undefined;
  let running: RunningServer | undefined;
  let brokenPool: Pool | undefined;

  /** A pool on the harness's server whose database does not exist. Never logs the URL. */
  function absentDatabasePool(): Pool {
    const base = process.env['DATABASE_URL'];
    if (base === undefined || base === '') throw new Error('DATABASE_URL is not set');
    const url = new URL(base);
    url.pathname = `/${ABSENT_DATABASE}`;
    const pool = new Pool({ connectionString: url.toString(), max: 2 });
    pool.on('error', () => {
      // A failed idle client: the requests see the error, nothing else must.
    });
    return pool;
  }

  function queryParts(args: readonly unknown[]): { text: string; values: readonly unknown[] } {
    const [first, second] = args;
    const config = (typeof first === 'object' && first !== null ? first : null) as {
      text?: unknown;
      values?: unknown;
    } | null;
    const text = typeof first === 'string' ? first : config?.text;
    const values = Array.isArray(second) ? (second as unknown[]) : config?.values;
    return {
      text: typeof text === 'string' ? text : '',
      values: Array.isArray(values) ? (values as unknown[]) : [],
    };
  }

  /**
   * The harness auth pool, except that a statement with a bind value containing `marker` is
   * sent to PostgreSQL as `select $1::uuid` with that value, on the pool and on its clients.
   */
  function uuidCastingPool(pool: Pool, marker: string): Pool {
    const guarded =
      (target: { query: (...args: unknown[]) => unknown }) =>
      (...args: unknown[]): unknown => {
        const marked = queryParts(args).values.find(
          (value): value is string => typeof value === 'string' && value.includes(marker),
        );
        return marked === undefined
          ? target.query(...args)
          : target.query('select $1::uuid as id', [marked]);
      };
    const wrap = <T extends object>(target: T, overrides: Record<string, unknown>): T =>
      new Proxy(target, {
        get(object, property) {
          if (typeof property === 'string' && property in overrides) return overrides[property];
          const value: unknown = Reflect.get(object, property, object);
          return typeof value === 'function'
            ? (value as (...a: unknown[]) => unknown).bind(object)
            : value;
        },
      });
    return wrap(pool, {
      query: guarded(pool as unknown as { query: (...args: unknown[]) => unknown }),
      connect: async (...args: unknown[]): Promise<unknown> => {
        const client = await (pool.connect as (...a: unknown[]) => Promise<object>).apply(
          pool,
          args,
        );
        return wrap(client, {
          query: guarded(client as unknown as { query: (...a: unknown[]) => unknown }),
        });
      },
    });
  }

  /** Flushes the API's traces and metrics now (logs export on their shortened delay). */
  async function flushApiTelemetry(): Promise<void> {
    const proxy = api.trace.getTracerProvider() as { getDelegate?: () => unknown };
    const tracerProvider = (proxy.getDelegate?.() ?? proxy) as { forceFlush?: () => Promise<void> };
    await tracerProvider.forceFlush?.();
    const meterProvider = api.metrics.getMeterProvider() as { forceFlush?: () => Promise<void> };
    await meterProvider.forceFlush?.();
  }

  /** Flushes, then polls the export until `ready` holds or the deadline. */
  async function waitForApiExport<T>(
    select: (records: Record<string, unknown>[]) => T,
    ready: (selected: T) => boolean,
  ): Promise<T> {
    if (collector === undefined) throw new Error('collector not started');
    const deadline = Date.now() + 20_000;
    for (;;) {
      await flushApiTelemetry();
      const selected = await waitForExport(collector, select, ready, 1_000);
      if (ready(selected) || Date.now() > deadline) return selected;
    }
  }

  async function signIn(email: string): Promise<number> {
    if (running === undefined) throw new Error('API not started');
    const response = await fetch(
      `http://127.0.0.1:${String(running.port)}/api/auth/sign-in/email`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: ORIGIN,
          'x-forwarded-for': `10.46.3.${String(1 + sentMarkers.length)}`,
        },
        body: JSON.stringify({ email, password: `pw-${randomUUID()}` }),
      },
    );
    await response.arrayBuffer();
    return response.status;
  }

  const isError = (span: JsonSpan): boolean =>
    Number(span.status?.code) === STATUS_ERROR || span.status?.code === 'STATUS_CODE_ERROR';
  const isPlatformScope = (scope: string): boolean => scope.startsWith(PLATFORM_SCOPE_PREFIX);

  /** The spans of one trace: every span whose trace id is one of the server spans' of `path`. */
  function spansOfSignIn(
    records: readonly Record<string, unknown>[],
    since: number,
  ): ExportedSpan[] {
    const spans = exportedSpans(records).slice(since);
    const traceIds = new Set(
      spans
        .filter(
          (s) =>
            Number(s.span.kind) === 2 &&
            (s.span.attributes ?? []).some(
              (a) => a.value?.stringValue?.includes('/api/auth/sign-in/email') === true,
            ),
        )
        .map((s) => s.span.traceId),
    );
    return spans.filter((s) => traceIds.has(s.span.traceId));
  }

  /** The third-party error text rule (Q43) on every exported span of non-platform scope. */
  function expectNoThirdPartyErrorText(spans: readonly ExportedSpan[]): void {
    for (const { scope, span } of spans) {
      if (isPlatformScope(scope)) continue;
      expect(span.status?.message ?? '', `status message of ${scope} "${String(span.name)}"`).toBe(
        '',
      );
      expect(
        (span.events ?? []).filter((e) => e.name === 'exception'),
        `exception events of ${scope} "${String(span.name)}"`,
      ).toEqual([]);
    }
  }

  beforeAll(async () => {
    const { appPool, authPool } = await harnessPools();
    poolState.pools.set('app', appPool);
    poolState.pools.set('auth', authPool);
    brokenPool = absentDatabasePool();
    poolState.pools.set('broken', brokenPool);
    poolState.authTarget = 'auth';

    collector = await startCollector();

    // D6: the deployment sets these in the process environment of the API app.
    const deployment = {
      OTEL_SERVICE_NAME: SERVICE_NAME,
      OTEL_RESOURCE_ATTRIBUTES: `deployment.environment.name=${ENVIRONMENT_NAME}`,
      OTEL_EXPORTER_OTLP_ENDPOINT: collector.endpoint,
    };
    const fastExport = {
      OTEL_BSP_SCHEDULE_DELAY: '100',
      OTEL_BLRP_SCHEDULE_DELAY: '100',
      OTEL_METRIC_EXPORT_INTERVAL: '1000',
    };
    for (const [key, value] of Object.entries({ ...deployment, ...fastExport })) {
      vi.stubEnv(key, value);
    }
    running = await start({
      DATABASE_URL: APP_URL,
      AUTH_DATABASE_URL: AUTH_URL,
      BETTER_AUTH_SECRETS: `1:${TEST_SECRET}`,
      CERBOS_ADDRESS: 'localhost:3593',
      ALLOWED_ORIGINS: ORIGIN,
      HOST: '127.0.0.1',
      PORT: '0',
      ...deployment,
      ...fastExport,
    });
  }, 180_000);

  afterAll(async () => {
    poolState.authTarget = 'auth';
    await running?.close();
    await brokenPool?.end().catch(() => undefined);
    collector?.stop();
    vi.unstubAllEnvs();
    poolState.pools.clear();
  });

  it('a forced Better Auth adapter error (a broken auth pool) leaves no error text and no marker in any exported record', async () => {
    if (collector === undefined) throw new Error('collector not started');
    const marker = `adapter-marker-${randomUUID()}`;
    const email = `${marker}@leak.test`;
    sentMarkers.push(marker);
    const since = exportedSpans(collector.exportedRecords()).length;

    // GIVEN the API's auth pool cannot connect to its database.
    poolState.authTarget = 'broken';
    let status: number;
    try {
      // WHEN a sign-in reaches Better Auth's adapter.
      status = await signIn(email);
    } finally {
      poolState.authTarget = 'auth';
    }
    expect(status, 'the sign-in fails on the adapter error').toBeGreaterThanOrEqual(500);

    const spans = await waitForApiExport(
      (records) => spansOfSignIn(records, since),
      (selected) =>
        selected.some((s) => s.scope === BETTER_AUTH_SCOPE && isError(s.span)) &&
        selected.some((s) => s.scope === PG_SCOPE && isError(s.span)),
    );

    // THEN the adapter error was traced: a Better Auth span and a pg span with error status
    // reach the export (the checks below are not vacuous) ...
    expect(
      spans.filter((s) => s.scope === BETTER_AUTH_SCOPE && isError(s.span)).length,
      'Better Auth adapter spans with error status',
    ).toBeGreaterThan(0);
    expect(
      spans.filter((s) => s.scope === PG_SCOPE && isError(s.span)).length,
      'pg spans with error status',
    ).toBeGreaterThan(0);

    // ... AND no third-party span keeps a status message or an exception event ...
    expectNoThirdPartyErrorText(spans);

    // ... AND neither the request's marker nor the database's error text is in any record.
    const text = collector.exportedText();
    expect(text, 'the request marker in the export').not.toContain(marker);
    expect(text, "the database's error text in the export").not.toContain(ABSENT_DATABASE_ERROR);
    expect(text, "the adapter's error text in the export").not.toContain(ADAPTER_ERROR_TEXT);
  }, 60_000);

  it('A value-bearing database error leaves no text', async () => {
    if (collector === undefined) throw new Error('collector not started');
    const marker = `uuid-marker-${randomUUID()}`;
    const email = `${marker}@leak.test`;
    sentMarkers.push(marker);
    const since = exportedSpans(collector.exportedRecords()).length;
    const authPool = poolState.pools.get('auth') as Pool;
    poolState.pools.set('uuid', uuidCastingPool(authPool, marker));

    // GIVEN the API running from source with its telemetry sent to the pinned collector (the
    // beforeAll), WHEN a database statement fails with an error whose message carries a marker
    // from the request (PostgreSQL's 22P02 on the request's email as a uuid).
    poolState.authTarget = 'uuid';
    let status: number;
    try {
      status = await signIn(email);
    } finally {
      poolState.authTarget = 'auth';
      poolState.pools.delete('uuid');
    }
    expect(status, 'the sign-in fails on the database error').toBeGreaterThanOrEqual(500);

    const spans = await waitForApiExport(
      (records) => spansOfSignIn(records, since),
      (selected) => selected.some((s) => s.scope === PG_SCOPE && isError(s.span)),
    );

    // The failing statement was traced by the pg instrumentation and is exported with its
    // error status code kept (the span is not dropped) ...
    const pgErrors = spans.filter((s) => s.scope === PG_SCOPE && isError(s.span));
    expect(pgErrors.length, 'pg spans with error status').toBeGreaterThan(0);

    // ... with no status message and no exception event on any third-party span ...
    expectNoThirdPartyErrorText(spans);

    // THEN the marker appears in no exported span, event or log record (nor metric).
    const text = collector.exportedText();
    expect(text, 'the request marker in the export').not.toContain(marker);
    expect(text, "PostgreSQL's error text in the export").not.toContain(
      'invalid input syntax for type uuid',
    );
  }, 60_000);

  it('resource attributes carry service.name and deployment.environment.name on every signal', async () => {
    if (collector === undefined) throw new Error('collector not started');
    // Every signal of this collector comes from the API under test.
    const resourcesBySignal = await waitForApiExport(
      (records) => {
        const out = {
          traces: [] as JsonKeyValue[][],
          metrics: [] as JsonKeyValue[][],
          logs: [] as JsonKeyValue[][],
        };
        for (const record of records) {
          for (const [key, signal] of [
            ['resourceSpans', 'traces'],
            ['resourceMetrics', 'metrics'],
            ['resourceLogs', 'logs'],
          ] as const) {
            const list = record[key] as
              { resource?: { attributes?: JsonKeyValue[] } }[] | undefined;
            for (const item of list ?? []) out[signal].push(item.resource?.attributes ?? []);
          }
        }
        return out;
      },
      (selected) => selected.traces.length > 0 && selected.metrics.length > 0,
    );

    // The API exported traces and metrics through the collector.
    expect(resourcesBySignal.traces.length, 'exported trace resources').toBeGreaterThan(0);
    expect(resourcesBySignal.metrics.length, 'exported metric resources').toBeGreaterThan(0);

    // Every exported resource, of every signal, carries the workload's service.name and its
    // deployment.environment.name (contract "Resource attributes | every signal").
    for (const [signal, list] of Object.entries(resourcesBySignal)) {
      for (const attributes of list) {
        expect(stringAttribute(attributes, 'service.name'), `service.name on ${signal}`).toBe(
          SERVICE_NAME,
        );
        expect(
          stringAttribute(attributes, 'deployment.environment.name'),
          `deployment.environment.name on ${signal}`,
        ).toBe(ENVIRONMENT_NAME);
      }
    }
  }, 60_000);

  it('after the API flushes on shutdown, no marker and no database error text is in any exported span, event, log record or metric', async () => {
    if (collector === undefined || running === undefined) throw new Error('not started');
    expect(sentMarkers.length, 'the tests above sent their markers').toBe(2);
    const before = collector.exportedText().length;
    await running.close();
    running = undefined;
    // The final flush reaches the file exporter (its flush interval is 100 ms).
    await sleep(2_000);
    const text = collector.exportedText();
    expect(text.length).toBeGreaterThanOrEqual(before);
    for (const marker of sentMarkers) {
      expect(text, `marker ${marker} in the export`).not.toContain(marker);
    }
    expect(text).not.toContain(ABSENT_DATABASE_ERROR);
    expect(text).not.toContain(ADAPTER_ERROR_TEXT);
    expect(text).not.toContain('invalid input syntax for type uuid');

    // Every third-party span of the whole run, not only of the sign-ins, has no error text.
    expectNoThirdPartyErrorText(exportedSpans(collector.exportedRecords()));
  }, 60_000);
});

// ---------------------------------------------------------------------------
// Task 3.5: delivery settings and self-metrics (Q44, Q56).
// ---------------------------------------------------------------------------

/**
 * Task 3.5: "`apps/api/src/otel-collector.int.test.ts` covers the `azure_monitor` exporter's
 * explicitly enabled `sending_queue` with persistent `file_storage` (read from the production
 * file; the exporter has no `retry_on_failure`), one replica's queue holding data across a short
 * exporter outage, and the collector's `otelcol_exporter_send_failed_*` self-metrics and
 * `otelcol_exporter_queue_size` reaching the self-telemetry output when the overlay's exporter
 * fails; and, read from the production file, `spaneventsenabled: true` (Q66) and the exporter's
 * `auth.authenticator` naming an `azure_auth` extension that uses the managed identity with scope
 * `https://monitor.azure.com/.default` (Q65)."
 *
 * The parts "read from the production file" are a plain read, in the unit test
 * `otel-collector-config.test.ts` (no Docker needed). This block runs the pinned collector.
 *
 * Requirement (`specs/platform-deployment/spec.md`, "Telemetry is shaped before it leaves the
 * platform"): the configuration "MUST queue exports explicitly in persistent storage". D8 (Q44,
 * Q56): `otelcol_exporter_send_failed_{spans,log_records,metric_points}` and
 * `otelcol_exporter_queue_size` are the documented self-metrics that D11 alerts on.
 *
 * ## The stand-in exporter
 *
 * The production `azure_monitor` exporter reaches only Azure, so each test adds a generated
 * `--config` overlay with an `otlp_http` stand-in exporter whose `sending_queue` is the production
 * exporter's block, copied line for line from `config/otel-collector/config.yaml` (so a change
 * there changes what runs here), and routes the pipelines to it. Its `storage` names the
 * production `file_storage` extension, which the base overlay points at the mounted storage
 * directory.
 *
 * - Outage and restart: the stand-in sends to a backend in this process, bound on the Docker
 *   bridge gateway, that answers `503` while it is "down" and `200` once "up". The stand-in has a
 *   short `retry_on_failure` (a test setting, not a production one: `azure_monitor` has none), so
 *   the batch stays in the queue while the backend is down. The collector container is stopped
 *   and started again during the outage, so the batch must survive in the persistent queue, not
 *   only in memory: after the restart, the restarted process must try it again (seen at the
 *   backend), and the batch must arrive once the backend is up.
 * - Self-metrics: the stand-in sends to a closed port with `retry_on_failure` disabled (like
 *   `azure_monitor`, which has none), so each send fails at once. The overlay replaces
 *   `service.telemetry.metrics.readers` with a periodic OTLP reader to the collector's own OTLP
 *   receiver, so the collector's own metrics go through the production `metrics` pipeline to the
 *   file exporter, the self-telemetry output this test reads. `service.telemetry.metrics.level`
 *   is left to the production file.
 */
describe('Delivery settings and self-metrics (046 task 3.5, design D8, Q44, Q56)', () => {
  /** The production exporter whose `sending_queue` the stand-in exporters copy. */
  const PRODUCTION_EXPORTER = 'azure_monitor';
  const PLATFORM_SCOPE = '@tayzu/api';

  let overlayDir: string | undefined;

  beforeAll(() => {
    overlayDir = mkdtempSync(join(tmpdir(), 'tayzu-otelcol-overlay-'));
  });

  afterAll(() => {
    if (overlayDir !== undefined) rmSync(overlayDir, { recursive: true, force: true });
  });

  /**
   * The production exporter's `sending_queue` block, its source lines copied verbatim and
   * re-indented by `indent`.
   */
  function productionSendingQueue(indent: string): string[] {
    requireProductionConfig();
    const text = readFileSync(PRODUCTION_CONFIG, 'utf8');
    const queue = child(
      child(child(parseYaml(text), 'exporters'), PRODUCTION_EXPORTER),
      'sending_queue',
    );
    if (queue === undefined) {
      throw new Error(
        `exporters.${PRODUCTION_EXPORTER}.sending_queue is missing from config/otel-collector/config.yaml`,
      );
    }
    const lines = text.split(/\r?\n/);
    const first = lines[queue.line] ?? '';
    const base = indentOf(first);
    const block = [first];
    for (let i = queue.line + 1; i < lines.length; i += 1) {
      const line = lines[i] ?? '';
      if (isSkippable(line)) continue;
      if (indentOf(line) <= base) break;
      block.push(line);
    }
    return block.map((line) => `${indent}${line.slice(base)}`);
  }

  function writeOverlay(name: string, lines: readonly string[]): string {
    if (overlayDir === undefined) throw new Error('overlay directory not created');
    const path = join(overlayDir, `${name}.yaml`);
    writeFileSync(path, `${lines.join('\n')}\n`, { mode: 0o644 });
    return path;
  }

  /** Polls `ready` until it holds or the deadline passes; returns whether it held. */
  async function eventually(ready: () => boolean, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (ready()) return true;
      if (Date.now() > deadline) return false;
      await sleep(200);
    }
  }

  // -------------------------------------------------------------------------
  // A controllable OTLP/HTTP backend for the stand-in exporter.
  // -------------------------------------------------------------------------

  interface StandInBackend {
    /** The URL the collector container reaches the backend at. */
    readonly url: string;
    /** Request bodies answered `503` (while down) and `200` (while up), in arrival order. */
    readonly refused: string[];
    readonly accepted: string[];
    /** Down answers every request `503`, a retryable outage; up accepts it. */
    setUp(up: boolean): void;
    close(): Promise<void>;
  }

  /** The default bridge network's gateway: the host address a container reaches. */
  function dockerBridgeGateway(): string {
    const gateway = docker([
      'network',
      'inspect',
      'bridge',
      '-f',
      '{{range .IPAM.Config}}{{.Gateway}}{{end}}',
    ]).trim();
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(gateway)) {
      throw new Error(`the Docker bridge network has no IPv4 gateway: "${gateway}"`);
    }
    return gateway;
  }

  async function startBackend(): Promise<StandInBackend> {
    const host = dockerBridgeGateway();
    const refused: string[] = [];
    const accepted: string[] = [];
    const state = { up: false };

    const handle = (request: IncomingMessage, response: ServerResponse): void => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
      });
      request.on('end', () => {
        const raw = Buffer.concat(chunks);
        const body = (
          request.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw
        ).toString('utf8');
        (state.up ? accepted : refused).push(body);
        response.writeHead(state.up ? 200 : 503, { 'content-type': 'application/json' });
        response.end('{}');
      });
    };
    const server = createServer(handle);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, host, () => {
        resolve();
      });
    });
    const { port } = server.address() as AddressInfo;
    return {
      url: `http://${host}:${String(port)}`,
      refused,
      accepted,
      setUp: (up) => {
        state.up = up;
      },
      close: () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => {
            resolve();
          });
        }),
    };
  }

  // -------------------------------------------------------------------------
  // Readers of the collector's own metrics in the file export.
  // -------------------------------------------------------------------------

  interface SelfMetricPoint {
    readonly name: string;
    readonly attributes: JsonKeyValue[];
    readonly value: number;
  }

  interface JsonNumberPoint {
    attributes?: JsonKeyValue[];
    asInt?: string | number;
    asDouble?: number;
  }

  function metricPoints(records: readonly Record<string, unknown>[]): SelfMetricPoint[] {
    const out: SelfMetricPoint[] = [];
    for (const record of records) {
      const resourceMetrics = record['resourceMetrics'] as
        | {
            scopeMetrics?: {
              metrics?: {
                name?: string;
                sum?: { dataPoints?: JsonNumberPoint[] };
                gauge?: { dataPoints?: JsonNumberPoint[] };
              }[];
            }[];
          }[]
        | undefined;
      for (const rm of resourceMetrics ?? []) {
        for (const sm of rm.scopeMetrics ?? []) {
          for (const metric of sm.metrics ?? []) {
            const points = [...(metric.sum?.dataPoints ?? []), ...(metric.gauge?.dataPoints ?? [])];
            for (const point of points) {
              out.push({
                name: metric.name ?? '',
                attributes: point.attributes ?? [],
                value: Number(point.asInt ?? point.asDouble ?? Number.NaN),
              });
            }
          }
        }
      }
    }
    return out;
  }

  it("one replica's queue holds data across a short exporter outage, through a collector restart (Q44, Q56)", async () => {
    const backend = await startBackend();
    let collector: Collector | undefined;
    try {
      const exporter = 'otlp_http/delivery';
      const overlay = writeOverlay('delivery', [
        'exporters:',
        `  ${exporter}:`,
        `    endpoint: ${backend.url}`,
        '    encoding: json',
        '    compression: none',
        '    retry_on_failure:',
        '      enabled: true',
        '      initial_interval: 200ms',
        '      max_interval: 1s',
        '      max_elapsed_time: 0s',
        ...productionSendingQueue('    '),
        'service:',
        '  pipelines:',
        '    traces:',
        '      exporters:',
        `        - ${exporter}`,
      ]);
      collector = await startCollector({ extraConfigs: [overlay] });
      const running = collector;
      const name = `collector-test delivery ${randomUUID()}`;

      // GIVEN the exporter's backend is down, WHEN a span is sent ...
      await sendSpans(running, (provider) => {
        provider.getTracer(PLATFORM_SCOPE).startSpan(name).end();
      });

      // ... the exporter tries to deliver it and is refused: the outage is real.
      expect(
        await eventually(() => backend.refused.some((body) => body.includes(name)), 30_000),
        `a refused delivery of the span before the restart\n${containerLogs(running.containerName)}`,
      ).toBe(true);
      expect(backend.accepted.some((body) => body.includes(name))).toBe(false);

      // AND the collector is stopped and started again during the outage.
      docker(['stop', '-t', '10', running.containerName]);
      expect(isRunning(running.containerName)).toBe(false);
      const refusedBeforeStart = backend.refused.length;
      docker(['start', running.containerName]);

      // THEN the restarted collector still holds the span in its persistent queue and tries it
      // again ...
      expect(
        await eventually(
          () => backend.refused.slice(refusedBeforeStart).some((body) => body.includes(name)),
          30_000,
        ),
        `a refused delivery of the span after the restart\n${containerLogs(running.containerName)}`,
      ).toBe(true);

      // ... AND once the backend is up, the span arrives.
      backend.setUp(true);
      expect(
        await eventually(() => backend.accepted.some((body) => body.includes(name)), 30_000),
        `the span delivered after the outage\n${containerLogs(running.containerName)}`,
      ).toBe(true);
      const delivered = exportedSpans(
        backend.accepted.map((body) => JSON.parse(body) as Record<string, unknown>),
      ).filter((s) => s.span.name === name);
      expect(delivered.length).toBeGreaterThan(0);
      expect(delivered.every((s) => s.scope === PLATFORM_SCOPE)).toBe(true);
    } finally {
      collector?.stop();
      await backend.close();
    }
  }, 180_000);

  it("the collector's otelcol_exporter_send_failed_* self-metrics and otelcol_exporter_queue_size reach the self-telemetry output when the overlay's exporter fails (Q44, Q56)", async () => {
    const exporter = 'otlp_http/failing';
    const overlay = writeOverlay('self-metrics', [
      'exporters:',
      `  ${exporter}:`,
      // Nothing listens on this port inside the container: every send fails at once.
      '    endpoint: http://127.0.0.1:1',
      '    retry_on_failure:',
      '      enabled: false',
      ...productionSendingQueue('    '),
      'service:',
      '  telemetry:',
      '    metrics:',
      '      readers:',
      '        - periodic:',
      '            interval: 1000',
      '            exporter:',
      '              otlp:',
      '                protocol: http/protobuf',
      `                endpoint: http://localhost:${String(OTLP_HTTP_PORT)}`,
      '  pipelines:',
      '    traces:',
      '      exporters:',
      `        - ${exporter}`,
      '    logs:',
      '      exporters:',
      `        - ${exporter}`,
      '    metrics:',
      '      exporters:',
      '        - file',
      `        - ${exporter}`,
    ]);
    const collector = await startCollector({ extraConfigs: [overlay] });
    try {
      const runId = randomUUID();
      // WHEN spans and log records are sent while the overlay's exporter fails (metric points
      // reach it through the collector's own metrics) ...
      await sendSpans(collector, (provider) => {
        provider.getTracer(PLATFORM_SCOPE).startSpan(`collector-test self-metrics ${runId}`).end();
      });
      const logs = await fetch(`${collector.endpoint}/v1/logs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          resourceLogs: [
            {
              resource: {
                attributes: [
                  { key: 'service.name', value: { stringValue: 'tayzu-otel-collector-test' } },
                ],
              },
              scopeLogs: [
                {
                  scope: { name: PLATFORM_SCOPE },
                  logRecords: [
                    {
                      timeUnixNano: `${String(Date.now())}000000`,
                      body: { stringValue: `collector-test self-metrics ${runId}` },
                    },
                  ],
                },
              ],
            },
          ],
        }),
      });
      await logs.arrayBuffer();
      expect(logs.ok, 'the collector accepted the log record').toBe(true);

      const ofExporter = (points: readonly SelfMetricPoint[], metric: string): SelfMetricPoint[] =>
        points.filter(
          (p) => p.name === metric && stringAttribute(p.attributes, 'exporter') === exporter,
        );
      const failed = (points: readonly SelfMetricPoint[], metric: string): number =>
        Math.max(0, ...ofExporter(points, metric).map((p) => p.value));
      const queueTypes = (points: readonly SelfMetricPoint[]): string[] =>
        ofExporter(points, 'otelcol_exporter_queue_size').map(
          (p) => stringAttribute(p.attributes, 'data_type') ?? '',
        );
      const SEND_FAILED = [
        'otelcol_exporter_send_failed_spans',
        'otelcol_exporter_send_failed_log_records',
        'otelcol_exporter_send_failed_metric_points',
      ] as const;
      const DATA_TYPES = ['traces', 'logs', 'metrics'] as const;

      const points = await waitForExport(
        collector,
        metricPoints,
        (selected) =>
          SEND_FAILED.every((metric) => failed(selected, metric) > 0) &&
          DATA_TYPES.every((type) => queueTypes(selected).includes(type)),
        45_000,
      );

      // THEN the self-telemetry output holds each send_failed self-metric of the failing
      // exporter, with failures counted ...
      for (const metric of SEND_FAILED) {
        expect(failed(points, metric), `${metric} of ${exporter}`).toBeGreaterThan(0);
      }
      // ... AND the exporter's queue size, for each signal it exports.
      for (const type of DATA_TYPES) {
        expect(queueTypes(points), `otelcol_exporter_queue_size of ${exporter}`).toContain(type);
      }
      for (const point of ofExporter(points, 'otelcol_exporter_queue_size')) {
        expect(Number.isFinite(point.value), 'otelcol_exporter_queue_size value').toBe(true);
      }
    } finally {
      collector.stop();
    }
  }, 180_000);

  // -------------------------------------------------------------------------
  // Task 3.5a: the resource of the collector's own metrics (D8, Q68).
  // -------------------------------------------------------------------------

  /**
   * Task 3.5a: "The collector's own metrics carry the workload's `service.name` (design D8,
   * Q68). Verify: `apps/api/src/otel-collector.int.test.ts` covers the collector's self-metrics,
   * read from the production file with the overlay and the pinned image, carrying `service.name`
   * equal to the `OTEL_SERVICE_NAME` the test sets (not `otelcol-contrib`) and
   * `deployment.environment.name` from `OTEL_RESOURCE_ATTRIBUTES`."
   *
   * The Observability contract's row "Resource attributes | every signal | `service.name` and
   * `deployment.environment.name` from the workload (D6)" covers the collector's own `otelcol_*`
   * metrics too. Q68: the pinned collector ignores `OTEL_SERVICE_NAME` for its own telemetry (its
   * default `service.name` is `otelcol-contrib`), so the production file must set it.
   *
   * The generated overlay replaces only `service.telemetry.metrics.readers` (the base overlay's
   * pull reader exports nothing) with a periodic OTLP reader to the collector's own receiver, as
   * the self-metrics test above does, so the self-metrics reach the file exporter through the
   * production `metrics` pipeline. It sets nothing under `service.telemetry.resource`: the
   * resource is the production file's alone.
   */
  describe("The collector's own metrics carry the workload's resource (046 task 3.5a, design D8, Q68)", () => {
    /** The collector's default `service.name` for its own telemetry (Q68). */
    const COLLECTOR_DEFAULT_SERVICE_NAME = 'otelcol-contrib';

    interface SelfMetricResource {
      readonly resource: JsonKeyValue[];
      /** The names of the collector's own (`otelcol_*`) metrics under this resource. */
      readonly selfMetrics: string[];
    }

    /** Every exported metrics resource that carries at least one `otelcol_*` metric. */
    function selfMetricResources(
      records: readonly Record<string, unknown>[],
    ): SelfMetricResource[] {
      const out: SelfMetricResource[] = [];
      for (const record of records) {
        const resourceMetrics = record['resourceMetrics'] as
          | {
              resource?: { attributes?: JsonKeyValue[] };
              scopeMetrics?: { metrics?: { name?: string }[] }[];
            }[]
          | undefined;
        for (const rm of resourceMetrics ?? []) {
          const selfMetrics = (rm.scopeMetrics ?? [])
            .flatMap((sm) => sm.metrics ?? [])
            .map((m) => m.name ?? '')
            .filter((name) => name.startsWith('otelcol_'));
          if (selfMetrics.length > 0) {
            out.push({ resource: rm.resource?.attributes ?? [], selfMetrics });
          }
        }
      }
      return out;
    }

    it("the collector's own metrics carry service.name from OTEL_SERVICE_NAME (not otelcol-contrib) and deployment.environment.name from OTEL_RESOURCE_ATTRIBUTES (Q68)", async () => {
      const runId = randomUUID();
      const serviceName = `tayzu-otel-collector-test-${runId}`;
      const environmentName = `collector-test-${runId}`;
      const overlay = writeOverlay('self-metrics-resource', [
        'service:',
        '  telemetry:',
        '    metrics:',
        '      readers:',
        '        - periodic:',
        '            interval: 1000',
        '            exporter:',
        '              otlp:',
        '                protocol: http/protobuf',
        `                endpoint: http://localhost:${String(OTLP_HTTP_PORT)}`,
      ]);

      // GIVEN the pinned collector running the production file with the overlay, with the
      // workload's OTEL_SERVICE_NAME and OTEL_RESOURCE_ATTRIBUTES set ...
      const collector = await startCollector({
        extraConfigs: [overlay],
        env: {
          OTEL_SERVICE_NAME: serviceName,
          OTEL_RESOURCE_ATTRIBUTES: `deployment.environment.name=${environmentName}`,
        },
      });
      try {
        // WHEN its own metrics, the exporter self-metrics D11 alerts on among them, reach the
        // self-telemetry output ...
        const resources = await waitForExport(
          collector,
          selfMetricResources,
          (selected) =>
            selected.some((r) =>
              r.selfMetrics.some((name) => name.startsWith('otelcol_exporter_')),
            ),
          45_000,
        );
        expect(
          resources.some((r) => r.selfMetrics.some((name) => name.startsWith('otelcol_exporter_'))),
          `otelcol_exporter_* self-metrics in the export\n${containerLogs(collector.containerName)}`,
        ).toBe(true);

        // THEN every resource of the collector's own metrics carries the workload's service.name,
        // not the collector's default ...
        for (const { resource, selfMetrics } of resources) {
          const label = `resource of ${selfMetrics.slice(0, 3).join(', ')}`;
          expect(stringAttribute(resource, 'service.name'), `service.name, ${label}`).not.toBe(
            COLLECTOR_DEFAULT_SERVICE_NAME,
          );
          expect(stringAttribute(resource, 'service.name'), `service.name, ${label}`).toBe(
            serviceName,
          );
          // ... AND deployment.environment.name from OTEL_RESOURCE_ATTRIBUTES.
          expect(
            stringAttribute(resource, 'deployment.environment.name'),
            `deployment.environment.name, ${label}`,
          ).toBe(environmentName);
        }
      } finally {
        collector.stop();
      }
    }, 180_000);
  });

  // -------------------------------------------------------------------------
  // Task 3.5c: the collector's own counters arrive as deltas (D8, Q100).
  // -------------------------------------------------------------------------

  /**
   * Task 3.5c: "Counters and histograms arrive as deltas (design D8, Q100). Verify: ...
   * `apps/api/src/otel-collector.int.test.ts` covers the collector's
   * `otelcol_exporter_send_failed_*` sums reaching the overlay's output with delta temporality."
   *
   * D8, metrics pipeline: "Counters and histograms arrive with delta temporality (Q100): ... the
   * collector's reader of its own metrics [prefers delta], because the `azure_monitor` exporter
   * writes each point's value to `AppMetrics` as it comes and the alert queries sum the points of
   * a window". The contract row "Delta temporality (Q100)": "`temporality_preference: delta` on
   * the collector's self-metrics reader; the collector converts nothing; up-down counters and
   * gauges stay as they are".
   *
   * ## The reader
   *
   * The collector merges `--config` files and a later list replaces an earlier one, so the
   * overlay's `service.telemetry.metrics.readers` replaces the production reader whole. To run
   * the production reader's settings, the generated overlay copies the production file's
   * periodic reader's `exporter` block line for line (as `productionSendingQueue` copies the
   * queue), so its `temporality_preference` is the production file's; the overlay adds only a
   * one-second `interval` (the production reader keeps the SDK's 60 s default). The failing
   * stand-in exporter is the task 3.5 self-metrics test's.
   *
   * ## Why this fails right now
   *
   * The production reader sets no `temporality_preference`, so the collector exports its own
   * monotonic sums as cumulative totals (`aggregationTemporality` 2,
   * `AGGREGATION_TEMPORALITY_CUMULATIVE`), not as deltas (1). Checked on the pinned image: with
   * `temporality_preference: delta` on that reader, `otelcol_exporter_send_failed_*` and every
   * other monotonic `otelcol_*` sum export with 1, and the non-monotonic sums
   * (`otelcol_exporter_in_flight_requests`, ...) stay at 2.
   */
  describe("The collector's own counters arrive as deltas (046 task 3.5c, design D8, Q100)", () => {
    /** The production file's first periodic OTLP reader's `exporter` block, re-indented. */
    function productionSelfMetricsExporter(indent: string): string[] {
      requireProductionConfig();
      const text = readFileSync(PRODUCTION_CONFIG, 'utf8');
      const readers =
        child(child(child(child(parseYaml(text), 'service'), 'telemetry'), 'metrics'), 'readers')
          ?.children ?? [];
      const exporter = readers
        .map((reader) => child(child(reader, 'periodic'), 'exporter'))
        .find((node) =>
          (node?.children ?? []).some((c) =>
            ['otlp', 'otlp_http', 'otlp_grpc'].includes(c.key ?? ''),
          ),
        );
      if (exporter === undefined) {
        throw new Error(
          'service.telemetry.metrics.readers has no periodic OTLP reader in config/otel-collector/config.yaml',
        );
      }
      const lines = text.split(/\r?\n/);
      const first = lines[exporter.line] ?? '';
      const base = indentOf(first);
      const block = [first];
      for (let i = exporter.line + 1; i < lines.length; i += 1) {
        const line = lines[i] ?? '';
        if (isSkippable(line)) continue;
        if (indentOf(line) <= base) break;
        block.push(line);
      }
      return block.map((line) => `${indent}${line.slice(base)}`);
    }

    interface SelfMetricSum {
      readonly name: string;
      readonly exporter: string | undefined;
      readonly isMonotonic: boolean | undefined;
      readonly temporality: string;
    }

    /** OTLP `AggregationTemporality` in the file exporter's JSON (a number or the enum name). */
    function temporalityOf(value: number | string | undefined): string {
      if (value === 1 || value === '1' || value === 'AGGREGATION_TEMPORALITY_DELTA') return 'delta';
      if (value === 2 || value === '2' || value === 'AGGREGATION_TEMPORALITY_CUMULATIVE') {
        return 'cumulative';
      }
      return `unknown (${String(value)})`;
    }

    /** Every data point of every exported `otelcol_*` sum, with its sum's temporality. */
    function selfMetricSums(records: readonly Record<string, unknown>[]): SelfMetricSum[] {
      const out: SelfMetricSum[] = [];
      for (const record of records) {
        const resourceMetrics = record['resourceMetrics'] as
          | {
              scopeMetrics?: {
                metrics?: {
                  name?: string;
                  sum?: {
                    dataPoints?: JsonNumberPoint[];
                    isMonotonic?: boolean;
                    aggregationTemporality?: number | string;
                  };
                }[];
              }[];
            }[]
          | undefined;
        for (const rm of resourceMetrics ?? []) {
          for (const sm of rm.scopeMetrics ?? []) {
            for (const metric of sm.metrics ?? []) {
              const name = metric.name ?? '';
              if (!name.startsWith('otelcol_') || metric.sum === undefined) continue;
              for (const point of metric.sum.dataPoints ?? []) {
                out.push({
                  name,
                  exporter: stringAttribute(point.attributes, 'exporter'),
                  isMonotonic: metric.sum.isMonotonic,
                  temporality: temporalityOf(metric.sum.aggregationTemporality),
                });
              }
            }
          }
        }
      }
      return out;
    }

    it("the collector's otelcol_exporter_send_failed_* sums reach the overlay's output with delta temporality (Q100)", async () => {
      const exporter = 'otlp_http/failing';
      const overlay = writeOverlay('self-metrics-delta', [
        'exporters:',
        `  ${exporter}:`,
        // Nothing listens on this port inside the container: every send fails at once.
        '    endpoint: http://127.0.0.1:1',
        '    retry_on_failure:',
        '      enabled: false',
        ...productionSendingQueue('    '),
        'service:',
        '  telemetry:',
        '    metrics:',
        '      readers:',
        '        - periodic:',
        '            interval: 1000',
        ...productionSelfMetricsExporter('            '),
        '  pipelines:',
        '    traces:',
        '      exporters:',
        `        - ${exporter}`,
        '    logs:',
        '      exporters:',
        `        - ${exporter}`,
        '    metrics:',
        '      exporters:',
        '        - file',
        `        - ${exporter}`,
      ]);
      // GIVEN the pinned collector running the production file, its self-metrics reader's
      // exporter settings and the overlay, with a failing exporter ...
      const collector = await startCollector({ extraConfigs: [overlay] });
      try {
        const runId = randomUUID();
        // WHEN spans and log records are sent while that exporter fails (metric points reach it
        // through the collector's own metrics) ...
        await sendSpans(collector, (provider) => {
          provider.getTracer(PLATFORM_SCOPE).startSpan(`collector-test delta ${runId}`).end();
        });
        const logs = await fetch(`${collector.endpoint}/v1/logs`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            resourceLogs: [
              {
                resource: {
                  attributes: [
                    { key: 'service.name', value: { stringValue: 'tayzu-otel-collector-test' } },
                  ],
                },
                scopeLogs: [
                  {
                    scope: { name: PLATFORM_SCOPE },
                    logRecords: [
                      {
                        timeUnixNano: `${String(Date.now())}000000`,
                        body: { stringValue: `collector-test delta ${runId}` },
                      },
                    ],
                  },
                ],
              },
            ],
          }),
        });
        await logs.arrayBuffer();
        expect(logs.ok, 'the collector accepted the log record').toBe(true);

        const SEND_FAILED = [
          'otelcol_exporter_send_failed_spans',
          'otelcol_exporter_send_failed_log_records',
          'otelcol_exporter_send_failed_metric_points',
        ] as const;
        const ofExporter = (sums: readonly SelfMetricSum[], metric: string): SelfMetricSum[] =>
          sums.filter((s) => s.name === metric && s.exporter === exporter);

        const sums = await waitForExport(
          collector,
          selfMetricSums,
          (selected) => SEND_FAILED.every((metric) => ofExporter(selected, metric).length > 0),
          45_000,
        );

        // THEN each send_failed sum of the failing exporter reaches the output ...
        for (const metric of SEND_FAILED) {
          const points = ofExporter(sums, metric);
          expect(
            points.length,
            `${metric} of ${exporter} in the output\n${containerLogs(collector.containerName)}`,
          ).toBeGreaterThan(0);
          // ... as a monotonic sum, with delta temporality in every export.
          for (const point of points) {
            expect(point.isMonotonic, `${metric} is a monotonic sum`).toBe(true);
            expect(point.temporality, `temporality of ${metric}`).toBe('delta');
          }
        }

        // AND the collector's up-down counters stay as they are: cumulative.
        const upDown = sums.filter((s) => s.isMonotonic !== true);
        expect(upDown.length, 'non-monotonic otelcol_* sums in the output').toBeGreaterThan(0);
        for (const point of upDown) {
          expect(point.temporality, `temporality of ${point.name}`).toBe('cumulative');
        }
      } finally {
        collector.stop();
      }
    }, 180_000);
  });
});
