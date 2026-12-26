/**
 * `046` task 8.1 (design D10, D11; Resolved decisions Q38, Q45, Q56): the second half of the
 * spec scenario "Retention is set on every security table"
 * (`specs/platform-deployment/spec.md`): "every table an alert or the log-export runbook
 * queries, has 365 days of interactive retention and 730 days of total retention". D10:
 * "Every table named by a query in `infra/alerts/*.kql` or in
 * `docs/security/incident-log-export.md` is in that list, which a manifest test checks." Q45:
 * "a test that every table named in `infra/alerts/*.kql` or
 * `docs/security/incident-log-export.md` has 365/730". Tasks 8.4 to 8.7 add the alert rules
 * to this file; task 12.2 writes the runbook ("task 8.1's retention check covers its
 * tables").
 *
 * ## Contract (red phase: no retention list is declared yet)
 *
 * - The retention list the HCL reads is, per environment, the names of the
 *   `azurerm_log_analytics_workspace_table` instances that keep 365/730 on the Analytics plan
 *   in a workspace of their own module (`retainedTableNames` of
 *   `__fixtures__/monitoring-infra.ts`, the reading `infra-monitoring.test.ts` uses). It is
 *   never empty, and it holds D10's tables (`REQUIRED_TABLES`), so this file is not vacuous
 *   before the alerts and the runbook exist.
 * - `infra/alerts/*.kql` (when `infra/alerts/` exists, D1: one `.kql` file per alert): there
 *   is at least one `.kql` file, each names at least one table, and every table each names
 *   is in the retention list of every environment.
 * - `docs/security/incident-log-export.md` (when it exists, D14: "the KQL export"): it holds
 *   at least one fenced `kusto` or `kql` block, each names at least one table, and every
 *   table they name is in the retention list of every environment.
 * - Which tables a query names is read by `__fixtures__/kql-tables.ts` (no Kusto parser runs
 *   offline, D11): the sources of its tabular statements, `union`, `join` and `lookup`
 *   operands and `table('...')`; a self-test pins what it reads.
 *
 * Why "when present": neither source exists before tasks 8.4 and 12.2, and creating them is
 * theirs. Reading them whenever they exist makes this check cover them the day they land,
 * with no edit here; the non-empty, D10-covering retention list and the reader's self-test
 * keep the file from passing on nothing in the meantime.
 *
 * ## `046` task 8.4: "An alert on an undeclared name is refused" (design D11)
 *
 * Spec (`specs/platform-deployment/spec.md`, requirement "Alerts watch the declared
 * signals"): "Every alert rule MUST be defined as code, MUST reference only telemetry names
 * the platform's telemetry contracts declare, or platform metrics"; scenario: "WHEN an
 * alert's query references a telemetry name that no contract declares THEN the alert check
 * fails and names the alert and the name".
 *
 * - `infra/alerts/alerts.json` exists, is well formed and holds at least one alert; every
 *   `scheduled_query` alert's `.kql` file exists, and every `.kql` file is referenced by an
 *   alert (the format and the name extraction rule are in `__fixtures__/alerts-manifest.ts`).
 * - Every telemetry name of the manifest and the queries is declared by one of the four
 *   contract modules, imported by that fixture and never copied, or is an entry of its listed
 *   allowlist of `otelcol_*` self-metrics and Azure platform metrics.
 * - Self-tests drive the checker over `__fixtures__/alerts-undeclared/` (each refusal names
 *   the alert and the name) and `__fixtures__/alerts-declared/` (declared and allowlisted
 *   names pass). Gate coverage, severities per gate, the job rules and the action group are
 *   tasks 8.5 to 8.8.
 *
 * ## `046` task 8.5: "Every alerting gate has an alert" (design D11, D19; Q32, Q44, Q56, Q95 to Q98)
 *
 * Spec scenario: "WHEN the alert definitions are compared with the list of alerting gates
 * THEN each gate has at least one alert with a severity and the action group, and the
 * policy-violation alert is a trend alert". The gate list is the table "Alert rules (D11)" of
 * the design's "Observability contract", listed row by row in `__fixtures__/alert-gates.ts`
 * (`GATE_ROWS`, 27 rows, never parsed from `design.md`), with the manifest fields task 8.5 adds
 * (`action_group`; `frequency` and `window` on metric alerts too; the optional
 * `query_time_range_override`) and the coverage rule.
 *
 * - Every gate (G7 to G13, H2, the prune `048-Q41`, N16, D8, Q44, Platform) has an alert, and
 *   every alert has a severity, a frequency and a window the provider accepts (the window not
 *   shorter), the action group `environment`, and a gate of the table.
 * - Every row is covered by alerts of its gate and severity whose signals and queries name
 *   the row's declared names (and attribute values), in the row's window when it names one
 *   ("in 15 min": `PT15M`; "in 5 min": `PT5M`). The job rows (G10 orphan-marker check job,
 *   G10 warning job, H2) and the collector rows (Q44) are held at "an alert of the gate and
 *   severity" here (the job rows: one that names the job): tasks 8.6 and 8.7 pin them.
 * - The CSP rule (D8, Q97) is a trend: every D8 alert is severity 3, its query holds a 2-day
 *   baseline (`ago(2d)` or `ago(48h)`) and its query time range override is `P2D`. The
 *   orphan-marker rule (G10, Q96) is a Sev 1 "any" on `catalog.security.org_deletion_orphan_marker`,
 *   which the daily check of D19 emits.
 * - The two-day limit (Q96, Q97): no query holds a timespan literal beyond two days, every
 *   `ago(...)` argument is one literal, within the rule's query time range.
 * - G13 (Q98): the query groups by the actor attribute and returns only a count, so no actor id
 *   reaches the alert's dimensions or its email.
 * - Q95: a query reads a log event in `AppTraces` by `Properties["event.name"]`, and a metric in
 *   `AppMetrics`.
 *
 * ## `046` task 8.6: job-run alerts (design D11, D12, D19, G10, H2, N16; Q96, Q97, Q100)
 *
 * Verify: "the warning job's missed-run (26 hours) and failed-execution rules, the purge job's
 * failed-execution rule, the orphan-marker check job's missed-run (26 hours) and
 * failed-execution rules (D19, Q96), and the prune job's missed-run, failed-run and `capped`
 * rules, each reading the job by its manifest name". The rules and their shapes are in
 * `__fixtures__/job-alerts.ts` (`JOB_RULES`, `jobRuleProblems`):
 *
 * - each job is found in `infra/workloads.json` by its package script (D6, D19), never by a
 *   copied name, and every job-run alert carries `"job"`, that name; every `"job"` of the
 *   manifest is a job of `workloads.json`;
 * - the platform rules (warning, purge, orphan-marker check; Sev 1) read
 *   `ContainerAppSystemLogs` by an exact `JobName` match and a status filter; the missed-run
 *   ones fire on zero, look back `ago(26h)` and have a `P2D` time range (Q96, Q97);
 * - the prune rules (Sev 2): no `auth.rate_limit.prune_completed` in 26 hours and any
 *   `auth.rate_limit.prune_failed` (gate `048-Q41`), read from `AppTraces` by
 *   `Properties["event.name"]` (Q95); and `tayzu.auth.rate_limit.prune_runs` with outcome
 *   `capped` (N16) summed as a delta counter (Q100).
 *
 * The orphan-marker check job joins `workloads.json` in task 10a.4, so its two rules and the
 * `"job"` cross-check stay red until then. The `Reason` values of a job execution are not
 * documented, so they are not pinned here: a `049` step runs each query against the real
 * table.
 *
 * ## `046` task 8.7: "A collector outage is detected" (design D6, D8, D11; Q44, Q56, Q68, Q100)
 *
 * Verify: "severity 1 rules on the collector app not running or restarting and on its send
 * failures (`otelcol_exporter_send_failed_*`), a severity 2 rule on
 * `otelcol_exporter_queue_size`, no rule on an `otelcol_processor_refused_*` name (Q56), and a
 * severity 1 absence rule on the API's `service.name` over 15 minutes while its revision runs,
 * which reads the Application Insights tables, not the collector's self-metrics". The rules
 * and their shapes are in `__fixtures__/collector-alerts.ts` (`COLLECTOR_RULES`,
 * `collectorRuleProblems`, `processorRefusedProblems`):
 *
 * - the collector app and the API app are `tayzu-otel-collector` and `tayzu-api` of
 *   `infra/workloads.json`, each with the `service.name` of its `OTEL_SERVICE_NAME`, read from
 *   the manifest, never copied;
 * - not running and restarting: two Sev 1 metric alerts on `Microsoft.App/containerApps`
 *   `Replicas` (fires on zero) and `RestartCount` (fires on any), each scoped to the collector
 *   app by its manifest name, each with a window of at most 15 minutes (Risks: "page within 15
 *   minutes");
 * - send failures: Sev 1, `AppMetrics`, each of the three
 *   `otelcol_exporter_send_failed_{spans,log_records,metric_points}` (D8), summed as deltas
 *   (Q100), any in 15 minutes;
 * - the queue: Sev 2, `AppMetrics`, `otelcol_exporter_queue_size` against
 *   `otelcol_exporter_queue_capacity`, above a threshold above zero, over 15 minutes;
 * - no `otelcol_processor_refused_*` in the manifest, any query or the allowlist (Q56);
 * - API telemetry absent: Sev 1, over 15 minutes, `AppMetrics` and a traces table
 *   (`AppRequests`, `AppDependencies` or `AppTraces`), the API's `service.name` matched exactly
 *   (`AppRoleName` or `Properties["service.name"]`), no `otelcol_*` name and no collector
 *   name, firing on zero. How "while its revision runs" is expressed is not pinned: the design
 *   does not say (reported as an open question by the task 8.7 red phase).
 *
 * Task 8.5 already delivered these alerts, so the tests over the real manifest pass on their
 * first run; their red phase is by mutation (Q84), and the self-tests below pin each refusal.
 *
 * Textual checks throughout: no Kusto parser runs offline (D11).
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  ACTION_GROUP,
  ACTOR_ATTRIBUTE,
  alertField,
  BASELINE_2D,
  CSP_QUERY_TIME_RANGE,
  EMAIL_FAILURE_THRESHOLD_DEFAULT,
  EMAIL_FAILURE_THRESHOLD_VARIABLE,
  EMAIL_PROVIDER_ALERTS,
  EMAIL_PROVIDER_FAILURES,
  GATE_IDS,
  GATE_ROWS,
  INTEGRATIONS_ALERTS,
  INTEGRATIONS_QUEUE_AGE,
  WORKFLOWS_ALERTS,
  WORKFLOWS_QUEUE_AGE,
  ORPHAN_CHECK_JOB,
  ORPHAN_MARKER_EVENT,
  actorGroupingProblems,
  alertSettingsProblems,
  durationSeconds,
  lookbackProblems,
  queryTimeRange,
  signalTableProblems,
  stripKql,
  timespanSeconds,
  uncoveredRequirements,
  type GateRow,
} from './__fixtures__/alert-gates.js';
import {
  CONTRACT_MODULES,
  MANIFEST_FILE,
  TELEMETRY_ALLOWLIST,
  contractVocabulary,
  crossReferenceProblems,
  parseAlertsManifest,
  readAlertsDirectory,
  telemetryNamesIn,
  undeclaredTelemetryNames,
  type AlertDefinition,
  type AlertsDirectory,
} from './__fixtures__/alerts-manifest.js';
import { readAlerts } from './__fixtures__/alerts-infra.js';
import { INFRA_DIR, REPO_ROOT } from './__fixtures__/checkov-runner.js';
import {
  API_APP,
  COLLECTOR_APP,
  COLLECTOR_RULES,
  QUEUE_CAPACITY_METRIC,
  QUEUE_SIZE_METRIC,
  SEND_FAILED_METRICS,
  collectorRuleProblems,
  collectorTargets,
  parseWorkloadApps,
  processorRefusedProblems,
  readWorkloadApps,
  type CollectorRule,
  type CollectorTargets,
} from './__fixtures__/collector-alerts.js';
import {
  environmentFiles,
  loadInfraTree,
  moduleCall,
  scenarios,
  type Scenario,
} from './__fixtures__/email-infra.js';
import {
  GITHUB_SWITCH,
  INTEGRATIONS_WORKER,
  WORKFLOWS_WORKER,
} from './__fixtures__/workers-infra.js';
import {
  JOB_RULES,
  JOB_SCRIPTS,
  PRUNE_COMPLETED,
  PRUNE_FAILED,
  PRUNE_RUNS,
  jobNameOf,
  jobReferenceProblems,
  jobRuleProblems,
  parseWorkloadJobs,
  readWorkloadJobs,
  type JobRule,
} from './__fixtures__/job-alerts.js';
import { kqlTables, markdownKqlBlocks } from './__fixtures__/kql-tables.js';
import {
  INTERACTIVE_DAYS,
  REQUIRED_TABLES,
  TOTAL_DAYS,
  retainedTableNames,
} from './__fixtures__/monitoring-infra.js';

const ALERTS_DIR = join(INFRA_DIR, 'alerts');
const RUNBOOK_PATH = join(REPO_ROOT, 'docs', 'security', 'incident-log-export.md');
const MANIFEST_PATH = join(ALERTS_DIR, MANIFEST_FILE);
const FIXTURE_UNDECLARED = fileURLToPath(
  new URL('./__fixtures__/alerts-undeclared/', import.meta.url),
);
const FIXTURE_DECLARED = fileURLToPath(new URL('./__fixtures__/alerts-declared/', import.meta.url));

const TREE = loadInfraTree();
const SCENARIOS = scenarios(TREE);
const environmentNames = [...new Set(SCENARIOS.map((scenario) => scenario.environment))];

function scenariosOf(environment: string): Scenario[] {
  return SCENARIOS.filter((scenario) => scenario.environment === environment);
}

/** The tables at 365/730 in every scenario of an environment (gate on and off, each host). */
function retentionList(environment: string): Set<string> {
  const lists = scenariosOf(environment).map((scenario) => retainedTableNames(TREE, scenario));
  const [first, ...rest] = lists;
  return new Set([...(first ?? [])].filter((name) => rest.every((list) => list.has(name))));
}

/** `infra/alerts/*.kql`, when `infra/alerts/` exists. */
function alertQueries(): { readonly file: string; readonly text: string }[] {
  if (!existsSync(ALERTS_DIR) || !statSync(ALERTS_DIR).isDirectory()) return [];
  return readdirSync(ALERTS_DIR)
    .filter((file) => file.endsWith('.kql'))
    .sort()
    .map((file) => ({
      file: `infra/alerts/${file}`,
      text: readFileSync(join(ALERTS_DIR, file), 'utf8'),
    }));
}

/** The runbook's fenced KQL blocks, when the runbook exists. */
function runbookQueries(): { readonly file: string; readonly text: string }[] {
  if (!existsSync(RUNBOOK_PATH)) return [];
  return markdownKqlBlocks(readFileSync(RUNBOOK_PATH, 'utf8')).map((text, index) => ({
    file: `docs/security/incident-log-export.md, KQL block ${String(index + 1)}`,
    text,
  }));
}

function missingFrom(
  queries: readonly { readonly file: string; readonly text: string }[],
  list: ReadonlySet<string>,
): string[] {
  return queries.flatMap(({ file, text }) =>
    kqlTables(text)
      .filter((table) => !list.has(table))
      .map((table) => `${file}: ${table}`),
  );
}

describe('infra: Retention is set on every table an alert or the log-export runbook queries (046 D10, Q45)', () => {
  it.each(environmentNames)(
    '%s: the retention list the HCL reads is not empty and holds the tables of D10',
    (environment) => {
      const list = retentionList(environment);
      expect([...list], `the tables at 365/730 in ${environment}`).not.toHaveLength(0);
      expect(
        REQUIRED_TABLES.map(({ name }) => name).filter((name) => !list.has(name)),
        `tables of D10 missing from the retention list of ${environment}`,
      ).toEqual([]);
    },
  );

  it('infra/alerts/, when present, holds .kql files that each name a table', () => {
    if (!existsSync(ALERTS_DIR)) return;
    const queries = alertQueries();
    expect(
      queries.map(({ file }) => file),
      'infra/alerts/ exists but holds no .kql file (D1: one per alert)',
    ).not.toHaveLength(0);
    expect(
      queries.filter(({ text }) => kqlTables(text).length === 0).map(({ file }) => file),
      'alert queries in which no table was found',
    ).toEqual([]);
  });

  it.each(environmentNames)(
    '%s: every table an alert query names (infra/alerts/*.kql) is in the retention list',
    (environment) => {
      expect(
        missingFrom(alertQueries(), retentionList(environment)),
        `alert tables without 365/730 in ${environment}`,
      ).toEqual([]);
    },
  );

  it('the log-export runbook, when present, holds KQL blocks that each name a table', () => {
    if (!existsSync(RUNBOOK_PATH)) return;
    const queries = runbookQueries();
    expect(
      queries.map(({ file }) => file),
      'docs/security/incident-log-export.md holds no fenced kusto or kql block (D14: the KQL export)',
    ).not.toHaveLength(0);
    expect(
      queries.filter(({ text }) => kqlTables(text).length === 0).map(({ file }) => file),
      'runbook queries in which no table was found',
    ).toEqual([]);
  });

  it.each(environmentNames)(
    '%s: every table the log-export runbook queries is in the retention list',
    (environment) => {
      expect(
        missingFrom(runbookQueries(), retentionList(environment)),
        `runbook tables without 365/730 in ${environment}`,
      ).toEqual([]);
    },
  );
});

describe('infra: the KQL table reader is not vacuous (self-test)', () => {
  it.each([
    { query: 'AzureActivity', tables: ['AzureActivity'] },
    {
      query:
        "// the API's failures\nAppRequests\n| where Success == false\n| summarize count() by bin(TimeGenerated, 5m)",
      tables: ['AppRequests'],
    },
    {
      query:
        "let since = ago(1d);\nlet threshold = 5;\nlet flag = true;\nlet denials = AppTraces | where Message == 'AzureDiagnostics';\ndenials | where TimeGenerated > since",
      tables: ['AppTraces'],
    },
    {
      query:
        'union withsource=Source kind=outer AppTraces, AppExceptions, (AppDependencies | where Success == false)',
      tables: ['AppTraces', 'AppExceptions', 'AppDependencies'],
    },
    {
      query:
        'AppTraces\n| join kind=leftouter hint.strategy=broadcast (AppExceptions | project OperationId) on OperationId\n| lookup kind=leftouter ContainerAppSystemLogs on RevisionName',
      tables: ['AppTraces', 'AppExceptions', 'ContainerAppSystemLogs'],
    },
    {
      query: "let n = toscalar(AZKVAuditLogs | count);\ntable('AzureDiagnostics') | where n > 0",
      tables: ['AzureDiagnostics', 'AZKVAuditLogs'],
    },
    {
      query:
        'let recent = (t:string) { PGSQLServerLogs | where Message has t };\nrecent("connection")',
      tables: ['PGSQLServerLogs'],
    },
    { query: 'union App*', tables: ['App*'] },
    {
      query: 'print x = 1\n| extend y = strcat("ContainerAppConsoleLogs", "x")',
      tables: [],
    },
    {
      query: 'datatable(Name: string) ["a"]\n| where Name == "b"',
      tables: [],
    },
  ])('reads $tables from $query', ({ query, tables }) => {
    expect(kqlTables(query).sort()).toEqual([...tables].sort());
  });

  it('reads the fenced kusto and kql blocks of a Markdown document, and no other block', () => {
    const markdown = [
      '# Export',
      '',
      '```kusto',
      'AzureActivity | take 1',
      '```',
      '',
      '```sh',
      'az monitor log-analytics query',
      '```',
      '',
      '```KQL',
      'AppTraces | take 1',
      '```',
    ].join('\n');
    expect(markdownKqlBlocks(markdown).map((block) => kqlTables(block))).toEqual([
      ['AzureActivity'],
      ['AppTraces'],
    ]);
  });
});

// ---------------------------------------------------------------------------------------
// 046 task 8.4: An alert on an undeclared name is refused (design D11).
// ---------------------------------------------------------------------------------------

/** `infra/alerts/`; throws, naming the manifest, while `infra/alerts/alerts.json` is missing. */
function realAlerts(): ReturnType<typeof readAlertsDirectory> {
  return readAlertsDirectory(ALERTS_DIR);
}

/** Every telemetry name the checker reads from a directory: signals and query names. */
function namesRead(directory: ReturnType<typeof readAlertsDirectory>): string[] {
  return [
    ...directory.alerts.flatMap((alert) => alert.signals),
    ...[...directory.queries.values()].flatMap((text) => telemetryNamesIn(text)),
  ];
}

describe('infra: An alert on an undeclared name is refused (046 D11, task 8.4)', () => {
  it('infra/alerts/alerts.json exists and holds at least one alert, a scheduled query among them', () => {
    expect(existsSync(MANIFEST_PATH), `${MANIFEST_PATH} (D11: the alert manifest)`).toBe(true);
    const { alerts } = realAlerts();
    expect(
      alerts.map(({ name }) => name),
      'well-formed alerts in infra/alerts/alerts.json',
    ).not.toHaveLength(0);
    expect(
      alerts.filter(({ kind }) => kind === 'scheduled_query').map(({ name }) => name),
      'scheduled_query alerts in infra/alerts/alerts.json (D11: the .kql files)',
    ).not.toHaveLength(0);
  });

  it('infra/alerts/alerts.json is well formed (name, gate, severity, kind, signals, query or metric)', () => {
    expect(realAlerts().problems, 'problems in infra/alerts/alerts.json').toEqual([]);
  });

  it('every scheduled_query alert references an existing .kql file, and every .kql file is referenced by an alert', () => {
    const { alerts, kqlFiles } = realAlerts();
    expect(crossReferenceProblems(alerts, kqlFiles), 'infra/alerts/ cross-references').toEqual([]);
  });

  it('the check reads at least one telemetry name from infra/alerts/', () => {
    expect(namesRead(realAlerts()), 'telemetry names read from infra/alerts/').not.toHaveLength(0);
  });

  it('every telemetry name in infra/alerts/alerts.json and the .kql files is declared by a contract module or is in the allowlist', () => {
    expect(
      undeclaredTelemetryNames(realAlerts(), contractVocabulary()),
      'alerts that reference an undeclared telemetry name',
    ).toEqual([]);
  });
});

describe('infra: the alert name checker is not vacuous (self-test, 046 task 8.4)', () => {
  it.each(CONTRACT_MODULES.map((module) => [module.path, module] as const))(
    '%s is imported and declares names',
    (_path, module) => {
      expect(module.names.size).toBeGreaterThan(0);
    },
  );

  it.each([
    {
      name: 'tayzu.catalog.context.rejections',
      module: 'packages/catalog/src/telemetry/contract.ts',
    },
    { name: 'tayzu.catalog.outcome', module: 'packages/catalog/src/telemetry/contract.ts' },
    { name: 'auth.rate_limit.prune_completed', module: 'packages/auth/src/telemetry/contract.ts' },
    {
      name: 'tayzu.auth.rate_limit.prune.outcome',
      module: 'packages/auth/src/telemetry/contract.ts',
    },
    {
      name: 'tayzu.web.csp_violations',
      module: 'packages/auth/src/telemetry/identity-contract.ts',
    },
    { name: 'tayzu.web.csp.directive', module: 'packages/auth/src/telemetry/identity-contract.ts' },
    { name: 'identity.internal_error', module: 'packages/auth/src/telemetry/identity-contract.ts' },
    { name: 'tayzu.authz.errors', module: 'packages/authz/src/telemetry/contract.ts' },
  ])('$module declares the D11 signal or attribute $name', ({ name, module }) => {
    const declaring = CONTRACT_MODULES.find(({ path }) => path === module);
    expect(declaring?.names.has(name), `${name} in ${module}`).toBe(true);
    expect(contractVocabulary().declared.has(name)).toBe(true);
  });

  it('the allowlist holds only otelcol_* self-metrics and namespaced Azure platform metrics, each with a reason, and no contract name', () => {
    const keys = TELEMETRY_ALLOWLIST.map(({ name, namespace }) => `${namespace ?? ''}|${name}`);
    expect(new Set(keys).size, 'allowlist entries are unique').toBe(keys.length);
    const declared = contractVocabulary().declared;
    for (const entry of TELEMETRY_ALLOWLIST) {
      expect(entry.reason.trim(), `reason of ${entry.name}`).not.toBe('');
      expect(
        declared.has(entry.name),
        `${entry.name} is a contract name, not an allowlist entry`,
      ).toBe(false);
      if (entry.namespace === null) {
        expect(entry.name, 'a collector self-metric').toMatch(/^otelcol_[a-z0-9_]+$/);
        expect(entry.name, 'Q56: no otelcol_processor_refused_*').not.toMatch(
          /^otelcol_processor_refused_/,
        );
      } else {
        expect(entry.namespace, `the Azure namespace of ${entry.name}`).toMatch(
          /^Microsoft\.[A-Za-z]+\/[A-Za-z]+$/,
        );
        expect(
          telemetryNamesIn(entry.name),
          `${entry.name} is not a Tayzu or otelcol name`,
        ).toEqual([]);
      }
    }
  });

  it.each([
    {
      text: 'AppMetrics | where Name == "tayzu.catalog.context.rejections"',
      names: ['tayzu.catalog.context.rejections'],
    },
    {
      text: "AppMetrics | where tostring(Properties['tayzu.catalog.outcome']) == 'server_error'",
      names: ['tayzu.catalog.outcome'],
    },
    {
      text: '// catalog.security.sso_link_shed, any in 15 min\nAppTraces | take 1',
      names: ['catalog.security.sso_link_shed'],
    },
    {
      text: 'AppTraces | where Properties["event.name"] in ("authz.check", "identity.internal_error", "auth.rate_limit.prune_completed", "authz.check")',
      names: ['authz.check', 'identity.internal_error', 'auth.rate_limit.prune_completed'],
    },
    {
      text: 'AppMetrics | where Name in ("otelcol_exporter_queue_size", "otelcol_exporter_queue_capacity")',
      names: ['otelcol_exporter_queue_size', 'otelcol_exporter_queue_capacity'],
    },
    {
      text: 'AppMetrics | where Name startswith "otelcol_exporter_send_failed_"',
      names: ['otelcol_exporter_send_failed_'],
    },
    { text: 'AppMetrics | where Name =~ "TAYZU.Catalog.X"', names: ['TAYZU.Catalog.X'] },
    {
      text: 'AppTraces | where AppRoleName == "tayzu-api" and Properties["service.name"] != "" and Properties["error.type"] == "internal"',
      names: [],
    },
    {
      text: 'AppTraces | extend a = Properties.tayzu, b = "https://auth.example.invalid/x", c = "@tayzu/catalog"',
      names: [],
    },
  ])('reads $names from $text', ({ text, names }) => {
    expect(telemetryNamesIn(text)).toEqual(names);
  });

  it('An alert on an undeclared name is refused: a scratch query fails, naming the alert and the name', () => {
    const scratch = readAlertsDirectory(FIXTURE_UNDECLARED);
    expect(scratch.problems, 'the scratch manifest is well formed').toEqual([]);
    expect(crossReferenceProblems(scratch.alerts, scratch.kqlFiles)).toEqual([]);
    const refusals = undeclaredTelemetryNames(scratch, contractVocabulary());
    const named = refusals.filter(
      (line) =>
        line.includes('scratch-undeclared-query') && line.includes('tayzu.catalog.not_declared'),
    );
    expect(named, refusals.join('\n')).toHaveLength(1);
    expect(
      refusals.filter((line) => line.includes('"tayzu.catalog.context.rejections"')),
      'a declared name beside the undeclared one is not refused',
    ).toEqual([]);
  });

  it.each([
    { alert: 'scratch-undeclared-query', name: 'tayzu.catalog.not_declared' },
    { alert: 'scratch-undeclared-signal', name: 'catalog.security.not_a_declared_event' },
    { alert: 'scratch-processor-refused', name: 'otelcol_processor_refused_spans' },
    { alert: 'scratch-send-failed-prefix', name: 'otelcol_exporter_send_failed_' },
    { alert: 'scratch-unlisted-metric', name: 'NotAPlatformMetric' },
    { alert: 'scratch-metric-wrong-namespace', name: 'RestartCount' },
  ])('refuses alert $alert for $name, naming both', ({ alert, name }) => {
    const refusals = undeclaredTelemetryNames(
      readAlertsDirectory(FIXTURE_UNDECLARED),
      contractVocabulary(),
    );
    expect(
      refusals.filter((line) => line.includes(`"${alert}"`)),
      refusals.join('\n'),
    ).toEqual([expect.stringContaining(`"${name}"`)]);
  });

  it('passes declared names and allowlisted metrics', () => {
    const scratch = readAlertsDirectory(FIXTURE_DECLARED);
    expect(scratch.problems, 'the scratch manifest is well formed').toEqual([]);
    expect(crossReferenceProblems(scratch.alerts, scratch.kqlFiles)).toEqual([]);
    expect(scratch.alerts.map(({ kind }) => kind).sort()).toEqual([
      'metric',
      'metric',
      'scheduled_query',
    ]);
    expect(new Set(namesRead(scratch)).size, 'names the self-test reads').toBeGreaterThanOrEqual(9);
    expect(undeclaredTelemetryNames(scratch, contractVocabulary())).toEqual([]);
  });

  const VALID = {
    name: 'g7-context-rejections',
    gate: 'G7',
    severity: 2,
    kind: 'scheduled_query',
    query: 'g7-context-rejections.kql',
    frequency: 'PT5M',
    window: 'PT15M',
    signals: ['tayzu.catalog.context.rejections'],
  };
  const METRIC = {
    name: 'collector-replicas',
    gate: 'Q44',
    severity: 1,
    kind: 'metric',
    metric_namespace: 'Microsoft.App/containerApps',
    metric_name: 'Replicas',
    signals: [],
  };
  const manifestOf = (...alerts: readonly object[]): string => JSON.stringify({ alerts });

  it('parses a well-formed manifest with no problem, keeping extra keys out of the way', () => {
    const parsed = parseAlertsManifest(manifestOf({ ...VALID, threshold: 5 }, METRIC));
    expect(parsed.problems).toEqual([]);
    expect(parsed.alerts.map(({ name }) => name)).toEqual([
      'g7-context-rejections',
      'collector-replicas',
    ]);
  });

  it.each([
    { label: 'invalid JSON', text: '{ "alerts": [', problem: `${MANIFEST_FILE}: ` },
    { label: 'no alerts array', text: '[]', problem: 'must be an object with an "alerts" array' },
    {
      label: 'a __proto__ key',
      text: '{ "alerts": [ { "__proto__": { "severity": 1 } } ] }',
      problem: 'forbidden key "__proto__"',
    },
    {
      label: 'a constructor key',
      text: '{ "alerts": [], "constructor": {} }',
      problem: 'forbidden key "constructor"',
    },
    {
      label: 'a non-object alert',
      text: manifestOf('x' as unknown as object),
      problem: 'alert #0: not an object',
    },
    {
      label: 'a name not in kebab-case',
      text: manifestOf({ ...VALID, name: 'Not_Kebab' }),
      problem: 'alert "Not_Kebab": name must be kebab-case',
    },
    {
      label: 'a duplicate name',
      text: manifestOf(VALID, VALID),
      problem: 'alert "g7-context-rejections": name is not unique',
    },
    { label: 'an empty gate', text: manifestOf({ ...VALID, gate: '' }), problem: 'gate must be' },
    {
      label: 'severity 4',
      text: manifestOf({ ...VALID, severity: 4 }),
      problem: 'severity must be',
    },
    {
      label: 'a string severity',
      text: manifestOf({ ...VALID, severity: '2' }),
      problem: 'severity must be',
    },
    {
      label: 'an unknown kind',
      text: manifestOf({ ...VALID, kind: 'log' }),
      problem: 'kind must be',
    },
    {
      label: 'signals not an array',
      text: manifestOf({ ...VALID, signals: 'tayzu.catalog.context.rejections' }),
      problem: 'signals must be',
    },
    {
      label: 'a query path',
      text: manifestOf({ ...VALID, query: '../g7.kql' }),
      problem: 'query must be',
    },
    {
      label: 'a query that is not .kql',
      text: manifestOf({ ...VALID, query: 'g7.txt' }),
      problem: 'query must be',
    },
    {
      label: 'a frequency that is not ISO 8601',
      text: manifestOf({ ...VALID, frequency: '5m' }),
      problem: 'frequency must be',
    },
    {
      label: 'an empty window',
      text: manifestOf({ ...VALID, window: 'PT' }),
      problem: 'window must be',
    },
    {
      label: 'a metric alert without metric_name',
      text: manifestOf({ ...METRIC, metric_name: undefined }),
      problem: 'metric_name must be',
    },
    {
      label: 'a metric alert without metric_namespace',
      text: manifestOf({ ...METRIC, metric_namespace: '' }),
      problem: 'metric_namespace must be',
    },
  ])('reports $label', ({ text, problem }) => {
    const { problems } = parseAlertsManifest(text);
    expect(
      problems.some((line) => line.includes(problem)),
      problems.join('\n'),
    ).toBe(true);
  });

  it('reports a missing query file and an unreferenced .kql file', () => {
    const alerts = parseAlertsManifest(manifestOf(VALID, METRIC))
      .alerts satisfies readonly AlertDefinition[];
    expect(crossReferenceProblems(alerts, ['g7-context-rejections.kql'])).toEqual([]);
    expect(crossReferenceProblems(alerts, ['orphan.kql'])).toEqual([
      'alert "g7-context-rejections": query file g7-context-rejections.kql does not exist',
      'orphan.kql: no alert references it',
    ]);
  });
});

// ---------------------------------------------------------------------------------------
// 046 task 8.5: Every alerting gate has an alert (design D11; Q32, Q44, Q56, Q95).
// ---------------------------------------------------------------------------------------

/**
 * The gate list of task 8.5's Verify clause, as the manifest writes it: "G7 to G13, H2, the
 * prune, N16, the purge failures, D8, Q44 and platform health" (the purge failures are the
 * G10 row "G10 purge failures").
 */
const TASK_GATES = [
  'G7',
  'G8',
  'G9',
  'G10',
  'G11',
  'G12',
  'G13',
  'H2',
  '048-Q41',
  'N16',
  'D8',
  'Q44',
  'Platform',
  '050-EMAIL',
  '004-INTEGRATIONS',
  '006-WORKFLOWS',
] as const;

function alertsOfGate(gate: string): AlertDefinition[] {
  return realAlerts().alerts.filter((alert) => alert.gate === gate);
}

function queryOf(alert: AlertDefinition, directory: AlertsDirectory): string {
  return alert.kind === 'scheduled_query' ? (directory.queries.get(alert.query) ?? '') : '';
}

describe('infra: Every alerting gate has an alert (046 D11, Q32, task 8.5)', () => {
  it.each(TASK_GATES)(
    'gate %s has at least one alert with a severity, a frequency, a window and the action group',
    (gate) => {
      const alerts = alertsOfGate(gate);
      expect(
        alerts.map(({ name }) => name),
        `alerts of gate ${gate} in infra/alerts/alerts.json (the D11 table)`,
      ).not.toHaveLength(0);
      expect(
        alerts.flatMap((alert) => alertSettingsProblems(alert)),
        `settings of the alerts of gate ${gate}`,
      ).toEqual([]);
    },
  );

  it('every alert has a severity, an accepted frequency and window (the window not shorter), the action group and a gate of the D11 table', () => {
    const { alerts } = realAlerts();
    expect(alerts.map(({ name }) => name)).not.toHaveLength(0);
    expect(
      alerts.flatMap((alert) => alertSettingsProblems(alert)),
      'alert settings in infra/alerts/alerts.json',
    ).toEqual([]);
  });

  it.each(GATE_ROWS.map((row) => [row.id, row] as const))(
    'row "%s" of the D11 table is covered by alerts of its gate and severity',
    (_id, row: GateRow) => {
      expect(
        uncoveredRequirements(row, realAlerts()),
        `requirements of row "${row.id}" (gate ${row.gate}, Sev ${String(row.severity)}, ${row.condition}${row.window === undefined ? '' : `, window ${row.window}`}) that no alert meets`,
      ).toEqual([]);
    },
  );

  it('the CSP rule (D8) is a trend alert: severity 3, a scheduled query against the 2-day baseline with a P2D query time range (Q97)', () => {
    const directory = realAlerts();
    const alerts = directory.alerts.filter((alert) => alert.gate === 'D8');
    expect(
      alerts.map(({ name }) => name),
      'alerts of gate D8',
    ).not.toHaveLength(0);
    for (const alert of alerts) {
      expect(alert.severity, `severity of ${alert.name} (3 = trend)`).toBe(3);
      expect(alert.kind, `kind of ${alert.name}`).toBe('scheduled_query');
      const text = queryOf(alert, directory);
      expect(telemetryNamesIn(text), `names in the query of ${alert.name}`).toContain(
        'tayzu.web.csp_violations',
      );
      expect(text, `the 2-day baseline of ${alert.name} (ago(2d) or ago(48h))`).toMatch(
        BASELINE_2D,
      );
      expect(
        alertField(alert, 'query_time_range_override'),
        `query_time_range_override of ${alert.name} (Q97)`,
      ).toBe(CSP_QUERY_TIME_RANGE);
    }
  });

  it('the orphan-marker rule (G10) is a Sev 1 "any" on catalog.security.org_deletion_orphan_marker, the event of the D19 check (Q96)', () => {
    const directory = realAlerts();
    const orphan = directory.alerts.filter(
      (alert) =>
        alert.gate === 'G10' &&
        alert.severity === 1 &&
        alert.kind === 'scheduled_query' &&
        alert.signals.includes(ORPHAN_MARKER_EVENT) &&
        telemetryNamesIn(queryOf(alert, directory)).includes(ORPHAN_MARKER_EVENT),
    );
    expect(
      orphan.map(({ name }) => name),
      `a Sev 1 G10 query on ${ORPHAN_MARKER_EVENT}`,
    ).not.toHaveLength(0);
  });

  it('no alert query looks back beyond two days or beyond its rule query time range (Q96, Q97)', () => {
    const directory = realAlerts();
    expect(
      directory.alerts.flatMap((alert) =>
        alert.kind === 'scheduled_query'
          ? lookbackProblems(alert.name, queryOf(alert, directory), queryTimeRange(alert))
          : [],
      ),
      'lookbacks in infra/alerts/*.kql',
    ).toEqual([]);
  });

  it('the G13 rule groups by actor and returns only a count, so no actor id reaches the alert (Q98)', () => {
    const directory = realAlerts();
    const alerts = directory.alerts.filter((alert) => alert.gate === 'G13');
    expect(
      alerts.map(({ name }) => name),
      'alerts of gate G13',
    ).not.toHaveLength(0);
    expect(
      alerts.flatMap((alert) =>
        alert.kind === 'scheduled_query'
          ? actorGroupingProblems(alert.name, queryOf(alert, directory), ACTOR_ATTRIBUTE)
          : [`alert "${alert.name}": G13 is a scheduled query`],
      ),
    ).toEqual([]);
  });

  it('queries read log events from AppTraces by Properties["event.name"] and metrics from AppMetrics (Q95)', () => {
    expect(signalTableProblems(realAlerts())).toEqual([]);
  });
});

describe('infra: the gate coverage check is not vacuous (self-test, 046 task 8.5)', () => {
  const scratch = (
    alerts: readonly object[],
    queries: Readonly<Record<string, string>> = {},
  ): AlertsDirectory => {
    const parsed = parseAlertsManifest(JSON.stringify({ alerts }));
    expect(parsed.problems, 'the scratch manifest is well formed').toEqual([]);
    return {
      alerts: parsed.alerts,
      problems: parsed.problems,
      kqlFiles: Object.keys(queries).sort(),
      queries: new Map(Object.entries(queries)),
    };
  };
  const rowOf = (id: string): GateRow => {
    const row = GATE_ROWS.find((candidate) => candidate.id === id);
    if (row === undefined) throw new Error(`no row "${id}" in GATE_ROWS`);
    return row;
  };
  const query = (name: string, gate: string, severity: number, signals: readonly string[]) => ({
    name,
    gate,
    severity,
    kind: 'scheduled_query',
    query: `${name}.kql`,
    frequency: 'PT5M',
    window: 'PT15M',
    action_group: ACTION_GROUP,
    signals,
  });
  const metricAlert = (name: string, namespace: string, metricName: string) => ({
    name,
    gate: 'Platform',
    severity: 2,
    kind: 'metric',
    metric_namespace: namespace,
    metric_name: metricName,
    frequency: 'PT5M',
    window: 'PT15M',
    action_group: ACTION_GROUP,
    signals: [],
  });
  const RESERVED = 'catalog.security.reserved_identifier_denied';
  const RESERVED_KQL = `AppTraces\n| where tostring(Properties["event.name"]) == "${RESERVED}"\n| summarize Denials = count()`;

  it('the rows cover every gate of the task, each row has a requirement, and row ids are unique', () => {
    expect([...GATE_IDS].sort()).toEqual([...TASK_GATES].sort());
    expect([...new Set(GATE_ROWS.map(({ gate }) => gate))].sort()).toEqual([...TASK_GATES].sort());
    expect(new Set(GATE_ROWS.map(({ id }) => id)).size).toBe(GATE_ROWS.length);
    expect(GATE_ROWS.filter(({ requirements }) => requirements.length === 0)).toEqual([]);
    expect(GATE_ROWS.map(({ id }) => id)).toContain('G10 purge failures');
    expect(
      GATE_ROWS,
      'the 27 rows of "Alert rules (D11)", the two of 050\'s "Alert rules", the two of 004 and the two of 006',
    ).toHaveLength(33);
  });

  it('every name a row requires is declared by a contract module, and every metric a row requires is allowlisted', () => {
    const declared = contractVocabulary().declared;
    const options = GATE_ROWS.flatMap(({ requirements }) =>
      requirements.flatMap(({ anyOf }) => anyOf),
    );
    const undeclared = options.flatMap((option) =>
      option.kind === 'signals' ? option.names.filter((name) => !declared.has(name)) : [],
    );
    expect(undeclared, 'row names no contract module declares').toEqual([]);
    const unlisted = options.flatMap((option) =>
      option.kind === 'metric'
        ? option.names.filter(
            (name) =>
              !TELEMETRY_ALLOWLIST.some(
                (entry) => entry.name === name && entry.namespace === option.namespace,
              ),
          )
        : [],
    );
    expect(unlisted, 'row metrics the allowlist does not list').toEqual([]);
  });

  it('an empty manifest leaves every requirement of every row uncovered', () => {
    const empty = scratch([]);
    for (const row of GATE_ROWS) {
      expect(uncoveredRequirements(row, empty), row.id).toEqual(
        row.requirements.map(({ label }) => label),
      );
    }
  });

  it('a row is covered only by its gate, its severity and its window', () => {
    const row = rowOf('G7 reserved identifier denied');
    const kql = { 'a.kql': RESERVED_KQL };
    expect(uncoveredRequirements(row, scratch([query('a', 'G7', 2, [RESERVED])], kql))).toEqual([]);
    expect(
      uncoveredRequirements(row, scratch([query('a', 'G8', 2, [RESERVED])], kql)),
    ).toHaveLength(1);
    expect(
      uncoveredRequirements(row, scratch([query('a', 'G7', 1, [RESERVED])], kql)),
    ).toHaveLength(1);
    expect(
      uncoveredRequirements(
        row,
        scratch([{ ...query('a', 'G7', 2, [RESERVED]), window: 'PT30M' }], kql),
      ),
    ).toHaveLength(1);
  });

  it('a signal counts only when both the signals and the query name it', () => {
    const row = rowOf('G7 reserved identifier denied');
    expect(
      uncoveredRequirements(
        row,
        scratch([query('a', 'G7', 2, [RESERVED])], { 'a.kql': 'AppTraces | take 1' }),
      ),
    ).toHaveLength(1);
    expect(
      uncoveredRequirements(row, scratch([query('a', 'G7', 2, [])], { 'a.kql': RESERVED_KQL })),
    ).toHaveLength(1);
  });

  it('a row with several names needs every name, from one alert or several', () => {
    const row = rowOf('G12 internal errors');
    const errors = query('a', 'G12', 1, ['identity.internal_error']);
    const authz = query('b', 'G12', 1, ['tayzu.authz.errors']);
    const queries = {
      'a.kql': 'AppTraces | where Properties["event.name"] == "identity.internal_error"',
      'b.kql': 'AppMetrics | where Name == "tayzu.authz.errors"',
    };
    const fiveMinutes = { window: 'PT5M' };
    expect(uncoveredRequirements(row, scratch([{ ...errors, ...fiveMinutes }], queries))).toEqual([
      'tayzu.authz.errors',
    ]);
    expect(
      uncoveredRequirements(
        row,
        scratch(
          [
            { ...errors, ...fiveMinutes },
            { ...authz, ...fiveMinutes },
          ],
          queries,
        ),
      ),
    ).toEqual([]);
  });

  it('an attribute value of a row must be a quoted literal of the query', () => {
    const row = rowOf('G8 invitation consume conflict');
    const names = [
      'catalog.security.invitation_acceptance_denied',
      'tayzu.identity.invitation.denial_reason',
    ];
    const base = `AppTraces\n| where Properties["event.name"] == "${names[0] ?? ''}"\n| where tostring(Properties["${names[1] ?? ''}"]) == `;
    expect(
      uncoveredRequirements(
        row,
        scratch([query('a', 'G8', 2, names)], { 'a.kql': `${base}"consume_conflict"` }),
      ),
    ).toEqual([]);
    expect(
      uncoveredRequirements(
        row,
        scratch([query('a', 'G8', 2, names)], { 'a.kql': `${base}"expired"` }),
      ),
    ).toHaveLength(1);
  });

  it('either name of an "A / B" row is enough', () => {
    const row = rowOf('G10 warning failed');
    const names = [
      'tayzu.identity.org_deletion_warnings',
      'tayzu.identity.org_deletion_warning.outcome',
    ];
    const kql = `AppMetrics\n| where Name == "${names[0] ?? ''}" and tostring(Properties["${names[1] ?? ''}"]) == "failed"`;
    expect(
      uncoveredRequirements(row, scratch([query('a', 'G10', 1, names)], { 'a.kql': kql })),
    ).toEqual([]);
  });

  it('the orphan-marker row is an "any" on the D19 event, at Sev 1 (Q96)', () => {
    const row = rowOf('G10 orphan marker');
    const kql = `AppTraces\n| where tostring(Properties["event.name"]) == "${ORPHAN_MARKER_EVENT}"\n| summarize Orphans = count()`;
    expect(
      uncoveredRequirements(
        row,
        scratch([query('a', 'G10', 1, [ORPHAN_MARKER_EVENT])], { 'a.kql': kql }),
      ),
    ).toEqual([]);
    expect(
      uncoveredRequirements(
        row,
        scratch([query('a', 'G10', 2, [ORPHAN_MARKER_EVENT])], { 'a.kql': kql }),
      ),
    ).toHaveLength(1);
    expect(
      uncoveredRequirements(
        row,
        scratch([query('a', 'G10', 1, ['catalog.audit.org_deletion_marker_seen'])], {
          'a.kql':
            'AppTraces\n| where tostring(Properties["event.name"]) == "catalog.audit.org_deletion_marker_seen"',
        }),
      ),
      'the old marker_seen join does not cover the row',
    ).toHaveLength(1);
  });

  it.each([
    { text: 'ago(2d)', matches: true },
    { text: 'ago( 48h )', matches: true },
    { text: 'ago(7d)', matches: false },
    { text: 'ago(12d)', matches: false },
  ])('the 2-day baseline rule reads $text as $matches', ({ text, matches }) => {
    expect(BASELINE_2D.test(text)).toBe(matches);
  });

  it.each([
    { literal: '15m', seconds: 900 },
    { literal: '26h', seconds: 93_600 },
    { literal: '2d', seconds: 172_800 },
    { literal: '1.5hours', seconds: 5_400 },
    { literal: '3days', seconds: 259_200 },
    { literal: '30sec', seconds: 30 },
    { literal: 'lookback', seconds: null },
    { literal: '2 d', seconds: null },
  ])('reads the timespan $literal as $seconds seconds', ({ literal, seconds }) => {
    expect(timespanSeconds(literal)).toBe(seconds);
  });

  it('strips comments and string literals before reading timespans', () => {
    expect(stripKql('AppTraces // ago(15d)\n| where Message == "15d"')).toBe(
      'AppTraces \n| where Message == ""',
    );
    expect(stripKql("T | where x == 'a\\'b' | where y == @\"c\\\"", true)).toBe(
      "T | where x == 'a\\'b' | where y == @\"c\\\"",
    );
  });

  it.each([
    { label: 'ago(15d)', text: 'AppTraces | where TimeGenerated > ago(15d)', problem: '15d' },
    { label: 'ago(3days)', text: 'AppTraces | where TimeGenerated > ago(3days)', problem: '3days' },
    { label: 'now() - 15d', text: 'AppTraces | where TimeGenerated > now() - 15d', problem: '15d' },
    {
      label: 'a let-bound lookback',
      text: 'let lookback = 15d;\nAppTraces | where TimeGenerated > ago(lookback)',
      problem: '15d',
    },
    {
      label: 'ago of a name',
      text: 'let lookback = 1h;\nAppTraces | where TimeGenerated > ago(lookback)',
      problem: 'ago(lookback) is not a single timespan literal',
    },
    {
      label: 'ago beyond the rule time range',
      text: 'AppTraces | where TimeGenerated > ago(1h)',
      problem: "beyond the rule's query time range",
    },
  ])('refuses a query with $label', ({ text, problem }) => {
    const problems = lookbackProblems('a', text, 900);
    expect(
      problems.some((line) => line.includes(problem) && line.includes('alert "a"')),
      problems.join('\n'),
    ).toBe(true);
  });

  it('passes lookbacks within two days and within the rule time range, and ignores comments and strings', () => {
    const csp = [
      '// a spike over the previous two days (Q97); not ago(7d)',
      'let current = AppMetrics | where TimeGenerated > ago(1h) | where Name == "15d";',
      'AppMetrics | where TimeGenerated between (ago(2d) .. ago(1h)) | summarize by bin(TimeGenerated, 1h)',
    ].join('\n');
    expect(lookbackProblems('a', csp, 172_800)).toEqual([]);
    expect(lookbackProblems('a', 'AppTraces | where TimeGenerated > ago(26h)', 172_800)).toEqual(
      [],
    );
    expect(lookbackProblems('a', RESERVED_KQL, 900)).toEqual([]);
  });

  it('reads the query time range from the override, else the window', () => {
    const [plain, overridden] = scratch([
      query('a', 'D8', 3, []),
      { ...query('b', 'D8', 3, []), query_time_range_override: 'P2D' },
    ]).alerts;
    expect(plain && queryTimeRange(plain)).toBe(900);
    expect(overridden && queryTimeRange(overridden)).toBe(172_800);
  });

  it('reads the actor attribute from the auth contract', () => {
    expect(ACTOR_ATTRIBUTE).toBe('tayzu.actor.id');
  });

  const ACTOR_KQL = (last: string): string =>
    [
      '// G13: repeated rejected switches for one actor in the window (Q98)',
      'AppTraces',
      '| where tostring(Properties["event.name"]) == "auth.security.active_organization_rejected"',
      `| summarize Rejections = count() by Actor = tostring(Properties["${ACTOR_ATTRIBUTE}"])`,
      '| where Rejections >= 5',
      last,
    ].join('\n');

  it.each([
    { label: 'a count of actors', last: '| summarize Actors = count()' },
    { label: 'a distinct count', last: '| summarize Actors = dcount(Actor)' },
    { label: 'the count operator', last: '| count' },
  ])('passes a G13 query that ends with $label', ({ last }) => {
    expect(actorGroupingProblems('a', ACTOR_KQL(last), ACTOR_ATTRIBUTE)).toEqual([]);
  });

  it.each([
    { label: 'returns the actor rows', text: ACTOR_KQL(''), problem: 'not a count' },
    {
      label: 'groups the result by actor',
      text: ACTOR_KQL('| summarize count() by Actor'),
      problem: 'not a count',
    },
    {
      label: 'collects the actor ids',
      text: ACTOR_KQL('| summarize Actors = make_set(Actor)'),
      problem: 'not a count',
    },
    {
      label: 'projects the actor',
      text: ACTOR_KQL('| project Actor'),
      problem: 'not a count',
    },
    {
      label: 'never groups by actor',
      text: 'AppTraces\n| where tostring(Properties["event.name"]) == "auth.security.active_organization_rejected"\n| summarize Rejections = count()',
      problem: `no summarize groups by ${ACTOR_ATTRIBUTE}`,
    },
    {
      label: 'names the actor only in a comment',
      text: `// by ${ACTOR_ATTRIBUTE}\nAppTraces\n| summarize Rejections = count()`,
      problem: `no summarize groups by ${ACTOR_ATTRIBUTE}`,
    },
  ])('refuses a G13 query that $label', ({ text, problem }) => {
    const problems = actorGroupingProblems('a', text, ACTOR_ATTRIBUTE);
    expect(
      problems.some((line) => line.includes(problem) && line.includes('alert "a"')),
      problems.join('\n'),
    ).toBe(true);
  });

  it('platform health needs each resource metric in its namespace, compared case-insensitively', () => {
    const row = rowOf('Platform health');
    const all = scratch(
      [
        metricAlert('a', 'Microsoft.App/containerApps', 'RestartCount'),
        query('b', 'Platform', 2, []),
        metricAlert('c', 'microsoft.dbforpostgresql/flexibleservers', 'cpu_percent'),
        metricAlert('d', 'Microsoft.DBforPostgreSQL/flexibleServers', 'storage_percent'),
        metricAlert('e', 'Microsoft.DBforPostgreSQL/flexibleServers', 'connections_failed'),
        metricAlert('f', 'Microsoft.KeyVault/vaults', 'Availability'),
        metricAlert('g', 'Microsoft.KeyVault/vaults', 'ServiceApiResult'),
        metricAlert('h', 'Microsoft.Cdn/profiles', 'OriginHealthPercentage'),
      ],
      { 'b.kql': 'ContainerAppSystemLogs\n| where Reason == "RevisionProvisioning"' },
    );
    expect(uncoveredRequirements(row, all)).toEqual([]);
    const wrongNamespace = scratch([metricAlert('a', 'Microsoft.KeyVault/vaults', 'RestartCount')]);
    expect(uncoveredRequirements(row, wrongNamespace)).toContain('API revision restarts');
  });

  it('the job rows need an alert that names the job; the collector rows an alert of the gate and severity', () => {
    const job = rowOf('G10 warning job');
    const execution = {
      ...metricAlert('a', 'Microsoft.App/jobs', 'Executions'),
      gate: 'G10',
      severity: 1,
    };
    expect(uncoveredRequirements(job, scratch([execution]))).toHaveLength(1);
    expect(
      uncoveredRequirements(job, scratch([{ ...execution, job: 'tayzu-purge-warning' }])),
    ).toEqual([]);
    const check = rowOf('G10 orphan-marker check job');
    expect(
      uncoveredRequirements(check, scratch([{ ...execution, job: 'tayzu-purge-warning' }])),
      'the warning job does not cover the check job',
    ).toHaveLength(1);
    expect(
      uncoveredRequirements(check, scratch([{ ...execution, job: ORPHAN_CHECK_JOB }])),
    ).toEqual([]);
    const queue = rowOf('Q44 collector queue');
    const collector = {
      ...metricAlert('b', 'Microsoft.App/containerApps', 'Replicas'),
      gate: 'Q44',
      severity: 1,
    };
    expect(uncoveredRequirements(queue, scratch([collector]))).toHaveLength(1);
    expect(uncoveredRequirements(queue, scratch([{ ...collector, severity: 2 }]))).toEqual([]);
  });

  it.each([
    { value: 'PT5M', seconds: 300 },
    { value: 'PT15M', seconds: 900 },
    { value: 'PT1H', seconds: 3_600 },
    { value: 'P1D', seconds: 86_400 },
    { value: 'P2D', seconds: 172_800 },
    { value: 'PT', seconds: null },
    { value: '15m', seconds: null },
    { value: 15, seconds: null },
  ])('reads $value as $seconds seconds', ({ value, seconds }) => {
    expect(durationSeconds(value)).toBe(seconds);
  });

  it('passes alerts with every setting', () => {
    const [scheduled, platform] = scratch([
      query('a', 'G7', 2, [RESERVED]),
      metricAlert('b', 'Microsoft.KeyVault/vaults', 'Availability'),
    ]).alerts;
    expect(scheduled && alertSettingsProblems(scheduled)).toEqual([]);
    expect(platform && alertSettingsProblems(platform)).toEqual([]);
  });

  it.each([
    { label: 'no action group', change: { action_group: undefined }, problem: 'action_group' },
    { label: 'another action group', change: { action_group: 'owner' }, problem: 'action_group' },
    { label: 'a gate outside the table', change: { gate: 'G99' }, problem: 'gate "G99"' },
    { label: 'no frequency', change: { frequency: undefined }, problem: 'frequency must be' },
    { label: 'no window', change: { window: undefined }, problem: 'window must be' },
    {
      label: 'a window shorter than the frequency',
      change: { frequency: 'PT15M', window: 'PT5M' },
      problem: 'shorter than frequency',
    },
    {
      label: 'a frequency metric alerts do not accept',
      change: { frequency: 'PT10M' },
      problem: 'frequency PT10M is not accepted',
    },
    {
      label: 'a window metric alerts do not accept',
      change: { window: 'P2D' },
      problem: 'window P2D is not accepted',
    },
  ])('reports a metric alert with $label', ({ change, problem }) => {
    const [alert] = scratch([
      { ...metricAlert('a', 'Microsoft.KeyVault/vaults', 'Availability'), ...change },
    ]).alerts;
    const problems = alert === undefined ? [] : alertSettingsProblems(alert);
    expect(
      problems.some((line) => line.includes(problem) && line.includes('alert "a"')),
      problems.join('\n'),
    ).toBe(true);
  });

  it('reports a scheduled query with a window the provider does not accept', () => {
    const [alert] = scratch([{ ...query('a', 'G7', 2, [RESERVED]), window: 'P15D' }]).alerts;
    const problems = alert === undefined ? [] : alertSettingsProblems(alert);
    expect(problems.join('\n')).toContain('window P15D is not accepted');
  });

  it.each([
    { override: 'P2D', problem: null },
    { override: 'PT15M', problem: null },
    { override: 'P15D', problem: 'query_time_range_override P15D is not accepted' },
    { override: 'PT5M', problem: 'query_time_range_override PT5M is shorter than window' },
    { override: '2d', problem: 'query_time_range_override 2d is not accepted' },
  ])('checks a query_time_range_override of $override', ({ override, problem }) => {
    const [alert] = scratch([
      { ...query('a', 'D8', 3, []), query_time_range_override: override },
    ]).alerts;
    const problems = alert === undefined ? ['no alert'] : alertSettingsProblems(alert);
    if (problem === null) expect(problems).toEqual([]);
    else expect(problems.join('\n')).toContain(problem);
  });

  it('refuses a query_time_range_override on a metric alert', () => {
    const [alert] = scratch([
      {
        ...metricAlert('a', 'Microsoft.KeyVault/vaults', 'Availability'),
        query_time_range_override: 'P1D',
      },
    ]).alerts;
    const problems = alert === undefined ? [] : alertSettingsProblems(alert);
    expect(problems.join('\n')).toContain(
      'query_time_range_override is for scheduled queries only',
    );
  });

  it('reports a log event read outside AppTraces or without Properties["event.name"] (Q95), and a metric read outside AppMetrics', () => {
    const directory = scratch(
      [
        query('a', 'G7', 2, [RESERVED]),
        query('b', 'G7', 2, [RESERVED]),
        query('c', 'G7', 2, ['tayzu.catalog.context.rejections']),
        query('d', 'G7', 2, [RESERVED]),
      ],
      {
        'a.kql': `AppMetrics | where Name == "${RESERVED}"`,
        'b.kql': `AppTraces | where Message == "${RESERVED}"`,
        'c.kql': 'AppTraces | where Name == "tayzu.catalog.context.rejections"',
        'd.kql': RESERVED_KQL,
      },
    );
    const problems = signalTableProblems(directory);
    expect(problems.filter((line) => line.includes('alert "a"'))).toHaveLength(1);
    expect(problems.filter((line) => line.includes('alert "b"'))).toHaveLength(1);
    expect(problems.filter((line) => line.includes('alert "c"'))).toHaveLength(1);
    expect(problems.filter((line) => line.includes('alert "d"'))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------
// 046 task 8.6: job-run alerts (design D11, D12, D19, G10, H2, N16; Q96, Q97, Q100).
// ---------------------------------------------------------------------------------------

describe('infra: Job-run alerts (046 D11, G10, H2, N16, task 8.6)', () => {
  it.each(Object.entries(JOB_SCRIPTS))(
    'infra/workloads.json names the %s job by its package script',
    (_key, script) => {
      expect(
        jobNameOf(readWorkloadJobs(), script),
        `the one job of infra/workloads.json whose script is "${script}" (D6, D19)`,
      ).toBeDefined();
    },
  );

  it('every "job" of an alert is a job of infra/workloads.json', () => {
    expect(jobReferenceProblems(realAlerts(), readWorkloadJobs())).toEqual([]);
  });

  it.each(JOB_RULES.map((rule) => [rule.id, rule] as const))(
    'rule "%s" has an alert of its gate and severity on the job by its manifest name',
    (_id, rule: JobRule) => {
      expect(
        jobRuleProblems(rule, realAlerts(), readWorkloadJobs()),
        `rule "${rule.id}" (gate ${rule.gate}, Sev ${String(rule.severity)})`,
      ).toEqual([]);
    },
  );
});

describe('infra: the job-run alert check is not vacuous (self-test, 046 task 8.6)', () => {
  /** Job names that differ from the real ones: the check reads them from the jobs map. */
  const JOBS: ReadonlyMap<string, string> = new Map([
    ['job-purge', JOB_SCRIPTS.purge],
    ['job-purge-warning', JOB_SCRIPTS.warning],
    ['job-check', JOB_SCRIPTS.orphanCheck],
    ['job-prune', JOB_SCRIPTS.prune],
    ['job-migrate', 'db:migrate'],
  ]);

  type Scratch = {
    alerts: Record<string, unknown>[];
    queries: Record<string, string>;
    jobs: ReadonlyMap<string, string>;
  };

  const directoryOf = ({ alerts, queries }: Scratch): AlertsDirectory => {
    const parsed = parseAlertsManifest(JSON.stringify({ alerts }));
    expect(parsed.problems, 'the scratch manifest is well formed').toEqual([]);
    return {
      alerts: parsed.alerts,
      problems: parsed.problems,
      kqlFiles: Object.keys(queries).sort(),
      queries: new Map(Object.entries(queries)),
    };
  };

  const scheduled = (
    name: string,
    gate: string,
    severity: number,
    job: string,
    missedRun: boolean,
    signals: readonly string[] = [],
  ) => ({
    name,
    gate,
    severity,
    kind: 'scheduled_query',
    query: `${name}.kql`,
    frequency: missedRun ? 'PT1H' : 'PT5M',
    window: missedRun ? 'P2D' : 'PT15M',
    operator: missedRun ? 'LessThan' : 'GreaterThan',
    threshold: missedRun ? 1 : 0,
    job,
    action_group: ACTION_GROUP,
    signals,
  });

  const executionMissedRun = (job: string): string =>
    `ContainerAppSystemLogs\n| where TimeGenerated > ago(26h)\n| where JobName == "${job}"\n| where Reason == "Completed"\n| summarize Succeeded = count()`;
  const executionFailed = (job: string): string =>
    `ContainerAppSystemLogs\n| where JobName == "${job}"\n| where Reason in ("Failed")\n| summarize Failed = count()`;
  const eventQuery = (event: string, missedRun: boolean): string =>
    `AppTraces\n${missedRun ? '| where TimeGenerated > ago(26h)\n' : ''}| where tostring(Properties["event.name"]) == "${event}"\n| summarize Runs = count()`;
  const CAPPED_KQL = `AppMetrics\n| where Name == "${PRUNE_RUNS.metric}"\n| where tostring(Properties["${PRUNE_RUNS.attribute}"]) == "${PRUNE_RUNS.value}"\n| summarize Capped = sum(Sum)`;

  /** A manifest that meets every rule, the purge job's through a metric alert. */
  const compliant = (): Scratch => ({
    alerts: [
      scheduled('w-missed', 'G10', 1, 'job-purge-warning', true),
      scheduled('w-failed', 'G10', 1, 'job-purge-warning', false),
      {
        name: 'p-failed',
        gate: 'H2',
        severity: 1,
        kind: 'metric',
        metric_namespace: 'Microsoft.App/jobs',
        metric_name: 'Executions',
        resource: 'job-purge',
        dimensions: [{ name: 'state', operator: 'Include', values: ['Failed'] }],
        frequency: 'PT5M',
        window: 'PT15M',
        aggregation: 'Total',
        operator: 'GreaterThan',
        threshold: 0,
        job: 'job-purge',
        action_group: ACTION_GROUP,
        signals: [],
      },
      scheduled('c-missed', 'G10', 1, 'job-check', true),
      scheduled('c-failed', 'G10', 1, 'job-check', false),
      scheduled('r-missed', '048-Q41', 2, 'job-prune', true, [PRUNE_COMPLETED]),
      scheduled('r-failed', '048-Q41', 2, 'job-prune', false, [PRUNE_FAILED]),
      scheduled('r-capped', 'N16', 2, 'job-prune', false, [
        PRUNE_RUNS.metric,
        PRUNE_RUNS.attribute,
      ]),
    ],
    queries: {
      'w-missed.kql': executionMissedRun('job-purge-warning'),
      'w-failed.kql': executionFailed('job-purge-warning'),
      'c-missed.kql': executionMissedRun('job-check'),
      'c-failed.kql': executionFailed('job-check'),
      'r-missed.kql': eventQuery(PRUNE_COMPLETED, true),
      'r-failed.kql': eventQuery(PRUNE_FAILED, false),
      'r-capped.kql': CAPPED_KQL,
    },
    jobs: JOBS,
  });

  const withAlert = (scratch: Scratch, name: string, change: Record<string, unknown>): Scratch => ({
    ...scratch,
    alerts: scratch.alerts.map((alert) => (alert.name === name ? { ...alert, ...change } : alert)),
  });
  const withQuery = (scratch: Scratch, file: string, text: string): Scratch => ({
    ...scratch,
    queries: { ...scratch.queries, [file]: text },
  });
  const ruleOf = (prefix: string): JobRule => {
    const rule = JOB_RULES.find(({ id }) => id.startsWith(prefix));
    if (rule === undefined) throw new Error(`no rule "${prefix}" in JOB_RULES`);
    return rule;
  };

  it('the rules are the eight of the Verify clause, Sev 1 except the prune rules (Sev 2)', () => {
    expect(JOB_RULES.map(({ job, check }) => `${job} ${check.kind}`)).toEqual([
      'warning execution-missed-run',
      'warning execution-failed',
      'purge execution-failed',
      'orphanCheck execution-missed-run',
      'orphanCheck execution-failed',
      'prune event-missed-run',
      'prune event-any',
      'prune metric-any',
    ]);
    expect(JOB_RULES.map(({ gate, severity }) => `${gate}/${String(severity)}`)).toEqual([
      'G10/1',
      'G10/1',
      'H2/1',
      'G10/1',
      'G10/1',
      '048-Q41/2',
      '048-Q41/2',
      'N16/2',
    ]);
    expect(new Set(JOB_RULES.map(({ id }) => id)).size).toBe(JOB_RULES.length);
  });

  it('reads the job names from the jobs map, by package script, and refuses an ambiguous script', () => {
    expect(jobNameOf(JOBS, JOB_SCRIPTS.purge)).toBe('job-purge');
    expect(jobNameOf(JOBS, JOB_SCRIPTS.warning)).toBe('job-purge-warning');
    expect(jobNameOf(JOBS, 'identity:unknown')).toBeUndefined();
    const twice = new Map([...JOBS, ['job-purge-2', JOB_SCRIPTS.purge]]);
    expect(jobNameOf(twice, JOB_SCRIPTS.purge)).toBeUndefined();
  });

  it('parses the jobs of a workloads.json text and refuses __proto__, constructor and prototype at any depth', () => {
    const jobs = parseWorkloadJobs(
      JSON.stringify({ jobs: { a: { script: 'x:y' }, b: {} }, apps: {} }),
    );
    expect([...jobs]).toEqual([
      ['a', 'x:y'],
      ['b', ''],
    ]);
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      expect(() =>
        parseWorkloadJobs(`{"jobs":{"a":{"script":"x:y","env":[{"${key}":{}}]}}}`),
      ).toThrow(key);
    }
    expect(() => parseWorkloadJobs('{"apps":{}}')).toThrow('no jobs object');
  });

  it('passes a manifest that meets every rule, the purge job through a metric alert', () => {
    const scratch = compliant();
    const directory = directoryOf(scratch);
    expect(JOB_RULES.flatMap((rule) => jobRuleProblems(rule, directory, scratch.jobs))).toEqual([]);
    expect(jobReferenceProblems(directory, scratch.jobs)).toEqual([]);
  });

  it('reports a "job" that is not a job of the jobs map, naming the alert', () => {
    const scratch = withAlert(compliant(), 'w-failed', { job: 'tayzu-unknown' });
    expect(jobReferenceProblems(directoryOf(scratch), scratch.jobs)).toEqual([
      'alert "w-failed": "job" "tayzu-unknown" is not a job of infra/workloads.json',
    ]);
  });

  const MUTATIONS: readonly {
    readonly label: string;
    readonly rule: string;
    readonly mutate: (scratch: Scratch) => Scratch;
    readonly problem: string;
  }[] = [
    {
      label: 'the orphan-marker check job missing from workloads.json (until task 10a.4)',
      rule: 'orphan-marker check job: missed run',
      mutate: (s) => ({
        ...s,
        jobs: new Map([...s.jobs].filter(([name]) => name !== 'job-check')),
      }),
      problem: `no single job whose script is "${JOB_SCRIPTS.orphanCheck}"`,
    },
    {
      label: 'a missed run over 24 hours',
      rule: 'warning job: missed run',
      mutate: (s) =>
        withQuery(s, 'w-missed.kql', executionMissedRun('job-purge-warning').replace('26h', '24h')),
      problem: 'does not filter TimeGenerated > ago(26h)',
    },
    {
      label: 'ago(26h) only in a comment',
      rule: 'warning job: missed run',
      mutate: (s) =>
        withQuery(
          s,
          'w-missed.kql',
          `// TimeGenerated > ago(26h)\n${executionMissedRun('job-purge-warning').replace('| where TimeGenerated > ago(26h)\n', '')}`,
        ),
      problem: 'does not filter TimeGenerated > ago(26h)',
    },
    {
      label: 'a missed run with a P1D window',
      rule: 'orphan-marker check job: missed run',
      mutate: (s) => withAlert(s, 'c-missed', { window: 'P1D' }),
      problem: 'is not P2D',
    },
    {
      label: 'a missed run with a GreaterThan operator',
      rule: 'warning job: missed run',
      mutate: (s) => withAlert(s, 'w-missed', { operator: 'GreaterThan', threshold: 0 }),
      problem: 'no alert with "job": "job-purge-warning" and a LessThan operator',
    },
    {
      label: 'a missed run that fires on one success',
      rule: 'warning job: missed run',
      mutate: (s) => withAlert(s, 'w-missed', { threshold: 2 }),
      problem: 'operator LessThan with threshold 2',
    },
    {
      label: 'an alert without "job"',
      rule: 'orphan-marker check job: failed',
      mutate: (s) => withAlert(s, 'c-failed', { job: undefined }),
      problem: 'no alert with "job": "job-check" and a GreaterThan operator',
    },
    {
      label: 'a prefix match on the job name',
      rule: 'warning job: failed',
      mutate: (s) =>
        withQuery(
          s,
          'w-failed.kql',
          executionFailed('job-purge-warning').replace(
            'JobName == "job-purge-warning"',
            'JobName startswith "job-purge"',
          ),
        ),
      problem: 'does not match JobName exactly to "job-purge-warning"',
    },
    {
      label: 'another job quoted in the query',
      rule: 'orphan-marker check job: failed',
      mutate: (s) =>
        withQuery(
          s,
          'c-failed.kql',
          executionFailed('job-check').replace(
            'JobName == "job-check"',
            'JobName in ("job-check", "job-purge")',
          ),
        ),
      problem: 'quotes another job of infra/workloads.json (job-purge)',
    },
    {
      label: 'no execution status filter',
      rule: 'warning job: failed',
      mutate: (s) =>
        withQuery(
          s,
          'w-failed.kql',
          executionFailed('job-purge-warning').replace('| where Reason in ("Failed")\n', ''),
        ),
      problem: 'filters no execution status',
    },
    {
      label: 'the legacy ContainerAppSystemLogs_CL table',
      rule: 'warning job: failed',
      mutate: (s) =>
        withQuery(
          s,
          'w-failed.kql',
          executionFailed('job-purge-warning').replace(
            'ContainerAppSystemLogs',
            'ContainerAppSystemLogs_CL',
          ),
        ),
      problem: 'does not read ContainerAppSystemLogs',
    },
    {
      label: 'a lookback beyond two days',
      rule: 'warning job: failed',
      mutate: (s) =>
        withQuery(
          s,
          'w-failed.kql',
          `ContainerAppSystemLogs\n| where TimeGenerated > ago(15d)\n${executionFailed('job-purge-warning').replace('ContainerAppSystemLogs\n', '')}`,
        ),
      problem: 'beyond the two days',
    },
    {
      label: 'a Sev 2 failed execution',
      rule: 'warning job: failed',
      mutate: (s) => withAlert(s, 'w-failed', { severity: 2 }),
      problem: 'severity 2, expected 1',
    },
    {
      label: 'the purge rule on gate G10',
      rule: 'purge job: failed',
      mutate: (s) => withAlert(s, 'p-failed', { gate: 'G10' }),
      problem: 'gate G10, expected H2',
    },
    {
      label: 'a job metric alert scoped to another job',
      rule: 'purge job: failed',
      mutate: (s) => withAlert(s, 'p-failed', { resource: 'job-purge-warning' }),
      problem: 'not scoped to the job "job-purge"',
    },
    {
      label: 'a job metric alert without a state filter',
      rule: 'purge job: failed',
      mutate: (s) => withAlert(s, 'p-failed', { dimensions: [] }),
      problem: 'no state dimension filter',
    },
    {
      label: 'a job metric alert on another metric',
      rule: 'purge job: failed',
      mutate: (s) => withAlert(s, 'p-failed', { metric_name: 'RestartCount' }),
      problem: 'reads Microsoft.App/jobs Executions',
    },
    {
      label: 'a missed run as a metric alert',
      rule: 'warning job: missed run',
      mutate: (s) => ({
        ...s,
        alerts: s.alerts.map((alert) =>
          alert.name === 'w-missed'
            ? {
                ...(s.alerts.find(({ name }) => name === 'p-failed') ?? {}),
                name: 'w-missed',
                gate: 'G10',
                resource: 'job-purge-warning',
                job: 'job-purge-warning',
                operator: 'LessThan',
                threshold: 1,
              }
            : alert,
        ),
        queries: Object.fromEntries(
          Object.entries(s.queries).filter(([file]) => file !== 'w-missed.kql'),
        ),
      }),
      problem: 'this rule is a scheduled query',
    },
    {
      label: 'the prune missed run on the failed event',
      rule: 'prune job: missed run',
      mutate: (s) => withQuery(s, 'r-missed.kql', eventQuery(PRUNE_FAILED, true)),
      problem: `does not name ${PRUNE_COMPLETED}`,
    },
    {
      label: 'the prune missed run over 25 hours',
      rule: 'prune job: missed run',
      mutate: (s) =>
        withQuery(s, 'r-missed.kql', eventQuery(PRUNE_COMPLETED, true).replace('26h', '25h')),
      problem: 'does not filter TimeGenerated > ago(26h)',
    },
    {
      label: 'the prune failed event read from Message',
      rule: 'prune job: failed run',
      mutate: (s) =>
        withQuery(s, 'r-failed.kql', `AppTraces\n| where Message == "${PRUNE_FAILED}"\n| count`),
      problem: 'Properties["event.name"]',
    },
    {
      label: 'the prune failed event missing from signals',
      rule: 'prune job: failed run',
      mutate: (s) => withAlert(s, 'r-failed', { signals: [] }),
      problem: `signals do not list ${PRUNE_FAILED}`,
    },
    {
      label: 'a Sev 1 prune rule',
      rule: 'prune job: failed run',
      mutate: (s) => withAlert(s, 'r-failed', { severity: 1 }),
      problem: 'severity 1, expected 2',
    },
    {
      label: 'the capped rule on gate 048-Q41',
      rule: 'prune job: capped run',
      mutate: (s) => withAlert(s, 'r-capped', { gate: '048-Q41' }),
      problem: 'gate 048-Q41, expected N16',
    },
    {
      label: 'the capped rule reading the latest cumulative value',
      rule: 'prune job: capped run',
      mutate: (s) => withQuery(s, 'r-capped.kql', CAPPED_KQL.replace('sum(Sum)', 'max(Sum)')),
      problem: 'sum(Sum), Q100',
    },
    {
      label: 'the capped rule on the completed outcome',
      rule: 'prune job: capped run',
      mutate: (s) =>
        withQuery(s, 'r-capped.kql', CAPPED_KQL.replace(`"${PRUNE_RUNS.value}"`, '"completed"')),
      problem: `does not hold "${PRUNE_RUNS.value}"`,
    },
    {
      label: 'the capped rule without its outcome attribute',
      rule: 'prune job: capped run',
      mutate: (s) =>
        withQuery(
          s,
          'r-capped.kql',
          CAPPED_KQL.replace(`Properties["${PRUNE_RUNS.attribute}"]`, 'Properties["outcome"]'),
        ),
      problem: `does not read Properties["${PRUNE_RUNS.attribute}"]`,
    },
  ];

  it.each(MUTATIONS)('reports $label', ({ rule, mutate, problem }) => {
    const scratch = mutate(compliant());
    const problems = jobRuleProblems(ruleOf(rule), directoryOf(scratch), scratch.jobs);
    expect(
      problems.some((line) => line.includes(problem)),
      `expected a problem containing ${JSON.stringify(problem)}, got:\n${problems.join('\n')}`,
    ).toBe(true);
  });
});

describe('infra: A collector outage is detected (046 D11, Q44, Q56, task 8.7)', () => {
  it('infra/workloads.json names the collector app and the API app, each with its OTEL_SERVICE_NAME', () => {
    const targets = collectorTargets(readWorkloadApps());
    expect(targets.collectorApp).toBe(COLLECTOR_APP);
    expect(targets.apiApp).toBe(API_APP);
    expect(targets.apiService, "the API's service.name").not.toBe(targets.collectorService);
  });

  it.each(COLLECTOR_RULES.map((rule) => [rule.id, rule] as const))(
    'rule "%s" has an alert of gate Q44 and its severity',
    (_id, rule: CollectorRule) => {
      expect(
        collectorRuleProblems(rule, realAlerts(), collectorTargets(readWorkloadApps())),
        `rule "${rule.id}" (gate ${rule.gate}, Sev ${String(rule.severity)})`,
      ).toEqual([]);
    },
  );

  it('no rule in infra/alerts/alerts.json or any .kql names an otelcol_processor_refused_* metric (Q56)', () => {
    const directory = realAlerts();
    expect(
      processorRefusedProblems(readFileSync(MANIFEST_PATH, 'utf8'), directory.queries),
    ).toEqual([]);
    expect(
      TELEMETRY_ALLOWLIST.map(({ name }) => name).filter((name) =>
        /otelcol_processor_refused/i.test(name),
      ),
      'allowlisted otelcol_processor_refused_* names',
    ).toEqual([]);
  });
});

describe('infra: the collector loss check is not vacuous (self-test, 046 task 8.7)', () => {
  /** Names that differ from the real ones: the check reads them from the targets. */
  const TARGETS: CollectorTargets = {
    collectorApp: 'app-collector',
    collectorService: 'svc-collector',
    apiApp: 'app-api',
    apiService: 'svc-api',
  };

  type Scratch = { alerts: Record<string, unknown>[]; queries: Record<string, string> };

  const manifestOf = ({ alerts }: Scratch): string => JSON.stringify({ alerts });
  const directoryOf = (scratch: Scratch): AlertsDirectory => {
    const parsed = parseAlertsManifest(manifestOf(scratch));
    expect(parsed.problems, 'the scratch manifest is well formed').toEqual([]);
    return {
      alerts: parsed.alerts,
      problems: parsed.problems,
      kqlFiles: Object.keys(scratch.queries).sort(),
      queries: new Map(Object.entries(scratch.queries)),
    };
  };

  const metricAlert = (
    name: string,
    metric: string,
    operator: string,
    threshold: number,
    window: string,
  ) => ({
    name,
    gate: 'Q44',
    severity: 1,
    kind: 'metric',
    metric_namespace: 'Microsoft.App/containerApps',
    metric_name: metric,
    resource: 'app-collector',
    frequency: 'PT1M',
    window,
    aggregation: metric === 'Replicas' ? 'Maximum' : 'Total',
    operator,
    threshold,
    action_group: ACTION_GROUP,
    signals: [],
  });
  const queryAlert = (
    name: string,
    severity: number,
    operator: string,
    threshold: number,
    signals: readonly string[],
  ) => ({
    name,
    gate: 'Q44',
    severity,
    kind: 'scheduled_query',
    query: `${name}.kql`,
    frequency: 'PT5M',
    window: 'PT15M',
    operator,
    threshold,
    action_group: ACTION_GROUP,
    signals,
  });

  const SEND_KQL = `// send failures\nAppMetrics\n| where Name in (${SEND_FAILED_METRICS.map((name) => `"${name}"`).join(', ')})\n| summarize SendFailures = sum(Sum) by Name`;
  const QUEUE_KQL = `AppMetrics\n| where Name in ("${QUEUE_SIZE_METRIC}", "${QUEUE_CAPACITY_METRIC}")\n| summarize QueueSize = minif(Sum, Name == "${QUEUE_SIZE_METRIC}"), Capacity = maxif(Sum, Name == "${QUEUE_CAPACITY_METRIC}")\n| where Capacity > 0\n| project QueueFillPercent = 100.0 * QueueSize / Capacity`;
  const ABSENT_KQL = `union AppRequests, AppTraces, AppMetrics\n| where AppRoleName == "svc-api"\n| summarize ApiSignals = count()`;

  /** A manifest that meets every rule. */
  const compliant = (): Scratch => ({
    alerts: [
      metricAlert('c-down', 'Replicas', 'LessThan', 1, 'PT5M'),
      metricAlert('c-restarts', 'RestartCount', 'GreaterThan', 0, 'PT15M'),
      {
        ...metricAlert('api-restarts', 'RestartCount', 'GreaterThan', 3, 'PT15M'),
        gate: 'Platform',
        severity: 2,
        resource: 'app-api',
      },
      queryAlert('c-send', 1, 'GreaterThan', 0, SEND_FAILED_METRICS),
      queryAlert('c-queue', 2, 'GreaterThan', 80, [QUEUE_SIZE_METRIC, QUEUE_CAPACITY_METRIC]),
      queryAlert('api-absent', 1, 'LessThan', 1, []),
    ],
    queries: {
      'c-send.kql': SEND_KQL,
      'c-queue.kql': QUEUE_KQL,
      'api-absent.kql': ABSENT_KQL,
    },
  });

  const withAlert = (scratch: Scratch, name: string, change: Record<string, unknown>): Scratch => ({
    ...scratch,
    alerts: scratch.alerts.map((alert) => (alert.name === name ? { ...alert, ...change } : alert)),
  });
  const withQuery = (scratch: Scratch, file: string, text: string): Scratch => ({
    ...scratch,
    queries: { ...scratch.queries, [file]: text },
  });
  const ruleOf = (prefix: string): CollectorRule => {
    const rule = COLLECTOR_RULES.find(({ id }) => id.startsWith(prefix));
    if (rule === undefined) throw new Error(`no rule "${prefix}" in COLLECTOR_RULES`);
    return rule;
  };

  it('the rules are the five of the Verify clause, Sev 1 except the queue (Sev 2), all of gate Q44', () => {
    expect(COLLECTOR_RULES.map(({ check }) => check.kind)).toEqual([
      'app-metric',
      'app-metric',
      'send-failures',
      'queue',
      'api-absence',
    ]);
    expect(COLLECTOR_RULES.map(({ gate, severity }) => `${gate}/${String(severity)}`)).toEqual([
      'Q44/1',
      'Q44/1',
      'Q44/1',
      'Q44/2',
      'Q44/1',
    ]);
    expect(new Set(COLLECTOR_RULES.map(({ id }) => id)).size).toBe(COLLECTOR_RULES.length);
  });

  it('names the three send-failure metrics of D8 and the queue size and capacity, each allowlisted', () => {
    expect([...SEND_FAILED_METRICS]).toEqual([
      'otelcol_exporter_send_failed_spans',
      'otelcol_exporter_send_failed_log_records',
      'otelcol_exporter_send_failed_metric_points',
    ]);
    expect(QUEUE_SIZE_METRIC).toBe('otelcol_exporter_queue_size');
    expect(QUEUE_CAPACITY_METRIC).toBe('otelcol_exporter_queue_capacity');
    const allowlisted = new Set(TELEMETRY_ALLOWLIST.map(({ name }) => name));
    expect(
      [...SEND_FAILED_METRICS, QUEUE_SIZE_METRIC, QUEUE_CAPACITY_METRIC].filter(
        (name) => !allowlisted.has(name),
      ),
    ).toEqual([]);
  });

  it('reads each app and its OTEL_SERVICE_NAME from a workloads.json text, and refuses __proto__, constructor and prototype at any depth', () => {
    const apps = parseWorkloadApps(
      JSON.stringify({
        jobs: {},
        apps: {
          'app-api': { env: [{ name: 'OTEL_SERVICE_NAME', value: 'svc-api' }] },
          'app-collector': { env: [{ name: 'OTEL_SERVICE_NAME', value: 'svc-collector' }] },
          'app-bare': { env: [] },
        },
      }),
    );
    expect([...apps]).toEqual([
      ['app-api', 'svc-api'],
      ['app-collector', 'svc-collector'],
      ['app-bare', undefined],
    ]);
    expect(collectorTargets(apps, 'app-collector', 'app-api')).toEqual(TARGETS);
    expect(() => collectorTargets(apps, 'app-missing', 'app-api')).toThrow('no app app-missing');
    expect(() => collectorTargets(apps, 'app-collector', 'app-bare')).toThrow(
      'sets no OTEL_SERVICE_NAME',
    );
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      expect(() => parseWorkloadApps(`{"apps":{"a":{"env":[{"${key}":{}}]}}}`)).toThrow(key);
    }
    expect(() => parseWorkloadApps('{"jobs":{}}')).toThrow('no apps object');
  });

  it('passes a manifest that meets every rule and names no processor refusal', () => {
    const scratch = compliant();
    const directory = directoryOf(scratch);
    expect(
      COLLECTOR_RULES.flatMap((rule) => collectorRuleProblems(rule, directory, TARGETS)),
    ).toEqual([]);
    expect(processorRefusedProblems(manifestOf(scratch), directory.queries)).toEqual([]);
  });

  it('reports an otelcol_processor_refused_* name in the manifest or a query, but not in a comment (Q56)', () => {
    const scratch = withQuery(
      withAlert(compliant(), 'c-send', {
        signals: [...SEND_FAILED_METRICS, 'otelcol_processor_refused_spans'],
      }),
      'c-queue.kql',
      `// otelcol_processor_refused_log_records is not documented\nAppMetrics\n| where Name == "otelcol_processor_refused_metric_points"\n| count`,
    );
    expect(processorRefusedProblems(manifestOf(scratch), directoryOf(scratch).queries)).toEqual([
      'alerts.json names otelcol_processor_refused_spans, which is not documented (Q56)',
      'c-queue.kql names otelcol_processor_refused_metric_points, which is not documented (Q56)',
    ]);
  });

  const MUTATIONS: readonly {
    readonly label: string;
    readonly rule: string;
    readonly mutate: (scratch: Scratch) => Scratch;
    readonly problem: string;
  }[] = [
    {
      label: 'no Replicas alert',
      rule: 'collector app not running',
      mutate: (s) => ({ ...s, alerts: s.alerts.filter(({ name }) => name !== 'c-down') }),
      problem: 'no metric alert on Replicas',
    },
    {
      label: 'a Sev 2 not-running alert',
      rule: 'collector app not running',
      mutate: (s) => withAlert(s, 'c-down', { severity: 2 }),
      problem: 'severity 2, expected 1',
    },
    {
      label: 'a not-running alert scoped to the API app',
      rule: 'collector app not running',
      mutate: (s) => withAlert(s, 'c-down', { resource: 'app-api' }),
      problem: 'is not the collector app "app-collector"',
    },
    {
      label: 'a not-running alert that fires on two replicas',
      rule: 'collector app not running',
      mutate: (s) => withAlert(s, 'c-down', { threshold: 2 }),
      problem: 'operator LessThan with threshold 2',
    },
    {
      label: 'a not-running alert in another namespace',
      rule: 'collector app not running',
      mutate: (s) => withAlert(s, 'c-down', { metric_namespace: 'Microsoft.App/jobs' }),
      problem: 'does not read Microsoft.App/containerApps Replicas',
    },
    {
      label: 'a not-running alert with a one-hour window',
      rule: 'collector app not running',
      mutate: (s) => withAlert(s, 'c-down', { window: 'PT1H' }),
      problem: 'the window is longer than PT15M',
    },
    {
      label: 'the collector restart alert removed (only the API one left)',
      rule: 'collector app restarting',
      mutate: (s) => ({ ...s, alerts: s.alerts.filter(({ name }) => name !== 'c-restarts') }),
      problem: 'is not the collector app "app-collector"',
    },
    {
      label: 'a restart alert that tolerates three restarts',
      rule: 'collector app restarting',
      mutate: (s) => withAlert(s, 'c-restarts', { threshold: 3 }),
      problem: 'operator GreaterThan with threshold 3',
    },
    {
      label: 'a restart alert on gate Platform',
      rule: 'collector app restarting',
      mutate: (s) => withAlert(s, 'c-restarts', { gate: 'Platform' }),
      problem: 'gate Platform, expected Q44',
    },
    {
      label: 'no send-failure alert',
      rule: 'collector send failures',
      mutate: (s) => ({
        alerts: s.alerts.filter(({ name }) => name !== 'c-send'),
        queries: Object.fromEntries(
          Object.entries(s.queries).filter(([file]) => file !== 'c-send.kql'),
        ),
      }),
      problem: 'no alert names an otelcol_exporter_send_failed_* metric',
    },
    {
      label: 'a send-failure query without the log records',
      rule: 'collector send failures',
      mutate: (s) =>
        withQuery(
          s,
          'c-send.kql',
          SEND_KQL.replace('"otelcol_exporter_send_failed_log_records", ', ''),
        ),
      problem: 'does not name "otelcol_exporter_send_failed_log_records"',
    },
    {
      label: 'a send-failure name only in a comment',
      rule: 'collector send failures',
      mutate: (s) =>
        withQuery(
          s,
          'c-send.kql',
          `// "otelcol_exporter_send_failed_spans"\n${SEND_KQL.replace('"otelcol_exporter_send_failed_spans", ', '')}`,
        ),
      problem: 'does not name "otelcol_exporter_send_failed_spans"',
    },
    {
      label: 'a send-failure name missing from signals',
      rule: 'collector send failures',
      mutate: (s) => withAlert(s, 'c-send', { signals: SEND_FAILED_METRICS.slice(0, 2) }),
      problem: 'signals do not list otelcol_exporter_send_failed_metric_points',
    },
    {
      label: 'a send-failure query reading the latest cumulative value',
      rule: 'collector send failures',
      mutate: (s) => withQuery(s, 'c-send.kql', SEND_KQL.replace('sum(Sum)', 'max(Sum)')),
      problem: 'sum(Sum), Q100',
    },
    {
      label: 'a send-failure query outside AppMetrics',
      rule: 'collector send failures',
      mutate: (s) => withQuery(s, 'c-send.kql', SEND_KQL.replace('AppMetrics', 'AppTraces')),
      problem: 'does not read AppMetrics',
    },
    {
      label: 'a Sev 2 send-failure alert',
      rule: 'collector send failures',
      mutate: (s) => withAlert(s, 'c-send', { severity: 2 }),
      problem: 'severity 2, expected 1',
    },
    {
      label: 'a send-failure alert over one hour',
      rule: 'collector send failures',
      mutate: (s) => withAlert(s, 'c-send', { window: 'PT1H' }),
      problem: 'is not PT15M',
    },
    {
      label: 'a send-failure alert that tolerates five failures',
      rule: 'collector send failures',
      mutate: (s) => withAlert(s, 'c-send', { threshold: 5 }),
      problem: 'operator GreaterThan with threshold 5',
    },
    {
      label: 'a Sev 1 queue alert',
      rule: 'collector queue',
      mutate: (s) => withAlert(s, 'c-queue', { severity: 1 }),
      problem: 'severity 1, expected 2',
    },
    {
      label: 'a queue query not read against the capacity',
      rule: 'collector queue',
      mutate: (s) =>
        withAlert(
          withQuery(
            s,
            'c-queue.kql',
            `AppMetrics\n| where Name == "${QUEUE_SIZE_METRIC}"\n| summarize QueueSize = min(Sum)`,
          ),
          'c-queue',
          { signals: [QUEUE_SIZE_METRIC] },
        ),
      problem: `does not name "${QUEUE_CAPACITY_METRIC}"`,
    },
    {
      label: 'a queue alert below its threshold',
      rule: 'collector queue',
      mutate: (s) => withAlert(s, 'c-queue', { operator: 'LessThan' }),
      problem: 'is not GreaterThan or GreaterThanOrEqual',
    },
    {
      label: 'a queue alert on any queued item',
      rule: 'collector queue',
      mutate: (s) => withAlert(s, 'c-queue', { threshold: 0 }),
      problem: 'threshold 0 is not a number above zero',
    },
    {
      label: 'a queue alert with a P1D query time range',
      rule: 'collector queue',
      mutate: (s) => withAlert(s, 'c-queue', { query_time_range_override: 'P1D' }),
      problem: 'is not PT15M',
    },
    {
      label: 'no absence alert on the API',
      rule: 'API telemetry absent',
      mutate: (s) => withQuery(s, 'api-absent.kql', ABSENT_KQL.replace('"svc-api"', '"svc-web"')),
      problem: 'no scheduled query of gate Q44 names the API\'s service.name "svc-api"',
    },
    {
      label: 'an absence query on the API app name instead of its service.name',
      rule: 'API telemetry absent',
      mutate: (s) =>
        withQuery(
          s,
          'api-absent.kql',
          `${ABSENT_KQL.replace('"svc-api"', '"app-api"')}\n// "svc-api"`,
        ),
      problem: 'no scheduled query of gate Q44 names the API\'s service.name "svc-api"',
    },
    {
      label: 'an absence query by a prefix match',
      rule: 'API telemetry absent',
      mutate: (s) =>
        withQuery(
          s,
          'api-absent.kql',
          ABSENT_KQL.replace('AppRoleName == "svc-api"', 'AppRoleName startswith "svc-api"'),
        ),
      problem: `does not match the API's service.name "svc-api" exactly`,
    },
    {
      label: "an absence query on the collector's self-metrics",
      rule: 'API telemetry absent',
      mutate: (s) =>
        withQuery(
          s,
          'api-absent.kql',
          `AppMetrics\n| where AppRoleName == "svc-api" or Name == "otelcol_exporter_send_failed_spans"\n| summarize ApiSignals = count()`,
        ),
      problem: "depends on the collector's own telemetry",
    },
    {
      label: "an absence query that reads the collector's service.name",
      rule: 'API telemetry absent',
      mutate: (s) =>
        withQuery(
          s,
          'api-absent.kql',
          ABSENT_KQL.replace(
            'AppRoleName == "svc-api"',
            'AppRoleName in ("svc-api") or AppRoleName == "svc-collector"',
          ),
        ),
      problem: "depends on the collector's own telemetry",
    },
    {
      label: 'an otelcol_* name in the absence signals',
      rule: 'API telemetry absent',
      mutate: (s) => withAlert(s, 'api-absent', { signals: ['otelcol_exporter_queue_size'] }),
      problem: "depends on the collector's own telemetry",
    },
    {
      label: 'an absence query without the metrics table',
      rule: 'API telemetry absent',
      mutate: (s) =>
        withQuery(s, 'api-absent.kql', ABSENT_KQL.replace('AppTraces, AppMetrics', 'AppTraces')),
      problem: 'does not read AppMetrics (the metrics table)',
    },
    {
      label: 'an absence query on the metrics table only',
      rule: 'API telemetry absent',
      mutate: (s) =>
        withQuery(s, 'api-absent.kql', ABSENT_KQL.replace('AppRequests, AppTraces, ', '')),
      problem: 'reads none of AppRequests, AppDependencies, AppTraces (the traces table)',
    },
    {
      label: 'an absence alert over one hour',
      rule: 'API telemetry absent',
      mutate: (s) => withAlert(s, 'api-absent', { window: 'PT1H' }),
      problem: 'is not PT15M',
    },
    {
      label: 'an absence alert that fires on presence',
      rule: 'API telemetry absent',
      mutate: (s) => withAlert(s, 'api-absent', { operator: 'GreaterThan', threshold: 0 }),
      problem: 'does not fire when the count is zero',
    },
    {
      label: 'a Sev 2 absence alert',
      rule: 'API telemetry absent',
      mutate: (s) => withAlert(s, 'api-absent', { severity: 2 }),
      problem: 'severity 2, expected 1',
    },
    {
      label: 'an absence alert as a metric alert',
      rule: 'API telemetry absent',
      mutate: (s) =>
        withAlert(s, 'api-absent', { kind: 'metric', metric_namespace: 'x', metric_name: 'y' }),
      problem: 'no scheduled query of gate Q44',
    },
  ];

  it.each(MUTATIONS)('reports $label', ({ rule, mutate, problem }) => {
    const problems = collectorRuleProblems(ruleOf(rule), directoryOf(mutate(compliant())), TARGETS);
    expect(
      problems.some((line) => line.includes(problem)),
      `expected a problem containing ${JSON.stringify(problem)}, got:\n${problems.join('\n')}`,
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------
// 050 task 4.8: the email provider alerts (design "Observability contract", Q26 N5).
// ---------------------------------------------------------------------------------------

/**
 * `050` task 4.8. The "Alert rules" table of the design's "Observability contract":
 *
 * | Signal | Condition | Sev |
 * | `tayzu.identity.email.provider_failures` with class `authentication` or `tls` | any in 15
 *   min | 1 |
 * | `tayzu.identity.email.provider_failures`, any other class | volume above a per-environment
 *   threshold in 15 min (orchestrator default 5, tuned in `049`) | 2 |
 *
 * Q26 (N5): "alert retention equal to the security-log retention".
 *
 * ## Contract
 *
 * - `infra/alerts/alerts.json` holds `email-provider-authentication` (Sev 1) and
 *   `email-provider-failures` (Sev 2), both `scheduled_query` alerts of gate `050-EMAIL`
 *   (`__fixtures__/alert-gates.ts`), with a `PT15M` window, over
 *   `infra/alerts/email-provider-authentication.kql` and `email-provider-failures.kql`. Their
 *   rows in `GATE_ROWS` fix the KQL shape: the counter and its
 *   `tayzu.identity.email.failure_class` attribute read from `AppMetrics` (Q95), the Sev 1
 *   query holding the literals `"authentication"` and `"tls"`, the Sev 2 query either
 *   excluding them with `!in (...)` or naming the five other classes.
 * - "Any": the Sev 1 rule fires on any failure, `GreaterThan` 0.
 * - "A per-environment threshold": the Sev 2 entry names the root variable
 *   `email_provider_failure_threshold` in `threshold_variable`; the root declares it, each
 *   environment's variables file sets it to a positive whole number (the orchestrator default,
 *   5, until `049` tunes it), the root's `module "alerts"` passes it, and the alerts module
 *   reads `threshold_variable`.
 * - "Reads only declared names": every telemetry name of the two entries and their queries is
 *   declared by a contract module (the 8.4 check, run over the real manifest with the two
 *   alerts in it), the counter among them.
 * - Retention: every table the two queries read is, in every scenario of each environment,
 *   a table the HCL keeps at the 365/730 days of `monitoring-infra.ts`, and those are the days
 *   of "Security log retention" in `docs/security/data-retention.md` ("365 days interactive
 *   and 730 days in total").
 */

const DATA_RETENTION_DOC = join(REPO_ROOT, 'docs', 'security', 'data-retention.md');
const EMAIL_ALERT_ROWS = Object.values(EMAIL_PROVIDER_ALERTS);

/** The interactive and total days of "Security log retention" in data-retention.md. */
function securityLogRetention(): { interactive: number; total: number } {
  const text = readFileSync(DATA_RETENTION_DOC, 'utf8');
  const start = text.indexOf('\n## Security log retention\n');
  if (start < 0) throw new Error(`${DATA_RETENTION_DOC} has no "## Security log retention"`);
  const next = text.indexOf('\n## ', start + 1);
  const section = (next < 0 ? text.slice(start) : text.slice(start, next)).replace(/\s+/g, ' ');
  const found = /(\d+) days interactive and (\d+) days in total/.exec(section);
  if (found === null)
    throw new Error('"Security log retention" states no interactive and total days');
  return { interactive: Number(found[1]), total: Number(found[2]) };
}

function emailAlert(name: string): AlertDefinition | undefined {
  return realAlerts().alerts.find((alert) => alert.name === name);
}

describe('infra: the email provider alerts (050 Observability contract, task 4.8)', () => {
  it('every alert reads only declared names', () => {
    const directory = realAlerts();
    expect(
      directory.alerts.map(({ name }) => name),
      'the email provider alerts in infra/alerts/alerts.json',
    ).toEqual(expect.arrayContaining(EMAIL_ALERT_ROWS.map(({ name }) => name)));
    for (const { name } of EMAIL_ALERT_ROWS) {
      const alert = emailAlert(name);
      expect(alert?.signals, `signals of ${name}`).toContain(EMAIL_PROVIDER_FAILURES);
      expect(
        telemetryNamesIn(alert === undefined ? '' : queryOf(alert, directory)),
        `telemetry names of the query of ${name}`,
      ).toContain(EMAIL_PROVIDER_FAILURES);
    }
    expect(
      undeclaredTelemetryNames(directory, contractVocabulary()),
      'alerts that reference an undeclared telemetry name',
    ).toEqual([]);
    expect(signalTableProblems(directory), 'signals read outside their table (Q95)').toEqual([]);
  });

  it.each(environmentNames)(
    '%s: the email provider alerts exist with severities 1 and 2, reading a workspace table whose retention equals the security-log retention of `docs/security/data-retention.md`',
    (environment) => {
      const directory = realAlerts();
      for (const { name, severity } of EMAIL_ALERT_ROWS) {
        const alert = emailAlert(name);
        expect(alert, `alert ${name} in infra/alerts/alerts.json`).toBeDefined();
        if (alert === undefined) continue;
        expect(
          {
            severity: alert.severity,
            kind: alert.kind,
            gate: alert.gate,
            window: alertField(alert, 'window'),
          },
          `settings of ${name}`,
        ).toEqual({ severity, kind: 'scheduled_query', gate: '050-EMAIL', window: 'PT15M' });
        expect(alert.kind === 'scheduled_query' ? alert.query : '').toBe(`${name}.kql`);
        expect(alertSettingsProblems(alert), `settings problems of ${name}`).toEqual([]);
        const tables = kqlTables(queryOf(alert, directory));
        expect(tables, `tables the query of ${name} reads`).not.toHaveLength(0);
        expect(
          tables.filter((table) => !retentionList(environment).has(table)),
          `tables of ${name} not kept at ${String(INTERACTIVE_DAYS)}/${String(TOTAL_DAYS)} days in ${environment}`,
        ).toEqual([]);
      }
      expect(securityLogRetention(), 'the security-log retention of data-retention.md').toEqual({
        interactive: INTERACTIVE_DAYS,
        total: TOTAL_DAYS,
      });
    },
  );

  it('the Sev 1 rule fires on any failure, and its two rows of the gate table are covered', () => {
    const alert = emailAlert(EMAIL_PROVIDER_ALERTS.authentication.name);
    expect(alert === undefined ? undefined : alertField(alert, 'operator')).toBe('GreaterThan');
    expect(alert === undefined ? undefined : alertField(alert, 'threshold')).toBe(0);
    for (const row of GATE_ROWS.filter(({ gate }) => gate === '050-EMAIL')) {
      expect(uncoveredRequirements(row, realAlerts()), `row "${row.id}"`).toEqual([]);
    }
  });

  it('the Sev 2 rule reads the per-environment threshold variable email_provider_failure_threshold', () => {
    const alert = emailAlert(EMAIL_PROVIDER_ALERTS.failures.name);
    expect(alert === undefined ? undefined : alertField(alert, 'threshold_variable')).toBe(
      EMAIL_FAILURE_THRESHOLD_VARIABLE,
    );
    expect(
      TREE.root.blocks.filter(
        (block) =>
          block.type === 'variable' && block.labels[0] === EMAIL_FAILURE_THRESHOLD_VARIABLE,
      ),
      `variable "${EMAIL_FAILURE_THRESHOLD_VARIABLE}" of the root`,
    ).toHaveLength(1);
    const files = environmentFiles();
    expect(files.map(({ environment }) => environment)).not.toHaveLength(0);
    for (const { environment, values } of files) {
      const value = values[EMAIL_FAILURE_THRESHOLD_VARIABLE];
      expect(
        typeof value === 'number' && Number.isInteger(value) && value > 0,
        `${environment} sets ${EMAIL_FAILURE_THRESHOLD_VARIABLE} to a positive whole number (default ${String(EMAIL_FAILURE_THRESHOLD_DEFAULT)})`,
      ).toBe(true);
    }
    const call = moduleCall(TREE, './modules/alerts');
    expect(
      call?.body.attributes.some(({ source }) =>
        source.includes(`var.${EMAIL_FAILURE_THRESHOLD_VARIABLE}`),
      ),
      `module "alerts" is passed var.${EMAIL_FAILURE_THRESHOLD_VARIABLE}`,
    ).toBe(true);
    expect(
      readFileSync(join(INFRA_DIR, 'modules', 'alerts', 'main.tf'), 'utf8'),
      'the alerts module reads threshold_variable',
    ).toContain('threshold_variable');
  });
});

/*
 * `004` task 9.3 (Observability contract; Risks: "the oldest waits, and the age of the queue has an
 * alert"): two alerts of the gate `004-INTEGRATIONS`, Sev 2 because nothing is lost while the queue
 * waits: "A stopped worker [...] the sync waits, and starts when the worker is back". The checks of
 * every alert (names, settings, retention, tables, lookback) are above and reach them too.
 *
 * `006` task 10.4, scenario "It does not advance" (`specs/platform-deployment/spec.md`): "WHEN the
 * oldest work that is due waits for more than 15 minutes THEN an alert fires". Two alerts of the gate
 * `006-WORKFLOWS`, in every environment.
 */
/** The alert and its query without comments, its strings kept. */
function alertNamed(name: string): { alert: AlertDefinition; query: string } {
  const directory = realAlerts();
  const alert = directory.alerts.find((found) => found.name === name);
  if (alert === undefined) throw new Error(`infra/alerts/alerts.json has no alert "${name}"`);
  return { alert, query: stripKql(queryOf(alert, directory), true) };
}

const settingsOf = (alert: AlertDefinition): unknown[] =>
  ['severity', 'kind', 'window', 'operator', 'threshold'].map((field) => alertField(alert, field));

const WORKER_ALERTS = [
  {
    ...INTEGRATIONS_WORKER,
    alerts: INTEGRATIONS_ALERTS,
    metric: INTEGRATIONS_QUEUE_AGE,
    queues: ['runs', 'events'],
  },
  {
    ...WORKFLOWS_WORKER,
    alerts: WORKFLOWS_ALERTS,
    metric: WORKFLOWS_QUEUE_AGE,
    queues: ['runs', 'events', 'schedules'],
  },
] as const;

describe.each(WORKER_ALERTS)(
  'infra: the alerts of $app (004 task 9.3, 006 task 10.4)',
  ({ app, alerts, metric, queues, needsGithub }) => {
    it('It does not advance: the oldest work that is due waits for more than 15 minutes', () => {
      const { alert, query } = alertNamed(alerts.queueAge);
      // The gauge is in seconds.
      expect(settingsOf(alert)).toEqual([2, 'scheduled_query', 'PT15M', 'GreaterThan', 900]);
      expect(alertField(alert, 'frequency')).toBe('PT5M');
      expect(alert.signals).toContain(metric);
      expect(kqlTables(query)).toEqual(['AppMetrics']);
      // An age is never added up: the rule reads the oldest of the window.
      expect(query).toMatch(/\bmax(?:if)?\s*\(/);
      expect(query).not.toMatch(/\bsum(?:if)?\s*\(/);
      // Every queue: a query that names one names the others.
      const named = queues.filter((queue) => new RegExp(`["']${queue}["']`).test(query));
      expect(named.length === 0 ? queues : named).toEqual(queues);
    });

    it('the worker sends no telemetry for 15 minutes', () => {
      const { alert, query } = alertNamed(alerts.telemetryAbsent);
      expect(settingsOf(alert)).toEqual([2, 'scheduled_query', 'PT15M', 'LessThan', 1]);
      // The tables of the alert of the API, and never the telemetry of the collector.
      expect(kqlTables(query)).toEqual(expect.arrayContaining(['AppMetrics', 'AppTraces']));
      expect(query).toMatch(new RegExp(`\\bAppRoleName\\s*==\\s*"${app}"`));
      expect(readWorkloadApps().get(app), 'its service.name').toBe(app);
      expect(query).not.toMatch(/otelcol_/);
    });

    it.each(environmentNames)(
      '%s: its silence is an alert only where the worker is (004 D2)',
      (environment) => {
        const rulesWith = (gate: boolean, github: boolean): string[] => {
          const scenario = scenariosOf(environment).find((found) => found.gate === gate);
          if (scenario === undefined) throw new Error(`no scenario of ${environment}`);
          const variables = { ...scenario.variables, [GITHUB_SWITCH]: github };
          const { rules, findings } = readAlerts(TREE, { ...scenario, variables });
          expect(findings).toEqual([]);
          return rules.map(({ key }) => key);
        };
        expect(rulesWith(true, true)).toEqual(expect.arrayContaining(Object.values(alerts)));
        const without = rulesWith(true, false);
        expect(without.includes(alerts.telemetryAbsent)).toBe(!needsGithub);
        expect(without, 'the other rules stay').toContain('q44-api-telemetry-absent');
        expect(rulesWith(false, false)).not.toContain(alerts.telemetryAbsent);
      },
    );
  },
);
