/**
 * The platform's telemetry collector (change 046, design D8 and D15; Resolved decisions Q43,
 * Q44 and Q56; Q43 amends `048` Q40). Group 3 of `tasks.md`; this file starts with task 3.1,
 * and tasks 3.2 to 3.5 add their `describe` blocks below, reusing the harness.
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
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { api, resources, tracing } from '@opentelemetry/sdk-node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { child, listOf, parseYaml, type YamlNode } from './__fixtures__/workflow-yaml.js';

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
      exportedRecords: () =>
        exportedText()
          .split('\n')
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
