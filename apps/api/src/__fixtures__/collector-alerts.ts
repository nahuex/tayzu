/**
 * The collector loss alerts of `046` task 8.7 (design D6, D8, D11; Resolved decisions Q44,
 * Q56, Q68, Q100), for `apps/api/src/infra-alerts.test.ts`. Spec scenario "A collector outage
 * is detected" (`specs/platform-deployment/spec.md`): "WHEN the alert definitions are checked
 * THEN there is a severity 1 alert on the collector not running or restarting, one on the
 * collector's export failures, and an absence alert on the API's telemetry over 15 minutes
 * that does not depend on the collector's own telemetry". The rows of the table "Alert rules
 * (D11)" that this task pins:
 *
 * | Gate | Signal | Condition | Sev |
 * | --- | --- | --- | --- |
 * | Q44 | collector app not running or restarting | platform replica and restart metrics | 1 |
 * | Q44 | no telemetry from the API's `service.name` for 15 min while its revision runs | absence over the traces and metrics tables | 1 |
 * | Q44, Q56 | `otelcol_exporter_send_failed_*` | any in 15 min | 1 |
 * | Q44, Q56 | `otelcol_exporter_queue_size` (against `otelcol_exporter_queue_capacity`) | above threshold for 15 min | 2 |
 *
 * D11: "no `otelcol_processor_refused_*` metric is documented, so none is alerted (Q56)".
 * D8 names the send failures `otelcol_exporter_send_failed_{spans,log_records,metric_points}`
 * and the queue as "`otelcol_exporter_queue_size` against `otelcol_exporter_queue_capacity`".
 * Risks: "the absence and restart alerts page within 15 minutes".
 *
 * ## The apps, by their manifest names
 *
 * The collector app and the API app are the entries `tayzu-otel-collector` and `tayzu-api` of
 * `infra/workloads.json`'s `apps` (D6), which the HCL deploys under those names. Each app's
 * `service.name` is the value of its `OTEL_SERVICE_NAME` (D8 "Resource attributes": from the
 * workload; Q68 for the collector's own metrics), read from `workloads.json`, never copied.
 *
 * ## The rule shapes (textual, comments removed first; no Kusto parser runs offline, D11)
 *
 * Common to every rule: gate `Q44`, the row's severity and the settings of task 8.5
 * (`alertSettingsProblems`); for a query, the two-day limit (`lookbackProblems`) and a query
 * time range (the override, else the window) of exactly `PT15M` ("in 15 min", "for 15 min",
 * "over 15 minutes").
 *
 * - **Not running** (Sev 1): a `metric` alert on `Microsoft.App/containerApps` `Replicas`
 *   scoped to the collector app (`"resource"` is its manifest name) that fires when no replica
 *   runs (`LessThan` 1 or `LessThanOrEqual` 0), with a window of at most `PT15M`.
 * - **Restarting** (Sev 1): a `metric` alert on `Microsoft.App/containerApps` `RestartCount`
 *   scoped to the collector app that fires on any restart (`GreaterThan` 0 or
 *   `GreaterThanOrEqual` 1), with a window of at most `PT15M`.
 * - **Send failures** (Sev 1, "any in 15 min"): a scheduled query that reads `AppMetrics`,
 *   filters `Name`, quotes each of the three `otelcol_exporter_send_failed_*` names (each also
 *   in `signals`), sums `Sum` (`sum(Sum)`: the collector's own counters are exported as
 *   deltas, Q100) and fires on any (`GreaterThan` 0 or `GreaterThanOrEqual` 1).
 * - **Queue** (Sev 2, "above threshold for 15 min"): a scheduled query that reads `AppMetrics`
 *   and quotes both `otelcol_exporter_queue_size` and `otelcol_exporter_queue_capacity` (both
 *   in `signals`: the size is read against the capacity), with a `GreaterThan` or
 *   `GreaterThanOrEqual` operator and a numeric threshold above zero. How "for 15 min" is held
 *   (the smallest size in the window, or failing periods) is not pinned here.
 * - **API telemetry absent** (Sev 1, "absence over the traces and metrics tables"): a
 *   scheduled query that reads `AppMetrics` and at least one of `AppRequests`,
 *   `AppDependencies` or `AppTraces`; matches the API's `service.name` exactly, by
 *   `AppRoleName` (where the `azure_monitor` exporter writes `service.name`) or by
 *   `Properties["service.name"]` (`==`, `=~` or a one-value `in`, never `has`, `contains` or
 *   `startswith`); names no `otelcol_*` metric in its query or `signals` and quotes neither the
 *   collector's app name nor its `service.name` (it must not depend on the collector's own
 *   telemetry); and fires when the count is zero (`LessThan` 1 or `LessThanOrEqual` 0). How
 *   "while its revision runs" is expressed is not pinned: the design does not say (open
 *   question reported by the task 8.7 red phase).
 * - **No processor refusals** (Q56): neither `alerts.json` nor any `.kql` (comments removed)
 *   names an `otelcol_processor_refused_*` metric, and the allowlist holds none.
 *
 * A rule is met when some candidate alert has no problem; otherwise every candidate's problems
 * are reported, each naming the rule and the alert. The candidates of a metric rule are the
 * metric alerts on its metric; of the send-failure rule, the alerts that name a send-failure
 * metric; of the queue rule, the alerts that name the queue size; of the absence rule, the
 * scheduled queries of gate `Q44` whose query quotes the API's `service.name`.
 */
import { readFileSync } from 'node:fs';

import {
  alertField,
  alertSettingsProblems,
  durationSeconds,
  lookbackProblems,
  queryTimeRange,
  stripKql,
} from './alert-gates.js';
import type { AlertDefinition, AlertsDirectory } from './alerts-manifest.js';
import { WORKLOADS_PATH } from './job-alerts.js';
import { kqlTables } from './kql-tables.js';

// ---------------------------------------------------------------------------------------
// infra/workloads.json: the apps and their service.name.
// ---------------------------------------------------------------------------------------

/** The collector app's name in `workloads.json` (D6). */
export const COLLECTOR_APP = 'tayzu-otel-collector';
/** The API app's name in `workloads.json` (D6). */
export const API_APP = 'tayzu-api';

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

function nullPrototype(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => nullPrototype(item));
  if (value === null || typeof value !== 'object') return value;
  const out = Object.create(null) as Record<string, unknown>;
  for (const [key, item] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) throw new Error(`workloads.json holds the key ${key}`);
    out[key] = nullPrototype(item);
  }
  return out;
}

/**
 * The apps of a `workloads.json` text: app name to the value of its `OTEL_SERVICE_NAME`
 * (`undefined` when it sets none).
 */
export function parseWorkloadApps(text: string): ReadonlyMap<string, string | undefined> {
  const parsed = nullPrototype(JSON.parse(text)) as Record<string, unknown> | null;
  const apps = parsed?.apps;
  if (apps === null || typeof apps !== 'object' || Array.isArray(apps)) {
    throw new Error('workloads.json has no apps object');
  }
  return new Map(
    Object.entries(apps as Record<string, unknown>).map(([name, app]) => {
      const env = (app as Record<string, unknown> | null)?.env;
      const entry = Array.isArray(env)
        ? (env as readonly (Record<string, unknown> | null)[]).find(
            (item) => item?.name === 'OTEL_SERVICE_NAME',
          )
        : undefined;
      const value = entry?.value;
      return [name, typeof value === 'string' ? value : undefined] as const;
    }),
  );
}

/** `infra/workloads.json`'s apps (or another file's, for a scratch copy). */
export function readWorkloadApps(
  path: string = WORKLOADS_PATH,
): ReadonlyMap<string, string | undefined> {
  return parseWorkloadApps(readFileSync(path, 'utf8'));
}

/** The names the collector rules read: each app's manifest name and `service.name`. */
export interface CollectorTargets {
  readonly collectorApp: string;
  readonly collectorService: string;
  readonly apiApp: string;
  readonly apiService: string;
}

/** The targets of the real apps; throws, naming the app, when one is missing. */
export function collectorTargets(
  apps: ReadonlyMap<string, string | undefined>,
  collectorApp: string = COLLECTOR_APP,
  apiApp: string = API_APP,
): CollectorTargets {
  const serviceOf = (app: string): string => {
    if (!apps.has(app)) throw new Error(`infra/workloads.json has no app ${app}`);
    const service = apps.get(app);
    if (service === undefined || service === '') {
      throw new Error(`the app ${app} of infra/workloads.json sets no OTEL_SERVICE_NAME`);
    }
    return service;
  };
  return {
    collectorApp,
    collectorService: serviceOf(collectorApp),
    apiApp,
    apiService: serviceOf(apiApp),
  };
}

// ---------------------------------------------------------------------------------------
// The names of the design (D8, D11, Q56).
// ---------------------------------------------------------------------------------------

/** D8: `otelcol_exporter_send_failed_{spans,log_records,metric_points}`. */
export const SEND_FAILED_METRICS = [
  'otelcol_exporter_send_failed_spans',
  'otelcol_exporter_send_failed_log_records',
  'otelcol_exporter_send_failed_metric_points',
] as const;
export const QUEUE_SIZE_METRIC = 'otelcol_exporter_queue_size';
export const QUEUE_CAPACITY_METRIC = 'otelcol_exporter_queue_capacity';
/** Q56: undocumented, never alerted. */
export const PROCESSOR_REFUSED = /otelcol_processor_refused/i;

export const CONTAINER_APPS_NAMESPACE = 'Microsoft.App/containerApps';
/** "Absence over the traces and metrics tables": the metrics table. */
export const ABSENCE_METRICS_TABLE = 'AppMetrics';
/** "Absence over the traces and metrics tables": any one of these as the traces table. */
export const ABSENCE_TRACE_TABLES = ['AppRequests', 'AppDependencies', 'AppTraces'] as const;

/** "in 15 min", "for 15 min", "over 15 minutes". */
export const QUERY_RANGE_SECONDS = 15 * 60;
/** Risks: "the absence and restart alerts page within 15 minutes". */
export const METRIC_WINDOW_MAX_SECONDS = 15 * 60;

// ---------------------------------------------------------------------------------------
// The rules.
// ---------------------------------------------------------------------------------------

export type CollectorRuleCheck =
  | { readonly kind: 'app-metric'; readonly metric: string; readonly fires: 'zero' | 'any' }
  | { readonly kind: 'send-failures'; readonly names: readonly string[] }
  | { readonly kind: 'queue'; readonly size: string; readonly capacity: string }
  | { readonly kind: 'api-absence' };

export interface CollectorRule {
  /** A short, unique label. */
  readonly id: string;
  readonly gate: 'Q44';
  readonly severity: 1 | 2;
  readonly check: CollectorRuleCheck;
}

/** Task 8.7's rules, in the order of its Verify clause. */
export const COLLECTOR_RULES: readonly CollectorRule[] = [
  {
    id: 'collector app not running (Replicas)',
    gate: 'Q44',
    severity: 1,
    check: { kind: 'app-metric', metric: 'Replicas', fires: 'zero' },
  },
  {
    id: 'collector app restarting (RestartCount)',
    gate: 'Q44',
    severity: 1,
    check: { kind: 'app-metric', metric: 'RestartCount', fires: 'any' },
  },
  {
    id: 'collector send failures (otelcol_exporter_send_failed_*)',
    gate: 'Q44',
    severity: 1,
    check: { kind: 'send-failures', names: SEND_FAILED_METRICS },
  },
  {
    id: `collector queue (${QUEUE_SIZE_METRIC} against ${QUEUE_CAPACITY_METRIC})`,
    gate: 'Q44',
    severity: 2,
    check: { kind: 'queue', size: QUEUE_SIZE_METRIC, capacity: QUEUE_CAPACITY_METRIC },
  },
  {
    id: "API telemetry absent (the API's service.name over 15 minutes)",
    gate: 'Q44',
    severity: 1,
    check: { kind: 'api-absence' },
  },
];

// ---------------------------------------------------------------------------------------
// The checks.
// ---------------------------------------------------------------------------------------

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function quotedLiteral(code: string, value: string): boolean {
  return code.includes(`"${value}"`) || code.includes(`'${value}'`);
}

function queryText(alert: AlertDefinition, directory: AlertsDirectory): string {
  return alert.kind === 'scheduled_query' ? (directory.queries.get(alert.query) ?? '') : '';
}

/** The query without comments, strings kept. */
function queryCode(alert: AlertDefinition, directory: AlertsDirectory): string {
  return stripKql(queryText(alert, directory), true);
}

function firesProblems(id: string, alert: AlertDefinition, fires: 'zero' | 'any'): string[] {
  const operator = alertField(alert, 'operator');
  const threshold = alertField(alert, 'threshold');
  const accepted =
    fires === 'zero'
      ? (operator === 'LessThan' && threshold === 1) ||
        (operator === 'LessThanOrEqual' && threshold === 0)
      : (operator === 'GreaterThan' && threshold === 0) ||
        (operator === 'GreaterThanOrEqual' && threshold === 1);
  if (accepted) return [];
  const condition =
    fires === 'zero'
      ? 'fire when the count is zero (LessThan 1 or LessThanOrEqual 0)'
      : 'fire on any (GreaterThan 0 or GreaterThanOrEqual 1)';
  return [
    `${id}: operator ${String(operator)} with threshold ${String(threshold)} does not ${condition}`,
  ];
}

function aboveThresholdProblems(id: string, alert: AlertDefinition): string[] {
  const operator = alertField(alert, 'operator');
  const threshold = alertField(alert, 'threshold');
  const problems: string[] = [];
  if (operator !== 'GreaterThan' && operator !== 'GreaterThanOrEqual') {
    problems.push(
      `${id}: operator ${String(operator)} is not GreaterThan or GreaterThanOrEqual (above threshold)`,
    );
  }
  if (typeof threshold !== 'number' || !(threshold > 0)) {
    problems.push(`${id}: threshold ${String(threshold)} is not a number above zero`);
  }
  return problems;
}

function commonProblems(rule: CollectorRule, alert: AlertDefinition, id: string): string[] {
  const problems: string[] = [];
  if (alert.gate !== rule.gate) problems.push(`${id}: gate ${alert.gate}, expected ${rule.gate}`);
  if (alert.severity !== rule.severity) {
    problems.push(`${id}: severity ${String(alert.severity)}, expected ${String(rule.severity)}`);
  }
  problems.push(...alertSettingsProblems(alert).map((line) => `${rule.id}: ${line}`));
  return problems;
}

function scheduledQueryProblems(
  rule: CollectorRule,
  alert: AlertDefinition,
  directory: AlertsDirectory,
  id: string,
): string[] {
  if (alert.kind !== 'scheduled_query') return [`${id}: this rule is a scheduled query`];
  const problems: string[] = [];
  const text = queryText(alert, directory);
  if (text === '') problems.push(`${id}: no query text for ${alert.query}`);
  if (queryTimeRange(alert) !== QUERY_RANGE_SECONDS) {
    problems.push(
      `${id}: the query time range (the override, else the window) is not PT15M (15 minutes)`,
    );
  }
  problems.push(
    ...lookbackProblems(alert.name, text, queryTimeRange(alert)).map(
      (line) => `${rule.id}: ${line}`,
    ),
  );
  return problems;
}

function appMetricProblems(
  rule: CollectorRule,
  check: Extract<CollectorRuleCheck, { kind: 'app-metric' }>,
  alert: AlertDefinition,
  targets: CollectorTargets,
  id: string,
): string[] {
  if (alert.kind !== 'metric') return [`${id}: this rule is a platform metric alert`];
  const problems: string[] = [];
  if (
    alert.metric_namespace.toLowerCase() !== CONTAINER_APPS_NAMESPACE.toLowerCase() ||
    alert.metric_name !== check.metric
  ) {
    problems.push(`${id}: the alert does not read ${CONTAINER_APPS_NAMESPACE} ${check.metric}`);
  }
  const resource = alertField(alert, 'resource');
  if (resource !== targets.collectorApp) {
    problems.push(
      `${id}: resource ${JSON.stringify(resource)} is not the collector app "${targets.collectorApp}"`,
    );
  }
  const window = durationSeconds(alertField(alert, 'window'));
  if (window === null || window > METRIC_WINDOW_MAX_SECONDS) {
    problems.push(`${id}: the window is longer than PT15M (the alert pages within 15 minutes)`);
  }
  problems.push(...firesProblems(id, alert, check.fires));
  return problems;
}

function selfMetricProblems(
  id: string,
  alert: AlertDefinition,
  code: string,
  names: readonly string[],
): string[] {
  const problems: string[] = [];
  if (!kqlTables(code).includes('AppMetrics')) {
    problems.push(`${id}: the query does not read AppMetrics`);
  }
  if (!/\bName\s*(?:==|=~|in~?\s*\()/.test(code)) {
    problems.push(`${id}: the query does not filter AppMetrics by Name`);
  }
  for (const name of names) {
    if (!quotedLiteral(code, name)) problems.push(`${id}: the query does not name "${name}"`);
    if (!alert.signals.includes(name)) problems.push(`${id}: signals do not list ${name}`);
  }
  return problems;
}

/** The API's `service.name`, matched exactly by `AppRoleName` or `Properties["service.name"]`. */
function serviceNameFilter(service: string): RegExp {
  const name = escapeRegExp(service);
  return new RegExp(
    [
      `\\bAppRoleName\\s*(?:==|=~)\\s*(["'])${name}\\1`,
      `\\bAppRoleName\\s*in~?\\s*\\(\\s*(["'])${name}\\2\\s*\\)`,
      `Properties\\s*\\[\\s*(["'])service\\.name\\3\\s*\\]\\s*\\)?\\s*(?:==|=~)\\s*(["'])${name}\\4`,
    ].join('|'),
  );
}

function absenceProblems(
  alert: AlertDefinition,
  code: string,
  targets: CollectorTargets,
  id: string,
): string[] {
  const problems: string[] = [];
  const tables = kqlTables(code);
  if (!tables.includes(ABSENCE_METRICS_TABLE)) {
    problems.push(`${id}: the query does not read ${ABSENCE_METRICS_TABLE} (the metrics table)`);
  }
  if (!ABSENCE_TRACE_TABLES.some((table) => tables.includes(table))) {
    problems.push(
      `${id}: the query reads none of ${ABSENCE_TRACE_TABLES.join(', ')} (the traces table)`,
    );
  }
  if (!serviceNameFilter(targets.apiService).test(code)) {
    problems.push(
      `${id}: the query does not match the API's service.name "${targets.apiService}" exactly (AppRoleName or Properties["service.name"])`,
    );
  }
  const selfMetrics = [code, ...alert.signals].some((text) => /otelcol_/i.test(text));
  const collectorNamed = [targets.collectorApp, targets.collectorService].some((name) =>
    quotedLiteral(code, name),
  );
  if (selfMetrics || collectorNamed) {
    problems.push(`${id}: the query depends on the collector's own telemetry`);
  }
  problems.push(...firesProblems(id, alert, 'zero'));
  return problems;
}

/** One alert against one rule; one line per problem, naming the rule and the alert. */
function alertProblems(
  rule: CollectorRule,
  alert: AlertDefinition,
  directory: AlertsDirectory,
  targets: CollectorTargets,
): string[] {
  const id = `${rule.id}, alert "${alert.name}"`;
  const problems = commonProblems(rule, alert, id);
  const { check } = rule;
  if (check.kind === 'app-metric') {
    return [...problems, ...appMetricProblems(rule, check, alert, targets, id)];
  }
  problems.push(...scheduledQueryProblems(rule, alert, directory, id));
  if (alert.kind !== 'scheduled_query') return problems;
  const code = queryCode(alert, directory);
  switch (check.kind) {
    case 'send-failures': {
      problems.push(...selfMetricProblems(id, alert, code, check.names));
      if (!/\bsum\s*\(\s*Sum\s*\)/.test(code)) {
        problems.push(`${id}: the query does not sum the delta counters (sum(Sum), Q100)`);
      }
      problems.push(...firesProblems(id, alert, 'any'));
      break;
    }
    case 'queue': {
      problems.push(...selfMetricProblems(id, alert, code, [check.size, check.capacity]));
      problems.push(...aboveThresholdProblems(id, alert));
      break;
    }
    case 'api-absence': {
      problems.push(...absenceProblems(alert, code, targets, id));
      break;
    }
  }
  return problems;
}

function namesAny(
  alert: AlertDefinition,
  directory: AlertsDirectory,
  names: readonly string[],
): boolean {
  const code = queryCode(alert, directory);
  return names.some((name) => alert.signals.includes(name) || code.includes(name));
}

function candidatesOf(
  rule: CollectorRule,
  directory: AlertsDirectory,
  targets: CollectorTargets,
): AlertDefinition[] {
  const { check } = rule;
  switch (check.kind) {
    case 'app-metric':
      return directory.alerts.filter(
        (alert) => alert.kind === 'metric' && alert.metric_name === check.metric,
      );
    case 'send-failures':
      return directory.alerts.filter((alert) => namesAny(alert, directory, check.names));
    case 'queue':
      return directory.alerts.filter((alert) => namesAny(alert, directory, [check.size]));
    case 'api-absence':
      return directory.alerts.filter(
        (alert) =>
          alert.kind === 'scheduled_query' &&
          alert.gate === rule.gate &&
          quotedLiteral(queryCode(alert, directory), targets.apiService),
      );
  }
}

function noCandidate(rule: CollectorRule, targets: CollectorTargets): string {
  const { check } = rule;
  switch (check.kind) {
    case 'app-metric':
      return `${rule.id}: no metric alert on ${check.metric}`;
    case 'send-failures':
      return `${rule.id}: no alert names an otelcol_exporter_send_failed_* metric`;
    case 'queue':
      return `${rule.id}: no alert names ${check.size}`;
    case 'api-absence':
      return `${rule.id}: no scheduled query of gate ${rule.gate} names the API's service.name "${targets.apiService}"`;
  }
}

/** One rule against a directory of alerts; empty when some candidate alert meets it. */
export function collectorRuleProblems(
  rule: CollectorRule,
  directory: AlertsDirectory,
  targets: CollectorTargets,
): string[] {
  const candidates = candidatesOf(rule, directory, targets);
  if (candidates.length === 0) return [noCandidate(rule, targets)];
  const perAlert = candidates.map((alert) => alertProblems(rule, alert, directory, targets));
  return perAlert.some((problems) => problems.length === 0) ? [] : perAlert.flat();
}

/**
 * Every place the manifest text or a query (comments removed) names an
 * `otelcol_processor_refused_*` metric (Q56), one line each.
 */
export function processorRefusedProblems(
  manifestText: string,
  queries: ReadonlyMap<string, string>,
): string[] {
  const pattern = new RegExp(`${PROCESSOR_REFUSED.source}[A-Za-z0-9_]*`, 'gi');
  const found = (where: string, text: string): string[] =>
    [...new Set([...text.matchAll(pattern)].map((match) => match[0]))].map(
      (name) => `${where} names ${name}, which is not documented (Q56)`,
    );
  return [
    ...found('alerts.json', manifestText),
    ...[...queries].flatMap(([file, text]) => found(file, stripKql(text, true))),
  ];
}
