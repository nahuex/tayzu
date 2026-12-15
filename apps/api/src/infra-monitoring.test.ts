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
