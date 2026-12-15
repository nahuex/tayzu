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
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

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
