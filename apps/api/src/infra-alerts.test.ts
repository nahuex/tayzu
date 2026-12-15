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
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { INFRA_DIR, REPO_ROOT } from './__fixtures__/checkov-runner.js';
import { loadInfraTree, scenarios, type Scenario } from './__fixtures__/email-infra.js';
import { kqlTables, markdownKqlBlocks } from './__fixtures__/kql-tables.js';
import { REQUIRED_TABLES, retainedTableNames } from './__fixtures__/monitoring-infra.js';

const ALERTS_DIR = join(INFRA_DIR, 'alerts');
const RUNBOOK_PATH = join(REPO_ROOT, 'docs', 'security', 'incident-log-export.md');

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
