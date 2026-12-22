/**
 * `046` task 8.1 (design D2, D8, D10, D15; Resolved decisions Q38, Q41, Q45, Q56, Q65): the
 * spec scenario "Retention is set on every security table"
 * (`specs/platform-deployment/spec.md`): "**WHEN** an environment's IaC is statically
 * checked **THEN** every table that holds security, audit, decision, ingress, container,
 * database connection or Activity Log records, and every table an alert or the log-export
 * runbook queries, has 365 days of interactive retention and 730 days of total retention".
 * The second half (alert and runbook tables) is `infra-alerts.test.ts`.
 *
 * ## Contract (red phase: `infra/modules/monitoring` is a placeholder and the root does not
 * call it)
 *
 * - `TAYZU_MON_001` (YAML under `infra/__fixtures__/checkov`): every
 *   `azurerm_log_analytics_workspace_table` has `retention_in_days = 365` and
 *   `total_retention_in_days = 730` (literals, each declared), `plan` unset or `Analytics`,
 *   and a `workspace_id` that references a declared workspace of its own module. Zero
 *   failed checks with each environment's variables file, and Checkov grades at least one
 *   table (so the retention values are literals in the HCL: a value read from the decoded
 *   JSON, `each.value...`, is not rendered and fails; one read from a local is skipped).
 * - The HCL reading (`__fixtures__/monitoring-infra.ts`), per environment, what Checkov
 *   cannot see through a for_each over `infra/retention.json`: no finding; every table is in
 *   `infra/modules/monitoring` with `workspace_id` that module's workspace; each keeps
 *   365/730 on the Analytics plan; each name is declared once; the names cover D10's list
 *   (`REQUIRED_TABLES`: the five `App*` tables, `ContainerAppConsoleLogs`,
 *   `ContainerAppSystemLogs`, `AZKVAuditLogs`, `AzureActivity`, `AzureDiagnostics` for Front
 *   Door (Q56) and `PGSQLServerLogs`, the PostgreSQL log table); the monitoring module reads
 *   `file("${path.module}/../../retention.json")` (as `workloads.json` is read), the file is a
 *   JSON object, and every declared table name is in it (as a key or a string value).
 * - `TAYZU_MON_002`: the workspace has `retention_in_days = 365` and
 *   `local_authentication_enabled = false` (the 5.14.0 name); the Application Insights
 *   component is an `azapi_resource` of type `Microsoft.Insights/components@<version>` whose
 *   body sets `properties.DisableLocalAuth = true` and `properties.WorkspaceResourceId =
 *   azurerm_log_analytics_workspace.<name>.id`, with `IngestionMode` unset or `LogAnalytics`,
 *   and no key-bearing `response_export_values`; any `azurerm_application_insights` fails.
 *   Zero failed checks per environment, and the run passes exactly one workspace and one
 *   component.
 * - The HCL reading of the workspace and the component, per environment: exactly one of
 *   each, one instance each, both in `infra/modules/monitoring`, both located in
 *   `var.region` (a sentinel region follows through; `TAYZU_NET_006` passes both); the
 *   component's `name` is `var.<x>` and the root's `module "monitoring"` sets `<x> =
 *   local.application_insights_name`, so it is `tayzu-<env>-appi`; its `parent_id` is the
 *   environment's resource group id; its `WorkspaceResourceId` is the module's own
 *   workspace; `DisableLocalAuth` is `true`; no export, list or map, names a key, `*`,
 *   `properties` or `@`; and the identities module's `application_insights_id` (the scope of
 *   the collector's Monitoring Metrics Publisher assignment, Q65, task 7.2) is exactly that
 *   component's id, `<parent_id>/providers/Microsoft.Insights/components/<name>`.
 * - Self-tests: each policy over `__fixtures__/checkov-mon-00{1,2}/` passes the compliant
 *   resources and fails each broken one; the readings over inline trees.
 * - No `CanNotDelete` lock is asserted: D4 and Q94 have the human set the workspace's lock
 *   in the bootstrap, outside the IaC (`docs/security/secrets.md`, "Delete locks").
 * - The pinned Checkov cannot run: the test fails with the runner's message, never skips.
 *
 * ## The shape the implementation needs (for the implementer)
 *
 * - `infra/retention.json` names the tables (the shape is free: an object whose keys or
 *   string values hold every declared table name); `infra/modules/monitoring` reads it with
 *   `jsondecode(file("${path.module}/../../retention.json"))` and declares one
 *   `azurerm_log_analytics_workspace_table` per name with a for_each over the names and
 *   literal `retention_in_days = 365` and `total_retention_in_days = 730`, `workspace_id =
 *   azurerm_log_analytics_workspace.<name>.id`.
 * - The same module declares the workspace (`location = var.<location variable>`,
 *   `retention_in_days = 365`, `local_authentication_enabled = false`) and the component
 *   (`azapi_resource`, `type = "Microsoft.Insights/components@<version>"`, `name =
 *   var.<name variable>`, `parent_id` = the resource group id from a module variable,
 *   `location = var.<location variable>`, `body.properties.WorkspaceResourceId` and
 *   `DisableLocalAuth = true`, no key-bearing `response_export_values`). The root calls it
 *   as `module "monitoring" { source = "./modules/monitoring" ... }` with the name variable
 *   set to `local.application_insights_name` and the location to `var.region`.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';

import { isRecord, safeCopy } from '../../../scripts/ci/safe-json.js';
import {
  ACTION_GROUP,
  actionGroupIdMarker,
  actionGroupResourceId,
  actionProblems,
  ALERTS_SOURCE,
  BUDGET,
  BUDGET_SOURCE,
  COLLECTOR_METRIC_PREFIX,
  CONSOLE_LOG_TABLE,
  gatedWorkloads,
  kqlStrings,
  mappingProblems,
  measureProblems,
  METRIC_ALERT,
  METRIC_TARGET_TYPES,
  metricRuleProblems,
  notificationProblems,
  queryShape,
  readAlerts,
  readBudgets,
  readMetricTargets,
  readRootVariable,
  SCHEDULED_QUERY_RULE,
  scheduledRuleProblems,
  shown,
  workloadReasons,
  WORKLOAD_TYPES,
  type ActionGroupReading,
  type BudgetReading,
  type MetricTarget,
  type RuleReading,
} from './__fixtures__/alerts-infra.js';
import { readAlertsDirectory, type AlertDefinition } from './__fixtures__/alerts-manifest.js';
import {
  CHECKOV_EXTERNAL_CHECKS_DIR,
  describeResult,
  environmentVarFiles,
  INFRA_DIR,
  outcomeOf,
  registeredPolicyIds,
  runCheckov,
  type CheckovPolicyOutcome,
  type CheckovReport,
  type CheckovResult,
} from './__fixtures__/checkov-runner.js';
import {
  dotted,
  evaluateInRoot,
  loadInfraTree,
  moduleCall,
  resourceGroupOf,
  scenarios,
  treeFromText,
  type InfraTree,
  type Scenario,
} from './__fixtures__/email-infra.js';
import { attribute, toPlain, type HclValue } from './__fixtures__/hcl-eval.js';
import {
  DEDICATED,
  DIAGNOSTIC_TARGETS,
  ENVIRONMENT_LOGS_DESTINATION,
  IDENTITIES_SOURCE,
  INTERACTIVE_DAYS,
  keepsRetention,
  keyBearingExports,
  landingTables,
  MONITORING_SOURCE,
  readDiagnostics,
  readMonitoring,
  readRetentionTables,
  REQUIRED_TABLES,
  RETENTION_FILE_READ,
  RETENTION_PATH,
  retainedTableNames,
  SHARED_DIAGNOSTICS_TABLE,
  TOTAL_DAYS,
  WORKSPACE_NAME_LOCAL,
  workspaceResourceId,
  type ComponentReading,
  type DiagnosticSettingReading,
  type DiagnosticTarget,
} from './__fixtures__/monitoring-infra.js';

const MON_001 = 'TAYZU_MON_001';
const MON_002 = 'TAYZU_MON_002';
const NET_006 = 'TAYZU_NET_006';

const TABLE = 'azurerm_log_analytics_workspace_table';
const WORKSPACE = 'azurerm_log_analytics_workspace';
const COMPONENT_CODE = /type\s*=\s*"Microsoft\.Insights\/components@/i;
const SENTINEL_REGION = 'tayzu-sentinel-not-a-region';

const MON_001_FIXTURE = fileURLToPath(new URL('./__fixtures__/checkov-mon-001/', import.meta.url));
const MON_002_FIXTURE = fileURLToPath(new URL('./__fixtures__/checkov-mon-002/', import.meta.url));

/** Each Checkov container takes about 10 s to start; the runs go in parallel. */
const CHECKOV_TIMEOUT_MS = 300_000;

const ENVIRONMENTS = environmentVarFiles();
const environmentNames = ENVIRONMENTS.map(({ environment }) => environment);

/**
 * The resource type of a Checkov address: the segment before the resource name, for
 * example `azurerm_log_analytics_workspace_table` in
 * `module.monitoring.azurerm_log_analytics_workspace_table.security["AppTraces"]`.
 */
function resourceType(address: string): string {
  const match = /([a-z0-9_]+)\.[^.[]+(?:\[[^\]]*\])?$/.exec(address);
  return match?.[1] ?? '';
}

function ofType(results: readonly CheckovResult[], type: string): CheckovResult[] {
  return results.filter((result) => resourceType(result.resource) === type);
}

function components(results: readonly CheckovResult[]): CheckovResult[] {
  return ofType(results, 'azapi_resource').filter((result) => COMPONENT_CODE.test(result.code));
}

function resources(results: readonly CheckovResult[]): string[] {
  return results.map((result) => result.resource).sort();
}

const runs = new Map<string, CheckovReport>();
const fixtureRuns = new Map<string, CheckovReport>();

beforeAll(async () => {
  const environmentRuns = ENVIRONMENTS.map(async ({ environment, path }) => {
    runs.set(environment, await runCheckov({ checks: [MON_001, MON_002, NET_006], varFile: path }));
  });
  const selfTests = [
    [MON_001, MON_001_FIXTURE],
    [MON_002, MON_002_FIXTURE],
  ].map(async ([policy = '', dir = '']) => {
    fixtureRuns.set(
      policy,
      await runCheckov({
        checks: [policy],
        varFile: join(dir, 'fixture.tfvars.json'),
        directory: dir,
      }),
    );
  });
  await Promise.all([...environmentRuns, ...selfTests]);
}, CHECKOV_TIMEOUT_MS);

function environmentOutcome(environment: string, policy: string): CheckovPolicyOutcome {
  const report = runs.get(environment);
  if (report === undefined) throw new Error(`no Checkov run of the monitoring for ${environment}`);
  return outcomeOf(report, policy);
}

function fixture(policy: string): CheckovPolicyOutcome {
  const report = fixtureRuns.get(policy);
  if (report === undefined) throw new Error(`no Checkov run of the ${policy} fixture`);
  return outcomeOf(report, policy);
}

// ---------------------------------------------------------------------------------------
// The tree and its scenarios.
// ---------------------------------------------------------------------------------------

const TREE = loadInfraTree();

/** One scenario per environment (the gate off; tables do not depend on it), and the gate on. */
function environmentScenarios(environment: string): Scenario[] {
  return scenarios(TREE).filter((scenario) => scenario.environment === environment);
}

function firstScenario(environment: string): Scenario {
  const found = environmentScenarios(environment)[0];
  if (found === undefined) throw new Error(`no scenario for ${environment}`);
  return found;
}

/** A value read from the HCL, as text for a message or a comparison. */
function show(value: HclValue | undefined): string {
  if (typeof value === 'string') return value;
  return value === undefined ? 'unset' : JSON.stringify(toPlain(value));
}

function withRegion(scenario: Scenario, region: string): Scenario {
  return { ...scenario, variables: { ...scenario.variables, region } };
}

function readJsonFile(path: string): unknown {
  return safeCopy(JSON.parse(readFileSync(path, 'utf8')) as unknown, () => {
    throw new Error(`${path} holds an unsafe key (__proto__, constructor or prototype)`);
  });
}

/** Every key and string value of a JSON document, at any depth. */
function jsonWords(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (typeof value === 'string') out.add(value);
  else if (Array.isArray(value)) for (const item of value) jsonWords(item, out);
  else if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      out.add(key);
      jsonWords(item, out);
    }
  }
  return out;
}

function moduleText(dir: string): string {
  if (!existsSync(dir)) return '';
  return readdirSync(dir)
    .filter((file) => file.endsWith('.tf'))
    .sort()
    .map((file) => readFileSync(join(dir, file), 'utf8'))
    .join('\n');
}

// ---------------------------------------------------------------------------------------
// TAYZU_MON_001 and the tables.
// ---------------------------------------------------------------------------------------

describe('infra: Retention is set on every security table (046 D10, Q38, Q45, Q56; TAYZU_MON_001)', () => {
  it('TAYZU_MON_001 and TAYZU_MON_002 are policies registered under infra/__fixtures__/checkov', () => {
    const registered = [...registeredPolicyIds()];
    expect(registered, `no policy with id ${MON_001} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`).toContain(
      MON_001,
    );
    expect(registered, `no policy with id ${MON_002} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`).toContain(
      MON_002,
    );
  });

  it.each(environmentNames)(
    '%s: zero failed TAYZU_MON_001 checks with the environment variables file',
    (environment) => {
      const outcome = environmentOutcome(environment, MON_001);
      expect(outcome.failed.map(describeResult), `tables failing ${MON_001}`).toEqual([]);
    },
  );

  it.each(environmentNames)(
    '%s: TAYZU_MON_001 grades the declared tables (literal retention values), and passes them',
    (environment) => {
      const outcome = environmentOutcome(environment, MON_001);
      expect(
        ofType(outcome.passed, TABLE).map(describeResult),
        `${MON_001} passed no ${TABLE}: it ran vacuously (a retention value read from the ` +
          `decoded JSON is skipped or fails; write 365 and 730 as literals)`,
      ).not.toHaveLength(0);
    },
  );

  it.each(environmentNames)(
    '%s: every table is read without a finding, in the monitoring module, in its workspace',
    (environment) => {
      for (const scenario of environmentScenarios(environment)) {
        const reading = readRetentionTables(TREE, scenario);
        expect(reading.findings, `findings of the retention reading (${environment})`).toEqual([]);
        expect(
          reading.tables.map((table) => table.address),
          `the ${TABLE} instances of ${environment}`,
        ).not.toHaveLength(0);
        const monitoring = TREE.children.get(MONITORING_SOURCE);
        const workspaces = new Set(
          (monitoring?.blocks ?? [])
            .filter((block) => block.type === 'resource' && block.labels[0] === WORKSPACE)
            .map((block) => `${WORKSPACE}.${block.labels[1] ?? ''}.id`),
        );
        expect(
          reading.tables
            .filter((table) => table.source !== MONITORING_SOURCE)
            .map((table) => table.address),
          `tables declared outside ${MONITORING_SOURCE}`,
        ).toEqual([]);
        expect(
          reading.tables
            .filter((table) => !workspaces.has(table.workspaceReference ?? ''))
            .map((table) => `${table.address}: workspace_id = ${table.workspaceReference ?? '?'}`),
          `tables whose workspace_id is not a workspace of ${MONITORING_SOURCE}`,
        ).toEqual([]);
      }
    },
  );

  it.each(environmentNames)(
    '%s: every table keeps 365 days interactive and 730 in total, on the Analytics plan',
    (environment) => {
      for (const scenario of environmentScenarios(environment)) {
        const reading = readRetentionTables(TREE, scenario);
        expect(
          reading.tables
            .filter((table) => !keepsRetention(table))
            .map(
              (table) =>
                `${table.address} (${show(table.name)}): ${show(table.retentionInDays)} ` +
                `interactive, ${show(table.totalRetentionInDays)} total, plan ` +
                show(table.plan ?? 'unset'),
            ),
          `tables not at ${String(INTERACTIVE_DAYS)}/${String(TOTAL_DAYS)} days`,
        ).toEqual([]);
      }
    },
  );

  it.each(environmentNames)('%s: each table name is declared once', (environment) => {
    const names = readRetentionTables(TREE, firstScenario(environment)).tables.map((table) =>
      show(table.name),
    );
    expect(
      names.filter((name, index) => names.indexOf(name) !== index),
      'table names declared twice',
    ).toEqual([]);
  });

  const requiredCases = environmentNames.flatMap((environment) =>
    REQUIRED_TABLES.map(({ name, holds }) => ({ environment, name, holds })),
  );
  it.each(requiredCases)(
    '$environment: $name ($holds) keeps 365 days interactive and 730 in total',
    ({ environment, name }) => {
      for (const scenario of environmentScenarios(environment)) {
        expect(
          [...retainedTableNames(TREE, scenario)],
          `the tables at 365/730 in ${environment} (gate ${scenario.gate ? 'on' : 'off'})`,
        ).toContain(name);
      }
    },
  );

  it('the tables are read from infra/retention.json, which names every declared table', () => {
    expect(existsSync(RETENTION_PATH), `${RETENTION_PATH} does not exist (design D1, D10)`).toBe(
      true,
    );
    const text = moduleText(join(INFRA_DIR, 'modules', 'monitoring'));
    expect(
      RETENTION_FILE_READ.test(text),
      `infra/modules/monitoring does not read file("\${path.module}/../../retention.json")`,
    ).toBe(true);
    const document = readJsonFile(RETENTION_PATH);
    expect(isRecord(document), `${RETENTION_PATH} is not a JSON object`).toBe(true);
    const words = jsonWords(document);
    for (const { environment } of ENVIRONMENTS) {
      const names = readRetentionTables(TREE, firstScenario(environment)).tables.map((table) =>
        show(table.name),
      );
      expect(names, `the tables of ${environment}`).not.toHaveLength(0);
      expect(
        names.filter((name) => !words.has(name)),
        `tables of ${environment} that infra/retention.json does not name`,
      ).toEqual([]);
    }
  });
});

// ---------------------------------------------------------------------------------------
// TAYZU_MON_002, the workspace and the component.
// ---------------------------------------------------------------------------------------

function onlyComponent(environment: string, scenario: Scenario): ComponentReading {
  const reading = readMonitoring(TREE, scenario);
  expect(reading.findings, `findings of the monitoring reading (${environment})`).toEqual([]);
  expect(
    reading.components.map((component) => `${component.source}: ${component.label}`),
    `the Microsoft.Insights/components azapi resources of ${environment} (exactly one)`,
  ).toHaveLength(1);
  const [component] = reading.components;
  if (component === undefined) throw new Error('unreachable');
  return component;
}

describe('infra: one workspace at 365 days with local authentication off, and a workspace-based Application Insights component (046 D2, D8, D10, Q41, Q65; TAYZU_MON_002)', () => {
  it.each(environmentNames)(
    '%s: zero failed TAYZU_MON_002 checks with the environment variables file',
    (environment) => {
      const outcome = environmentOutcome(environment, MON_002);
      expect(outcome.failed.map(describeResult), `resources failing ${MON_002}`).toEqual([]);
    },
  );

  it.each(environmentNames)(
    '%s: TAYZU_MON_002 passes exactly one workspace and exactly one component',
    (environment) => {
      const outcome = environmentOutcome(environment, MON_002);
      expect(
        ofType(outcome.passed, WORKSPACE).map(describeResult),
        `${MON_002} passed workspaces (exactly one per environment, D10)`,
      ).toHaveLength(1);
      expect(
        components(outcome.passed).map(describeResult),
        `${MON_002} passed Application Insights components (exactly one, D8)`,
      ).toHaveLength(1);
    },
  );

  it.each(environmentNames)(
    '%s: TAYZU_NET_006 passes the workspace and the component (the region of D1)',
    (environment) => {
      const outcome = environmentOutcome(environment, NET_006);
      expect(
        ofType(outcome.passed, WORKSPACE).map(describeResult),
        `${NET_006} passed workspaces`,
      ).toHaveLength(1);
      expect(
        components(outcome.passed).map(describeResult),
        `${NET_006} passed Application Insights components`,
      ).toHaveLength(1);
      expect(
        [...ofType(outcome.failed, WORKSPACE), ...components(outcome.failed)].map(describeResult),
        `${NET_006} failures among the workspace and the component`,
      ).toEqual([]);
    },
  );

  it.each(environmentNames)(
    '%s: exactly one workspace, in the monitoring module, located in var.region',
    (environment) => {
      const scenario = firstScenario(environment);
      for (const [region, label] of [
        [show(scenario.variables['region']), 'the environment region'],
        [SENTINEL_REGION, 'a sentinel region'],
      ] as const) {
        const reading = readMonitoring(TREE, withRegion(scenario, region));
        expect(reading.findings, `findings (${environment}, ${label})`).toEqual([]);
        expect(
          reading.workspaces.map((workspace) => ({
            source: workspace.source,
            instances: workspace.instances,
            location: workspace.location,
          })),
          `the workspaces of ${environment} with ${label}`,
        ).toEqual([{ source: MONITORING_SOURCE, instances: 1, location: region }]);
      }
    },
  );

  it.each(environmentNames)(
    '%s: exactly one component, in the monitoring module, located in var.region',
    (environment) => {
      const scenario = firstScenario(environment);
      for (const region of [show(scenario.variables['region']), SENTINEL_REGION]) {
        const component = onlyComponent(environment, withRegion(scenario, region));
        expect(component.source, 'the module of the component').toBe(MONITORING_SOURCE);
        expect(component.instances, 'the instances of the component').toBe(1);
        expect(component.location, `the component's location with region ${region}`).toBe(region);
      }
    },
  );

  it.each(environmentNames)(
    '%s: the component is named by a module variable the root sets from local.application_insights_name, tayzu-<env>-appi',
    (environment) => {
      const scenario = firstScenario(environment);
      const component = onlyComponent(environment, scenario);
      expect(component.nameReference, "the component's name argument").toMatch(
        /^var\.[A-Za-z0-9_]+$/,
      );
      const variable = (component.nameReference ?? '').slice('var.'.length);
      const call = moduleCall(TREE, MONITORING_SOURCE);
      expect(call, `the root's module block calling ${MONITORING_SOURCE}`).toBeDefined();
      expect(
        dotted(call === undefined ? undefined : attribute(call.body, variable)?.expression),
        `the root's module "monitoring" argument ${variable}`,
      ).toBe('local.application_insights_name');
      expect(component.name, "the component's name").toBe(`tayzu-${environment}-appi`);
    },
  );

  it.each(environmentNames)(
    "%s: the component's parent is the environment's resource group",
    (environment) => {
      const scenario = firstScenario(environment);
      expect(onlyComponent(environment, scenario).parentId, "the component's parent_id").toBe(
        resourceGroupOf(scenario).id,
      );
    },
  );

  it.each(environmentNames)(
    "%s: the component is workspace-based on the monitoring module's own workspace, with local authentication off",
    (environment) => {
      const scenario = firstScenario(environment);
      const reading = readMonitoring(TREE, scenario);
      const component = onlyComponent(environment, scenario);
      const workspace = reading.workspaces.find((found) => found.source === component.source);
      expect(workspace, `a workspace in ${component.source}`).toBeDefined();
      expect(component.workspaceReference, 'body.properties.WorkspaceResourceId').toBe(
        `${WORKSPACE}.${workspace?.label ?? '?'}.id`,
      );
      expect(component.disableLocalAuth, 'body.properties.DisableLocalAuth').toBe(true);
      expect(
        [undefined, 'LogAnalytics'],
        `body.properties.IngestionMode = ${show(component.ingestionMode)}`,
      ).toContain(component.ingestionMode);
    },
  );

  it.each(environmentNames)(
    '%s: the component exports no key into the state (Q41)',
    (environment) => {
      const component = onlyComponent(environment, firstScenario(environment));
      expect(
        keyBearingExports(component.responseExportValues),
        'key-bearing response_export_values',
      ).toEqual([]);
    },
  );

  it('no azurerm_application_insights anywhere (Q41: it stores the keys in the state)', () => {
    expect(
      readMonitoring(TREE, firstScenario(environmentNames[0] ?? '')).azurermComponents,
    ).toEqual([]);
  });

  it.each(environmentNames)(
    "%s: the identities module's application_insights_id is the component's id (Q65)",
    (environment) => {
      const scenario = firstScenario(environment);
      const component = onlyComponent(environment, scenario);
      const call = moduleCall(TREE, IDENTITIES_SOURCE);
      const argument =
        call === undefined ? undefined : attribute(call.body, 'application_insights_id');
      expect(
        argument,
        'the root\'s module "identities" argument application_insights_id',
      ).toBeDefined();
      if (argument === undefined) return;
      expect(
        evaluateInRoot(TREE, argument.expression, scenario),
        "the scope of the collector's Monitoring Metrics Publisher assignment",
      ).toBe(
        `${show(component.parentId)}/providers/Microsoft.Insights/components/${show(component.name)}`,
      );
    },
  );
});

// ---------------------------------------------------------------------------------------
// Self-tests.
// ---------------------------------------------------------------------------------------

interface SelfTestCase {
  readonly resource: string;
  readonly why: string;
}

const MON_001_PASSES: readonly SelfTestCase[] = [
  { resource: `${TABLE}.compliant`, why: '365/730, the default plan' },
  { resource: `${TABLE}.analytics_plan`, why: '365/730, plan Analytics declared' },
  {
    resource: `module.monitoring.${TABLE}.security["AZKVAuditLogs"]`,
    why: 'a for_each instance in a module',
  },
  {
    resource: `module.monitoring.${TABLE}.security["PGSQLServerLogs"]`,
    why: 'another for_each instance in a module',
  },
];

const MON_001_FAILS: readonly SelfTestCase[] = [
  { resource: `${TABLE}.interactive_90_days`, why: '90 days interactive' },
  { resource: `${TABLE}.interactive_unset`, why: "interactive left to the workspace's default" },
  { resource: `${TABLE}.total_365_days`, why: '365 days in total, no archive' },
  { resource: `${TABLE}.total_unset`, why: 'total retention left unset' },
  { resource: `${TABLE}.basic_plan`, why: 'the Basic plan' },
  { resource: `${TABLE}.literal_workspace`, why: 'a literal workspace id, no declared workspace' },
];

const MON_002_PASSES: readonly SelfTestCase[] = [
  { resource: `${WORKSPACE}.compliant`, why: '365 days, local authentication off' },
  { resource: `module.monitoring.${WORKSPACE}.this`, why: 'the same in a module' },
  {
    resource: 'azapi_resource.component_compliant',
    why: 'workspace-based, local authentication off, no export',
  },
  {
    resource: 'azapi_resource.component_keyless_export',
    why: 'IngestionMode LogAnalytics and an export of the application id',
  },
  {
    resource: 'module.monitoring.azapi_resource.application_insights',
    why: 'a compliant component in a module',
  },
  { resource: 'azapi_resource.other_type', why: 'an azapi resource of another type' },
];

const MON_002_FAILS: readonly SelfTestCase[] = [
  { resource: `${WORKSPACE}.retention_30_days`, why: '30 days' },
  { resource: `${WORKSPACE}.retention_unset`, why: "retention left to the provider's default" },
  { resource: `${WORKSPACE}.local_auth_on`, why: 'shared-key authentication on' },
  { resource: `${WORKSPACE}.local_auth_unset`, why: 'local authentication left on by default' },
  {
    resource: `${WORKSPACE}.legacy_local_auth_argument`,
    why: "only azurerm 4.x's local_authentication_disabled",
  },
  { resource: 'azapi_resource.component_local_auth_on', why: 'DisableLocalAuth false' },
  { resource: 'azapi_resource.component_local_auth_unset', why: 'DisableLocalAuth unset' },
  { resource: 'azapi_resource.component_classic', why: 'no WorkspaceResourceId' },
  {
    resource: 'azapi_resource.component_literal_workspace',
    why: 'a literal workspace id, no declared workspace',
  },
  {
    resource: 'azapi_resource.component_classic_ingestion',
    why: 'IngestionMode ApplicationInsights',
  },
  {
    resource: 'azapi_resource.component_exports_connection_string',
    why: 'exports the connection string',
  },
  {
    resource: 'azapi_resource.component_exports_key_map',
    why: 'exports the instrumentation key through a map',
  },
  { resource: 'azapi_resource.component_exports_everything', why: 'exports `*`' },
  { resource: 'azapi_resource.component_exports_properties', why: 'exports every property' },
  {
    resource: 'azurerm_application_insights.azurerm_component',
    why: 'the azurerm component, which stores the keys',
  },
];

describe('infra: TAYZU_MON_001 is not vacuous (self-test over __fixtures__/checkov-mon-001)', () => {
  it.each(MON_001_PASSES)('passes $resource: $why', ({ resource }) => {
    const outcome = fixture(MON_001);
    expect(resources(outcome.passed)).toContain(resource);
    expect(resources(outcome.failed)).not.toContain(resource);
  });

  it.each(MON_001_FAILS)('fails $resource: $why', ({ resource }) => {
    const outcome = fixture(MON_001);
    expect(resources(outcome.failed)).toContain(resource);
    expect(resources(outcome.passed)).not.toContain(resource);
  });
});

describe('infra: TAYZU_MON_002 is not vacuous (self-test over __fixtures__/checkov-mon-002)', () => {
  it.each(MON_002_PASSES)('passes $resource: $why', ({ resource }) => {
    const outcome = fixture(MON_002);
    expect(resources(outcome.passed)).toContain(resource);
    expect(resources(outcome.failed)).not.toContain(resource);
  });

  it.each(MON_002_FAILS)('fails $resource: $why', ({ resource }) => {
    const outcome = fixture(MON_002);
    expect(resources(outcome.failed)).toContain(resource);
    expect(resources(outcome.passed)).not.toContain(resource);
  });
});

const INLINE_ROOT = `
variable "environment" {
  type = string
}
variable "region" {
  type = string
}
locals {
  application_insights_name = "tayzu-\${var.environment}-appi"
}
data "azurerm_resource_group" "environment" {
  name = "tayzu-\${var.environment}"
}
module "monitoring" {
  source                    = "./modules/monitoring"
  location                  = var.region
  resource_group_id         = data.azurerm_resource_group.environment.id
  application_insights_name = local.application_insights_name
}
`;

function inlineMonitoring(tables: string, extra = ''): InfraTree {
  return treeFromText(INLINE_ROOT, {
    [MONITORING_SOURCE]: `
variable "location" {
  type = string
}
variable "resource_group_id" {
  type = string
}
variable "application_insights_name" {
  type = string
}
resource "azurerm_log_analytics_workspace" "this" {
  name                         = "ws"
  location                     = var.location
  resource_group_name          = "rg"
  retention_in_days            = 365
  local_authentication_enabled = false
}
resource "azapi_resource" "application_insights" {
  type      = "Microsoft.Insights/components@2020-02-02"
  name      = var.application_insights_name
  parent_id = var.resource_group_id
  location  = var.location
  body = {
    properties = {
      WorkspaceResourceId = azurerm_log_analytics_workspace.this.id
      DisableLocalAuth    = true
    }
  }
}
${tables}
${extra}
`,
  });
}

const INLINE_SCENARIO: Scenario = {
  environment: 'sandbox',
  host: 'tayzu.example.test',
  gate: false,
  variables: { environment: 'sandbox', region: 'northeurope' },
};

describe('infra: the monitoring readings are not vacuous (self-test over inline trees)', () => {
  it('reads each for_each instance of a table with its name and retention', () => {
    const tree = inlineMonitoring(`
resource "azurerm_log_analytics_workspace_table" "security" {
  for_each                = toset(["AzureActivity", "AppTraces"])
  name                    = each.key
  workspace_id            = azurerm_log_analytics_workspace.this.id
  retention_in_days       = 365
  total_retention_in_days = 730
}`);
    const reading = readRetentionTables(tree, INLINE_SCENARIO);
    expect(reading.findings).toEqual([]);
    expect(reading.tables.map((table) => table.address).sort()).toEqual([
      'module.monitoring.azurerm_log_analytics_workspace_table.security["AppTraces"]',
      'module.monitoring.azurerm_log_analytics_workspace_table.security["AzureActivity"]',
    ]);
    expect([...retainedTableNames(tree, INLINE_SCENARIO)].sort()).toEqual([
      'AppTraces',
      'AzureActivity',
    ]);
  });

  it('leaves out of the retention list a table at other values or outside its workspace', () => {
    const tree = inlineMonitoring(`
resource "azurerm_log_analytics_workspace_table" "short" {
  name                    = "AppTraces"
  workspace_id            = azurerm_log_analytics_workspace.this.id
  retention_in_days       = 90
  total_retention_in_days = 730
}
resource "azurerm_log_analytics_workspace_table" "basic" {
  name                    = "AppRequests"
  workspace_id            = azurerm_log_analytics_workspace.this.id
  plan                    = "Basic"
  retention_in_days       = 365
  total_retention_in_days = 730
}
resource "azurerm_log_analytics_workspace_table" "elsewhere" {
  name                    = "AzureActivity"
  workspace_id            = var.resource_group_id
  retention_in_days       = 365
  total_retention_in_days = 730
}
resource "azurerm_log_analytics_workspace_table" "kept" {
  name                    = "AzureDiagnostics"
  workspace_id            = azurerm_log_analytics_workspace.this.id
  retention_in_days       = 365
  total_retention_in_days = 730
}`);
    expect([...retainedTableNames(tree, INLINE_SCENARIO)]).toEqual(['AzureDiagnostics']);
  });

  it('reports a table whose instances cannot be evaluated', () => {
    const tree = inlineMonitoring(`
resource "azurerm_log_analytics_workspace_table" "unknown" {
  for_each                = var.not_declared
  name                    = each.key
  workspace_id            = azurerm_log_analytics_workspace.this.id
  retention_in_days       = 365
  total_retention_in_days = 730
}`);
    expect(readRetentionTables(tree, INLINE_SCENARIO).findings).toHaveLength(1);
  });

  it('reads the workspace and the component, their names and references', () => {
    const tree = inlineMonitoring('');
    const reading = readMonitoring(tree, INLINE_SCENARIO);
    expect(reading.findings).toEqual([]);
    expect(reading.workspaces.map((found) => [found.label, found.location])).toEqual([
      ['this', 'northeurope'],
    ]);
    expect(
      reading.components.map((found) => ({
        nameReference: found.nameReference,
        name: found.name,
        parentId: found.parentId,
        workspaceReference: found.workspaceReference,
        disableLocalAuth: found.disableLocalAuth,
      })),
    ).toEqual([
      {
        nameReference: 'var.application_insights_name',
        name: 'tayzu-sandbox-appi',
        parentId: '/subscriptions/subscription-sentinel/resourceGroups/tayzu-sandbox',
        workspaceReference: 'azurerm_log_analytics_workspace.this.id',
        disableLocalAuth: true,
      },
    ]);
  });

  it('reports an azurerm_application_insights', () => {
    const tree = inlineMonitoring(
      '',
      `resource "azurerm_application_insights" "legacy" {
  name                = "x"
  location            = var.location
  resource_group_name = "rg"
  application_type    = "web"
}`,
    );
    expect(readMonitoring(tree, INLINE_SCENARIO).azurermComponents).toEqual([
      './modules/monitoring: azurerm_application_insights.legacy',
    ]);
  });

  it.each([
    { value: undefined, keys: [] },
    { value: null, keys: [] },
    { value: ['properties.AppId', 'id'], keys: [] },
    { value: ['properties.ConnectionString'], keys: ['properties.ConnectionString'] },
    { value: ['properties.instrumentationKey'], keys: ['properties.instrumentationKey'] },
    { value: ['*'], keys: ['*'] },
    { value: ['properties'], keys: ['properties'] },
    {
      value: new Map([['key', 'properties.InstrumentationKey']]),
      keys: ['properties.InstrumentationKey'],
    },
    { value: new Map([['all', '@']]), keys: ['@'] },
  ])('keyBearingExports($value) is $keys', ({ value, keys }) => {
    expect(keyBearingExports(value)).toEqual(keys);
  });
});

// =======================================================================================
// `046` task 8.2 (design D10; Resolved decisions Q41, Q45, Q56): the spec scenario
// "Platform resources send their logs" (`specs/platform-deployment/spec.md`): "**WHEN** an
// environment's IaC is statically checked **THEN** Front Door, the Container Apps
// environment, the database server and the key vault each send their required categories
// to the workspace, in resource-specific tables wherever the resource offers them and
// otherwise in the shared diagnostics table, and the database logs connections and
// disconnections".
//
// ## Contract (red phase: no diagnostic setting exists and the environment has no
// `logs_destination`)
//
// - `TAYZU_MON_003` (YAML under `infra/__fixtures__/checkov`): the Container Apps
//   environment has `logs_destination = "azure-monitor"` and no
//   `log_analytics_workspace_id` (Q41); every `azurerm_monitor_diagnostic_setting` connected
//   to a Front Door profile, a Container Apps environment, a PostgreSQL flexible server or a
//   key vault sets `log_analytics_workspace_id`, names its categories (no
//   `category_group`), includes the target's required categories, and is `Dedicated`, or
//   for Front Door unset or `AzureDiagnostics` (Q56). Zero failed checks per environment;
//   the run passes the environment and each of the four settings the reading finds.
// - The HCL reading (`readDiagnostics` in `__fixtures__/monitoring-infra.ts`), per
//   environment and scenario: no finding; each target type declared once, with one
//   instance; exactly one setting, with one instance, references it
//   (`target_resource_id = <type>.<name>.id`) from the target's own module; that setting
//   names the required categories in static `enabled_log` blocks, no `category_group`, no
//   `dynamic "enabled_log"`; its destination type is the target's; its
//   `log_analytics_workspace_id` is the monitoring module's workspace id,
//   `<resource group id>/providers/Microsoft.OperationalInsights/workspaces/<name>`, with
//   the name `tayzu-<env>-log` from the root's `local.workspace_name`; every table its
//   categories land in is in `infra/retention.json` and kept at 365/730; and the server that
//   sends its logs has `log_connections` and `log_disconnections` on.
// - Self-tests: the policy over `__fixtures__/checkov-mon-003/`; the reading over inline
//   trees.
//
// ## The placement (task 8.2) and the shape the implementation needs
//
// Checkov 3.4.6 connects resources only within one module, and leaves a resource out of
// both results when a checked attribute holds an id the root builds from
// `data.azurerm_resource_group.environment` (it does not render data sources). Measured
// on a scratch copy of `infra/`:
// - (a) each setting in its target's module, the workspace id built by the root: the
//   policy connects each setting to its target and grades all four plus the environment;
//   every other TAYZU_* policy keeps its results (TAYZU_NET_006 also passes the new
//   settings). Chosen.
// - (b) every setting in the monitoring module, the target ids built by the root: the
//   policy connects the workspace, but a check on the root-built `target_resource_id` is
//   unrendered, so it cannot tell which categories a setting owes. Rejected.
//
// So: the root adds `workspace_name = "tayzu-${var.environment}-log"` to its locals and
// passes `workspace_name = local.workspace_name` to `module "monitoring"`; each of the
// edge, containers, database and vault modules takes the workspace id as a variable, which
// the root sets in each module call to `"${data.azurerm_resource_group.environment.id}/
// providers/Microsoft.OperationalInsights/workspaces/${local.workspace_name}"` (as it sets
// `key_vault_id`; the reading's evaluator gives a root local no `data.*`, so the id is
// built in the call, not in a local), and declares one `azurerm_monitor_diagnostic_setting`
// with `target_resource_id = <its target>.id` and one `enabled_log { category = "..." }`
// per category. The environment gains `logs_destination = "azure-monitor"`. No module
// reads a `module.monitoring` output for a diagnostic setting; the one output a module reads
// is `workspace_customer_id`, the workspace's customer id that the containers module puts
// in the orphan-marker check's `ORPHAN_CHECK_WORKSPACE_ID` (task 10a.4, design D19; Q96,
// Q101), an environment variable's value, not an invariant a policy checks.
// =======================================================================================

const MON_003 = 'TAYZU_MON_003';
const DIAGNOSTIC_SETTING = 'azurerm_monitor_diagnostic_setting';
const CONTAINER_ENVIRONMENT = 'azurerm_container_app_environment';
const MON_003_FIXTURE = fileURLToPath(new URL('./__fixtures__/checkov-mon-003/', import.meta.url));

const mon003Runs = new Map<string, CheckovReport>();
let mon003FixtureRun: CheckovReport | undefined;

beforeAll(async () => {
  const environmentRuns = ENVIRONMENTS.map(async ({ environment, path }) => {
    mon003Runs.set(environment, await runCheckov({ checks: [MON_003], varFile: path }));
  });
  const selfTest = (async () => {
    mon003FixtureRun = await runCheckov({
      checks: [MON_003],
      varFile: join(MON_003_FIXTURE, 'fixture.tfvars.json'),
      directory: MON_003_FIXTURE,
    });
  })();
  await Promise.all([...environmentRuns, selfTest]);
}, CHECKOV_TIMEOUT_MS);

function mon003Outcome(environment: string): CheckovPolicyOutcome {
  const report = mon003Runs.get(environment);
  if (report === undefined) throw new Error(`no ${MON_003} run for ${environment}`);
  return outcomeOf(report, MON_003);
}

function mon003Fixture(): CheckovPolicyOutcome {
  if (mon003FixtureRun === undefined) throw new Error(`no Checkov run of the ${MON_003} fixture`);
  return outcomeOf(mon003FixtureRun, MON_003);
}

/** The one setting that references `target` from the target's module, or a failure. */
function settingsOf(
  environment: string,
  scenario: Scenario,
  target: DiagnosticTarget,
): DiagnosticSettingReading[] {
  const reading = readDiagnostics(TREE, scenario);
  expect(reading.findings, `findings of the diagnostics reading (${environment})`).toEqual([]);
  const targets = reading.targets.filter((found) => found.type === target.type);
  expect(
    targets.map((found) => ({
      source: found.source,
      label: found.label,
      instances: found.instances,
    })),
    `the ${target.type} resources of ${environment} (${target.what}: exactly one, one instance)`,
  ).toHaveLength(1);
  const [only] = targets;
  expect(only?.instances, `the instances of ${target.what}`).toBe(1);
  return reading.settings.filter(
    (setting) =>
      only !== undefined &&
      setting.source === only.source &&
      setting.targetReference === only.reference,
  );
}

function onlySetting(
  environment: string,
  scenario: Scenario,
  target: DiagnosticTarget,
): DiagnosticSettingReading {
  const found = settingsOf(environment, scenario, target);
  expect(
    found.map((setting) => setting.address),
    `the diagnostic settings of ${target.what} in ${environment} (gate ` +
      `${scenario.gate ? 'on' : 'off'}): exactly one, in the target's module, with ` +
      `target_resource_id = ${target.type}.<name>.id`,
  ).toHaveLength(1);
  const [setting] = found;
  if (setting === undefined) throw new Error('unreachable');
  return setting;
}

const targetCases = environmentNames.flatMap((environment) =>
  DIAGNOSTIC_TARGETS.map((target) => ({ environment, what: target.what, target })),
);

describe('infra: Platform resources send their logs (046 D10, Q41, Q45, Q56; TAYZU_MON_003)', () => {
  it('TAYZU_MON_003 is a policy registered under infra/__fixtures__/checkov', () => {
    expect(
      [...registeredPolicyIds()],
      `no policy with id ${MON_003} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`,
    ).toContain(MON_003);
  });

  it.each(environmentNames)(
    '%s: zero failed TAYZU_MON_003 checks with the environment variables file',
    (environment) => {
      expect(
        mon003Outcome(environment).failed.map(describeResult),
        `resources failing ${MON_003}`,
      ).toEqual([]);
    },
  );

  it.each(environmentNames)(
    '%s: TAYZU_MON_003 passes the Container Apps environment and the setting of each of the four targets',
    (environment) => {
      const outcome = mon003Outcome(environment);
      const passed = resources(outcome.passed);
      expect(
        ofType(outcome.passed, CONTAINER_ENVIRONMENT).map(describeResult),
        `${MON_003} passed Container Apps environments (exactly one)`,
      ).toHaveLength(1);
      const scenario = firstScenario(environment);
      for (const target of DIAGNOSTIC_TARGETS) {
        const setting = onlySetting(environment, scenario, target);
        expect(
          passed,
          `${MON_003} did not pass ${target.what}'s setting ${setting.address} (passed: ` +
            `${
              ofType(outcome.passed, DIAGNOSTIC_SETTING)
                .map((r) => r.resource)
                .join(', ') || 'none'
            })`,
        ).toContain(setting.address);
      }
    },
  );

  it.each(environmentNames)(
    '%s: the Container Apps environment sends its logs to azure-monitor, with no workspace of its own (Q41)',
    (environment) => {
      for (const scenario of environmentScenarios(environment)) {
        const reading = readDiagnostics(TREE, scenario);
        expect(reading.findings, `findings (${environment})`).toEqual([]);
        expect(
          reading.environments.map((found) => ({
            instances: found.instances,
            logsDestination: found.logsDestination,
            declaresWorkspaceId: found.declaresWorkspaceId,
          })),
          `the Container Apps environments of ${environment}`,
        ).toEqual([
          {
            instances: 1,
            logsDestination: ENVIRONMENT_LOGS_DESTINATION,
            declaresWorkspaceId: false,
          },
        ]);
      }
    },
  );

  it.each(targetCases)(
    '$environment: $what has exactly one diagnostic setting, in its own module',
    ({ environment, target }) => {
      for (const scenario of environmentScenarios(environment)) {
        expect(onlySetting(environment, scenario, target).instances, 'its instances').toBe(1);
      }
    },
  );

  it.each(targetCases)(
    '$environment: $what sends its required categories, each named in an enabled_log block',
    ({ environment, target }) => {
      for (const scenario of environmentScenarios(environment)) {
        const setting = onlySetting(environment, scenario, target);
        for (const category of target.categories) {
          expect(setting.categories, `${setting.address}: enabled_log categories`).toContain(
            category,
          );
        }
        expect(
          setting.categoryGroups,
          `${setting.address}: category_group (name the categories)`,
        ).toEqual([]);
        expect(
          setting.dynamicLogBlocks,
          `${setting.address}: dynamic "enabled_log" blocks (write each category literally)`,
        ).toBe(0);
      }
    },
  );

  it.each(targetCases)(
    '$environment: $what writes to resource-specific tables where it offers them, otherwise to AzureDiagnostics (Q56)',
    ({ environment, target }) => {
      for (const scenario of environmentScenarios(environment)) {
        const setting = onlySetting(environment, scenario, target);
        const allowed =
          target.destination === DEDICATED
            ? [DEDICATED]
            : [undefined, null, SHARED_DIAGNOSTICS_TABLE];
        expect(
          allowed,
          `${setting.address}: log_analytics_destination_type = ${show(setting.destinationType)}`,
        ).toContain(setting.destinationType);
      }
    },
  );

  it.each(targetCases)(
    "$environment: $what sends to the monitoring module's workspace",
    ({ environment, target }) => {
      for (const scenario of environmentScenarios(environment)) {
        const monitoring = readMonitoring(TREE, scenario);
        const workspaces = monitoring.workspaces.filter(
          (found) => found.source === MONITORING_SOURCE,
        );
        expect(workspaces, `the workspaces of ${MONITORING_SOURCE}`).toHaveLength(1);
        const [workspace] = workspaces;
        const group = resourceGroupOf(scenario);
        expect(workspace?.resourceGroupName, "the workspace's resource group").toBe(group.name);
        const setting = onlySetting(environment, scenario, target);
        expect(setting.workspaceId, `${setting.address}: log_analytics_workspace_id`).toBe(
          workspaceResourceId(group.id, show(workspace?.name)),
        );
      }
    },
  );

  it.each(environmentNames)(
    '%s: the workspace is named tayzu-<env>-log by the root local the workspace ids are built from',
    (environment) => {
      const scenario = firstScenario(environment);
      const local = TREE.root.locals.get(WORKSPACE_NAME_LOCAL.slice('local.'.length));
      expect(local, `the root's ${WORKSPACE_NAME_LOCAL}`).toBeDefined();
      if (local === undefined) return;
      expect(evaluateInRoot(TREE, local, scenario), WORKSPACE_NAME_LOCAL).toBe(
        `tayzu-${environment}-log`,
      );
      const call = moduleCall(TREE, MONITORING_SOURCE);
      expect(
        dotted(call === undefined ? undefined : attribute(call.body, 'workspace_name')?.expression),
        'the root\'s module "monitoring" argument workspace_name',
      ).toBe(WORKSPACE_NAME_LOCAL);
      const workspaces = readMonitoring(TREE, scenario).workspaces;
      expect(
        workspaces.map((found) => found.name),
        `the workspace names of ${environment}`,
      ).toEqual([`tayzu-${environment}-log`]);
    },
  );

  it.each(targetCases)(
    '$environment: every table $what sends to is in infra/retention.json and kept at 365/730',
    ({ environment, target }) => {
      const listed = jsonWords(readJsonFile(RETENTION_PATH));
      for (const scenario of environmentScenarios(environment)) {
        const setting = onlySetting(environment, scenario, target);
        const tables = landingTables(setting);
        expect(tables, `${setting.address}: the tables it sends to`).not.toHaveLength(0);
        expect(
          tables.filter((table) => !listed.has(table)),
          `${setting.address}: tables infra/retention.json does not name`,
        ).toEqual([]);
        const retained = retainedTableNames(TREE, scenario);
        expect(
          tables.filter((table) => !retained.has(table)),
          `${setting.address}: tables not kept at 365/730`,
        ).toEqual([]);
      }
    },
  );

  it.each(environmentNames)(
    '%s: the database server that sends its logs logs connections and disconnections (D4)',
    (environment) => {
      const target = DIAGNOSTIC_TARGETS.find(
        (found) => found.type === 'azurerm_postgresql_flexible_server',
      );
      if (target === undefined) throw new Error('no database target');
      for (const scenario of environmentScenarios(environment)) {
        const setting = onlySetting(environment, scenario, target);
        const configurations = readDiagnostics(TREE, scenario).databaseConfigurations.filter(
          (found) =>
            found.source === setting.source && found.serverReference === setting.targetReference,
        );
        for (const name of ['log_connections', 'log_disconnections']) {
          expect(
            configurations
              .filter((found) => found.name === name)
              .map((found) => show(found.value).toLowerCase()),
            `the ${name} configuration of ${show(setting.targetReference)}`,
          ).toEqual(['on']);
        }
      }
    },
  );
});

// ---------------------------------------------------------------------------------------
// TAYZU_MON_003 self-test.
// ---------------------------------------------------------------------------------------

const MON_003_PASSES: readonly SelfTestCase[] = [
  {
    resource: `${CONTAINER_ENVIRONMENT}.compliant`,
    why: 'azure-monitor, no workspace on the environment',
  },
  {
    resource: `${DIAGNOSTIC_SETTING}.frontdoor_compliant`,
    why: "Front Door's three categories, destination type unset",
  },
  {
    resource: `${DIAGNOSTIC_SETTING}.frontdoor_azure_diagnostics`,
    why: 'the same with AzureDiagnostics declared and a metric',
  },
  {
    resource: `${DIAGNOSTIC_SETTING}.environment_compliant`,
    why: "the environment's two categories, Dedicated",
  },
  { resource: `${DIAGNOSTIC_SETTING}.server_compliant`, why: 'PostgreSQLLogs, Dedicated' },
  { resource: `${DIAGNOSTIC_SETTING}.vault_compliant`, why: 'AuditEvent, Dedicated' },
  {
    resource: `module.platform.${DIAGNOSTIC_SETTING}.vault`,
    why: 'a vault setting in its module, the workspace id from the caller',
  },
  {
    resource: `${DIAGNOSTIC_SETTING}.other_target`,
    why: 'a setting on another resource (out of scope)',
  },
  {
    resource: `${DIAGNOSTIC_SETTING}.subscription`,
    why: "the subscription's Activity Log (TAYZU_SUB_002's)",
  },
];

const MON_003_FAILS: readonly SelfTestCase[] = [
  {
    resource: `${CONTAINER_ENVIRONMENT}.log_analytics`,
    why: 'log-analytics, through the shared key (Q41)',
  },
  { resource: `${CONTAINER_ENVIRONMENT}.streamed_only`, why: 'no logs destination' },
  { resource: `${DIAGNOSTIC_SETTING}.frontdoor_no_waf`, why: 'Front Door without the WAF log' },
  {
    resource: `${DIAGNOSTIC_SETTING}.frontdoor_dedicated`,
    why: 'Front Door Dedicated: no resource-specific table (Q56)',
  },
  { resource: `${DIAGNOSTIC_SETTING}.frontdoor_category_group`, why: 'the allLogs group' },
  {
    resource: `${DIAGNOSTIC_SETTING}.frontdoor_no_workspace`,
    why: 'to a storage account, not a workspace',
  },
  {
    resource: `${DIAGNOSTIC_SETTING}.environment_no_system_logs`,
    why: 'the environment without ContainerAppSystemLogs',
  },
  {
    resource: `${DIAGNOSTIC_SETTING}.environment_azure_diagnostics`,
    why: 'the environment to AzureDiagnostics',
  },
  {
    resource: `${DIAGNOSTIC_SETTING}.server_no_server_logs`,
    why: 'the server without PostgreSQLLogs',
  },
  {
    resource: `${DIAGNOSTIC_SETTING}.server_azure_diagnostics`,
    why: 'the server to AzureDiagnostics, though PGSQLServerLogs exists',
  },
  { resource: `${DIAGNOSTIC_SETTING}.vault_no_audit`, why: 'the vault without AuditEvent' },
  {
    resource: `${DIAGNOSTIC_SETTING}.vault_category_group`,
    why: 'the vault with a category group',
  },
  {
    resource: `${DIAGNOSTIC_SETTING}.vault_azure_diagnostics`,
    why: 'the vault to AzureDiagnostics, though AZKVAuditLogs exists',
  },
  {
    resource: `${DIAGNOSTIC_SETTING}.vault_wrong_categories`,
    why: "Front Door's categories on the vault",
  },
];

describe('infra: TAYZU_MON_003 is not vacuous (self-test over __fixtures__/checkov-mon-003)', () => {
  it.each(MON_003_PASSES)('passes $resource: $why', ({ resource }) => {
    const outcome = mon003Fixture();
    expect(resources(outcome.passed)).toContain(resource);
    expect(resources(outcome.failed)).not.toContain(resource);
  });

  it.each(MON_003_FAILS)('fails $resource: $why', ({ resource }) => {
    const outcome = mon003Fixture();
    expect(resources(outcome.failed)).toContain(resource);
    expect(resources(outcome.passed)).not.toContain(resource);
  });
});

// ---------------------------------------------------------------------------------------
// The diagnostics reading's self-test, over inline trees.
// ---------------------------------------------------------------------------------------

const DIAGNOSTICS_ROOT = `
variable "environment" {
  type = string
}
locals {
  workspace_name = "tayzu-\${var.environment}-log"
}
data "azurerm_resource_group" "environment" {
  name = "tayzu-\${var.environment}"
}
module "vault" {
  source                     = "./modules/vault"
  log_analytics_workspace_id = "\${data.azurerm_resource_group.environment.id}/providers/Microsoft.OperationalInsights/workspaces/\${local.workspace_name}"
}
`;

function inlineVault(setting: string): InfraTree {
  return treeFromText(DIAGNOSTICS_ROOT, {
    './modules/vault': `
variable "log_analytics_workspace_id" {
  type = string
}
resource "azurerm_key_vault" "this" {
  name = "kv"
}
${setting}
`,
  });
}

describe('infra: the diagnostics reading is not vacuous (self-test over inline trees)', () => {
  it('reads a setting: its target in its module, the root-built workspace id, its categories', () => {
    const tree = inlineVault(`
resource "azurerm_monitor_diagnostic_setting" "vault" {
  name                           = "tayzu-logs"
  target_resource_id             = azurerm_key_vault.this.id
  log_analytics_workspace_id     = var.log_analytics_workspace_id
  log_analytics_destination_type = "Dedicated"
  enabled_log {
    category = "AuditEvent"
  }
  enabled_log {
    category = "AzurePolicyEvaluationDetails"
  }
  enabled_metric {
    category = "AllMetrics"
  }
}`);
    const reading = readDiagnostics(tree, INLINE_SCENARIO);
    expect(reading.findings).toEqual([]);
    expect(
      reading.targets.map((found) => [found.type, found.source, found.reference, found.instances]),
    ).toEqual([['azurerm_key_vault', './modules/vault', 'azurerm_key_vault.this.id', 1]]);
    expect(reading.settings).toEqual([
      {
        source: './modules/vault',
        label: 'vault',
        address: 'module.vault.azurerm_monitor_diagnostic_setting.vault',
        instances: 1,
        targetReference: 'azurerm_key_vault.this.id',
        targetType: 'azurerm_key_vault',
        workspaceId: workspaceResourceId(resourceGroupOf(INLINE_SCENARIO).id, 'tayzu-sandbox-log'),
        destinationType: 'Dedicated',
        categories: ['AuditEvent', 'AzurePolicyEvaluationDetails'],
        categoryGroups: [],
        dynamicLogBlocks: 0,
      },
    ]);
    const [setting] = reading.settings;
    if (setting === undefined) throw new Error('unreachable');
    expect(landingTables(setting)).toEqual(['AZKVAuditLogs', 'AZKVPolicyEvaluationDetailsLogs']);
  });

  it('reads category groups, dynamic blocks and an unset destination type (AzureDiagnostics)', () => {
    const tree = inlineVault(`
resource "azurerm_monitor_diagnostic_setting" "vault" {
  name                       = "tayzu-logs"
  target_resource_id         = azurerm_key_vault.this.id
  log_analytics_workspace_id = var.log_analytics_workspace_id
  enabled_log {
    category_group = "allLogs"
  }
  enabled_log {
    category = "AuditEvent"
  }
  dynamic "enabled_log" {
    for_each = toset(["AzurePolicyEvaluationDetails"])
    content {
      category = enabled_log.value
    }
  }
}`);
    const [setting] = readDiagnostics(tree, INLINE_SCENARIO).settings;
    expect(setting?.categoryGroups).toEqual(['allLogs']);
    expect(setting?.categories).toEqual(['AuditEvent']);
    expect(setting?.dynamicLogBlocks).toBe(1);
    expect(setting?.destinationType).toBeUndefined();
    if (setting === undefined) throw new Error('unreachable');
    expect(landingTables(setting)).toEqual([SHARED_DIAGNOSTICS_TABLE]);
  });

  it('names no table for a Dedicated category it does not know, so no retention list holds it', () => {
    const tree = inlineVault(`
resource "azurerm_monitor_diagnostic_setting" "vault" {
  name                           = "tayzu-logs"
  target_resource_id             = azurerm_key_vault.this.id
  log_analytics_workspace_id     = var.log_analytics_workspace_id
  log_analytics_destination_type = "Dedicated"
  enabled_log {
    category = "NotACategory"
  }
}`);
    const [setting] = readDiagnostics(tree, INLINE_SCENARIO).settings;
    if (setting === undefined) throw new Error('no setting read');
    expect(landingTables(setting)).toEqual(['<no recorded table for NotACategory>']);
  });

  it('leaves the target type unknown for a literal id or a resource of another module', () => {
    const tree = inlineVault(`
resource "azurerm_monitor_diagnostic_setting" "literal" {
  name                       = "literal"
  target_resource_id         = "/subscriptions/s/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/kv"
  log_analytics_workspace_id = var.log_analytics_workspace_id
}
resource "azurerm_monitor_diagnostic_setting" "elsewhere" {
  name                       = "elsewhere"
  target_resource_id         = azurerm_key_vault.not_here.id
  log_analytics_workspace_id = var.log_analytics_workspace_id
}`);
    expect(
      readDiagnostics(tree, INLINE_SCENARIO).settings.map((found) => [
        found.label,
        found.targetType,
      ]),
    ).toEqual([
      ['literal', undefined],
      ['elsewhere', undefined],
    ]);
  });

  it('finds no setting for a target whose setting is missing', () => {
    const tree = inlineVault('');
    const reading = readDiagnostics(tree, INLINE_SCENARIO);
    expect(reading.findings).toEqual([]);
    expect(reading.settings).toEqual([]);
    expect(reading.targets.map((found) => found.reference)).toEqual(['azurerm_key_vault.this.id']);
  });

  it('reads the environment: its logs destination and whether it names a workspace', () => {
    const tree = treeFromText(DIAGNOSTICS_ROOT, {
      './modules/vault': `
resource "azurerm_container_app_environment" "good" {
  name             = "a"
  logs_destination = "azure-monitor"
}
resource "azurerm_container_app_environment" "keyed" {
  name                       = "b"
  logs_destination           = "log-analytics"
  log_analytics_workspace_id = "x"
}
`,
    });
    expect(
      readDiagnostics(tree, INLINE_SCENARIO).environments.map((found) => [
        found.label,
        found.logsDestination,
        found.declaresWorkspaceId,
      ]),
    ).toEqual([
      ['good', 'azure-monitor', false],
      ['keyed', 'log-analytics', true],
    ]);
  });
});

// =======================================================================================
// `046` task 8.8 (design D1, D2, D11, D16; Resolved decisions Q11, Q13, Q96 to Q98, Q103; N5):
// the action group and the budget. Spec requirement "Alerts watch the declared signals"
// (`specs/platform-deployment/spec.md`): "Every alert rule MUST be defined as code [...] and
// MUST notify one action group that reaches the platform owner and the Visma GSOC channel.
// [...] Each subscription MUST have a monthly budget whose alerts reach the same action group.
// Notification addresses and budget amounts MUST come from the environment's deployment
// configuration, never from the repository." D11: "One action group per environment emailing
// the owner and the Visma GSOC channel, both addresses supplied as sensitive variables (never
// committed). Scheduled query rules (v2) read `infra/alerts/alerts.json` and the `.kql`
// files; metric alerts cover platform health and the collector. [...] A monthly consumption
// budget per subscription with 50, 80 and 100 % actual and 100 % forecast notifications to
// the action group; the amount is a sensitive variable supplied in `049` (Q11)." Q98: "every
// manifest alert carries `"action_group": "environment"`, which task 8.8 maps to the
// environment's one action group". Q103: "the rule's `summarize count()` returns one row with
// 0 on silence, so the HCL must evaluate that measure column, not the row count."
//
// ## Contract (red phase: infra/modules/alerts and infra/modules/budget are placeholders and
// the root calls neither)
//
// What Checkov sees (policies under `infra/__fixtures__/checkov`, zero failed checks per
// environment):
// - `TAYZU_MON_004`: every scheduled query rule (v2) and metric alert is enabled and has one
//   action naming exactly one `azurerm_monitor_action_group.<name>.id` of its own module. The
//   run passes every rule resource the tree declares, at least one of each type (a rule with
//   a for_each over the manifest is graded once, unexpanded).
// - `TAYZU_MON_005`: the action group is enabled and has exactly two `email_receiver` blocks,
//   no address holding `@`, each address a variable reference (`var.<x>`). The run passes the
//   one action group.
// - `TAYZU_MON_006`: the budget is monthly and notifies, each with an operator `GreaterThan`
//   or `GreaterThanOrEqualTo` and an action group id as its one contact group, at 50, 80 and
//   100 % actual and 100 % forecast; no notification is disabled. The run passes the one
//   budget.
//
// What only the HCL reading sees (`__fixtures__/alerts-infra.ts`), per environment, with the
// `workload_secrets_ready` gate on and off:
// - exactly one action group in the tree, in infra/modules/alerts (the root's `module
//   "alerts"`), one instance; every rule in that module; every rule instance enabled with one
//   action naming that group;
// - the manifest-to-HCL mapping of the reading's header: with the gate on, every
//   `alerts.json` entry becomes exactly one rule of its kind, keyed and named by the entry's
//   name, and no rule exists without an entry; with the gate off (Q104, N10), no rule
//   instance exists for an entry that reads a workload, every other entry becomes exactly
//   one rule carrying the same settings as with the gate on, and no metric alert targets a
//   resource the scenario does not create; the action group and the budget exist either way.
//   An entry reads a workload (`workloadReasons`) when it is an app or job metric alert, names
//   a `job`, or its query names an app or a job (`AppRoleName`, `JobName`), reads an app's
//   console log or reads the collector's own metrics (`otelcol_*`); the workloads are the
//   apps and jobs the tree creates only with the gate on (`gatedWorkloads`), and every entry
//   that fires when a count is below one is among those entries;
// - a scheduled query rule carries the entry's severity, frequency, window, query time range
//   override (or none), operator, threshold and the `.kql` text unchanged, scoped to the
//   monitoring module's workspace; a metric alert carries the entry's severity, frequency,
//   window, namespace, metric, aggregation, operator, threshold and dimensions, scoped to the
//   one resource the entry targets (its `resource`, else the one resource of its namespace's
//   type), which exists in the scenario;
// - Q103: every scheduled query rule evaluates its query's result column
//   (`metric_measure_column`) with an aggregation other than `Count`, and splits by exactly
//   the query's final `by` columns (`Include`, `["*"]`); every rule that fires when a count is
//   below one (operator `LessThan`) is among them, `q44-api-telemetry-absent` included;
// - the two receivers read two distinct root variables through the module call, each declared
//   `sensitive = true` with no default and set by no environment file;
// - exactly one budget, in infra/modules/budget (the root's `module "budget"`), one instance,
//   for the current subscription (`data.azurerm_subscription.<label>.id` of its own module,
//   no `subscription_id`), monthly, its amount fed from a root variable declared
//   `sensitive = true` with no default and set by no environment file; its notifications
//   include D11's four, and every notification's one contact group is the action group's id,
//   `<resource group id>/providers/Microsoft.Insights/actionGroups/<the group's name>`; the
//   environments' budgets have distinct names (one subscription may hold both).
// - Self-tests: each policy over `__fixtures__/checkov-mon-00{4,5,6}/`; the readings and
//   the checks over inline trees and mutated readings.
//
// ## The placement (task 8.8) and the shape the implementation needs
//
// Measured on a scratch copy of `infra/` with Checkov 3.4.6:
// - (a) the action group and every rule in infra/modules/alerts, the budget in
//   infra/modules/budget (D1 names both modules) with the action group's id built by the
//   root: TAYZU_MON_004 grades each rule's reference to the group of its own module (Checkov
//   connects them); TAYZU_MON_006 grades the budget's four notifications and that each goes
//   to an action group id (rendered as
//   `${data.azurerm_resource_group.environment.id}/providers/Microsoft.Insights/actionGroups/<name>`);
//   the reading ties that id to the one group. Every other TAYZU_* policy and every other
//   infra-*.test.ts keeps passing (the gitleaks path test aside, which needs a git checkout).
//   Chosen.
// - (b) the budget in infra/modules/alerts beside the group: Checkov could also connect the
//   budget to the group, but D1's `budget` module would stay empty. Rejected.
// - (c) the budget in infra/modules/subscription (task 8.3's subscription-level resources):
//   the same Checkov visibility as (a), against D1's module list. Rejected.
//
// So, the shape the implementation needs:
// - Root variables, each `sensitive = true` with no default: the owner's address, the GSOC
//   channel's address (names with the words `owner` and `gsoc` and `email` or `address`, read
//   by `infra-environments.test.ts`) and the budget amount (a name with `budget` or `amount`).
//   The root calls `module "alerts" { source = "./modules/alerts" ... }` feeding the two
//   address variables as `var.<root variable>` and the workspace id built as for the other
//   modules (`"${data.azurerm_resource_group.environment.id}/providers/
//   Microsoft.OperationalInsights/workspaces/${local.workspace_name}"`), the resource group's
//   id, and the names of the metric targets the manifest does not name (no module output),
//   from which the module builds each scope. Measured: a root-built vault id passed to the
//   alerts module, identical to the identities module's `key_vault_id`, stops Checkov
//   rendering the containers module's outputs and fails TAYZU_EDGE_006; passing the vault's
//   name (`local.vault_name`) instead keeps every policy green, with `depends_on` on
//   module.monitoring alone or on the target modules too. And `module "budget"` feeding the
//   amount as `var.<root variable>` and `action_group_id = "${data.azurerm_resource_group.
//   environment.id}/providers/Microsoft.Insights/actionGroups/${local.<group name>}"`, the
//   group's name from a root local the alerts module also names the group with.
// - Q104, measured on the same scratch copy: the rules that read a workload are gated on
//   `workload_secrets_ready` with one resource per kind and a for_each filter (`var.<gate>
//   || !<entry reads a workload>`). Once both a scheduled query rule and a metric alert
//   have a for_each that depends on the gate, Checkov 3.4.6 leaves module.edge's
//   `local.api_host_name` unrendered and TAYZU_EDGE_006 fails. So the edge origin inlines
//   the host template instead of the module local: `host_name` and `origin_host_header`
//   are both `"tayzu-api.${var.environment_default_domain}"` (shape (c)). With that, every
//   infra-*.test.ts passes and Checkov with every TAYZU_* policy reports no failure in
//   either environment; TAYZU_EDGE_006 is unchanged.
// - infra/modules/alerts: one `azurerm_monitor_action_group` with no `location` (global;
//   TAYZU_NET_006) and two static `email_receiver` blocks reading module variables; the rules
//   with a for_each over the manifest read by `jsondecode(file("${path.module}/../../alerts/
//   alerts.json"))`, keyed by name, `file("${path.module}/../../alerts/${each.value.query}")`
//   as the query, `action { action_groups = [azurerm_monitor_action_group.<name>.id] }` and
//   `action { action_group_id = azurerm_monitor_action_group.<name>.id }`. The measure column
//   and the dimensions may come from new manifest keys or any other way the reading's
//   evaluator handles (hcl-eval.ts: literals, templates, locals, variables, `each`, for
//   expressions, conditionals, `==`, `!=`, `&&`, `||`, `!`, `jsondecode`, `file`, `merge`,
//   `flatten`, `concat`, `toset`, `tolist`, `tomap`, `keys`, `values`, `distinct`, `length`,
//   `contains`, `lookup`, and `dynamic` blocks).
// - infra/modules/budget: `data "azurerm_subscription" "current" {}` and one
//   `azurerm_consumption_budget_subscription` with `subscription_id =
//   data.azurerm_subscription.current.id`, a per-environment name, the amount from a module
//   variable, and the four `notification` blocks with `contact_groups = [var.<group id>]`.
// =======================================================================================

const MON_004 = 'TAYZU_MON_004';
const MON_005 = 'TAYZU_MON_005';
const MON_006 = 'TAYZU_MON_006';
const ALERT_POLICIES = [MON_004, MON_005, MON_006] as const;

const ALERT_FIXTURES: Readonly<Record<string, string>> = {
  [MON_004]: fileURLToPath(new URL('./__fixtures__/checkov-mon-004/', import.meta.url)),
  [MON_005]: fileURLToPath(new URL('./__fixtures__/checkov-mon-005/', import.meta.url)),
  [MON_006]: fileURLToPath(new URL('./__fixtures__/checkov-mon-006/', import.meta.url)),
};

/** D1: the root's module calls of task 8.8. */
const ALERTS_CALL = 'alerts';
const BUDGET_CALL = 'budget';

const ALERTS_DIRECTORY = readAlertsDirectory(join(INFRA_DIR, 'alerts'));
const MANIFEST_ALERTS: readonly AlertDefinition[] = ALERTS_DIRECTORY.alerts;

const alertRuns = new Map<string, CheckovReport>();
const alertFixtureRuns = new Map<string, CheckovReport>();

beforeAll(async () => {
  const environmentRuns = ENVIRONMENTS.map(async ({ environment, path }) => {
    alertRuns.set(environment, await runCheckov({ checks: [...ALERT_POLICIES], varFile: path }));
  });
  const selfTests = ALERT_POLICIES.map(async (policy) => {
    const dir = ALERT_FIXTURES[policy] ?? '';
    alertFixtureRuns.set(
      policy,
      await runCheckov({
        checks: [policy],
        varFile: join(dir, 'fixture.tfvars.json'),
        directory: dir,
      }),
    );
  });
  await Promise.all([...environmentRuns, ...selfTests]);
}, CHECKOV_TIMEOUT_MS);

function alertOutcome(environment: string, policy: string): CheckovPolicyOutcome {
  const report = alertRuns.get(environment);
  if (report === undefined) throw new Error(`no Checkov run of the alerts for ${environment}`);
  return outcomeOf(report, policy);
}

function alertFixture(policy: string): CheckovPolicyOutcome {
  const report = alertFixtureRuns.get(policy);
  if (report === undefined) throw new Error(`no Checkov run of the ${policy} fixture`);
  return outcomeOf(report, policy);
}

/** A Checkov address without its instance key. */
function withoutInstance(address: string): string {
  return address.replace(/\[[^\]]*\]$/, '');
}

/** The environment's scenario with the `workload_secrets_ready` gate on or off. */
function gateScenario(environment: string, gate: boolean): Scenario {
  const found = environmentScenarios(environment).find((scenario) => scenario.gate === gate);
  if (found === undefined)
    throw new Error(`no scenario for ${environment} with the gate ${String(gate)}`);
  return found;
}

const GATES = [true, false] as const;

function gateLabel(gate: boolean): string {
  return `gate ${gate ? 'on' : 'off'}`;
}

const alertsReadings = new Map<Scenario, ReturnType<typeof readAlerts>>();

function alertsOf(scenario: Scenario): ReturnType<typeof readAlerts> {
  const reading = alertsReadings.get(scenario) ?? readAlerts(TREE, scenario);
  alertsReadings.set(scenario, reading);
  expect(
    reading.findings,
    `findings of the alerts reading (${scenario.environment}, ${gateLabel(scenario.gate)})`,
  ).toEqual([]);
  return reading;
}

/** The one action group of the tree in a scenario, or a failure. */
function theActionGroup(scenario: Scenario): ActionGroupReading {
  const groups = alertsOf(scenario).actionGroups;
  expect(
    groups.map((group) => group.address),
    `the ${ACTION_GROUP} resources of ${scenario.environment} (exactly one, D11)`,
  ).toHaveLength(1);
  const [group] = groups;
  if (group === undefined) throw new Error('unreachable');
  return group;
}

/** The monitoring module's workspace id in a scenario. */
function workspaceIdOf(scenario: Scenario): string {
  const workspaces = readMonitoring(TREE, scenario).workspaces.filter(
    (found) => found.source === MONITORING_SOURCE,
  );
  expect(workspaces, `the workspaces of ${MONITORING_SOURCE}`).toHaveLength(1);
  return workspaceResourceId(resourceGroupOf(scenario).id, show(workspaces[0]?.name));
}

function targetsOf(scenario: Scenario): readonly MetricTarget[] {
  const reading = readMetricTargets(TREE, scenario);
  expect(reading.findings, `findings of the metric targets (${scenario.environment})`).toEqual([]);
  return reading.targets;
}

/** The rule instances keyed by an entry's name. */
function rulesNamed(scenario: Scenario, name: string): RuleReading[] {
  return alertsOf(scenario).rules.filter((rule) => rule.key === name);
}

function onlyRule(scenario: Scenario, alert: AlertDefinition): RuleReading {
  const found = rulesNamed(scenario, alert.name);
  expect(
    found.map((rule) => `${rule.address}[${rule.key}]`),
    `the rule instances of the alerts.json entry "${alert.name}" in ${scenario.environment} ` +
      `(${gateLabel(scenario.gate)}): exactly one`,
  ).toHaveLength(1);
  const [rule] = found;
  if (rule === undefined) throw new Error('unreachable');
  return rule;
}

function queryTextOf(alert: AlertDefinition): string | undefined {
  return alert.kind === 'scheduled_query' ? ALERTS_DIRECTORY.queries.get(alert.query) : undefined;
}

/** The one budget of the tree in a scenario, or a failure. */
function theBudget(scenario: Scenario): BudgetReading {
  const reading = readBudgets(TREE, scenario);
  expect(reading.findings, `findings of the budget reading (${scenario.environment})`).toEqual([]);
  expect(
    reading.budgets.map((budget) => budget.address),
    `the ${BUDGET} resources of ${scenario.environment} (exactly one, D11)`,
  ).toHaveLength(1);
  const [budget] = reading.budgets;
  if (budget === undefined) throw new Error('unreachable');
  return budget;
}

/** The keys of every environment variables file. */
function environmentFileKeys(): Set<string> {
  const keys = new Set<string>();
  for (const { path } of ENVIRONMENTS) {
    const record = readJsonFile(path);
    if (isRecord(record)) for (const key of Object.keys(record)) keys.add(key);
  }
  return keys;
}

/** A root variable holding an uncommitted value (N5): declared, sensitive, required, unset. */
function expectUncommittedRootVariable(name: string, what: string): void {
  expect(name, `${what}: fed from a root variable through the module call`).not.toBe('');
  const variable = readRootVariable(TREE, name);
  expect(variable.declared, `${what}: variable "${name}" is declared in infra/*.tf`).toBe(true);
  expect(variable.sensitive, `${what}: variable "${name}" has sensitive = true (N5)`).toBe(true);
  expect(variable.hasDefault, `${what}: variable "${name}" has no default (required, D1)`).toBe(
    false,
  );
  expect(
    environmentFileKeys().has(name),
    `${what}: no environment file sets "${name}" (supplied in 049 as TF_VAR_${name})`,
  ).toBe(false);
}

const scheduledAlerts = MANIFEST_ALERTS.filter((alert) => alert.kind === 'scheduled_query');
const metricAlerts = MANIFEST_ALERTS.filter((alert) => alert.kind === 'metric');
const belowOneAlerts = scheduledAlerts.filter(
  (alert) => (alert as unknown as Record<string, unknown>)['operator'] === 'LessThan',
);

const scheduledCases = environmentNames.flatMap((environment) =>
  scheduledAlerts.map((alert) => ({ environment, name: alert.name, alert })),
);
const metricCases = environmentNames.flatMap((environment) =>
  metricAlerts.map((alert) => ({ environment, name: alert.name, alert })),
);
const belowOneCases = environmentNames.flatMap((environment) =>
  belowOneAlerts.map((alert) => ({ environment, name: alert.name, alert })),
);
const gateCases = environmentNames.flatMap((environment) =>
  GATES.map((gate) => ({ environment, gate, label: gateLabel(gate) })),
);

// ---------------------------------------------------------------------------------------
// TAYZU_MON_004 and the rules.
// ---------------------------------------------------------------------------------------

describe('infra: Every alert rule notifies the one action group (046 D11, Q13, Q98; TAYZU_MON_004)', () => {
  it('TAYZU_MON_004, TAYZU_MON_005 and TAYZU_MON_006 are policies registered under infra/__fixtures__/checkov', () => {
    const registered = [...registeredPolicyIds()];
    for (const policy of ALERT_POLICIES) {
      expect(registered, `no policy with id ${policy} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`).toContain(
        policy,
      );
    }
  });

  it.each(environmentNames)(
    '%s: zero failed TAYZU_MON_004 checks with the environment variables file',
    (environment) => {
      expect(
        alertOutcome(environment, MON_004).failed.map(describeResult),
        `resources failing ${MON_004}`,
      ).toEqual([]);
    },
  );

  it.each(environmentNames)(
    '%s: TAYZU_MON_004 passes every rule resource the tree declares, at least one of each type',
    (environment) => {
      const outcome = alertOutcome(environment, MON_004);
      for (const type of [SCHEDULED_QUERY_RULE, METRIC_ALERT]) {
        expect(
          ofType(outcome.passed, type).map(describeResult),
          `${MON_004} passed ${type} resources (at least one)`,
        ).not.toHaveLength(0);
      }
      const passed = new Set(outcome.passed.map((result) => withoutInstance(result.resource)));
      for (const resource of alertsOf(gateScenario(environment, true)).ruleResources) {
        expect(
          passed.has(resource.address),
          `${MON_004} did not pass ${resource.address} (passed: ${
            [...passed].join(', ') || 'none'
          })`,
        ).toBe(true);
      }
    },
  );

  it.each(gateCases)(
    '$environment ($label): exactly one action group, in infra/modules/alerts, one instance',
    ({ environment, gate }) => {
      const call = moduleCall(TREE, ALERTS_SOURCE);
      expect(call?.labels[0], `the root's module block with source = "${ALERTS_SOURCE}"`).toBe(
        ALERTS_CALL,
      );
      const group = theActionGroup(gateScenario(environment, gate));
      expect(group.source, `the module that declares ${group.address}`).toBe(ALERTS_SOURCE);
      expect(group.instances, `the instances of ${group.address}`).toBe(1);
    },
  );

  it.each(environmentNames)(
    '%s: every rule is in infra/modules/alerts, beside the action group',
    (environment) => {
      const reading = alertsOf(gateScenario(environment, true));
      expect(reading.ruleResources, 'the rule resources of the tree').not.toHaveLength(0);
      expect(
        reading.ruleResources
          .filter((resource) => resource.source !== ALERTS_SOURCE)
          .map((resource) => resource.address),
        `rule resources outside ${ALERTS_SOURCE}`,
      ).toEqual([]);
    },
  );

  it.each(gateCases)(
    '$environment ($label): every rule instance is enabled and has one action naming the one action group',
    ({ environment, gate }) => {
      const scenario = gateScenario(environment, gate);
      const marker = actionGroupIdMarker(theActionGroup(scenario).label);
      const rules = alertsOf(scenario).rules;
      expect(rules, 'the rule instances').not.toHaveLength(0);
      expect(rules.flatMap((rule) => actionProblems(rule, marker))).toEqual([]);
    },
  );
});

describe('infra: every alerts.json entry becomes exactly one rule (046 D11; Q96, Q97, Q98, Q103)', () => {
  it('infra/alerts/alerts.json is well formed and holds alerts of both kinds', () => {
    expect(ALERTS_DIRECTORY.problems, 'problems of infra/alerts/alerts.json').toEqual([]);
    expect(scheduledAlerts, 'scheduled_query entries').not.toHaveLength(0);
    expect(metricAlerts, 'metric entries').not.toHaveLength(0);
  });

  it.each(environmentNames)(
    '%s (gate on): every entry becomes exactly one rule of its kind, by name, and no rule exists without an entry',
    (environment) => {
      const rules = alertsOf(gateScenario(environment, true)).rules;
      expect(mappingProblems(rules, MANIFEST_ALERTS, true)).toEqual([]);
    },
  );

  it.each(environmentNames)(
    "%s (gate off): every rule is one entry's, none twice, and no metric alert targets a resource the scenario does not create",
    (environment) => {
      const scenario = gateScenario(environment, false);
      const rules = alertsOf(scenario).rules;
      expect(mappingProblems(rules, MANIFEST_ALERTS, false), 'the mapping').toEqual([]);
      const targets = targetsOf(scenario);
      const group = resourceGroupOf(scenario).id;
      const problems = metricAlerts.flatMap((alert) =>
        rulesNamed(scenario, alert.name).flatMap((rule) =>
          metricRuleProblems(rule, alert, group, targets).filter((problem) =>
            problem.includes('has no instance in this scenario'),
          ),
        ),
      );
      expect(problems, 'metric alerts on resources this scenario does not create').toEqual([]);
    },
  );

  it.each(scheduledCases)(
    "$environment: $name carries the manifest's severity, frequency, window, override, operator, threshold and query, on the workspace",
    ({ environment, alert }) => {
      const scenario = gateScenario(environment, true);
      const rule = onlyRule(scenario, alert);
      expect(rule.type, `the type of ${alert.name}'s rule`).toBe(SCHEDULED_QUERY_RULE);
      expect(
        scheduledRuleProblems(
          rule,
          alert,
          queryTextOf(alert),
          workspaceIdOf(scenario),
          scenario.variables,
        ),
      ).toEqual([]);
    },
  );

  it.each(scheduledCases)(
    "$environment: $name evaluates its query's measure column, not the row count, split by its by columns (Q103)",
    ({ environment, alert }) => {
      const rule = onlyRule(gateScenario(environment, true), alert);
      expect(measureProblems(rule, queryTextOf(alert) ?? '')).toEqual([]);
    },
  );

  it('the rules that fire when a count is below one include the API telemetry absence rule (Q103)', () => {
    expect(belowOneAlerts.map((alert) => alert.name)).toContain('q44-api-telemetry-absent');
  });

  it.each(belowOneCases)(
    '$environment: $name, which fires when its count is below one, evaluates the count it returns, which is 0 on silence (Q103)',
    ({ environment, alert }) => {
      const text = queryTextOf(alert) ?? '';
      const shape = queryShape(text);
      expect(typeof shape, `the result of ${alert.query}: ${JSON.stringify(shape)}`).toBe('object');
      const rule = onlyRule(gateScenario(environment, true), alert);
      expect(measureProblems(rule, text)).toEqual([]);
    },
  );

  it.each(metricCases)(
    "$environment: $name carries the manifest's severity, frequency, window, metric, aggregation, operator, threshold and dimensions, on its one target",
    ({ environment, alert }) => {
      const scenario = gateScenario(environment, true);
      const rule = onlyRule(scenario, alert);
      expect(rule.type, `the type of ${alert.name}'s rule`).toBe(METRIC_ALERT);
      expect(
        metricRuleProblems(rule, alert, resourceGroupOf(scenario).id, targetsOf(scenario)),
      ).toEqual([]);
    },
  );
});

// ---------------------------------------------------------------------------------------
// Q104: the rules that read a workload exist only with the gate on.
// ---------------------------------------------------------------------------------------

function alertField(alert: AlertDefinition, key: string): unknown {
  return (alert as unknown as Readonly<Record<string, unknown>>)[key];
}

/** The workloads the gate controls in an environment, read from the tree (gate on, not off). */
function workloadsOf(environment: string): string[] {
  return gatedWorkloads(
    targetsOf(gateScenario(environment, true)),
    targetsOf(gateScenario(environment, false)),
  );
}

interface ClassifiedAlert {
  readonly alert: AlertDefinition;
  /** Why the entry reads a workload (Q104); empty when it reads none. */
  readonly reasons: readonly string[];
}

/** Every alerts.json entry with the reasons it reads a workload, in an environment. */
function classifiedAlerts(environment: string): ClassifiedAlert[] {
  const workloads = workloadsOf(environment);
  return MANIFEST_ALERTS.map((alert) => ({
    alert,
    reasons: workloadReasons(alert, queryTextOf(alert), workloads),
  }));
}

function readsWorkload(entry: ClassifiedAlert): boolean {
  return entry.reasons.length > 0;
}

/** An entry that fires when a count is below one: `LessThan` a threshold of at most 1. */
function firesBelowOne(alert: AlertDefinition): boolean {
  const threshold = alertField(alert, 'threshold');
  return (
    alertField(alert, 'operator') === 'LessThan' && typeof threshold === 'number' && threshold <= 1
  );
}

/** The apps and jobs alerts.json names: each `job`, and each app or job metric's `resource`. */
function workloadsNamedByTheManifest(): string[] {
  const named: string[] = [];
  for (const alert of MANIFEST_ALERTS) {
    const job = alertField(alert, 'job');
    if (typeof job === 'string') named.push(job);
    const type = METRIC_TARGET_TYPES.get(
      String(alertField(alert, 'metric_namespace')).toLowerCase(),
    );
    const resource = alertField(alert, 'resource');
    if (type !== undefined && WORKLOAD_TYPES.includes(type) && typeof resource === 'string') {
      named.push(resource);
    }
  }
  return [...new Set(named)].sort();
}

describe('infra: Rules that read a workload exist only with the gate on (046 Q104, N10)', () => {
  it.each(environmentNames)(
    '%s: every app and job alerts.json names is a workload the gate controls',
    (environment) => {
      const workloads = workloadsOf(environment);
      const named = workloadsNamedByTheManifest();
      expect(named, 'the apps and jobs alerts.json names').not.toHaveLength(0);
      expect(
        named.filter((name) => !workloads.includes(name)),
        `apps or jobs named by alerts.json that do not exist only with the gate on (the gated workloads: ${workloads.join(', ')})`,
      ).toEqual([]);
    },
  );

  it.each(environmentNames)(
    '%s: entries of both kinds read a workload and entries of both kinds read none, and every entry that fires when a count is below one reads a workload',
    (environment) => {
      const entries = classifiedAlerts(environment);
      for (const kind of ['scheduled_query', 'metric'] as const) {
        const ofKind = entries.filter((entry) => entry.alert.kind === kind);
        expect(
          ofKind.filter(readsWorkload).map((entry) => entry.alert.name),
          `${kind} entries that read a workload`,
        ).not.toHaveLength(0);
        expect(
          ofKind.filter((entry) => !readsWorkload(entry)).map((entry) => entry.alert.name),
          `${kind} entries that read no workload`,
        ).not.toHaveLength(0);
      }
      const belowOne = entries.filter((entry) => firesBelowOne(entry.alert));
      expect(
        belowOne.map((entry) => entry.alert.name),
        'the entries that fire when a count is below one',
      ).toContain('q44-api-telemetry-absent');
      expect(
        belowOne.filter((entry) => !readsWorkload(entry)).map((entry) => entry.alert.name),
        'entries that fire when a count is below one but read no workload',
      ).toEqual([]);
    },
  );

  it.each(environmentNames)(
    '%s (gate off): no rule instance exists for an entry that reads a workload',
    (environment) => {
      const rules = alertsOf(gateScenario(environment, false)).rules;
      expect(rules, 'the rule instances with the gate off').not.toHaveLength(0);
      const reasons = new Map(
        classifiedAlerts(environment)
          .filter(readsWorkload)
          .map((entry) => [entry.alert.name, entry.reasons] as const),
      );
      expect(
        rules
          .filter((rule) => reasons.has(rule.key))
          .map(
            (rule) => `${rule.address}[${rule.key}]: ${(reasons.get(rule.key) ?? []).join('; ')}`,
          ),
        'rule instances on a workload the scenario does not create',
      ).toEqual([]);
    },
  );

  it.each(environmentNames)(
    '%s (gate off): every entry that reads no workload becomes exactly one rule of its kind, by name',
    (environment) => {
      const rules = alertsOf(gateScenario(environment, false)).rules;
      const others = classifiedAlerts(environment)
        .filter((entry) => !readsWorkload(entry))
        .map((entry) => entry.alert);
      const names = new Set(others.map((alert) => alert.name));
      expect(
        mappingProblems(
          rules.filter((rule) => names.has(rule.key)),
          others,
          true,
        ),
      ).toEqual([]);
    },
  );

  it.each(environmentNames)(
    "%s (gate off): each of those rules carries its entry's settings, query, measure and scope",
    (environment) => {
      const scenario = gateScenario(environment, false);
      const others = classifiedAlerts(environment)
        .filter((entry) => !readsWorkload(entry))
        .map((entry) => entry.alert);
      const found = others.flatMap((alert) =>
        rulesNamed(scenario, alert.name).map((rule) => ({ alert, rule })),
      );
      expect(
        found.map(({ alert }) => alert.name),
        'the rules of the entries that read no workload, one each',
      ).toEqual(others.map((alert) => alert.name));
      const problems = found.flatMap(({ alert, rule }) => {
        if (alert.kind === 'metric') {
          return metricRuleProblems(rule, alert, resourceGroupOf(scenario).id, targetsOf(scenario));
        }
        const text = queryTextOf(alert);
        return [
          ...scheduledRuleProblems(rule, alert, text, workspaceIdOf(scenario), scenario.variables),
          ...measureProblems(rule, text ?? ''),
        ];
      });
      expect(problems).toEqual([]);
    },
  );
});

// ---------------------------------------------------------------------------------------
// TAYZU_MON_005 and the receivers.
// ---------------------------------------------------------------------------------------

describe('infra: The action group emails the owner and the GSOC channel (046 D1, D11, Q13, N5; TAYZU_MON_005)', () => {
  it.each(environmentNames)(
    '%s: zero failed TAYZU_MON_005 checks with the environment variables file',
    (environment) => {
      expect(
        alertOutcome(environment, MON_005).failed.map(describeResult),
        `resources failing ${MON_005}`,
      ).toEqual([]);
    },
  );

  it.each(environmentNames)('%s: TAYZU_MON_005 passes the one action group', (environment) => {
    const group = theActionGroup(gateScenario(environment, true));
    expect(
      alertOutcome(environment, MON_005).passed.map((result) => withoutInstance(result.resource)),
      `${MON_005} passed action groups`,
    ).toEqual([group.address]);
  });

  it.each(environmentNames)(
    '%s: two static email receivers, each address a variable fed from its own root variable',
    (environment) => {
      const group = theActionGroup(gateScenario(environment, true));
      expect(group.dynamicReceivers, `${group.address}: dynamic "email_receiver" blocks`).toBe(0);
      expect(
        group.receivers.map((receiver) => receiver.reference),
        `${group.address}: the email_receiver blocks (the owner and the GSOC channel)`,
      ).toHaveLength(2);
      for (const receiver of group.receivers) {
        expect(
          receiver.reference,
          `${group.address}: an email_address that is not a variable`,
        ).toMatch(/^var\.[A-Za-z_][A-Za-z0-9_-]*$/);
        expect(
          receiver.rootVariable,
          `${group.address}: the root variable ${String(receiver.reference)} is fed from`,
        ).not.toBe('');
      }
      const roots = group.receivers.map((receiver) => receiver.rootVariable);
      expect(new Set(roots).size, `the receivers' root variables: ${roots.join(', ')}`).toBe(2);
    },
  );

  it.each(environmentNames)(
    '%s: each address variable is sensitive, required and set by no environment file (N5)',
    (environment) => {
      const group = theActionGroup(gateScenario(environment, true));
      expect(group.receivers, `${group.address}: email receivers`).not.toHaveLength(0);
      for (const receiver of group.receivers) {
        expectUncommittedRootVariable(receiver.rootVariable, `${group.address}'s receiver`);
      }
    },
  );
});

// ---------------------------------------------------------------------------------------
// TAYZU_MON_006 and the budget.
// ---------------------------------------------------------------------------------------

describe('infra: The monthly budget notifies the action group (046 D11, D16, Q11, N5; TAYZU_MON_006)', () => {
  it.each(environmentNames)(
    '%s: zero failed TAYZU_MON_006 checks with the environment variables file',
    (environment) => {
      expect(
        alertOutcome(environment, MON_006).failed.map(describeResult),
        `resources failing ${MON_006}`,
      ).toEqual([]);
    },
  );

  it.each(environmentNames)('%s: TAYZU_MON_006 passes the one budget', (environment) => {
    const budget = theBudget(gateScenario(environment, true));
    expect(
      alertOutcome(environment, MON_006).passed.map((result) => withoutInstance(result.resource)),
      `${MON_006} passed budgets`,
    ).toEqual([budget.address]);
  });

  it.each(gateCases)(
    '$environment ($label): exactly one budget, in infra/modules/budget, one instance (D1, D16)',
    ({ environment, gate }) => {
      const call = moduleCall(TREE, BUDGET_SOURCE);
      expect(call?.labels[0], `the root's module block with source = "${BUDGET_SOURCE}"`).toBe(
        BUDGET_CALL,
      );
      const budget = theBudget(gateScenario(environment, gate));
      expect(budget.source, `the module that declares ${budget.address}`).toBe(BUDGET_SOURCE);
      expect(budget.instances, `the instances of ${budget.address}`).toBe(1);
    },
  );

  it.each(environmentNames)('%s: it budgets the current subscription, monthly', (environment) => {
    const budget = theBudget(gateScenario(environment, true));
    expect(budget.subscription, `${budget.address}: subscription_id`).toMatch(
      /^data\.azurerm_subscription\.[A-Za-z0-9_-]+\.id$/,
    );
    expect(budget.dataDeclared, `${budget.address}: the data block, in ${budget.source}`).toBe(
      true,
    );
    expect(
      budget.dataNamesSubscription,
      `${budget.address}: the data block sets subscription_id (another subscription)`,
    ).toBe(false);
    expect([undefined, null, 'Monthly'], `${budget.address}: time_grain`).toContain(
      budget.timeGrain,
    );
  });

  it.each(gateCases)(
    "$environment ($label): 50, 80 and 100 % actual and 100 % forecast, every notification to the action group's id",
    ({ environment, gate }) => {
      const scenario = gateScenario(environment, gate);
      const group = theActionGroup(scenario);
      expect(typeof group.name, `${group.address}: its name`).toBe('string');
      const budget = theBudget(scenario);
      expect(
        notificationProblems(
          budget,
          actionGroupResourceId(resourceGroupOf(scenario).id, show(group.name)),
        ),
      ).toEqual([]);
    },
  );

  it.each(environmentNames)(
    '%s: the amount is a sensitive, required root variable set by no environment file (Q11, N5)',
    (environment) => {
      const budget = theBudget(gateScenario(environment, true));
      expectUncommittedRootVariable(budget.amountRootVariable, `${budget.address}'s amount`);
    },
  );

  it("the environments' budgets have distinct names (one subscription may hold both)", () => {
    const names = environmentNames.map((environment) =>
      show(theBudget(gateScenario(environment, true)).name),
    );
    expect(new Set(names).size, `the budgets' names: ${names.join(', ')}`).toBe(
      environmentNames.length,
    );
  });
});

// ---------------------------------------------------------------------------------------
// TAYZU_MON_004 to TAYZU_MON_006 self-tests.
// ---------------------------------------------------------------------------------------

const ALERT_SELF_TESTS: readonly {
  readonly policy: string;
  readonly passes: readonly SelfTestCase[];
  readonly fails: readonly SelfTestCase[];
}[] = [
  {
    policy: MON_004,
    passes: [
      { resource: `${SCHEDULED_QUERY_RULE}.compliant`, why: 'one action naming the group' },
      { resource: `${SCHEDULED_QUERY_RULE}.enabled_explicitly`, why: 'enabled = true' },
      { resource: `${METRIC_ALERT}.compliant`, why: 'one action naming the group' },
      {
        resource: `module.alerts.${SCHEDULED_QUERY_RULE}.rule`,
        why: 'the for_each over the manifest in its module, graded unexpanded',
      },
      {
        resource: `module.alerts.${METRIC_ALERT}.rule`,
        why: 'the for_each over the manifest in its module, graded unexpanded',
      },
    ],
    fails: [
      { resource: `${SCHEDULED_QUERY_RULE}.no_action`, why: 'no action block' },
      { resource: `${SCHEDULED_QUERY_RULE}.empty_action`, why: 'an action with no group' },
      { resource: `${SCHEDULED_QUERY_RULE}.two_groups`, why: 'two action groups' },
      { resource: `${SCHEDULED_QUERY_RULE}.literal_group`, why: 'a literal group id' },
      { resource: `${SCHEDULED_QUERY_RULE}.disabled`, why: 'enabled = false' },
      { resource: `${METRIC_ALERT}.no_action`, why: 'no action block' },
      { resource: `${METRIC_ALERT}.two_actions`, why: 'two action blocks' },
      { resource: `${METRIC_ALERT}.literal_group`, why: 'a literal group id' },
      { resource: `${METRIC_ALERT}.disabled`, why: 'enabled = false' },
    ],
  },
  {
    policy: MON_005,
    passes: [
      { resource: `${ACTION_GROUP}.compliant`, why: 'two receivers, each a root variable' },
      { resource: `${ACTION_GROUP}.enabled_explicitly`, why: 'enabled = true' },
      {
        resource: `module.alerts.${ACTION_GROUP}.environment`,
        why: 'module variables fed by root variables with no value',
      },
    ],
    fails: [
      { resource: `${ACTION_GROUP}.literal_address`, why: 'a literal address' },
      {
        resource: `${ACTION_GROUP}.defaulted_variable`,
        why: 'a variable whose committed default is an address',
      },
      { resource: `${ACTION_GROUP}.local_address`, why: 'a local, not a variable' },
      { resource: `${ACTION_GROUP}.one_receiver`, why: 'the GSOC channel is missing' },
      { resource: `${ACTION_GROUP}.no_receiver`, why: 'no receiver' },
      { resource: `${ACTION_GROUP}.three_receivers`, why: 'a third receiver' },
      { resource: `${ACTION_GROUP}.disabled`, why: 'enabled = false' },
    ],
  },
  {
    policy: MON_006,
    passes: [
      { resource: `${BUDGET}.compliant`, why: 'the four notifications to the action group' },
      {
        resource: `${BUDGET}.defaults`,
        why: "time_grain and the actual threshold types left to the provider's defaults",
      },
      { resource: `${BUDGET}.extra_notification`, why: 'a fifth notification (left open)' },
      {
        resource: `module.budget.${BUDGET}.monthly`,
        why: 'in its module, the group id built by the root',
      },
    ],
    fails: [
      { resource: `${BUDGET}.no_50`, why: 'no 50 % actual' },
      { resource: `${BUDGET}.no_80`, why: 'no 80 % actual' },
      { resource: `${BUDGET}.no_100_actual`, why: 'no 100 % actual' },
      { resource: `${BUDGET}.no_forecast`, why: 'no 100 % forecast' },
      { resource: `${BUDGET}.forecast_at_90`, why: 'the forecast at 90 %' },
      {
        resource: `${BUDGET}.forecast_only_at_100`,
        why: 'a forecast in place of the 100 % actual',
      },
      { resource: `${BUDGET}.equal_operator`, why: 'operator EqualTo' },
      { resource: `${BUDGET}.emails_only`, why: 'a notification with no action group' },
      { resource: `${BUDGET}.not_an_action_group`, why: 'a contact group that is not a group' },
      { resource: `${BUDGET}.two_groups`, why: 'two contact groups' },
      { resource: `${BUDGET}.disabled_notification`, why: 'a disabled notification' },
      { resource: `${BUDGET}.quarterly`, why: 'time_grain Quarterly' },
    ],
  },
];

for (const { policy, passes, fails } of ALERT_SELF_TESTS) {
  describe(`infra: ${policy} is not vacuous (self-test over __fixtures__/${policy.replace('TAYZU_', 'checkov-').replace('_', '-').toLowerCase()})`, () => {
    it.each(passes)('passes $resource: $why', ({ resource }) => {
      const outcome = alertFixture(policy);
      expect(resources(outcome.passed)).toContain(resource);
      expect(resources(outcome.failed)).not.toContain(resource);
    });

    it.each(fails)('fails $resource: $why', ({ resource }) => {
      const outcome = alertFixture(policy);
      expect(resources(outcome.failed)).toContain(resource);
      expect(resources(outcome.passed)).not.toContain(resource);
    });
  });
}

// ---------------------------------------------------------------------------------------
// The alerts readings' self-tests, over inline trees and mutated readings.
// ---------------------------------------------------------------------------------------

describe('infra: queryShape reads each query result (046 Q103; self-test)', () => {
  it('reads every query of infra/alerts', () => {
    const unreadable = [...ALERTS_DIRECTORY.queries].flatMap(([file, text]) => {
      const shape = queryShape(text);
      return typeof shape === 'string' ? [`${file}: ${shape}`] : [];
    });
    expect(unreadable).toEqual([]);
  });

  it.each([
    {
      label: 'a count-only summarize',
      text: '// c\nAppTraces\n| where X == "a|b"\n| summarize ApiSignals = count()',
      shape: { measure: 'ApiSignals', dimensions: [] },
    },
    {
      label: 'a summarize by columns, named and bare',
      text: 'AppTraces\n| summarize Failures = count() by EventName, Kind = tostring(P["k"])',
      shape: { measure: 'Failures', dimensions: ['EventName', 'Kind'] },
    },
    {
      label: 'a by inside an argument is not the by clause',
      text: 'T | summarize Recent = sumif(Sum, Name == "by x")',
      shape: { measure: 'Recent', dimensions: [] },
    },
    {
      label: 'count',
      text: 'T | where A > 1 | count',
      shape: { measure: 'Count', dimensions: [] },
    },
    {
      label: 'a final project',
      text: 'T | summarize A = max(X), B = max(Y) | project Percent = 100.0 * A / B',
      shape: { measure: 'Percent', dimensions: [] },
    },
    {
      label: 'the last statement after a let',
      text: 'let n = 5;\nT | summarize Actors = count()',
      shape: { measure: 'Actors', dimensions: [] },
    },
  ])('reads $label', ({ text, shape }) => {
    expect(queryShape(text)).toEqual(shape);
  });

  it.each([
    { label: 'an unnamed aggregate', text: 'T | summarize count()', problem: /name/ },
    {
      label: 'two aggregates',
      text: 'T | summarize A = count(), B = sum(X)',
      problem: /2 aggregates/,
    },
    {
      label: 'a bin in the by clause',
      text: 'T | summarize A = count() by bin(TimeGenerated, 5m)',
      problem: /by clause/,
    },
    { label: 'a final where', text: 'T | summarize A = count() | where A > 0', problem: /where/ },
    { label: 'a two-column project', text: 'T | project A, B', problem: /one named column/ },
  ])('refuses $label', ({ text, problem }) => {
    const shape = queryShape(text);
    expect(typeof shape).toBe('string');
    expect(shape).toMatch(problem);
  });
});

const ALERTS_INLINE_ROOT = `
variable "environment" {
  type = string
}
variable "workload_secrets_ready" {
  type = bool
}
variable "owner_address" {
  type      = string
  sensitive = true
}
variable "budget_amount" {
  type      = number
  sensitive = true
}
locals {
  group_name = "tayzu-\${var.environment}-alerts"
}
data "azurerm_resource_group" "environment" {
  name = "tayzu-\${var.environment}"
}
module "alerts" {
  source                 = "./modules/alerts"
  owner                  = var.owner_address
  workload_secrets_ready = var.workload_secrets_ready
  group_name             = local.group_name
  group_id_base          = data.azurerm_resource_group.environment.id
}
module "budget" {
  source          = "./modules/budget"
  amount          = var.budget_amount
  action_group_id = "\${data.azurerm_resource_group.environment.id}/providers/Microsoft.Insights/actionGroups/\${local.group_name}"
}
`;

const ALERTS_INLINE_MODULE = `
variable "owner" {
  type = string
}
variable "workload_secrets_ready" {
  type = bool
}
variable "group_name" {
  type = string
}
variable "group_id_base" {
  type = string
}
locals {
  manifest = {
    "q-absent" = { severity = 1, frequency = "PT5M", window = "PT15M", by = ["Reason"] }
    "m-app"    = { severity = 1, frequency = "PT1M", window = "PT5M", by = [] }
  }
}
resource "azurerm_monitor_action_group" "environment" {
  name = var.group_name
  email_receiver {
    name          = "owner"
    email_address = var.owner
  }
  email_receiver {
    name          = "literal"
    email_address = "nobody"
  }
}
resource "azurerm_monitor_scheduled_query_rules_alert_v2" "rule" {
  for_each             = { for name, alert in local.manifest : name => alert if name == "q-absent" }
  name                 = "tayzu-\${each.key}"
  severity             = each.value.severity
  evaluation_frequency = each.value.frequency
  window_duration      = each.value.window
  scopes               = ["ws"]
  criteria {
    query                   = "T | summarize Signals = count() by Reason"
    time_aggregation_method = "Total"
    metric_measure_column   = "Signals"
    operator                = "LessThan"
    threshold               = 1
    dynamic "dimension" {
      for_each = each.value.by
      content {
        name     = dimension.value
        operator = "Include"
        values   = ["*"]
      }
    }
  }
  action {
    action_groups = [azurerm_monitor_action_group.environment.id]
  }
}
resource "azurerm_monitor_metric_alert" "rule" {
  for_each    = { for name, alert in local.manifest : name => alert if name == "m-app" && var.workload_secrets_ready }
  name        = each.key
  severity    = each.value.severity
  frequency   = each.value.frequency
  window_size = each.value.window
  scopes      = ["\${var.group_id_base}/providers/Microsoft.App/containerApps/tayzu-api"]
  criteria {
    metric_namespace = "Microsoft.App/containerApps"
    metric_name      = "Replicas"
    aggregation      = "Maximum"
    operator         = "LessThan"
    threshold        = 1
  }
  action {
    action_group_id = azurerm_monitor_action_group.environment.id
  }
}
resource "azurerm_monitor_metric_alert" "broken" {
  name     = upper("x")
  severity = 2
}
`;

const BUDGET_INLINE_MODULE = `
variable "amount" {
  type = number
}
variable "action_group_id" {
  type = string
}
data "azurerm_subscription" "current" {}
resource "azurerm_consumption_budget_subscription" "monthly" {
  name            = "monthly"
  subscription_id = data.azurerm_subscription.current.id
  amount          = var.amount
  notification {
    threshold      = 50
    operator       = "GreaterThan"
    contact_groups = [var.action_group_id]
  }
  dynamic "notification" {
    for_each = [80, 100]
    content {
      threshold      = notification.value
      threshold_type = "Actual"
      operator       = "GreaterThanOrEqualTo"
      contact_groups = [var.action_group_id]
    }
  }
  notification {
    threshold      = 100
    threshold_type = "Forecasted"
    operator       = "GreaterThan"
    contact_groups = [var.action_group_id]
  }
}
`;

const CONTAINERS_INLINE_MODULE = `
variable "workload_secrets_ready" {
  type = bool
}
resource "azurerm_container_app" "api" {
  count = var.workload_secrets_ready ? 1 : 0
  name  = "tayzu-api"
}
`;

function alertsInlineTree(): InfraTree {
  return treeFromText(
    `${ALERTS_INLINE_ROOT}
module "containers" {
  source                 = "./modules/containers"
  workload_secrets_ready = var.workload_secrets_ready
}
`,
    {
      [ALERTS_SOURCE]: ALERTS_INLINE_MODULE,
      [BUDGET_SOURCE]: BUDGET_INLINE_MODULE,
      './modules/containers': CONTAINERS_INLINE_MODULE,
    },
  );
}

function inlineAlertsScenario(gate: boolean): Scenario {
  return {
    environment: 'sandbox',
    host: 'tayzu.example.test',
    gate,
    variables: { environment: 'sandbox', workload_secrets_ready: gate },
  };
}

const INLINE_ALERTS: readonly AlertDefinition[] = [
  {
    name: 'q-absent',
    gate: 'Q44',
    severity: 1,
    signals: [],
    kind: 'scheduled_query',
    query: 'q-absent.kql',
    frequency: 'PT5M',
    window: 'PT15M',
    ...({ operator: 'LessThan', threshold: 1 } as object),
  },
  {
    name: 'm-app',
    gate: 'Q44',
    severity: 1,
    signals: [],
    kind: 'metric',
    metric_namespace: 'Microsoft.App/containerApps',
    metric_name: 'Replicas',
    ...({
      resource: 'tayzu-api',
      frequency: 'PT1M',
      window: 'PT5M',
      aggregation: 'Maximum',
      operator: 'LessThan',
      threshold: 1,
    } as object),
  },
];

const INLINE_QUERY = 'T | summarize Signals = count() by Reason';

function inlineRule(gate: boolean, key: string): RuleReading {
  const rule = readAlerts(alertsInlineTree(), inlineAlertsScenario(gate)).rules.find(
    (found) => found.key === key,
  );
  if (rule === undefined) throw new Error(`no inline rule ${key}`);
  return rule;
}

function mutated(rule: RuleReading, change: Partial<RuleReading>): RuleReading {
  return { ...rule, ...change };
}

function withCriteria(rule: RuleReading, values: Record<string, HclValue>): RuleReading {
  const [criteria] = rule.criteria;
  if (criteria === undefined) throw new Error('no criteria');
  return mutated(rule, {
    criteria: [{ ...criteria, values: new Map([...criteria.values, ...Object.entries(values)]) }],
  });
}

describe('infra: the alerts readings and checks are not vacuous (self-test over inline trees)', () => {
  it('reads the action group, its receivers and the root variables they are fed from', () => {
    const reading = readAlerts(alertsInlineTree(), inlineAlertsScenario(true));
    expect(
      reading.actionGroups.map((group) => ({
        source: group.source,
        address: group.address,
        name: group.name,
        receivers: group.receivers,
      })),
    ).toEqual([
      {
        source: ALERTS_SOURCE,
        address: `module.alerts.${ACTION_GROUP}.environment`,
        name: 'tayzu-sandbox-alerts',
        receivers: [
          { reference: 'var.owner', rootVariable: 'owner_address' },
          { reference: undefined, rootVariable: '' },
        ],
      },
    ]);
    expect(readRootVariable(alertsInlineTree(), 'owner_address')).toEqual({
      name: 'owner_address',
      declared: true,
      sensitive: true,
      hasDefault: false,
      type: 'string',
    });
    expect(readRootVariable(alertsInlineTree(), 'missing').declared).toBe(false);
  });

  it('reads each rule instance by key, its dynamic dimensions and its action group marker; reports what it cannot evaluate', () => {
    const reading = readAlerts(alertsInlineTree(), inlineAlertsScenario(true));
    expect(reading.rules.map((rule) => `${rule.type}[${rule.key}]`).sort()).toEqual([
      `${METRIC_ALERT}[m-app]`,
      `${SCHEDULED_QUERY_RULE}[q-absent]`,
    ]);
    const rule = inlineRule(true, 'q-absent');
    expect(rule.values.get('name')).toBe('tayzu-q-absent');
    expect(rule.criteria[0]?.dimensions.map((d) => d.name)).toEqual(['Reason']);
    expect(toPlain(rule.actions[0]?.get('action_groups') ?? null)).toEqual([
      actionGroupIdMarker('environment'),
    ]);
    expect(reading.findings).toHaveLength(1);
    expect(reading.findings[0]).toMatch(/broken.*upper/);
  });

  it('gatedWorkloads keeps the apps and jobs with an instance only with the gate on', () => {
    const on: MetricTarget[] = [
      { type: 'azurerm_container_app', address: 'a', name: 'tayzu-api' },
      { type: 'azurerm_container_app_job', address: 'j', name: 'tayzu-purge' },
      { type: 'azurerm_container_app', address: 'b', name: 'always-there' },
      { type: 'azurerm_key_vault', address: 'k', name: 'tayzu-sandbox-kv' },
    ];
    const off: MetricTarget[] = [
      { type: 'azurerm_container_app', address: 'b', name: 'always-there' },
      { type: 'azurerm_key_vault', address: 'k', name: 'tayzu-sandbox-kv' },
    ];
    expect(gatedWorkloads(on, off)).toEqual(['tayzu-api', 'tayzu-purge']);
    expect(gatedWorkloads(off, off)).toEqual([]);
  });

  it('kqlStrings reads the string literals and skips the comments', () => {
    expect(
      kqlStrings(
        '// JobName == "in-a-comment"\nT\n| where A == "one" and B == \'two\' // "trailing"\n| where C has @"three"',
      ),
    ).toEqual(['one', 'two', 'three']);
  });

  it('workloadReasons finds each way an entry reads a workload, and none for the others (Q104)', () => {
    const workloads = ['tayzu-api', 'tayzu-purge'];
    const base = { gate: 'Q104', severity: 2, signals: [] as string[] };
    const scheduled = (extra: object): AlertDefinition =>
      ({
        ...base,
        name: 'q',
        kind: 'scheduled_query',
        query: 'q.kql',
        frequency: 'PT5M',
        window: 'PT15M',
        ...extra,
      }) as unknown as AlertDefinition;
    const metric = (namespace: string, extra: object = {}): AlertDefinition =>
      ({
        ...base,
        name: 'm',
        kind: 'metric',
        metric_namespace: namespace,
        metric_name: 'Replicas',
        ...extra,
      }) as unknown as AlertDefinition;
    const none = 'AppMetrics | where Name == "tayzu.catalog.outcome" | summarize N = sum(Sum)';

    expect(
      workloadReasons(
        metric('Microsoft.App/containerApps', { resource: 'tayzu-api' }),
        undefined,
        workloads,
      ),
    ).toEqual(['a metric alert on the azurerm_container_app tayzu-api']);
    expect(workloadReasons(metric('Microsoft.App/jobs'), undefined, workloads)).toHaveLength(1);
    expect(workloadReasons(metric('Microsoft.KeyVault/vaults'), undefined, workloads)).toEqual([]);
    expect(
      workloadReasons(metric('Microsoft.DBforPostgreSQL/flexibleServers'), undefined, workloads),
    ).toEqual([]);

    expect(workloadReasons(scheduled({ job: 'tayzu-purge' }), none, workloads)).toEqual([
      'the execution of the job tayzu-purge',
    ]);
    expect(
      workloadReasons(
        scheduled({}),
        'union AppRequests, AppTraces\n| where AppRoleName == "tayzu-api"\n| summarize N = count()',
        workloads,
      ),
    ).toEqual(['its query names the workload tayzu-api']);
    expect(
      workloadReasons(
        scheduled({}),
        'ContainerAppSystemLogs\n| where JobName == "tayzu-purge"\n| summarize N = count()',
        workloads,
      ),
    ).toEqual(['its query names the workload tayzu-purge']);
    expect(
      workloadReasons(scheduled({}), `${CONSOLE_LOG_TABLE}\n| summarize N = count()`, workloads),
    ).toEqual([`its query reads ${CONSOLE_LOG_TABLE}`]);
    expect(
      workloadReasons(
        scheduled({}),
        `AppMetrics\n| where Name == "${COLLECTOR_METRIC_PREFIX}exporter_queue_size"\n| summarize N = max(Sum)`,
        workloads,
      ),
    ).toHaveLength(1);

    expect(workloadReasons(scheduled({}), none, workloads), 'a signal the API emits').toEqual([]);
    expect(
      workloadReasons(
        scheduled({}),
        '// the job tayzu-purge, JobName == "tayzu-purge"\nAppMetrics\n| summarize N = count()',
        workloads,
      ),
      'a workload named only in a comment',
    ).toEqual([]);
    expect(
      workloadReasons(
        scheduled({}),
        'ContainerAppSystemLogs\n| where Log has "Failed to provision revision"\n| summarize N = count() by ContainerAppName',
        workloads,
      ),
      "the environment's system log, naming no workload",
    ).toEqual([]);
    expect(
      workloadReasons(scheduled({}), 'AppTraces | where Message has "tayzu-api-x"', workloads),
      'a literal that only contains a workload name',
    ).toEqual([]);
  });

  it('gates the instances with the scenario: no app metric alert with the gate off', () => {
    const reading = readAlerts(alertsInlineTree(), inlineAlertsScenario(false));
    expect(reading.rules.map((rule) => rule.key)).toEqual(['q-absent']);
    expect(readMetricTargets(alertsInlineTree(), inlineAlertsScenario(false)).targets).toEqual([]);
    expect(
      readMetricTargets(alertsInlineTree(), inlineAlertsScenario(true)).targets.map((t) => t.name),
    ).toEqual(['tayzu-api']);
  });

  it('accepts the inline rules against their entries', () => {
    const marker = actionGroupIdMarker('environment');
    const group = resourceGroupOf(inlineAlertsScenario(true)).id;
    const targets = readMetricTargets(alertsInlineTree(), inlineAlertsScenario(true)).targets;
    const [scheduled, metric] = INLINE_ALERTS;
    if (scheduled === undefined || metric === undefined) throw new Error('unreachable');
    expect(actionProblems(inlineRule(true, 'q-absent'), marker)).toEqual([]);
    expect(measureProblems(inlineRule(true, 'q-absent'), INLINE_QUERY)).toEqual([]);
    expect(
      scheduledRuleProblems(inlineRule(true, 'q-absent'), scheduled, INLINE_QUERY, 'ws'),
    ).toEqual([]);
    expect(metricRuleProblems(inlineRule(true, 'm-app'), metric, group, targets)).toEqual([]);
    expect(
      mappingProblems(
        readAlerts(alertsInlineTree(), inlineAlertsScenario(true)).rules.filter(
          (r) => r.key !== '',
        ),
        INLINE_ALERTS,
        true,
      ),
    ).toEqual([]);
  });

  it.each([
    {
      label: 'a row-count aggregation (Q103)',
      rule: () => withCriteria(inlineRule(true, 'q-absent'), { time_aggregation_method: 'Count' }),
      problem: /time_aggregation_method is Count/,
    },
    {
      label: 'no measure column (Q103)',
      rule: () => {
        const rule = inlineRule(true, 'q-absent');
        const [criteria] = rule.criteria;
        if (criteria === undefined) throw new Error('no criteria');
        const values = new Map(criteria.values);
        values.delete('metric_measure_column');
        return mutated(rule, { criteria: [{ ...criteria, values }] });
      },
      problem: /metric_measure_column is unset/,
    },
    {
      label: 'another measure column',
      rule: () => withCriteria(inlineRule(true, 'q-absent'), { metric_measure_column: 'Other' }),
      problem: /not the query's result column Signals/,
    },
    {
      label: 'no split by the by column',
      rule: () => {
        const rule = inlineRule(true, 'q-absent');
        const [criteria] = rule.criteria;
        if (criteria === undefined) throw new Error('no criteria');
        return mutated(rule, { criteria: [{ ...criteria, dimensions: [] }] });
      },
      problem: /not the query's by columns/,
    },
  ])('measureProblems refuses $label', ({ rule, problem }) => {
    expect(measureProblems(rule(), INLINE_QUERY).join('\n')).toMatch(problem);
  });

  it.each([
    {
      label: 'no action',
      rule: () => mutated(inlineRule(true, 'q-absent'), { actions: [] }),
      problem: /0 action blocks/,
    },
    {
      label: 'another group',
      rule: () =>
        mutated(inlineRule(true, 'q-absent'), {
          actions: [new Map([['action_groups', [actionGroupIdMarker('other')]]])],
        }),
      problem: /not the one action group/,
    },
    {
      label: 'a disabled rule',
      rule: () =>
        mutated(inlineRule(true, 'm-app'), {
          values: new Map([...inlineRule(true, 'm-app').values, ['enabled', false]]),
        }),
      problem: /enabled is false/,
    },
  ])('actionProblems refuses $label', ({ rule, problem }) => {
    expect(actionProblems(rule(), actionGroupIdMarker('environment')).join('\n')).toMatch(problem);
  });

  it('scheduledRuleProblems refuses another severity, another query, a missing override and another scope', () => {
    const [scheduled] = INLINE_ALERTS;
    if (scheduled === undefined) throw new Error('unreachable');
    const rule = inlineRule(true, 'q-absent');
    const severity = mutated(rule, { values: new Map([...rule.values, ['severity', 3]]) });
    expect(scheduledRuleProblems(severity, scheduled, INLINE_QUERY, 'ws').join('\n')).toMatch(
      /severity is 3/,
    );
    expect(scheduledRuleProblems(rule, scheduled, `${INLINE_QUERY}\n`, 'ws').join('\n')).toMatch(
      /not the text of q-absent\.kql/,
    );
    const withOverride = {
      ...scheduled,
      query_time_range_override: 'P2D',
    } as unknown as AlertDefinition;
    expect(scheduledRuleProblems(rule, withOverride, INLINE_QUERY, 'ws').join('\n')).toMatch(
      /query_time_range_override is unset/,
    );
    expect(scheduledRuleProblems(rule, scheduled, INLINE_QUERY, 'other-ws').join('\n')).toMatch(
      /not the workspace/,
    );
  });

  it('scheduledRuleProblems reads a threshold_variable from the scenario, and refuses it missing or not positive (050 task 4.8)', () => {
    const [scheduled] = INLINE_ALERTS;
    if (scheduled === undefined) throw new Error('unreachable');
    const rule = inlineRule(true, 'q-absent');
    const withThreshold = (value: HclValue): RuleReading =>
      withCriteria(rule, { threshold: value });
    const byVariable = {
      ...scheduled,
      threshold_variable: 'probe_threshold',
    } as unknown as AlertDefinition;
    expect(
      scheduledRuleProblems(withThreshold(7), byVariable, INLINE_QUERY, 'ws', {
        probe_threshold: 7,
      }),
    ).toEqual([]);
    expect(
      scheduledRuleProblems(withThreshold(7), byVariable, INLINE_QUERY, 'ws', {
        probe_threshold: 8,
      }).join('\n'),
    ).toMatch(/threshold is 7/);
    expect(
      scheduledRuleProblems(withThreshold(7), byVariable, INLINE_QUERY, 'ws', {}).join('\n'),
    ).toMatch(/threshold variable probe_threshold is not set/);
    expect(
      scheduledRuleProblems(withThreshold(0), byVariable, INLINE_QUERY, 'ws', {
        probe_threshold: 0,
      }).join('\n'),
    ).toMatch(/threshold variable probe_threshold is 0, not a positive number/);
  });

  it('metricRuleProblems refuses another aggregation, another scope and a target the scenario does not create', () => {
    const [, metric] = INLINE_ALERTS;
    if (metric === undefined) throw new Error('unreachable');
    const group = resourceGroupOf(inlineAlertsScenario(true)).id;
    const targets = readMetricTargets(alertsInlineTree(), inlineAlertsScenario(true)).targets;
    const rule = inlineRule(true, 'm-app');
    expect(
      metricRuleProblems(withCriteria(rule, { aggregation: 'Total' }), metric, group, targets).join(
        '\n',
      ),
    ).toMatch(/aggregation is Total/);
    expect(
      metricRuleProblems(
        mutated(rule, { values: new Map([...rule.values, ['scopes', ['/elsewhere']]]) }),
        metric,
        group,
        targets,
      ).join('\n'),
    ).toMatch(/scopes is/);
    expect(metricRuleProblems(rule, metric, group, []).join('\n')).toMatch(
      /has no instance in this scenario/,
    );
  });

  it('mappingProblems refuses a missing rule, a rule with no entry, two rules for one entry and a rule of the other kind', () => {
    const rules = readAlerts(alertsInlineTree(), inlineAlertsScenario(true)).rules;
    const scheduled = rules.filter((rule) => rule.key === 'q-absent');
    expect(mappingProblems(scheduled, INLINE_ALERTS, true).join('\n')).toMatch(
      /alert "m-app": no rule instance/,
    );
    expect(mappingProblems(scheduled, INLINE_ALERTS, false)).toEqual([]);
    const [first] = scheduled;
    if (first === undefined) throw new Error('unreachable');
    expect(
      mappingProblems([mutated(first, { key: 'unknown' })], INLINE_ALERTS, false).join('\n'),
    ).toMatch(/no entry of infra\/alerts\/alerts\.json/);
    expect(mappingProblems([first, first], INLINE_ALERTS, false).join('\n')).toMatch(
      /2 rule instances/,
    );
    expect(
      mappingProblems([mutated(first, { type: METRIC_ALERT })], INLINE_ALERTS, false).join('\n'),
    ).toMatch(/is a scheduled_query alert/);
  });

  it('reads the budget: its subscription, its amount variable and its notifications, dynamic ones included', () => {
    const tree = alertsInlineTree();
    const scenario = inlineAlertsScenario(true);
    const { budgets, findings } = readBudgets(tree, scenario);
    expect(findings).toEqual([]);
    const [budget] = budgets;
    expect(budget?.subscription).toBe('data.azurerm_subscription.current.id');
    expect(budget?.dataDeclared).toBe(true);
    expect(budget?.amountRootVariable).toBe('budget_amount');
    expect(
      budget?.notifications.map((n) => `${shown(n.threshold)} ${shown(n.thresholdType)}`).sort(),
    ).toEqual(['100 Actual', '100 Forecasted', '50 unset', '80 Actual']);
    const id = actionGroupResourceId(resourceGroupOf(scenario).id, 'tayzu-sandbox-alerts');
    if (budget === undefined) throw new Error('unreachable');
    expect(notificationProblems(budget, id)).toEqual([]);
  });

  it('notificationProblems refuses a missing forecast, another contact group, a disabled notification and another operator', () => {
    const scenario = inlineAlertsScenario(true);
    const [budget] = readBudgets(alertsInlineTree(), scenario).budgets;
    if (budget === undefined) throw new Error('unreachable');
    const id = actionGroupResourceId(resourceGroupOf(scenario).id, 'tayzu-sandbox-alerts');
    const notifications = budget.notifications;
    const change = (index: number, patch: object): BudgetReading => ({
      ...budget,
      notifications: notifications.map((n, i) => (i === index ? { ...n, ...patch } : n)),
    });
    expect(
      notificationProblems(
        {
          ...budget,
          notifications: notifications.filter((n) => n.thresholdType !== 'Forecasted'),
        },
        id,
      ).join('\n'),
    ).toMatch(/no 100 % Forecasted notification/);
    expect(notificationProblems(change(1, { contactGroups: ['/other'] }), id).join('\n')).toMatch(
      /contact_groups is/,
    );
    expect(notificationProblems(change(2, { enabled: false }), id).join('\n')).toMatch(
      /is disabled/,
    );
    expect(notificationProblems(change(0, { operator: 'EqualTo' }), id).join('\n')).toMatch(
      /operator is EqualTo/,
    );
  });
});
