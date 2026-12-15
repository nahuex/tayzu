/**
 * `046` task 8.3 (design D2, D10, D15, D16; Resolved decisions Q35, Q45): the spec scenario
 * "The control plane is logged" (`specs/platform-deployment/spec.md`): "**WHEN** an
 * environment's IaC is statically checked with the Activity Log export enabled **THEN** a
 * subscription diagnostic setting sends the Administrative, Security, Policy and Alert
 * categories to the workspace".
 *
 * D10: "**Activity Log** (Q45): a subscription diagnostic setting sends the categories
 * Administrative, Security, Policy and Alert to the workspace, behind
 * `activity_log_export_enabled` (default `true`, the Q35 pattern, so a Visma landing-zone
 * export can replace it)." D16: "Subscription-level resources (the plans, the Activity Log
 * diagnostic setting and the budget) are the only resources outside the environment's
 * resource group". Task 8.9 adds `TAYZU_SUB_001` (the Defender plans) to this file.
 *
 * ## Contract (red phase: no setting targets the subscription and there is no
 * `infra/modules/subscription`)
 *
 * - `TAYZU_SUB_002` (YAML under `infra/__fixtures__/checkov`): every
 *   `azurerm_monitor_diagnostic_setting` whose `target_resource_id` is
 *   `data.azurerm_subscription.<name>.id` sets `log_analytics_workspace_id` and names
 *   `Administrative`, `Security`, `Policy` and `Alert` in `enabled_log` blocks; other
 *   categories are left open. Zero failed checks per environment, and the run passes the
 *   setting's one instance (`module.subscription.azurerm_monitor_diagnostic_setting.<name>[0]`)
 *   for each environment whose file has the export on (both, per D10's default and task
 *   4.1's `infra-environments.test.ts`). With the variable switched off in a copy of the
 *   file, Checkov sees no `[0]` instance and still fails nothing.
 * - The HCL reading (`__fixtures__/subscription-infra.ts`), per environment and scenario:
 *   no finding; exactly one diagnostic setting targets a subscription; it is in
 *   `infra/modules/subscription`, which the root calls as `module "subscription"`; its target
 *   is `data.azurerm_subscription.<label>.id` of a data block of the same module that does
 *   not set `subscription_id` (the current subscription); its `count` is `var.<x> ? 1 : 0`
 *   with the root feeding `<x>` from `var.activity_log_export_enabled`, so one instance with
 *   the export on and none with it off; it names the four categories in static `enabled_log`
 *   blocks (no `dynamic "enabled_log"`); its `log_analytics_workspace_id` is the monitoring
 *   module's workspace, `<resource group id>/providers/Microsoft.OperationalInsights/
 *   workspaces/tayzu-<env>-log`; and `AzureActivity`, the table the categories land in, is
 *   in `infra/retention.json` and kept at 365/730.
 * - The two environments' settings have distinct names. Design D16 makes the setting a
 *   subscription-level resource, and both environments export by default (D10, Q45); a
 *   diagnostic setting's name is unique per subscription, so two environments sharing one
 *   subscription need two names for both applies to hold.
 * - The root declares `activity_log_export_enabled` as a `bool` defaulting to `true` (D10).
 * - Self-tests: the policy over `__fixtures__/checkov-sub-002/`; the reading over inline
 *   trees.
 * - The pinned Checkov cannot run: the test fails with the runner's message, never skips.
 *
 * ## The placement (task 8.3) and the shape the implementation needs
 *
 * Measured on scratch copies of `infra/` with Checkov 3.4.6:
 * - Checkov makes no connection to a data block, and an attribute check on the unrendered
 *   `data.azurerm_subscription.current.id` leaves the resource out of both results. The
 *   policy tells the subscription's setting apart through a jsonpath comparison of two
 *   unrendered texts (explained in the policy's header); the target must therefore be that
 *   reference, written directly in the setting.
 * - (a) `infra/modules/subscription`, the workspace id built by the root as for the four
 *   resource settings of task 8.2: `TAYZU_SUB_002` passes `module.subscription.
 *   azurerm_monitor_diagnostic_setting.activity_log[0]` with the variable on, and the bare
 *   address (no instance) with it off; every other `TAYZU_*` policy keeps zero failures
 *   (`TAYZU_MON_003` passes the new setting as out of its scope, `TAYZU_NET_006` too); the
 *   reading evaluates the workspace id. Chosen.
 * - (b) the monitoring module, `log_analytics_workspace_id = azurerm_log_analytics_workspace.
 *   this.id`: Checkov would connect the setting to the workspace, but task 8.2's
 *   `readDiagnostics` cannot evaluate a resource attribute and reports a finding for it,
 *   which fails `infra-monitoring.test.ts`. Rejected.
 *
 * So: a new `infra/modules/subscription` with a `bool` variable for the export (fed
 * `activity_log_export_enabled = var.activity_log_export_enabled` by the root), a workspace
 * id variable (fed `"${data.azurerm_resource_group.environment.id}/providers/
 * Microsoft.OperationalInsights/workspaces/${local.workspace_name}"`, built in the module
 * call as for the edge, containers, database and vault modules, with `depends_on =
 * [module.monitoring]`), a name that differs per environment (for example from
 * `var.environment`), `data "azurerm_subscription" "current" {}` and one
 * `azurerm_monitor_diagnostic_setting` with `count = var.<export variable> ? 1 : 0`,
 * `target_resource_id = data.azurerm_subscription.current.id`, the workspace id, and one
 * `enabled_log { category = "..." }` for each of the four categories.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isRecord, safeCopy } from '../../../scripts/ci/safe-json.js';
import {
  CHECKOV_EXTERNAL_CHECKS_DIR,
  describeResult,
  environmentVarFiles,
  outcomeOf,
  registeredPolicyIds,
  runCheckov,
  type CheckovPolicyOutcome,
  type CheckovReport,
  type CheckovResult,
} from './__fixtures__/checkov-runner.js';
import {
  loadInfraTree,
  moduleCall,
  resourceGroupOf,
  scenarios,
  treeFromText,
  type Scenario,
} from './__fixtures__/email-infra.js';
import { attribute, toPlain, type HclValue } from './__fixtures__/hcl-eval.js';
import {
  MONITORING_SOURCE,
  readMonitoring,
  RETENTION_PATH,
  retainedTableNames,
  workspaceResourceId,
} from './__fixtures__/monitoring-infra.js';
import {
  ACTIVITY_LOG_CATEGORIES,
  ACTIVITY_LOG_TABLE,
  ACTIVITY_LOG_VARIABLE,
  DIAGNOSTIC_SETTING,
  readSubscriptionSettings,
  SUBSCRIPTION_CALL,
  SUBSCRIPTION_SOURCE,
  targetsSubscription,
  withVariable,
  type SubscriptionSettingReading,
} from './__fixtures__/subscription-infra.js';

const SUB_002 = 'TAYZU_SUB_002';
const SUB_002_FIXTURE = fileURLToPath(new URL('./__fixtures__/checkov-sub-002/', import.meta.url));

/** Each Checkov container takes about 10 s to start; the runs go in parallel. */
const CHECKOV_TIMEOUT_MS = 300_000;

const ENVIRONMENTS = environmentVarFiles();
const environmentNames = ENVIRONMENTS.map(({ environment }) => environment);

const TREE = loadInfraTree();

// ---------------------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------------------

function unsafeKey(): never {
  throw new Error('a JSON file holds an unsafe key (__proto__, constructor or prototype)');
}

function readJsonFile(path: string): unknown {
  return safeCopy(JSON.parse(readFileSync(path, 'utf8')) as unknown, unsafeKey);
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

function environmentFile(environment: string): string {
  const found = ENVIRONMENTS.find((entry) => entry.environment === environment);
  if (found === undefined) throw new Error(`no variables file for ${environment}`);
  return found.path;
}

/** The environment's `activity_log_export_enabled`, failing closed on anything but a bool. */
function exportEnabled(environment: string): boolean {
  const record = readJsonFile(environmentFile(environment));
  if (!isRecord(record)) throw new Error(`${environmentFile(environment)} is not a JSON object`);
  const value = record[ACTIVITY_LOG_VARIABLE];
  if (typeof value !== 'boolean') {
    throw new Error(`${environment}: ${ACTIVITY_LOG_VARIABLE} is not a boolean`);
  }
  return value;
}

/** A copy of a variables file with some values overridden, in `dir`. */
function writeVarFileCopy(
  source: string,
  dir: string,
  suffix: string,
  overrides: Readonly<Record<string, unknown>>,
): string {
  const copy = readJsonFile(source);
  if (!isRecord(copy)) throw new Error(`${source} is not a JSON object`);
  const target = join(dir, basename(source).replace(/\.tfvars\.json$/, `.${suffix}.tfvars.json`));
  writeFileSync(target, JSON.stringify({ ...copy, ...overrides }));
  return target;
}

/** A value read from the HCL, as text for a message or a comparison. */
function show(value: HclValue | undefined): string {
  if (typeof value === 'string') return value;
  return value === undefined ? 'unset' : JSON.stringify(toPlain(value));
}

function resources(results: readonly CheckovResult[]): string[] {
  return results.map((result) => result.resource).sort();
}

function environmentScenarios(environment: string): Scenario[] {
  return scenarios(TREE).filter((scenario) => scenario.environment === environment);
}

function firstScenario(environment: string): Scenario {
  const found = environmentScenarios(environment)[0];
  if (found === undefined) throw new Error(`no scenario for ${environment}`);
  return found;
}

/** The one diagnostic setting that targets the subscription, or a failure. */
function onlySetting(scenario: Scenario): SubscriptionSettingReading {
  const reading = readSubscriptionSettings(TREE, scenario);
  expect(
    reading.findings,
    `findings of the subscription reading (${scenario.environment})`,
  ).toEqual([]);
  expect(
    reading.settings.map((setting) => `${setting.address} -> ${show(setting.target)}`),
    `the diagnostic settings that target the subscription in ${scenario.environment}: exactly ` +
      `one (D10, Q45), target_resource_id = data.azurerm_subscription.<label>.id`,
  ).toHaveLength(1);
  const [setting] = reading.settings;
  if (setting === undefined) throw new Error('unreachable');
  return setting;
}

/** Checkov's address of the setting's one instance, `<address>[0]`. */
function instanceAddress(setting: SubscriptionSettingReading): string {
  return `${setting.address}[0]`;
}

/** Results for the setting, any instance or none. */
function resultsOf(
  results: readonly CheckovResult[],
  setting: SubscriptionSettingReading,
): string[] {
  return resources(results).filter(
    (resource) => resource === setting.address || resource.startsWith(`${setting.address}[`),
  );
}

// ---------------------------------------------------------------------------------------
// The Checkov runs.
// ---------------------------------------------------------------------------------------

interface EnvironmentRuns {
  /** With the environment's own variables file. */
  readonly real: CheckovReport;
  /** With a copy whose `activity_log_export_enabled` is false. */
  readonly exportOff: CheckovReport;
}

let scratch = '';
const runs = new Map<string, EnvironmentRuns>();
let fixtureRun: CheckovReport | undefined;

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'tayzu-checkov-sub-'));
  const environmentRuns = ENVIRONMENTS.map(async ({ environment, path }) => {
    const [real, exportOff] = await Promise.all([
      runCheckov({ checks: [SUB_002], varFile: path }),
      runCheckov({
        checks: [SUB_002],
        varFile: writeVarFileCopy(path, scratch, 'export-off', { [ACTIVITY_LOG_VARIABLE]: false }),
      }),
    ]);
    runs.set(environment, { real, exportOff });
  });
  const selfTest = (async () => {
    fixtureRun = await runCheckov({
      checks: [SUB_002],
      varFile: join(SUB_002_FIXTURE, 'fixture.tfvars.json'),
      directory: SUB_002_FIXTURE,
    });
  })();
  await Promise.all([...environmentRuns, selfTest]);
}, CHECKOV_TIMEOUT_MS);

afterAll(() => {
  if (scratch !== '') rmSync(scratch, { recursive: true, force: true });
});

function environmentOutcome(
  environment: string,
  which: keyof EnvironmentRuns,
): CheckovPolicyOutcome {
  const report = runs.get(environment)?.[which];
  if (report === undefined) throw new Error(`no ${SUB_002} run (${which}) for ${environment}`);
  return outcomeOf(report, SUB_002);
}

function fixture(): CheckovPolicyOutcome {
  if (fixtureRun === undefined) throw new Error(`no Checkov run of the ${SUB_002} fixture`);
  return outcomeOf(fixtureRun, SUB_002);
}

// ---------------------------------------------------------------------------------------
// The scenario.
// ---------------------------------------------------------------------------------------

describe('infra: The control plane is logged (046 D10, D16, Q35, Q45; TAYZU_SUB_002)', () => {
  it('TAYZU_SUB_002 is a policy registered under infra/__fixtures__/checkov', () => {
    expect(
      [...registeredPolicyIds()],
      `no policy with id ${SUB_002} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`,
    ).toContain(SUB_002);
  });

  it('at least one environment runs with the Activity Log export enabled', () => {
    expect(
      environmentNames.filter((environment) => exportEnabled(environment)),
      `environments with ${ACTIVITY_LOG_VARIABLE} = true`,
    ).not.toHaveLength(0);
  });

  it('the root declares activity_log_export_enabled as a bool defaulting to true (D10, Q45)', () => {
    const variable = TREE.root.blocks.find(
      (block) => block.type === 'variable' && block.labels[0] === ACTIVITY_LOG_VARIABLE,
    );
    expect(variable, `variable "${ACTIVITY_LOG_VARIABLE}" in infra/*.tf`).toBeDefined();
    if (variable === undefined) return;
    expect(attribute(variable.body, 'type')?.source, 'its type').toBe('bool');
    expect(attribute(variable.body, 'default')?.expression, 'its default').toEqual({
      kind: 'literal',
      value: true,
    });
  });

  it.each(environmentNames)(
    '%s: zero failed TAYZU_SUB_002 checks with the environment variables file',
    (environment) => {
      expect(
        environmentOutcome(environment, 'real').failed.map(describeResult),
        `resources failing ${SUB_002}`,
      ).toEqual([]);
    },
  );

  it.each(environmentNames)(
    "%s: TAYZU_SUB_002 passes the subscription setting's one instance when the export is enabled",
    (environment) => {
      const setting = onlySetting(firstScenario(environment));
      const outcome = environmentOutcome(environment, 'real');
      const expected = exportEnabled(environment) ? [instanceAddress(setting)] : [];
      expect(
        resultsOf(outcome.passed, setting),
        `${SUB_002} passed instances of ${setting.address} (${ACTIVITY_LOG_VARIABLE} = ` +
          `${String(exportEnabled(environment))}; passed: ${
            resources(outcome.passed).join(', ') || 'none'
          })`,
      ).toEqual(expected);
    },
  );

  it.each(environmentNames)(
    '%s: with the export switched off, Checkov sees no instance of the setting and fails nothing',
    (environment) => {
      const setting = onlySetting(
        withVariable(firstScenario(environment), ACTIVITY_LOG_VARIABLE, false),
      );
      const outcome = environmentOutcome(environment, 'exportOff');
      expect(
        [...outcome.passed, ...outcome.failed].map((result) => result.resource),
        `${SUB_002} results with ${ACTIVITY_LOG_VARIABLE} = false`,
      ).not.toContain(instanceAddress(setting));
      expect(outcome.failed.map(describeResult), `resources failing ${SUB_002}`).toEqual([]);
    },
  );

  it.each(environmentNames)(
    '%s: exactly one diagnostic setting targets the subscription, in infra/modules/subscription (D16)',
    (environment) => {
      const call = moduleCall(TREE, SUBSCRIPTION_SOURCE);
      expect(
        call?.labels[0],
        `the root's module block with source = "${SUBSCRIPTION_SOURCE}"`,
      ).toBe(SUBSCRIPTION_CALL);
      for (const scenario of environmentScenarios(environment)) {
        expect(onlySetting(scenario).source, 'the module that declares it').toBe(
          SUBSCRIPTION_SOURCE,
        );
      }
    },
  );

  it.each(environmentNames)(
    '%s: its target is data.azurerm_subscription.<label>.id of its own module, the current subscription',
    (environment) => {
      for (const scenario of environmentScenarios(environment)) {
        const setting = onlySetting(scenario);
        expect(setting.target, `${setting.address}: target_resource_id`).toMatch(
          /^data\.azurerm_subscription\.[A-Za-z0-9_-]+\.id$/,
        );
        expect(
          setting.dataDeclared,
          `${setting.address}: data "azurerm_subscription" "${show(setting.dataLabel)}" in ` +
            setting.source,
        ).toBe(true);
        expect(
          setting.dataNamesSubscription,
          `${setting.address}: the data block sets subscription_id (another subscription)`,
        ).toBe(false);
      }
    },
  );

  it.each(environmentNames)(
    '%s: it is counted on activity_log_export_enabled: one instance with the export on, none with it off',
    (environment) => {
      for (const scenario of environmentScenarios(environment)) {
        const setting = onlySetting(scenario);
        expect(
          setting.count?.variable,
          `${setting.address}: count = var.<x> ? 1 : 0 (count: ${JSON.stringify(setting.count)})`,
        ).toBeDefined();
        expect(
          setting.count?.rootReference,
          `${setting.address}: what the root feeds var.${show(setting.count?.variable)}`,
        ).toBe(`var.${ACTIVITY_LOG_VARIABLE}`);
        expect(
          onlySetting(withVariable(scenario, ACTIVITY_LOG_VARIABLE, true)).instances,
          `${setting.address}: instances with the export on`,
        ).toBe(1);
        expect(
          onlySetting(withVariable(scenario, ACTIVITY_LOG_VARIABLE, false)).instances,
          `${setting.address}: instances with the export off`,
        ).toBe(0);
      }
    },
  );

  it.each(environmentNames)(
    '%s: it names Administrative, Security, Policy and Alert in static enabled_log blocks',
    (environment) => {
      for (const scenario of environmentScenarios(environment)) {
        const setting = onlySetting(scenario);
        for (const category of ACTIVITY_LOG_CATEGORIES) {
          expect(setting.categories, `${setting.address}: enabled_log categories`).toContain(
            category,
          );
        }
        expect(
          setting.dynamicLogBlocks,
          `${setting.address}: dynamic "enabled_log" blocks (write each category literally)`,
        ).toBe(0);
      }
    },
  );

  it.each(environmentNames)("%s: it sends to the monitoring module's workspace", (environment) => {
    for (const scenario of environmentScenarios(environment)) {
      const workspaces = readMonitoring(TREE, scenario).workspaces.filter(
        (found) => found.source === MONITORING_SOURCE,
      );
      expect(workspaces, `the workspaces of ${MONITORING_SOURCE}`).toHaveLength(1);
      const [workspace] = workspaces;
      const setting = onlySetting(scenario);
      expect(setting.workspaceId, `${setting.address}: log_analytics_workspace_id`).toBe(
        workspaceResourceId(resourceGroupOf(scenario).id, show(workspace?.name)),
      );
    }
  });

  it("the environments' settings have distinct names (one subscription may hold both)", () => {
    const names = environmentNames.map((environment) => {
      const setting = onlySetting(firstScenario(environment));
      expect(typeof setting.name, `${environment}: ${setting.address} name`).toBe('string');
      return show(setting.name);
    });
    expect(new Set(names).size, `the settings' names: ${names.join(', ')}`).toBe(
      environmentNames.length,
    );
  });

  it.each(environmentNames)(
    '%s: AzureActivity, where the categories land, is in infra/retention.json and kept at 365/730',
    (environment) => {
      expect(
        jsonWords(readJsonFile(RETENTION_PATH)).has(ACTIVITY_LOG_TABLE),
        `${ACTIVITY_LOG_TABLE} in infra/retention.json`,
      ).toBe(true);
      for (const scenario of environmentScenarios(environment)) {
        expect(
          retainedTableNames(TREE, scenario).has(ACTIVITY_LOG_TABLE),
          `${ACTIVITY_LOG_TABLE} kept at 365/730 in ${environment}`,
        ).toBe(true);
      }
    },
  );
});

// ---------------------------------------------------------------------------------------
// TAYZU_SUB_002 self-test.
// ---------------------------------------------------------------------------------------

interface SelfTestCase {
  readonly resource: string;
  readonly why: string;
}

const SUB_002_PASSES: readonly SelfTestCase[] = [
  { resource: `${DIAGNOSTIC_SETTING}.compliant`, why: 'the four categories, to the workspace' },
  {
    resource: `${DIAGNOSTIC_SETTING}.extra_categories`,
    why: 'the four and other categories (left open)',
  },
  {
    resource: `module.subscription.${DIAGNOSTIC_SETTING}.activity_log[0]`,
    why: 'the counted instance in its module, the workspace id from the caller',
  },
  { resource: `${DIAGNOSTIC_SETTING}.vault`, why: 'a setting on another target (out of scope)' },
];

const SUB_002_FAILS: readonly SelfTestCase[] = [
  { resource: `${DIAGNOSTIC_SETTING}.no_administrative`, why: 'without Administrative' },
  { resource: `${DIAGNOSTIC_SETTING}.no_security`, why: 'without Security' },
  { resource: `${DIAGNOSTIC_SETTING}.no_policy`, why: 'without Policy' },
  { resource: `${DIAGNOSTIC_SETTING}.no_alert`, why: 'without Alert' },
  {
    resource: `${DIAGNOSTIC_SETTING}.category_group_only`,
    why: 'the allLogs group, no category named',
  },
  { resource: `${DIAGNOSTIC_SETTING}.storage_only`, why: 'to a storage account, not a workspace' },
  {
    resource: `${DIAGNOSTIC_SETTING}.other_label_incomplete`,
    why: 'another data label, without Policy and Alert',
  },
];

describe('infra: TAYZU_SUB_002 is not vacuous (self-test over __fixtures__/checkov-sub-002)', () => {
  it.each(SUB_002_PASSES)('passes $resource: $why', ({ resource }) => {
    const outcome = fixture();
    expect(resources(outcome.passed)).toContain(resource);
    expect(resources(outcome.failed)).not.toContain(resource);
  });

  it.each(SUB_002_FAILS)('fails $resource: $why', ({ resource }) => {
    const outcome = fixture();
    expect(resources(outcome.failed)).toContain(resource);
    expect(resources(outcome.passed)).not.toContain(resource);
  });
});

// ---------------------------------------------------------------------------------------
// The subscription reading's self-test, over inline trees.
// ---------------------------------------------------------------------------------------

/** The inline root; `feed` is the module call's argument for the export variable. */
function inlineRoot(feed = 'export_enabled = var.activity_log_export_enabled'): string {
  return `
variable "environment" {
  type = string
}
variable "activity_log_export_enabled" {
  type    = bool
  default = true
}
locals {
  workspace_name = "tayzu-\${var.environment}-log"
}
data "azurerm_resource_group" "environment" {
  name = "tayzu-\${var.environment}"
}
module "subscription" {
  source                     = "./modules/subscription"
  environment                = var.environment
  log_analytics_workspace_id = "\${data.azurerm_resource_group.environment.id}/providers/Microsoft.OperationalInsights/workspaces/\${local.workspace_name}"
  ${feed}
}
`;
}

const INLINE_MODULE_HEAD = `
variable "environment" {
  type = string
}
variable "export_enabled" {
  type    = bool
  default = true
}
variable "log_analytics_workspace_id" {
  type = string
}
data "azurerm_subscription" "current" {}
`;

function inlineSubscription(settings: string) {
  return treeFromText(inlineRoot(), { [SUBSCRIPTION_SOURCE]: `${INLINE_MODULE_HEAD}${settings}` });
}

const INLINE_SCENARIO: Scenario = {
  environment: 'sandbox',
  host: 'tayzu.example.test',
  gate: false,
  variables: { environment: 'sandbox', [ACTIVITY_LOG_VARIABLE]: true },
};

const COMPLIANT_SETTING = `
resource "azurerm_monitor_diagnostic_setting" "activity_log" {
  count                      = var.export_enabled ? 1 : 0
  name                       = "tayzu-\${var.environment}-activity-log"
  target_resource_id         = data.azurerm_subscription.current.id
  log_analytics_workspace_id = var.log_analytics_workspace_id
  enabled_log {
    category = "Administrative"
  }
  enabled_log {
    category = "Security"
  }
  enabled_log {
    category = "Policy"
  }
  enabled_log {
    category = "Alert"
  }
}`;

describe('infra: the subscription reading is not vacuous (self-test over inline trees)', () => {
  it('reads the setting: its target, its count and what feeds it, its name, workspace and categories', () => {
    const reading = readSubscriptionSettings(
      inlineSubscription(COMPLIANT_SETTING),
      INLINE_SCENARIO,
    );
    expect(reading.findings).toEqual([]);
    expect(reading.settings).toEqual([
      {
        source: SUBSCRIPTION_SOURCE,
        label: 'activity_log',
        address: 'module.subscription.azurerm_monitor_diagnostic_setting.activity_log',
        instances: 1,
        target: 'data.azurerm_subscription.current.id',
        dataLabel: 'current',
        dataDeclared: true,
        dataNamesSubscription: false,
        count: { variable: 'export_enabled', rootReference: `var.${ACTIVITY_LOG_VARIABLE}` },
        name: 'tayzu-sandbox-activity-log',
        workspaceId: workspaceResourceId(resourceGroupOf(INLINE_SCENARIO).id, 'tayzu-sandbox-log'),
        categories: ['Administrative', 'Security', 'Policy', 'Alert'],
        dynamicLogBlocks: 0,
      },
    ]);
  });

  it('counts no instance with the export off', () => {
    const reading = readSubscriptionSettings(
      inlineSubscription(COMPLIANT_SETTING),
      withVariable(INLINE_SCENARIO, ACTIVITY_LOG_VARIABLE, false),
    );
    expect(reading.settings.map((setting) => setting.instances)).toEqual([0]);
  });

  it('reads a setting on another target as none of the subscription', () => {
    const reading = readSubscriptionSettings(
      inlineSubscription(`
resource "azurerm_key_vault" "this" {
  name = "kv"
}
resource "azurerm_monitor_diagnostic_setting" "vault" {
  name                       = "kv"
  target_resource_id         = azurerm_key_vault.this.id
  log_analytics_workspace_id = var.log_analytics_workspace_id
}
resource "azurerm_monitor_diagnostic_setting" "group" {
  name                       = "rg"
  target_resource_id         = "/subscriptions/s/resourceGroups/rg"
  log_analytics_workspace_id = var.log_analytics_workspace_id
}`),
      INLINE_SCENARIO,
    );
    expect(reading.settings).toEqual([]);
  });

  it('reads a literal or client_config-built /subscriptions/<id> target as the subscription, with no data label', () => {
    const reading = readSubscriptionSettings(
      inlineSubscription(`
data "azurerm_client_config" "current" {}
resource "azurerm_monitor_diagnostic_setting" "literal" {
  name                       = "a"
  target_resource_id         = "/subscriptions/00000000-0000-0000-0000-000000000000"
  log_analytics_workspace_id = var.log_analytics_workspace_id
}
resource "azurerm_monitor_diagnostic_setting" "client_config" {
  name                       = "b"
  target_resource_id         = "/subscriptions/\${data.azurerm_client_config.current.subscription_id}"
  log_analytics_workspace_id = var.log_analytics_workspace_id
}`),
      INLINE_SCENARIO,
    );
    expect(
      reading.settings.map((setting) => [setting.label, setting.target, setting.dataLabel]),
    ).toEqual([
      ['literal', '/subscriptions/00000000-0000-0000-0000-000000000000', undefined],
      [
        'client_config',
        '/subscriptions/${data.azurerm_client_config.current.subscription_id}',
        undefined,
      ],
    ]);
  });

  it('reads a count of another shape, a data block of another module or naming a subscription, and dynamic blocks', () => {
    const reading = readSubscriptionSettings(
      treeFromText(inlineRoot(), {
        [SUBSCRIPTION_SOURCE]: `${INLINE_MODULE_HEAD}
data "azurerm_subscription" "pinned" {
  subscription_id = "00000000-0000-0000-0000-000000000000"
}
resource "azurerm_monitor_diagnostic_setting" "always" {
  count                      = 1
  name                       = "a"
  target_resource_id         = data.azurerm_subscription.pinned.id
  log_analytics_workspace_id = var.log_analytics_workspace_id
  dynamic "enabled_log" {
    for_each = toset(["Administrative"])
    content {
      category = enabled_log.value
    }
  }
}
resource "azurerm_monitor_diagnostic_setting" "elsewhere" {
  name                       = "b"
  target_resource_id         = data.azurerm_subscription.not_here.id
  log_analytics_workspace_id = var.log_analytics_workspace_id
}`,
      }),
      INLINE_SCENARIO,
    );
    expect(reading.findings).toEqual([]);
    expect(
      reading.settings.map((setting) => ({
        label: setting.label,
        count: setting.count,
        dataDeclared: setting.dataDeclared,
        dataNamesSubscription: setting.dataNamesSubscription,
        dynamicLogBlocks: setting.dynamicLogBlocks,
      })),
    ).toEqual([
      {
        label: 'always',
        count: { variable: undefined, rootReference: undefined },
        dataDeclared: true,
        dataNamesSubscription: true,
        dynamicLogBlocks: 1,
      },
      {
        label: 'elsewhere',
        count: undefined,
        dataDeclared: false,
        dataNamesSubscription: false,
        dynamicLogBlocks: 0,
      },
    ]);
  });

  it('reads what the root feeds the count variable, or nothing when the root does not feed it', () => {
    const reading = readSubscriptionSettings(
      treeFromText(inlineRoot(''), {
        [SUBSCRIPTION_SOURCE]: `${INLINE_MODULE_HEAD}${COMPLIANT_SETTING}`,
      }),
      INLINE_SCENARIO,
    );
    expect(reading.settings.map((setting) => setting.count)).toEqual([
      { variable: 'export_enabled', rootReference: undefined },
    ]);
  });

  it.each([
    ['data.azurerm_subscription.current.id', true],
    ['"/subscriptions/x"', true],
    ['"/subscriptions/x/resourceGroups/rg"', false],
    ['azurerm_key_vault.this.id', false],
    ['var.target', false],
  ])('targetsSubscription(%s) is %s', (source, expected) => {
    const tree = treeFromText(`resource "x" "y" {\n  target = ${source}\n}\n`, {});
    const block = tree.root.blocks[0];
    expect(
      targetsSubscription(
        block === undefined ? undefined : attribute(block.body, 'target')?.expression,
      ),
    ).toBe(expected);
  });
});
