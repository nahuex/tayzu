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
  GATE_IDS,
  GATE_ROWS,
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
import { INFRA_DIR, REPO_ROOT } from './__fixtures__/checkov-runner.js';
import { loadInfraTree, scenarios, type Scenario } from './__fixtures__/email-infra.js';
import { kqlTables, markdownKqlBlocks } from './__fixtures__/kql-tables.js';
import { REQUIRED_TABLES, retainedTableNames } from './__fixtures__/monitoring-infra.js';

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
    expect(GATE_ROWS, 'the 27 rows of "Alert rules (D11)"').toHaveLength(27);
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
