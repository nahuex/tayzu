/**
 * The delivery settings of the platform's collector, read from the production file (change 046,
 * task 3.5; design D8; Resolved decisions Q44, Q56, Q65 and Q66).
 *
 * Task 3.5: "`apps/api/src/otel-collector.int.test.ts` covers the `azure_monitor` exporter's
 * explicitly enabled `sending_queue` with persistent `file_storage` (read from the production
 * file; the exporter has no `retry_on_failure`), one replica's queue holding data across a short
 * exporter outage, and the collector's `otelcol_exporter_send_failed_*` self-metrics and
 * `otelcol_exporter_queue_size` reaching the self-telemetry output when the overlay's exporter
 * fails; and, read from the production file, `spaneventsenabled: true` (Q66) and the exporter's
 * `auth.authenticator` naming an `azure_auth` extension that uses the managed identity with scope
 * `https://monitor.azure.com/.default` (Q65)."
 *
 * The parts "read from the production file" are a plain file read, so they live in this unit
 * test (no Docker needed); the outage and self-metrics parts run the pinned collector in
 * `otel-collector.int.test.ts`.
 *
 * Requirement (`specs/platform-deployment/spec.md`, "Telemetry is shaped before it leaves the
 * platform"): the collector's configuration "MUST be versioned, MUST queue exports explicitly in
 * persistent storage".
 *
 * ## Key names relied on (contrib v0.165.0, read from the tag's sources)
 *
 * - `exporter/azuremonitorexporter/config.go`: `sending_queue` (exporterhelper's queue config,
 *   README: `enabled`, default false, and `storage`, "the component specified as a storage
 *   extension for the persistent queue"), `spaneventsenabled` (README: default false), and the
 *   squashed `confighttp.ClientConfig`, whose `auth.authenticator` names an authenticator
 *   extension (`AUTHENTICATION.md`, "Authenticator Extension"). There is no `retry_on_failure`
 *   key in the exporter's config.
 * - `extension/azureauthextension/config.go` and its README: the extension type is `azure_auth`;
 *   `managed_identity` with `client_id` ("if left empty, then it is system managed"; the README's
 *   user-assigned example sets it), the mutually alternative `workload_identity`,
 *   `service_principal` and `use_default`, `scopes` (a list; the README's Azure Monitor example
 *   is `https://monitor.azure.com/.default`), and `server` (inbound JWT validation only; "Do not
 *   set `server` in any other case, including exporter-only usage").
 * - Q65: the identity is the collector's user-assigned managed identity, `AZURE_CLIENT_ID`, with
 *   no key or certificate.
 * - D8 (Q44, Q56): the self-metrics are "exported to the workspace through
 *   `service::telemetry::metrics::readers` with a periodic OTLP exporter".
 *
 * The production file is block-style YAML read with the subset reader of
 * `__fixtures__/workflow-yaml.ts` (the file's own header states this).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { child, listOf, parseYaml, textOf, type YamlNode } from './__fixtures__/workflow-yaml.js';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const PRODUCTION_CONFIG = join(REPO_ROOT, 'config', 'otel-collector', 'config.yaml');

const EXPORTER = 'azure_monitor';
const AZURE_MONITOR_SCOPE = 'https://monitor.azure.com/.default';
/** A component id of type `azure_auth`: `azure_auth` or `azure_auth/<name>`. */
const AZURE_AUTH_ID = /^azure_auth(\/[^/\s]+)?$/;
/** Q65: the collector's user-assigned managed identity, from the environment. */
const CLIENT_ID_FROM_ENV = /^\$\{(env:)?AZURE_CLIENT_ID\}$/;

function production(): YamlNode {
  return parseYaml(readFileSync(PRODUCTION_CONFIG, 'utf8'));
}

function exporterNode(root: YamlNode): YamlNode | undefined {
  return child(child(root, 'exporters'), EXPORTER);
}

function serviceExtensions(root: YamlNode): string[] {
  return listOf(child(child(root, 'service'), 'extensions'));
}

function keysOf(node: YamlNode | undefined): (string | undefined)[] {
  return node?.children.map((c) => c.key) ?? [];
}

describe('Collector delivery settings in the production file (046 task 3.5, design D8, Q44, Q56)', () => {
  it('the azure_monitor exporter enables sending_queue explicitly, with persistent storage on the file_storage extension', () => {
    const root = production();
    const exporter = exporterNode(root);
    expect(exporter, `exporters.${EXPORTER}`).toBeDefined();

    const queue = child(exporter, 'sending_queue');
    expect(queue, `exporters.${EXPORTER}.sending_queue`).toBeDefined();
    // Explicitly enabled (the README's default is false; Q56).
    expect(textOf(child(queue, 'enabled')), 'sending_queue.enabled').toBe('true');
    // Persistent: the queue's storage is the file_storage extension (Q44 as amended by Q56).
    expect(textOf(child(queue, 'storage')), 'sending_queue.storage').toBe('file_storage');

    // The storage extension is defined, with a directory, and started.
    const fileStorage = child(child(root, 'extensions'), 'file_storage');
    expect(fileStorage, 'extensions.file_storage').toBeDefined();
    expect(textOf(child(fileStorage, 'directory')), 'extensions.file_storage.directory').not.toBe(
      '',
    );
    expect(serviceExtensions(root), 'service.extensions').toContain('file_storage');
  });

  it('the azure_monitor exporter has no retry_on_failure (the exporter has none, Q56)', () => {
    const exporter = exporterNode(production());
    expect(exporter, `exporters.${EXPORTER}`).toBeDefined();
    expect(keysOf(exporter), `exporters.${EXPORTER} keys`).not.toContain('retry_on_failure');
  });

  it('the azure_monitor exporter exports span events: spaneventsenabled is true (Q66)', () => {
    const exporter = exporterNode(production());
    expect(exporter, `exporters.${EXPORTER}`).toBeDefined();
    expect(textOf(child(exporter, 'spaneventsenabled')), 'spaneventsenabled').toBe('true');
  });

  it('the azure_monitor exporter authenticates through an azure_auth extension with the managed identity and the Azure Monitor scope (Q65)', () => {
    const root = production();
    const exporter = exporterNode(root);
    expect(exporter, `exporters.${EXPORTER}`).toBeDefined();

    // The exporter's auth.authenticator names an azure_auth extension ...
    const authenticator = textOf(child(child(exporter, 'auth'), 'authenticator'));
    expect(authenticator, `exporters.${EXPORTER}.auth.authenticator`).toMatch(AZURE_AUTH_ID);

    // ... that is defined ...
    const extension = child(child(root, 'extensions'), authenticator);
    expect(extension, `extensions.${authenticator}`).toBeDefined();

    // ... and started.
    expect(serviceExtensions(root), 'service.extensions').toContain(authenticator);

    // It uses the collector's user-assigned managed identity (Q65: AZURE_CLIENT_ID).
    const managed = child(extension, 'managed_identity');
    expect(managed, `extensions.${authenticator}.managed_identity`).toBeDefined();
    expect(
      textOf(child(managed, 'client_id')),
      `extensions.${authenticator}.managed_identity.client_id`,
    ).toMatch(CLIENT_ID_FROM_ENV);

    // With the Azure Monitor scope.
    expect(listOf(child(extension, 'scopes')), `extensions.${authenticator}.scopes`).toEqual([
      AZURE_MONITOR_SCOPE,
    ]);

    // Managed identity only: no other credential, no key or certificate (Q65), no default
    // credential chain, and no inbound `server` block (exporter-only usage).
    const keys = keysOf(extension);
    for (const other of ['workload_identity', 'service_principal', 'server']) {
      expect(keys, `extensions.${authenticator}.${other}`).not.toContain(other);
    }
    expect(
      textOf(child(extension, 'use_default')),
      `extensions.${authenticator}.use_default`,
    ).not.toBe('true');
    const text = readFileSync(PRODUCTION_CONFIG, 'utf8');
    for (const credential of ['client_secret', 'client_certificate_path']) {
      expect(text, `a ${credential} in the collector configuration`).not.toContain(credential);
    }
  });

  it('the self-metrics are exported through a periodic OTLP reader of service.telemetry.metrics (D8, Q44, Q56)', () => {
    const root = production();
    const metrics = child(child(child(root, 'service'), 'telemetry'), 'metrics');
    expect(metrics, 'service.telemetry.metrics').toBeDefined();
    // The self-metrics are not switched off.
    expect(textOf(child(metrics, 'level')), 'service.telemetry.metrics.level').not.toBe('none');

    const readers = child(metrics, 'readers')?.children ?? [];
    const periodicOtlp = readers.filter((reader) => {
      const exporter = child(child(reader, 'periodic'), 'exporter');
      return keysOf(exporter).some(
        (key) => key === 'otlp' || key === 'otlp_http' || key === 'otlp_grpc',
      );
    });
    expect(
      periodicOtlp.length,
      'periodic readers with an OTLP exporter in service.telemetry.metrics.readers',
    ).toBeGreaterThan(0);
  });
});

/**
 * Task 3.5b (design D8, Resolved decision Q95), the part read from the production file. D8's
 * pipelines: "**logs**: `memory_limiter` → `transform` (Q95: copy each record's OTLP event name,
 * when not empty, into the attribute `event.name` ...) → `batch`, with no filter and no
 * sampler" and "**metrics**: `memory_limiter` → `batch`". Q95: "the collector's logs pipeline
 * gains a `transform` processor that copies the event name, when not empty, into the attribute
 * `event.name` (OTTL `log.event_name`)". The behavior itself (the copy, the empty case, spans
 * and metrics untouched) runs on the pinned image in `otel-collector.int.test.ts`.
 *
 * Key names relied on (contrib v0.165.0): a `transform` processor's component id is `transform`
 * or `transform/<name>`; its log statements live under `log_statements`.
 */
describe('The logs pipeline copies the event name (046 task 3.5b, design D8, Q95)', () => {
  /** A component id of type `transform`. */
  const TRANSFORM_ID = /^transform(\/[^/\s]+)?$/;

  function pipelineProcessors(root: YamlNode, pipeline: string): string[] {
    return listOf(child(child(child(child(root, 'service'), 'pipelines'), pipeline), 'processors'));
  }

  /** Every scalar under a node (inline values and block scalars), depth first. */
  function scalarsOf(node: YamlNode | undefined): string[] {
    if (node === undefined) return [];
    const own = [node.value, node.block ?? ''].filter((s) => s !== '');
    return [...own, ...node.children.flatMap(scalarsOf)];
  }

  it('the logs pipeline runs memory_limiter, a transform processor and batch, in that order', () => {
    const processors = pipelineProcessors(production(), 'logs');
    expect(processors, 'service.pipelines.logs.processors').toHaveLength(3);
    const [first, transform, last] = processors;
    expect(first, 'first logs processor').toBe('memory_limiter');
    expect(transform, 'second logs processor').toMatch(TRANSFORM_ID);
    expect(last, 'last logs processor').toBe('batch');
  });

  it('the logs transform processor is defined with log statements that read log.event_name and write the event.name attribute', () => {
    const root = production();
    const transform = pipelineProcessors(root, 'logs').find((id) => TRANSFORM_ID.test(id));
    expect(transform, 'a transform processor in the logs pipeline').toBeDefined();
    const processor = child(child(root, 'processors'), transform ?? '');
    expect(processor, `processors.${String(transform)}`).toBeDefined();
    const statements = scalarsOf(child(processor, 'log_statements')).join('\n');
    expect(statements, `processors.${String(transform)}.log_statements`).toContain(
      'log.event_name',
    );
    expect(statements, `processors.${String(transform)}.log_statements`).toContain('"event.name"');
  });

  it('the metrics pipeline stays memory_limiter and batch: nothing adds event.name to a metric', () => {
    expect(
      pipelineProcessors(production(), 'metrics'),
      'service.pipelines.metrics.processors',
    ).toEqual(['memory_limiter', 'batch']);
  });
});

/**
 * Task 3.5c (design D8, Resolved decision Q100), the part read from the production file:
 * "`apps/api/src/otel-collector-config.test.ts` covers the self-metrics reader's
 * `temporality_preference: delta` read from the production file".
 *
 * The contract row "Delta temporality (Q100)": "counters and histograms of every workload and of
 * the collector's own metrics | exported as deltas at the source (... `temporality_preference:
 * delta` on the collector's self-metrics reader); the collector converts nothing". The behavior
 * itself (the collector's `otelcol_exporter_send_failed_*` sums exported as deltas) runs on the
 * pinned image in `otel-collector.int.test.ts`.
 *
 * Key names relied on (contrib v0.165.0, checked on the pinned image): a periodic reader's OTLP
 * exporter under `service.telemetry.metrics.readers[].periodic.exporter.<otlp>` accepts
 * `temporality_preference: delta`, and with it the collector exports its monotonic sums and
 * histograms with `AGGREGATION_TEMPORALITY_DELTA` and its up-down counters as cumulative.
 */
describe("The collector's self-metrics reader prefers delta temporality (046 task 3.5c, design D8, Q100)", () => {
  const OTLP_EXPORTER_KEYS = ['otlp', 'otlp_http', 'otlp_grpc'] as const;

  it('every periodic OTLP reader of service.telemetry.metrics sets temporality_preference: delta', () => {
    const metrics = child(child(child(production(), 'service'), 'telemetry'), 'metrics');
    const readers = child(metrics, 'readers')?.children ?? [];
    const otlpExporters = readers.flatMap((reader) => {
      const exporter = child(child(reader, 'periodic'), 'exporter');
      return OTLP_EXPORTER_KEYS.flatMap((key) => {
        const node = child(exporter, key);
        return node === undefined ? [] : [{ key, node }];
      });
    });
    expect(
      otlpExporters.length,
      'periodic readers with an OTLP exporter in service.telemetry.metrics.readers',
    ).toBeGreaterThan(0);
    for (const { key, node } of otlpExporters) {
      expect(
        textOf(child(node, 'temporality_preference')),
        `service.telemetry.metrics.readers[].periodic.exporter.${key}.temporality_preference`,
      ).toBe('delta');
    }
  });
});
