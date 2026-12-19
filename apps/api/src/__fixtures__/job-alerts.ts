/**
 * The job-run alerts of `046` task 8.6 (design D11, D12, D19, G10, H2, N16; Resolved decisions
 * Q32, Q95, Q96, Q97, Q98, Q100), for `apps/api/src/infra-alerts.test.ts`. The rows of the
 * table "Alert rules (D11)" that this task pins:
 *
 * | Gate | Signal | Condition | Sev |
 * | --- | --- | --- | --- |
 * | G10 (Q96) | orphan-marker check job: no succeeded execution in 26 h; any failed execution | platform job execution status | 1 |
 * | G10 | warning job: no succeeded execution in 26 h; any failed execution | platform job execution status | 1 |
 * | H2 | purge job: any failed execution | platform job execution status | 1 |
 * | Q41 of `048` | prune job: no `auth.rate_limit.prune_completed` in 26 h; any `auth.rate_limit.prune_failed` | as stated | 2 |
 * | N16 | prune job: `tayzu.auth.rate_limit.prune_runs{outcome=capped}` | any run that reaches the statement cap | 2 |
 *
 * ## The job, by its manifest name
 *
 * Task 8.6: "each reading the job by its manifest name". A job is found in
 * `infra/workloads.json` (read here, never copied) by its package script, the "Command" column
 * of D6's job table (`identity:purge-warning`, `identity:purge`, `auth:prune-rate-limit`) and
 * D19's `identity:orphan-marker-check`. The job's name is whatever key `workloads.json` gives
 * that job. `tayzu-orphan-marker-check` joins `workloads.json` in task 10a.4, so its rules
 * stay red until then.
 *
 * Every job-run alert carries the manifest key `"job"`: the job's name in `workloads.json`.
 * Every `"job"` of `infra/alerts/alerts.json` names a job of `workloads.json`.
 *
 * ## Platform job execution status: `ContainerAppSystemLogs`
 *
 * D6 sends the Container Apps environment's logs to the workspace with
 * `logs_destination = "azure-monitor"`, so the system log lands in the resource-specific table
 * `ContainerAppSystemLogs`, not the legacy `ContainerAppSystemLogs_CL`
 * (https://learn.microsoft.com/en-us/azure/container-apps/migrate-logs-azure-monitor). Its
 * documented columns include `JobName` ("The name of the Job generating this log"), `Reason`
 * ("The reason why this event was generated"), `Log`, `Type` and `TimeGenerated`
 * (https://learn.microsoft.com/en-us/azure/azure-monitor/reference/tables/containerappsystemlogs).
 * The values `Reason` takes for a job execution are not documented, so this fixture does not
 * pin them: a `049` step runs each query against the real table.
 *
 * A failed-execution rule may instead be a metric alert on the documented `Microsoft.App/jobs`
 * metric `Executions` (dimensions `state`, `jobName`, `executionName`,
 * https://learn.microsoft.com/en-us/azure/azure-monitor/reference/supported-metrics/microsoft-app-jobs-metrics),
 * scoped to the job (`"resource"` is the job's name, or a `jobName` dimension includes only
 * it) and filtered by a `state` dimension. A missed-run rule cannot be one: a metric alert's
 * window stops at `P1D`.
 *
 * ## The rule shapes (textual, comments removed first; no Kusto parser runs offline, D11)
 *
 * Common to every rule: the row's gate and severity, `"job"` the job's name, the settings of
 * task 8.5 (`alertSettingsProblems`) and, for a query, the two-day limit (`lookbackProblems`).
 *
 * - **Missed run** (operator `LessThan` with threshold 1, or `LessThanOrEqual` with 0: it
 *   fires when nothing succeeded): a scheduled query whose time range (`window`, else
 *   `query_time_range_override`) is `P2D`, the longest a log search alert scans (Q96, Q97),
 *   and which filters `TimeGenerated > ago(26h)` (or `>=`).
 * - **Any** (operator `GreaterThan` with threshold 0, or `GreaterThanOrEqual` with 1).
 * - **Platform execution status** (the warning, purge and orphan-marker check jobs): a query
 *   that reads `ContainerAppSystemLogs`, matches the job exactly (`JobName == "<job>"`,
 *   `JobName =~ "<job>"` or `JobName in ("<job>")`; never `has`, `contains` or `startswith`,
 *   since `tayzu-purge` is a prefix of `tayzu-purge-warning`), quotes no other job of
 *   `workloads.json`, and filters a documented status column (`Reason`, `Log` or `Type`)
 *   against a string literal, so that not every system log line of the job counts.
 * - **Prune events** (Q95): a query that reads `AppTraces` by `Properties["event.name"]` with
 *   the event's name as a quoted literal and in `signals`; the names are read from the auth
 *   contract.
 * - **Prune capped** (N16, Q100): a query that reads `AppMetrics` with `Name == "<metric>"`, the
 *   outcome attribute `Properties["<attribute>"]` against the quoted value `capped`, and sums
 *   `Sum` (`sum(Sum)`): the counter is exported as deltas (Q100), so the sum over the window
 *   is the number of capped runs in it. The metric, its attribute and the value are read from
 *   the auth contract.
 *
 * A rule is met when some alert with the job's `"job"` and the rule's operator family has no
 * problem; otherwise every such alert's problems are reported, each naming the alert.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import * as authContract from '../../../../packages/auth/src/telemetry/contract.js';
import {
  EVENT_NAME_PROPERTY,
  alertField,
  alertSettingsProblems,
  lookbackProblems,
  queryTimeRange,
  stripKql,
  type GateId,
} from './alert-gates.js';
import type { AlertDefinition, AlertsDirectory } from './alerts-manifest.js';
import { INFRA_DIR } from './checkov-runner.js';
import { kqlTables } from './kql-tables.js';

export const WORKLOADS_PATH = join(INFRA_DIR, 'workloads.json');

// ---------------------------------------------------------------------------------------
// infra/workloads.json: job name by package script.
// ---------------------------------------------------------------------------------------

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

/** The jobs of a `workloads.json` text: job name to its package script (`""` when absent). */
export function parseWorkloadJobs(text: string): ReadonlyMap<string, string> {
  const parsed = nullPrototype(JSON.parse(text)) as Record<string, unknown> | null;
  const jobs = parsed?.jobs;
  if (jobs === null || typeof jobs !== 'object' || Array.isArray(jobs)) {
    throw new Error('workloads.json has no jobs object');
  }
  return new Map(
    Object.entries(jobs as Record<string, unknown>).map(([name, job]) => {
      const script = (job as Record<string, unknown> | null)?.script;
      return [name, typeof script === 'string' ? script : ''] as const;
    }),
  );
}

/** `infra/workloads.json`'s jobs (or another file's, for a scratch copy). */
export function readWorkloadJobs(path: string = WORKLOADS_PATH): ReadonlyMap<string, string> {
  return parseWorkloadJobs(readFileSync(path, 'utf8'));
}

/** The jobs task 8.6 alerts on, by package script (D6 "Command", D19). */
export const JOB_SCRIPTS = {
  warning: 'identity:purge-warning',
  purge: 'identity:purge',
  orphanCheck: 'identity:orphan-marker-check',
  prune: 'auth:prune-rate-limit',
} as const;

export type JobKey = keyof typeof JOB_SCRIPTS;

/** The name `workloads.json` gives the job whose `script` is `script`, if exactly one. */
export function jobNameOf(jobs: ReadonlyMap<string, string>, script: string): string | undefined {
  const names = [...jobs].filter(([, value]) => value === script).map(([name]) => name);
  return names.length === 1 ? names[0] : undefined;
}

/** Every `"job"` of the alerts that is not a job of `workloads.json`, one line per alert. */
export function jobReferenceProblems(
  directory: AlertsDirectory,
  jobs: ReadonlyMap<string, string>,
): string[] {
  return directory.alerts.flatMap((alert) => {
    const job = alertField(alert, 'job');
    if (job === undefined) return [];
    return typeof job === 'string' && jobs.has(job)
      ? []
      : [
          `alert "${alert.name}": "job" ${JSON.stringify(job)} is not a job of infra/workloads.json`,
        ];
  });
}

// ---------------------------------------------------------------------------------------
// Names read from the auth contract (never copied).
// ---------------------------------------------------------------------------------------

function declaredEvent(name: string): string {
  if (!authContract.LOG_EVENTS.some((event) => event.name === name)) {
    throw new Error(`the auth contract declares no log event ${name}`);
  }
  return name;
}

export const PRUNE_COMPLETED = declaredEvent('auth.rate_limit.prune_completed');
export const PRUNE_FAILED = declaredEvent('auth.rate_limit.prune_failed');

/** `tayzu.auth.rate_limit.prune_runs`, its outcome attribute and the value `capped` (N16). */
export const PRUNE_RUNS: {
  readonly metric: string;
  readonly attribute: string;
  readonly value: string;
} = (() => {
  const metric = authContract.METRICS.find(
    ({ name }) => name === 'tayzu.auth.rate_limit.prune_runs',
  );
  const attribute = metric?.attributes.find((key) => key.endsWith('.outcome'));
  if (metric === undefined || attribute === undefined) {
    throw new Error('the auth contract declares no prune_runs counter with an outcome attribute');
  }
  const values = authContract.METRIC_ATTRIBUTE_VALUES[metric.name]?.[attribute] ?? [];
  if (!values.includes('capped')) {
    throw new Error(`the auth contract declares no value capped for ${attribute}`);
  }
  return { metric: metric.name, attribute, value: 'capped' };
})();

// ---------------------------------------------------------------------------------------
// The rules.
// ---------------------------------------------------------------------------------------

export type JobRuleCheck =
  | { readonly kind: 'execution-missed-run' }
  | { readonly kind: 'execution-failed' }
  | { readonly kind: 'event-missed-run'; readonly event: string }
  | { readonly kind: 'event-any'; readonly event: string }
  | {
      readonly kind: 'metric-any';
      readonly metric: string;
      readonly attribute: string;
      readonly value: string;
    };

export interface JobRule {
  /** A short, unique label. */
  readonly id: string;
  readonly job: JobKey;
  readonly gate: GateId;
  readonly severity: 1 | 2;
  readonly check: JobRuleCheck;
}

/** Task 8.6's rules, in the order of its Verify clause. */
export const JOB_RULES: readonly JobRule[] = [
  {
    id: 'warning job: missed run (no succeeded execution in 26 h)',
    job: 'warning',
    gate: 'G10',
    severity: 1,
    check: { kind: 'execution-missed-run' },
  },
  {
    id: 'warning job: failed execution',
    job: 'warning',
    gate: 'G10',
    severity: 1,
    check: { kind: 'execution-failed' },
  },
  {
    id: 'purge job: failed execution',
    job: 'purge',
    gate: 'H2',
    severity: 1,
    check: { kind: 'execution-failed' },
  },
  {
    id: 'orphan-marker check job: missed run (no succeeded execution in 26 h)',
    job: 'orphanCheck',
    gate: 'G10',
    severity: 1,
    check: { kind: 'execution-missed-run' },
  },
  {
    id: 'orphan-marker check job: failed execution',
    job: 'orphanCheck',
    gate: 'G10',
    severity: 1,
    check: { kind: 'execution-failed' },
  },
  {
    id: `prune job: missed run (no ${PRUNE_COMPLETED} in 26 h)`,
    job: 'prune',
    gate: '048-Q41',
    severity: 2,
    check: { kind: 'event-missed-run', event: PRUNE_COMPLETED },
  },
  {
    id: `prune job: failed run (${PRUNE_FAILED})`,
    job: 'prune',
    gate: '048-Q41',
    severity: 2,
    check: { kind: 'event-any', event: PRUNE_FAILED },
  },
  {
    id: `prune job: capped run (${PRUNE_RUNS.metric}{outcome=${PRUNE_RUNS.value}})`,
    job: 'prune',
    gate: 'N16',
    severity: 2,
    check: { kind: 'metric-any', ...PRUNE_RUNS },
  },
];

// ---------------------------------------------------------------------------------------
// The checks.
// ---------------------------------------------------------------------------------------

/** The longest a log search alert scans (Q96, Q97), the missed-run rules' time range. */
export const MISSED_RUN_TIME_RANGE = 'P2D';
const MISSED_RUN_TIME_RANGE_SECONDS = 2 * 86_400;
/** `TimeGenerated > ago(26h)` (or `>=`), comments removed. */
export const MISSED_RUN_LOOKBACK = /\bTimeGenerated\s*>=?\s*ago\(\s*26h\s*\)/;

export const EXECUTION_TABLE = 'ContainerAppSystemLogs';
const JOBS_METRIC_NAMESPACE = 'microsoft.app/jobs';
const JOBS_METRIC_NAME = 'Executions';
/** A documented status column of `ContainerAppSystemLogs` compared with a string literal. */
const STATUS_FILTER =
  /\b(?:Reason|Log|Type)\s*(?:==|=~|!=|!~|!?in~?|!?has_any|!?has|!?contains|!?startswith)\s*\(?\s*["']/;

function isMissedRun(check: JobRuleCheck): boolean {
  return check.kind === 'execution-missed-run' || check.kind === 'event-missed-run';
}

/** The operator family a rule uses: `LessThan*` for a missed run, `GreaterThan*` otherwise. */
function operatorFamily(rule: JobRule): 'LessThan' | 'GreaterThan' {
  return isMissedRun(rule.check) ? 'LessThan' : 'GreaterThan';
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function quotedLiteral(code: string, value: string): boolean {
  return code.includes(`"${value}"`) || code.includes(`'${value}'`);
}

function thresholdProblems(id: string, alert: AlertDefinition, rule: JobRule): string[] {
  const operator = alertField(alert, 'operator');
  const threshold = alertField(alert, 'threshold');
  const accepted = isMissedRun(rule.check)
    ? (operator === 'LessThan' && threshold === 1) ||
      (operator === 'LessThanOrEqual' && threshold === 0)
    : (operator === 'GreaterThan' && threshold === 0) ||
      (operator === 'GreaterThanOrEqual' && threshold === 1);
  if (accepted) return [];
  const condition = isMissedRun(rule.check)
    ? 'fire when the count is zero (LessThan 1 or LessThanOrEqual 0)'
    : 'fire on any (GreaterThan 0 or GreaterThanOrEqual 1)';
  return [
    `${id}: operator ${String(operator)} with threshold ${String(threshold)} does not ${condition}`,
  ];
}

function jobFilterProblems(
  id: string,
  code: string,
  job: string,
  jobs: ReadonlyMap<string, string>,
): string[] {
  const problems: string[] = [];
  const name = escapeRegExp(job);
  const exact = new RegExp(
    `\\bJobName\\s*(?:(?:==|=~)\\s*(["'])${name}\\1|in~?\\s*\\(\\s*(["'])${name}\\2\\s*\\))`,
  );
  if (!exact.test(code)) {
    problems.push(`${id}: the query does not match JobName exactly to "${job}"`);
  }
  const others = [...jobs.keys()].filter((other) => other !== job && quotedLiteral(code, other));
  if (others.length > 0) {
    problems.push(
      `${id}: the query quotes another job of infra/workloads.json (${others.join(', ')})`,
    );
  }
  return problems;
}

function metricDimension(
  alert: AlertDefinition,
  name: string,
): { readonly operator: unknown; readonly values: unknown } | undefined {
  const dimensions = alertField(alert, 'dimensions');
  if (!Array.isArray(dimensions)) return undefined;
  return (dimensions as readonly Record<string, unknown>[]).find(
    (dimension) => dimension.name === name,
  ) as { readonly operator: unknown; readonly values: unknown } | undefined;
}

function executionMetricProblems(id: string, alert: AlertDefinition, job: string): string[] {
  if (alert.kind !== 'metric') return [];
  const problems: string[] = [];
  if (
    alert.metric_namespace.toLowerCase() !== JOBS_METRIC_NAMESPACE ||
    alert.metric_name !== JOBS_METRIC_NAME
  ) {
    problems.push(`${id}: a metric alert on a job execution reads Microsoft.App/jobs Executions`);
  }
  const jobName = metricDimension(alert, 'jobName');
  const scoped =
    alertField(alert, 'resource') === job ||
    (jobName?.operator === 'Include' &&
      Array.isArray(jobName.values) &&
      jobName.values.length === 1 &&
      jobName.values[0] === job);
  if (!scoped) problems.push(`${id}: the metric alert is not scoped to the job "${job}"`);
  const state = metricDimension(alert, 'state');
  if (!(state?.operator === 'Include' && Array.isArray(state.values) && state.values.length > 0)) {
    problems.push(`${id}: the metric alert has no state dimension filter`);
  }
  return problems;
}

/** One alert against one rule; one line per problem, naming the rule and the alert. */
function alertProblems(
  rule: JobRule,
  alert: AlertDefinition,
  directory: AlertsDirectory,
  job: string,
  jobs: ReadonlyMap<string, string>,
): string[] {
  const id = `${rule.id}, alert "${alert.name}"`;
  const problems: string[] = [];
  if (alert.gate !== rule.gate) problems.push(`${id}: gate ${alert.gate}, expected ${rule.gate}`);
  if (alert.severity !== rule.severity) {
    problems.push(`${id}: severity ${String(alert.severity)}, expected ${String(rule.severity)}`);
  }
  problems.push(...thresholdProblems(id, alert, rule));
  problems.push(...alertSettingsProblems(alert).map((line) => `${rule.id}: ${line}`));

  if (alert.kind === 'metric') {
    if (rule.check.kind !== 'execution-failed') {
      problems.push(`${id}: this rule is a scheduled query`);
    } else {
      problems.push(...executionMetricProblems(id, alert, job));
    }
    return problems;
  }

  const text = directory.queries.get(alert.query) ?? '';
  if (text === '') problems.push(`${id}: no query text for ${alert.query}`);
  const code = stripKql(text, true);
  const tables = kqlTables(text);
  problems.push(
    ...lookbackProblems(alert.name, text, queryTimeRange(alert)).map(
      (line) => `${rule.id}: ${line}`,
    ),
  );

  if (isMissedRun(rule.check)) {
    if (queryTimeRange(alert) !== MISSED_RUN_TIME_RANGE_SECONDS) {
      problems.push(
        `${id}: the query time range (the override, else the window) is not ${MISSED_RUN_TIME_RANGE} (Q96, Q97)`,
      );
    }
    if (!MISSED_RUN_LOOKBACK.test(stripKql(text))) {
      problems.push(`${id}: the query does not filter TimeGenerated > ago(26h)`);
    }
  }

  switch (rule.check.kind) {
    case 'execution-missed-run':
    case 'execution-failed': {
      if (!tables.includes(EXECUTION_TABLE)) {
        problems.push(`${id}: the query does not read ${EXECUTION_TABLE}`);
      }
      problems.push(...jobFilterProblems(id, code, job, jobs));
      if (!STATUS_FILTER.test(code)) {
        problems.push(
          `${id}: the query filters no execution status (Reason, Log or Type against a literal)`,
        );
      }
      break;
    }
    case 'event-missed-run':
    case 'event-any': {
      const { event } = rule.check;
      if (!(tables.includes('AppTraces') && EVENT_NAME_PROPERTY.test(code))) {
        problems.push(`${id}: the query does not read AppTraces by Properties["event.name"] (Q95)`);
      }
      if (!quotedLiteral(code, event)) problems.push(`${id}: the query does not name ${event}`);
      if (!alert.signals.includes(event)) problems.push(`${id}: signals do not list ${event}`);
      break;
    }
    case 'metric-any': {
      const { metric, attribute, value } = rule.check;
      if (!tables.includes('AppMetrics'))
        problems.push(`${id}: the query does not read AppMetrics`);
      if (!new RegExp(`\\bName\\s*==\\s*(["'])${escapeRegExp(metric)}\\1`).test(code)) {
        problems.push(`${id}: the query does not match Name == "${metric}"`);
      }
      if (
        !new RegExp(`Properties\\s*\\[\\s*(["'])${escapeRegExp(attribute)}\\1\\s*\\]`).test(code)
      ) {
        problems.push(`${id}: the query does not read Properties["${attribute}"]`);
      }
      if (!quotedLiteral(code, value)) problems.push(`${id}: the query does not hold "${value}"`);
      if (!/\bsum\s*\(\s*Sum\s*\)/.test(code)) {
        problems.push(`${id}: the query does not sum the delta counter (sum(Sum), Q100)`);
      }
      if (!alert.signals.includes(metric)) problems.push(`${id}: signals do not list ${metric}`);
      break;
    }
  }
  return problems;
}

/**
 * One rule against a directory of alerts and the jobs of `workloads.json`; empty when some
 * alert with the job's `"job"` and the rule's operator family meets it.
 */
export function jobRuleProblems(
  rule: JobRule,
  directory: AlertsDirectory,
  jobs: ReadonlyMap<string, string>,
): string[] {
  const script = JOB_SCRIPTS[rule.job];
  const job = jobNameOf(jobs, script);
  if (job === undefined) {
    return [
      `${rule.id}: infra/workloads.json has no single job whose script is "${script}"${rule.job === 'orphanCheck' ? ' (task 10a.4 adds it)' : ''}`,
    ];
  }
  const family = operatorFamily(rule);
  const candidates = directory.alerts.filter((alert) => {
    const operator = alertField(alert, 'operator');
    return (
      alertField(alert, 'job') === job &&
      typeof operator === 'string' &&
      operator.startsWith(family)
    );
  });
  if (candidates.length === 0) {
    return [`${rule.id}: no alert with "job": "${job}" and a ${family} operator`];
  }
  const perAlert = candidates.map((alert) => alertProblems(rule, alert, directory, job, jobs));
  return perAlert.some((problems) => problems.length === 0) ? [] : perAlert.flat();
}
