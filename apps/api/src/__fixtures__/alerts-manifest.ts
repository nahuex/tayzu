/**
 * The alert manifest reader and the declared-name checker (`046` task 8.4; design D11,
 * "Observability contract" -> "Alert rules (D11)"; Resolved decisions Q32, Q44, Q56), for
 * `apps/api/src/infra-alerts.test.ts`. D11: "A Vitest test reads the manifest and the
 * queries and fails on any telemetry name that the contract modules do not declare [...]; the
 * collector's own `otelcol_*` metrics and Azure platform metrics are a separate, listed
 * allowlist". No Kusto parser runs offline (D11), so the names are read by a fixed textual
 * rule, not by parsing KQL.
 *
 * ## The manifest: `infra/alerts/alerts.json`
 *
 * One JSON object `{ "alerts": [ ... ] }`, read by the HCL (D11: "Scheduled query rules (v2)
 * read `infra/alerts/alerts.json` and the `.kql` files"). Each alert is an object with:
 *
 * - `name`: kebab-case (`^[a-z0-9]+(-[a-z0-9]+)*$`), unique in the manifest;
 * - `gate`: a non-empty string, the gate of the D11 table it serves (`G7`, `G10`, `H2`,
 *   `N16`, `Q44`, `Platform`, ...); which gates must be covered is task 8.5's, not this
 *   reader's;
 * - `severity`: `1`, `2` or `3` (the D11 table's scale);
 * - `kind`: `scheduled_query` or `metric`;
 * - `signals`: an array of strings, the telemetry names the alert reads (it may be empty, for
 *   an alert that reads no declared name, such as Q44's absence alert on `service.name`);
 * - for `scheduled_query`: `query`, a `.kql` file name in `infra/alerts/` (a bare name, no
 *   path), and `frequency` and `window`, ISO 8601 durations (`PT5M`, `PT15M`, `P1D`, ...);
 * - for `metric`: `metric_namespace` (for example `Microsoft.App/containerApps`) and
 *   `metric_name`.
 *
 * Other keys (thresholds, operators, aggregations) are allowed and not read here. The JSON
 * is rejected if any key at any depth is `__proto__`, `constructor` or `prototype`.
 *
 * ## The extraction rule (deterministic)
 *
 * The telemetry names an alert references are:
 *
 * 1. In each `.kql` file, the whole text (string literals, bare identifiers and comments
 *    alike), every match of `TELEMETRY_NAME_PATTERN`: a dotted name whose first segment is
 *    one of the contract namespaces `tayzu`, `auth`, `authz`, `catalog` or `identity`
 *    (`tayzu.catalog.context.rejections`, `catalog.security.sso_link_shed`,
 *    `authz.check`), or an `otelcol_` name (`otelcol_exporter_queue_size`). The match is
 *    case-insensitive and kept as written, so a name in another case is undeclared. A
 *    candidate preceded by a letter, digit, `_`, `.`, `$`, `@`, `/` or `-` is not a name (it
 *    is the tail of a property path, a URL or a package name: `Properties.tayzu`,
 *    `https://auth.example`, `@tayzu/catalog`). Names are exact: a prefix written for
 *    `startswith` (`"otelcol_exporter_send_failed_"`) or a wildcard is read as written and
 *    is undeclared, so a query lists the exact names (`Name in (...)`).
 * 2. Every entry of `signals`, as written, whatever its shape.
 * 3. A metric alert's `metric_name`, with its `metric_namespace`.
 *
 * A name from (1) or (2) passes when a contract module declares it (a span, metric or log
 * event name, or an attribute key of one) or when it is an `otelcol_*` entry of
 * `TELEMETRY_ALLOWLIST`; a `signals` entry also passes when it is an Azure platform metric of
 * the allowlist. A metric alert passes when its namespace and name are one Azure entry of
 * the allowlist (the namespace compared case-insensitively, as Azure does), or when its
 * `metric_name` is a declared name or an `otelcol_*` entry. Every failure names the alert,
 * the name and where it was read.
 *
 * ## The contract modules (imported, never copied)
 *
 * `packages/catalog/src/telemetry/contract.ts`, `packages/auth/src/telemetry/contract.ts`,
 * `packages/auth/src/telemetry/identity-contract.ts` and
 * `packages/authz/src/telemetry/contract.ts` (D11). `tayzu.web.csp_violations`, the D8 trend
 * alert's signal, is declared in `identity-contract.ts` (`IDENTITY_METRICS`, 048 D9), so it
 * needs no other source.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import * as authContract from '../../../../packages/auth/src/telemetry/contract.js';
import * as identityContract from '../../../../packages/auth/src/telemetry/identity-contract.js';
import * as authzContract from '../../../../packages/authz/src/telemetry/contract.js';
import * as catalogContract from '../../../../packages/catalog/src/telemetry/contract.js';
import * as integrationsContract from '../../../../packages/integrations/src/telemetry/contract.js';
import * as workflowsContract from '../../../../packages/workflows/src/telemetry/contract.js';

export const MANIFEST_FILE = 'alerts.json';

// ---------------------------------------------------------------------------------------
// The allowlist.
// ---------------------------------------------------------------------------------------

export interface AllowlistEntry {
  readonly name: string;
  /** The Azure metric namespace; `null` for a collector self-metric (`otelcol_*`). */
  readonly namespace: string | null;
  readonly reason: string;
}

const OTELCOL_SELF_METRIC =
  'collector self-metric (D8, Q44, Q56), documented at https://opentelemetry.io/docs/collector/internal-telemetry/';
const CONTAINER_APPS =
  'Azure platform metric, https://learn.microsoft.com/en-us/azure/azure-monitor/reference/supported-metrics/microsoft-app-containerapps-metrics';
const POSTGRESQL =
  'Azure platform metric, https://learn.microsoft.com/en-us/azure/azure-monitor/reference/supported-metrics/microsoft-dbforpostgresql-flexibleservers-metrics';
const KEY_VAULT =
  'Azure platform metric, https://learn.microsoft.com/en-us/azure/azure-monitor/reference/supported-metrics/microsoft-keyvault-vaults-metrics';
const FRONT_DOOR =
  'Azure platform metric, https://learn.microsoft.com/en-us/azure/azure-monitor/reference/supported-metrics/microsoft-cdn-profiles-metrics';
const CONTAINER_APPS_JOBS =
  'Azure platform metric, https://learn.microsoft.com/en-us/azure/azure-monitor/reference/supported-metrics/microsoft-app-jobs-metrics';

/**
 * The names no contract module declares that an alert may still read (D11). Only what the
 * D11 table needs: no `otelcol_processor_refused_*` (Q56: not documented), and no
 * `otelcol_receiver_refused_*` (documented, not alerted).
 */
export const TELEMETRY_ALLOWLIST: readonly AllowlistEntry[] = [
  {
    name: 'otelcol_exporter_send_failed_spans',
    namespace: null,
    reason: `${OTELCOL_SELF_METRIC}; D11 Q44: send failures, Sev 1`,
  },
  {
    name: 'otelcol_exporter_send_failed_log_records',
    namespace: null,
    reason: `${OTELCOL_SELF_METRIC}; D11 Q44: send failures, Sev 1`,
  },
  {
    name: 'otelcol_exporter_send_failed_metric_points',
    namespace: null,
    reason: `${OTELCOL_SELF_METRIC}; D11 Q44: send failures, Sev 1`,
  },
  {
    name: 'otelcol_exporter_queue_size',
    namespace: null,
    reason: `${OTELCOL_SELF_METRIC}; D11 Q44: a growing queue, Sev 2`,
  },
  {
    name: 'otelcol_exporter_queue_capacity',
    namespace: null,
    reason: `${OTELCOL_SELF_METRIC}; D11 Q44: the queue size is read against it`,
  },
  {
    name: 'Replicas',
    namespace: 'Microsoft.App/containerApps',
    reason: `${CONTAINER_APPS}; D11 Q44: the collector app not running`,
  },
  {
    name: 'RestartCount',
    namespace: 'Microsoft.App/containerApps',
    reason: `${CONTAINER_APPS}; D11 Q44 and Platform: collector and API revision restarts`,
  },
  {
    name: 'Executions',
    namespace: 'Microsoft.App/jobs',
    reason: `${CONTAINER_APPS_JOBS}; D11 G10 and H2: job executions by state`,
  },
  {
    name: 'cpu_percent',
    namespace: 'Microsoft.DBforPostgreSQL/flexibleServers',
    reason: `${POSTGRESQL}; D11 Platform: database CPU`,
  },
  {
    name: 'storage_percent',
    namespace: 'Microsoft.DBforPostgreSQL/flexibleServers',
    reason: `${POSTGRESQL}; D11 Platform: database storage`,
  },
  {
    name: 'active_connections',
    namespace: 'Microsoft.DBforPostgreSQL/flexibleServers',
    reason: `${POSTGRESQL}; D11 Platform: database connections`,
  },
  {
    name: 'connections_failed',
    namespace: 'Microsoft.DBforPostgreSQL/flexibleServers',
    reason: `${POSTGRESQL}; D11 Platform: database connections`,
  },
  {
    name: 'Availability',
    namespace: 'Microsoft.KeyVault/vaults',
    reason: `${KEY_VAULT}; D11 Platform: Key Vault availability`,
  },
  {
    name: 'ServiceApiResult',
    namespace: 'Microsoft.KeyVault/vaults',
    reason: `${KEY_VAULT}; D11 Platform: Key Vault denied requests (by StatusCode)`,
  },
  {
    name: 'OriginHealthPercentage',
    namespace: 'Microsoft.Cdn/profiles',
    reason: `${FRONT_DOOR}; D11 Platform: Front Door origin health`,
  },
];

// ---------------------------------------------------------------------------------------
// The declared names, read from the contract modules.
// ---------------------------------------------------------------------------------------

export interface ContractModule {
  /** Repository-relative path of the module. */
  readonly path: string;
  /** Its span, metric and log event names and every attribute key it declares. */
  readonly names: ReadonlySet<string>;
}

interface Named {
  readonly name: string;
}

function namesOf(...lists: readonly (readonly Named[])[]): string[] {
  return lists.flatMap((list) => list.map(({ name }) => name));
}

function catalogNames(): string[] {
  const { SPANS, METRICS, LOG_EVENTS, COMMON_OPERATION_SPAN_ATTRIBUTES } = catalogContract;
  return [
    ...namesOf(SPANS, METRICS, LOG_EVENTS),
    ...COMMON_OPERATION_SPAN_ATTRIBUTES,
    ...SPANS.flatMap((span) => [...span.requiredAttributes, ...span.conditionalAttributes]),
    ...METRICS.flatMap((metric) => metric.attributes),
    ...LOG_EVENTS.flatMap((event) => event.attributes),
  ];
}

function authOrAuthzNames(contract: typeof authContract | typeof authzContract): string[] {
  const { SPANS, METRICS, LOG_EVENTS, ATTRIBUTE_VALUES, METRIC_ATTRIBUTE_VALUES } = contract;
  return [
    ...namesOf(SPANS, METRICS, LOG_EVENTS),
    ...SPANS.flatMap((span) => [...span.requiredAttributes, ...span.conditionalAttributes]),
    ...METRICS.flatMap((metric) => metric.attributes),
    ...LOG_EVENTS.flatMap((event) => event.attributes),
    ...Object.keys(ATTRIBUTE_VALUES),
    ...Object.values(METRIC_ATTRIBUTE_VALUES).flatMap((values) => Object.keys(values)),
  ];
}

function workerNames(contract: typeof integrationsContract | typeof workflowsContract): string[] {
  const { SPANS, METRICS, LOG_EVENTS } = contract;
  return [
    ...namesOf(SPANS, METRICS, LOG_EVENTS),
    ...SPANS.flatMap((span) => span.requiredAttributes),
    ...METRICS.flatMap((metric) => metric.attributes),
    ...LOG_EVENTS.flatMap((event) => event.attributes),
  ];
}

function identityNames(): string[] {
  const { IDENTITY_SPANS, IDENTITY_METRICS, IDENTITY_LOG_EVENTS, IDENTITY_ATTRIBUTE_VALUES } =
    identityContract;
  return [
    ...namesOf(IDENTITY_SPANS, IDENTITY_METRICS, IDENTITY_LOG_EVENTS),
    ...IDENTITY_SPANS.flatMap((span) => [
      ...span.attributes,
      ...(span.conditional ?? []),
      ...Object.keys(span.values ?? {}),
    ]),
    ...IDENTITY_METRICS.flatMap((metric) => metric.attributes),
    ...IDENTITY_LOG_EVENTS.flatMap((event) => [
      ...(event.attributes ?? []),
      ...Object.values(event.forms ?? {}).flat(),
      ...(event.conditional ?? []),
    ]),
    ...Object.keys(IDENTITY_ATTRIBUTE_VALUES),
  ];
}

/** The four contract modules D11 names and those of `004` and `006`, each with the names it declares. */
export const CONTRACT_MODULES: readonly ContractModule[] = [
  { path: 'packages/catalog/src/telemetry/contract.ts', names: new Set(catalogNames()) },
  {
    path: 'packages/auth/src/telemetry/contract.ts',
    names: new Set(authOrAuthzNames(authContract)),
  },
  {
    path: 'packages/auth/src/telemetry/identity-contract.ts',
    names: new Set(identityNames()),
  },
  {
    path: 'packages/authz/src/telemetry/contract.ts',
    names: new Set(authOrAuthzNames(authzContract)),
  },
  {
    path: 'packages/integrations/src/telemetry/contract.ts',
    names: new Set(workerNames(integrationsContract)),
  },
  {
    path: 'packages/workflows/src/telemetry/contract.ts',
    names: new Set(workerNames(workflowsContract)),
  },
];

export interface TelemetryVocabulary {
  readonly declared: ReadonlySet<string>;
  readonly allowlist: readonly AllowlistEntry[];
}

/** What the contract modules declare, plus the allowlist. */
export function contractVocabulary(): TelemetryVocabulary {
  return {
    declared: new Set(CONTRACT_MODULES.flatMap(({ names }) => [...names])),
    allowlist: TELEMETRY_ALLOWLIST,
  };
}

// ---------------------------------------------------------------------------------------
// The extraction rule.
// ---------------------------------------------------------------------------------------

/** See "The extraction rule" in this file's header. */
export const TELEMETRY_NAME_PATTERN =
  /(?<![A-Za-z0-9_.$@/-])(?:(?:tayzu|authz|auth|catalog|identity)(?:\.[A-Za-z0-9_]+)+|otelcol_[A-Za-z0-9_]+)/gi;

/** The telemetry names a KQL text references, as written, in order of first appearance. */
export function telemetryNamesIn(text: string): string[] {
  return [...new Set([...text.matchAll(TELEMETRY_NAME_PATTERN)].map((match) => match[0]))];
}

// ---------------------------------------------------------------------------------------
// The manifest.
// ---------------------------------------------------------------------------------------

interface AlertBase {
  readonly name: string;
  readonly gate: string;
  readonly severity: 1 | 2 | 3;
  readonly signals: readonly string[];
}

export interface ScheduledQueryAlert extends AlertBase {
  readonly kind: 'scheduled_query';
  readonly query: string;
  readonly frequency: string;
  readonly window: string;
}

export interface MetricAlert extends AlertBase {
  readonly kind: 'metric';
  readonly metric_namespace: string;
  readonly metric_name: string;
}

export type AlertDefinition = ScheduledQueryAlert | MetricAlert;

export interface ParsedManifest {
  /** The well-formed alerts. */
  readonly alerts: readonly AlertDefinition[];
  /** One line per problem, naming the alert (or its index) and the field. */
  readonly problems: readonly string[];
}

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const ALERT_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const QUERY_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.kql$/;
const ISO_DURATION = /^P(?=\d|T\d)(?:\d+D)?(?:T(?=\d)(?:\d+H)?(?:\d+M)?(?:\d+S)?)?$/;

type JsonObject = Readonly<Record<string, unknown>>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function parseJson(text: string): { readonly value: unknown } | { readonly error: string } {
  try {
    const value: unknown = JSON.parse(text, (key, item: unknown) => {
      if (FORBIDDEN_KEYS.has(key)) throw new Error(`forbidden key "${key}"`);
      return item;
    });
    return { value };
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'invalid JSON' };
  }
}

function parseAlert(raw: unknown, index: number): AlertDefinition | string[] {
  const label = `alert #${String(index)}`;
  if (!isObject(raw)) return [`${label}: not an object`];
  const name = raw['name'];
  const id = nonEmptyString(name) ? `alert "${name}"` : label;
  const problems: string[] = [];
  if (typeof name !== 'string' || !ALERT_NAME.test(name)) {
    problems.push(`${id}: name must be kebab-case`);
  }
  const { gate, severity, kind, signals } = raw;
  if (!nonEmptyString(gate)) problems.push(`${id}: gate must be a non-empty string`);
  if (severity !== 1 && severity !== 2 && severity !== 3) {
    problems.push(`${id}: severity must be 1, 2 or 3`);
  }
  if (!Array.isArray(signals) || !signals.every((signal) => nonEmptyString(signal))) {
    problems.push(`${id}: signals must be an array of non-empty strings`);
  }
  if (kind === 'scheduled_query') {
    const { query, frequency, window } = raw;
    if (typeof query !== 'string' || !QUERY_FILE.test(query)) {
      problems.push(`${id}: query must be a .kql file name in infra/alerts/`);
    }
    if (typeof frequency !== 'string' || !ISO_DURATION.test(frequency)) {
      problems.push(`${id}: frequency must be an ISO 8601 duration`);
    }
    if (typeof window !== 'string' || !ISO_DURATION.test(window)) {
      problems.push(`${id}: window must be an ISO 8601 duration`);
    }
  } else if (kind === 'metric') {
    if (!nonEmptyString(raw['metric_namespace'])) {
      problems.push(`${id}: metric_namespace must be a non-empty string`);
    }
    if (!nonEmptyString(raw['metric_name'])) {
      problems.push(`${id}: metric_name must be a non-empty string`);
    }
  } else {
    problems.push(`${id}: kind must be scheduled_query or metric`);
  }
  return problems.length > 0 ? problems : (raw as unknown as AlertDefinition);
}

/** Parses the manifest text; never throws. */
export function parseAlertsManifest(text: string): ParsedManifest {
  const parsed = parseJson(text);
  if ('error' in parsed) return { alerts: [], problems: [`${MANIFEST_FILE}: ${parsed.error}`] };
  const root = parsed.value;
  if (!isObject(root) || !Array.isArray(root['alerts'])) {
    return { alerts: [], problems: [`${MANIFEST_FILE}: must be an object with an "alerts" array`] };
  }
  const entries: readonly unknown[] = root['alerts'];
  const alerts: AlertDefinition[] = [];
  const problems: string[] = [];
  entries.forEach((raw, index) => {
    const result = parseAlert(raw, index);
    if (Array.isArray(result)) problems.push(...result);
    else alerts.push(result);
  });
  const seen = new Set<string>();
  for (const { name } of alerts) {
    if (seen.has(name)) problems.push(`alert "${name}": name is not unique`);
    seen.add(name);
  }
  return { alerts, problems };
}

/** A missing query file, and a `.kql` file no alert references. */
export function crossReferenceProblems(
  alerts: readonly AlertDefinition[],
  kqlFiles: readonly string[],
): string[] {
  const files = new Set(kqlFiles);
  const referenced = new Set(
    alerts.flatMap((alert) => (alert.kind === 'scheduled_query' ? [alert.query] : [])),
  );
  return [
    ...alerts.flatMap((alert) =>
      alert.kind === 'scheduled_query' && !files.has(alert.query)
        ? [`alert "${alert.name}": query file ${alert.query} does not exist`]
        : [],
    ),
    ...kqlFiles
      .filter((file) => !referenced.has(file))
      .map((file) => `${file}: no alert references it`),
  ];
}

// ---------------------------------------------------------------------------------------
// The directory and the check.
// ---------------------------------------------------------------------------------------

export interface AlertsDirectory {
  readonly alerts: readonly AlertDefinition[];
  readonly problems: readonly string[];
  /** The `.kql` file names in the directory, sorted. */
  readonly kqlFiles: readonly string[];
  /** The text of each `.kql` file, by file name. */
  readonly queries: ReadonlyMap<string, string>;
}

/** Reads `<directory>/alerts.json` and `<directory>/*.kql`; throws if the manifest is missing. */
export function readAlertsDirectory(directory: string): AlertsDirectory {
  const manifestPath = join(directory, MANIFEST_FILE);
  if (!existsSync(manifestPath) || !statSync(manifestPath).isFile()) {
    throw new Error(`${manifestPath} does not exist (D11: the alert manifest)`);
  }
  const { alerts, problems } = parseAlertsManifest(readFileSync(manifestPath, 'utf8'));
  const kqlFiles = readdirSync(directory)
    .filter((file) => file.endsWith('.kql'))
    .sort();
  const queries = new Map(
    kqlFiles.map((file) => [file, readFileSync(join(directory, file), 'utf8')] as const),
  );
  return { alerts, problems, kqlFiles, queries };
}

function refusal(alert: string, name: string, where: string): string {
  return `alert "${alert}" references "${name}" (${where}), which no contract module declares and the allowlist does not list`;
}

/**
 * Every reference to a name that is neither declared nor allowlisted, one line each, naming
 * the alert, the name and where it was read. Empty when the alerts are clean.
 */
export function undeclaredTelemetryNames(
  directory: AlertsDirectory,
  vocabulary: TelemetryVocabulary,
): string[] {
  const otelcol = new Set(
    vocabulary.allowlist.filter(({ namespace }) => namespace === null).map(({ name }) => name),
  );
  const azure = vocabulary.allowlist.filter(({ namespace }) => namespace !== null);
  const azureNames = new Set(azure.map(({ name }) => name));
  const known = (name: string): boolean => vocabulary.declared.has(name) || otelcol.has(name);

  return directory.alerts.flatMap((alert) => {
    const found: string[] = [];
    for (const signal of alert.signals) {
      if (!known(signal) && !azureNames.has(signal)) {
        found.push(refusal(alert.name, signal, 'signals'));
      }
    }
    if (alert.kind === 'scheduled_query') {
      const text = directory.queries.get(alert.query);
      for (const name of text === undefined ? [] : telemetryNamesIn(text)) {
        if (!known(name)) found.push(refusal(alert.name, name, alert.query));
      }
    } else {
      const namespace = alert.metric_namespace.toLowerCase();
      const listed = azure.some(
        (entry) => entry.name === alert.metric_name && entry.namespace?.toLowerCase() === namespace,
      );
      if (!listed && !known(alert.metric_name)) {
        found.push(
          refusal(
            alert.name,
            alert.metric_name,
            `metric_name in namespace ${alert.metric_namespace}`,
          ),
        );
      }
    }
    return found;
  });
}
