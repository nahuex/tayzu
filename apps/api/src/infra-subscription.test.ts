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
 * resource group". Task 8.9 adds `TAYZU_SUB_001` (the Defender plans) to this file; its
 * contract is in the comment above its `describe` block.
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
  DEFENDER_PLANS,
  DEFENDER_PRICING,
  DEFENDER_TIER_ON,
  DEFENDER_VARIABLE,
  DIAGNOSTIC_SETTING,
  readDefenderPlans,
  readSubscriptionSettings,
  SUBSCRIPTION_CALL,
  SUBSCRIPTION_SOURCE,
  targetsSubscription,
  withVariable,
  type DefenderPlanReading,
  type SubscriptionSettingReading,
} from './__fixtures__/subscription-infra.js';

const SUB_002 = 'TAYZU_SUB_002';
const SUB_002_FIXTURE = fileURLToPath(new URL('./__fixtures__/checkov-sub-002/', import.meta.url));
const SUB_001 = 'TAYZU_SUB_001';
const SUB_001_FIXTURE = fileURLToPath(new URL('./__fixtures__/checkov-sub-001/', import.meta.url));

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

/** An environment's boolean variable, failing closed on anything but a bool. */
function booleanVariable(environment: string, name: string): boolean {
  const record = readJsonFile(environmentFile(environment));
  if (!isRecord(record)) throw new Error(`${environmentFile(environment)} is not a JSON object`);
  const value = record[name];
  if (typeof value !== 'boolean') {
    throw new Error(`${environment}: ${name} is not a boolean`);
  }
  return value;
}

/** The environment's `activity_log_export_enabled`, failing closed on anything but a bool. */
function exportEnabled(environment: string): boolean {
  return booleanVariable(environment, ACTIVITY_LOG_VARIABLE);
}

/** The environment's `defender_plans_enabled`, failing closed on anything but a bool. */
function defenderEnabled(environment: string): boolean {
  return booleanVariable(environment, DEFENDER_VARIABLE);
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
  /** With the environment's own variables file (`TAYZU_SUB_002` and `TAYZU_SUB_001`). */
  readonly real: CheckovReport;
  /** With a copy whose `activity_log_export_enabled` is false. */
  readonly exportOff: CheckovReport;
  /** With a copy whose `defender_plans_enabled` is false (`TAYZU_SUB_001`). */
  readonly defenderOff: CheckovReport;
}

let scratch = '';
const runs = new Map<string, EnvironmentRuns>();
let fixtureRun: CheckovReport | undefined;
let sub001FixtureRun: CheckovReport | undefined;
let sub001FixtureGateOffRun: CheckovReport | undefined;

beforeAll(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'tayzu-checkov-sub-'));
  const environmentRuns = ENVIRONMENTS.map(async ({ environment, path }) => {
    const [real, exportOff, defenderOff] = await Promise.all([
      runCheckov({ checks: [SUB_002, SUB_001], varFile: path }),
      runCheckov({
        checks: [SUB_002],
        varFile: writeVarFileCopy(path, scratch, 'export-off', { [ACTIVITY_LOG_VARIABLE]: false }),
      }),
      runCheckov({
        checks: [SUB_001],
        varFile: writeVarFileCopy(path, scratch, 'defender-off', { [DEFENDER_VARIABLE]: false }),
      }),
    ]);
    runs.set(environment, { real, exportOff, defenderOff });
  });
  const selfTest = (async () => {
    fixtureRun = await runCheckov({
      checks: [SUB_002],
      varFile: join(SUB_002_FIXTURE, 'fixture.tfvars.json'),
      directory: SUB_002_FIXTURE,
    });
  })();
  const sub001SelfTest = (async () => {
    const fixtureVarFile = join(SUB_001_FIXTURE, 'fixture.tfvars.json');
    [sub001FixtureRun, sub001FixtureGateOffRun] = await Promise.all([
      runCheckov({ checks: [SUB_001], varFile: fixtureVarFile, directory: SUB_001_FIXTURE }),
      runCheckov({
        checks: [SUB_001],
        varFile: writeVarFileCopy(fixtureVarFile, scratch, 'gate-off', {
          [DEFENDER_VARIABLE]: false,
        }),
        directory: SUB_001_FIXTURE,
      }),
    ]);
  })();
  await Promise.all([...environmentRuns, selfTest, sub001SelfTest]);
}, CHECKOV_TIMEOUT_MS);

afterAll(() => {
  if (scratch !== '') rmSync(scratch, { recursive: true, force: true });
});

function environmentOutcome(
  environment: string,
  which: keyof EnvironmentRuns,
  policy: string = SUB_002,
): CheckovPolicyOutcome {
  const report = runs.get(environment)?.[which];
  if (report === undefined) throw new Error(`no ${policy} run (${which}) for ${environment}`);
  return outcomeOf(report, policy);
}

function sub001Fixture(gate: 'on' | 'off'): CheckovPolicyOutcome {
  const report = gate === 'on' ? sub001FixtureRun : sub001FixtureGateOffRun;
  if (report === undefined)
    throw new Error(`no Checkov run of the ${SUB_001} fixture (gate ${gate})`);
  return outcomeOf(report, SUB_001);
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

// =======================================================================================
// `046` task 8.9: TAYZU_SUB_001, the Defender for Cloud plans (design D16; Q35).
// =======================================================================================

/**
 * D16: "Defender for Cloud plans for Key Vault, open-source relational databases, Resource
 * Manager and storage are declared at subscription scope behind `var.defender_plans_enabled`
 * (default `true`)." Q35: "Declared at subscription scope behind a per-environment variable,
 * on by default; `049` turns it off if Visma's landing zone already manages it."
 *
 * ## Contract (red phase: no plan is declared and the root has no `defender_plans_enabled`)
 *
 * - `TAYZU_SUB_001` (YAML under `infra/__fixtures__/checkov`): every
 *   `azurerm_security_center_subscription_pricing` whose `resource_type` is `KeyVaults`,
 *   `OpenSourceRelationalDatabases`, `Arm` or `StorageAccounts` sets `tier = "Standard"`.
 *   The sub-plan and other plans are left open (D16 names none). Zero failed checks per
 *   environment; the run passes each plan's one instance
 *   (`module.subscription.azurerm_security_center_subscription_pricing.<label>[0]`) for each
 *   environment whose file has the gate on; with the gate switched off in a copy of the
 *   file, Checkov sees no `[0]` instance and fails nothing.
 * - The HCL reading (`__fixtures__/subscription-infra.ts`, `readDefenderPlans`), per
 *   environment and scenario: no finding; each of the four `resource_type`s is declared by
 *   exactly one resource (two would contend for one subscription's plan), as a literal (the
 *   static checks read it); every plan is in `infra/modules/subscription` (D16 "at
 *   subscription scope", task 8.3's placement); each sets `tier = "Standard"` as a literal;
 *   each is counted `var.<x> ? 1 : 0` with the root feeding `<x>` from
 *   `var.defender_plans_enabled`: one instance with the gate on, none with it off.
 * - The root declares `defender_plans_enabled` as a `bool` defaulting to `true` (D16).
 *   Its value per environment is asserted in `infra-environments.test.ts`.
 * - Self-tests: the policy over `__fixtures__/checkov-sub-001/` with the gate on and off; the
 *   reading over inline trees.
 */

function defenderPlans(scenario: Scenario): readonly DefenderPlanReading[] {
  const reading = readDefenderPlans(TREE, scenario);
  expect(
    reading.findings,
    `findings of the Defender plan reading (${scenario.environment})`,
  ).toEqual([]);
  return reading.plans;
}

/** The one plan of a resource type, or a failure. */
function onlyPlan(scenario: Scenario, resourceType: string): DefenderPlanReading {
  const found = defenderPlans(scenario).filter((plan) => plan.resourceType === resourceType);
  expect(
    found.map((plan) => plan.address),
    `${DEFENDER_PRICING} resources with resource_type = "${resourceType}" in ` +
      `${scenario.environment}: exactly one (D16)`,
  ).toHaveLength(1);
  const [plan] = found;
  if (plan === undefined) throw new Error('unreachable');
  return plan;
}

function planResultsOf(results: readonly CheckovResult[], plan: DefenderPlanReading): string[] {
  return resources(results).filter(
    (resource) => resource === plan.address || resource.startsWith(`${plan.address}[`),
  );
}

describe('infra: Defender for Cloud plans are on at subscription scope (046 D16, Q35; TAYZU_SUB_001)', () => {
  it('TAYZU_SUB_001 is a policy registered under infra/__fixtures__/checkov', () => {
    expect(
      [...registeredPolicyIds()],
      `no policy with id ${SUB_001} in ${CHECKOV_EXTERNAL_CHECKS_DIR}`,
    ).toContain(SUB_001);
  });

  it('the root declares defender_plans_enabled as a bool defaulting to true (D16, Q35)', () => {
    const variable = TREE.root.blocks.find(
      (block) => block.type === 'variable' && block.labels[0] === DEFENDER_VARIABLE,
    );
    expect(variable, `variable "${DEFENDER_VARIABLE}" in infra/*.tf`).toBeDefined();
    if (variable === undefined) return;
    expect(attribute(variable.body, 'type')?.source, 'its type').toBe('bool');
    expect(attribute(variable.body, 'default')?.expression, 'its default').toEqual({
      kind: 'literal',
      value: true,
    });
  });

  it.each(environmentNames)(
    '%s: zero failed TAYZU_SUB_001 checks with the environment variables file',
    (environment) => {
      expect(
        environmentOutcome(environment, 'real', SUB_001).failed.map(describeResult),
        `resources failing ${SUB_001}`,
      ).toEqual([]);
    },
  );

  it.each(environmentNames)(
    "%s: TAYZU_SUB_001 passes each of the four plans' one instance when the gate is on",
    (environment) => {
      const scenario = firstScenario(environment);
      const outcome = environmentOutcome(environment, 'real', SUB_001);
      for (const { plan, resourceType } of DEFENDER_PLANS) {
        const found = onlyPlan(scenario, resourceType);
        const expected = defenderEnabled(environment) ? [`${found.address}[0]`] : [];
        expect(
          planResultsOf(outcome.passed, found),
          `${SUB_001} passed instances of the ${plan} plan ${found.address} (` +
            `${DEFENDER_VARIABLE} = ${String(defenderEnabled(environment))}; passed: ${
              resources(outcome.passed).join(', ') || 'none'
            })`,
        ).toEqual(expected);
      }
    },
  );

  it.each(environmentNames)(
    '%s: with the gate switched off, Checkov sees no instance of any plan and fails nothing',
    (environment) => {
      const scenario = withVariable(firstScenario(environment), DEFENDER_VARIABLE, false);
      const outcome = environmentOutcome(environment, 'defenderOff', SUB_001);
      const seen = [...outcome.passed, ...outcome.failed].map((result) => result.resource);
      for (const { resourceType } of DEFENDER_PLANS) {
        const found = onlyPlan(scenario, resourceType);
        expect(seen, `${SUB_001} results with ${DEFENDER_VARIABLE} = false`).not.toContain(
          `${found.address}[0]`,
        );
      }
      expect(outcome.failed.map(describeResult), `resources failing ${SUB_001}`).toEqual([]);
    },
  );

  it.each(environmentNames)(
    '%s: each of the four plans is declared exactly once, in infra/modules/subscription, its resource_type a literal',
    (environment) => {
      for (const scenario of environmentScenarios(environment)) {
        for (const { plan, resourceType } of DEFENDER_PLANS) {
          const found = onlyPlan(scenario, resourceType);
          expect(found.source, `the module that declares the ${plan} plan`).toBe(
            SUBSCRIPTION_SOURCE,
          );
          expect(
            found.resourceTypeLiteral,
            `${found.address}: resource_type written as a string literal`,
          ).toBe(true);
        }
        expect(
          defenderPlans(scenario)
            .filter((found) => found.source !== SUBSCRIPTION_SOURCE)
            .map((found) => found.address),
          `${DEFENDER_PRICING} resources outside ${SUBSCRIPTION_SOURCE} (D16)`,
        ).toEqual([]);
      }
    },
  );

  it.each(environmentNames)(
    '%s: each of the four plans sets tier = "Standard", as a literal',
    (environment) => {
      for (const scenario of environmentScenarios(environment)) {
        for (const { resourceType } of DEFENDER_PLANS) {
          const found = onlyPlan(scenario, resourceType);
          expect(found.tier, `${found.address}: tier`).toBe(DEFENDER_TIER_ON);
          expect(found.tierLiteral, `${found.address}: tier written as a string literal`).toBe(
            true,
          );
        }
      }
    },
  );

  it.each(environmentNames)(
    '%s: each plan is counted on defender_plans_enabled: one instance with the gate on, none with it off',
    (environment) => {
      for (const scenario of environmentScenarios(environment)) {
        for (const { resourceType } of DEFENDER_PLANS) {
          const found = onlyPlan(scenario, resourceType);
          expect(
            found.count?.variable,
            `${found.address}: count = var.<x> ? 1 : 0 (count: ${JSON.stringify(found.count)})`,
          ).toBeDefined();
          expect(
            found.count?.rootReference,
            `${found.address}: what the root feeds var.${show(found.count?.variable)}`,
          ).toBe(`var.${DEFENDER_VARIABLE}`);
          expect(
            onlyPlan(withVariable(scenario, DEFENDER_VARIABLE, true), resourceType).instances,
            `${found.address}: instances with the gate on`,
          ).toBe(1);
          expect(
            onlyPlan(withVariable(scenario, DEFENDER_VARIABLE, false), resourceType).instances,
            `${found.address}: instances with the gate off`,
          ).toBe(0);
        }
      }
    },
  );
});

// ---------------------------------------------------------------------------------------
// TAYZU_SUB_001 self-test.
// ---------------------------------------------------------------------------------------

const SUB_001_MODULE_PLANS = [
  'key_vaults',
  'open_source_databases',
  'resource_manager',
  'storage',
] as const;

const SUB_001_PASSES: readonly SelfTestCase[] = [
  ...SUB_001_MODULE_PLANS.map((label) => ({
    resource: `module.subscription.${DEFENDER_PRICING}.${label}[0]`,
    why: 'the counted instance in its module, tier Standard',
  })),
  { resource: `${DEFENDER_PRICING}.key_vaults_with_subplan`, why: 'a sub-plan (left open)' },
  { resource: `${DEFENDER_PRICING}.storage_with_subplan`, why: 'a sub-plan (left open)' },
  {
    resource: `${DEFENDER_PRICING}.virtual_machines_free`,
    why: 'a plan D16 does not name, on Free (out of scope)',
  },
];

const SUB_001_FAILS: readonly SelfTestCase[] = [
  { resource: `${DEFENDER_PRICING}.key_vaults_free`, why: 'Key Vault on Free' },
  {
    resource: `${DEFENDER_PRICING}.open_source_databases_free`,
    why: 'open-source relational databases on Free',
  },
  { resource: `${DEFENDER_PRICING}.resource_manager_free`, why: 'Resource Manager on Free' },
  { resource: `${DEFENDER_PRICING}.storage_free`, why: 'storage on Free' },
];

describe('infra: TAYZU_SUB_001 is not vacuous (self-test over __fixtures__/checkov-sub-001)', () => {
  it.each(SUB_001_PASSES)('gate on: passes $resource: $why', ({ resource }) => {
    const outcome = sub001Fixture('on');
    expect(resources(outcome.passed)).toContain(resource);
    expect(resources(outcome.failed)).not.toContain(resource);
  });

  it.each(SUB_001_FAILS)('gate on: fails $resource: $why', ({ resource }) => {
    const outcome = sub001Fixture('on');
    expect(resources(outcome.failed)).toContain(resource);
    expect(resources(outcome.passed)).not.toContain(resource);
  });

  it.each(SUB_001_MODULE_PLANS)(
    'gate off: no instance of module.subscription.%s, and it fails nothing',
    (label) => {
      const outcome = sub001Fixture('off');
      const address = `module.subscription.${DEFENDER_PRICING}.${label}`;
      expect(resources([...outcome.passed, ...outcome.failed])).not.toContain(`${address}[0]`);
      expect(
        resources(outcome.failed).filter(
          (resource) => resource === address || resource.startsWith(`${address}[`),
        ),
      ).toEqual([]);
    },
  );

  it.each(SUB_001_FAILS)('gate off: still fails $resource: $why', ({ resource }) => {
    const outcome = sub001Fixture('off');
    expect(resources(outcome.failed)).toContain(resource);
    expect(resources(outcome.passed)).not.toContain(resource);
  });
});

// ---------------------------------------------------------------------------------------
// The Defender plan reading's self-test, over inline trees.
// ---------------------------------------------------------------------------------------

function inlineDefenderRoot(feed = 'plans_enabled = var.defender_plans_enabled'): string {
  return `
variable "environment" {
  type = string
}
variable "defender_plans_enabled" {
  type    = bool
  default = true
}
data "azurerm_resource_group" "environment" {
  name = "tayzu-\${var.environment}"
}
module "subscription" {
  source = "./modules/subscription"
  ${feed}
}
`;
}

const INLINE_DEFENDER_HEAD = `
variable "plans_enabled" {
  type    = bool
  default = true
}
variable "plan_type" {
  type    = string
  default = "Arm"
}
variable "plan_tier" {
  type    = string
  default = "Standard"
}
`;

function inlinePlan(label: string, resourceType: string, extra = ''): string {
  return `
resource "azurerm_security_center_subscription_pricing" "${label}" {
  count         = var.plans_enabled ? 1 : 0
  tier          = "Standard"
  resource_type = "${resourceType}"
  ${extra}
}`;
}

const INLINE_DEFENDER_SCENARIO: Scenario = {
  ...INLINE_SCENARIO,
  variables: { environment: 'sandbox', [DEFENDER_VARIABLE]: true },
};

describe('infra: the Defender plan reading is not vacuous (self-test over inline trees)', () => {
  it('reads a plan: its place, resource_type, tier, count and what feeds it', () => {
    const reading = readDefenderPlans(
      treeFromText(inlineDefenderRoot(), {
        [SUBSCRIPTION_SOURCE]: `${INLINE_DEFENDER_HEAD}${inlinePlan('key_vaults', 'KeyVaults')}`,
      }),
      INLINE_DEFENDER_SCENARIO,
    );
    expect(reading.findings).toEqual([]);
    expect(reading.plans).toEqual([
      {
        source: SUBSCRIPTION_SOURCE,
        label: 'key_vaults',
        address: `module.subscription.${DEFENDER_PRICING}.key_vaults`,
        instances: 1,
        resourceType: 'KeyVaults',
        resourceTypeLiteral: true,
        tier: 'Standard',
        tierLiteral: true,
        count: { variable: 'plans_enabled', rootReference: `var.${DEFENDER_VARIABLE}` },
      },
    ]);
  });

  it('counts no instance with the gate off', () => {
    const reading = readDefenderPlans(
      treeFromText(inlineDefenderRoot(), {
        [SUBSCRIPTION_SOURCE]: `${INLINE_DEFENDER_HEAD}${inlinePlan('storage', 'StorageAccounts')}`,
      }),
      withVariable(INLINE_DEFENDER_SCENARIO, DEFENDER_VARIABLE, false),
    );
    expect(reading.plans.map((plan) => plan.instances)).toEqual([0]);
  });

  it('reads a plan in the root, a non-literal resource_type or tier, no count, and an unfed variable', () => {
    const reading = readDefenderPlans(
      treeFromText(
        `${inlineDefenderRoot('')}
resource "azurerm_security_center_subscription_pricing" "root_plan" {
  tier          = "Free"
  resource_type = "OpenSourceRelationalDatabases"
}`,
        {
          [SUBSCRIPTION_SOURCE]: `${INLINE_DEFENDER_HEAD}
resource "azurerm_security_center_subscription_pricing" "variable_type" {
  count         = var.plans_enabled ? 1 : 0
  tier          = var.plan_tier
  resource_type = var.plan_type
}`,
        },
      ),
      INLINE_DEFENDER_SCENARIO,
    );
    expect(reading.findings).toEqual([]);
    expect(
      reading.plans.map((plan) => ({
        source: plan.source,
        label: plan.label,
        resourceType: plan.resourceType,
        resourceTypeLiteral: plan.resourceTypeLiteral,
        tier: plan.tier,
        tierLiteral: plan.tierLiteral,
        count: plan.count,
      })),
    ).toEqual([
      {
        source: '',
        label: 'root_plan',
        resourceType: 'OpenSourceRelationalDatabases',
        resourceTypeLiteral: true,
        tier: 'Free',
        tierLiteral: true,
        count: undefined,
      },
      {
        source: SUBSCRIPTION_SOURCE,
        label: 'variable_type',
        resourceType: 'Arm',
        resourceTypeLiteral: false,
        tier: 'Standard',
        tierLiteral: false,
        count: { variable: 'plans_enabled', rootReference: undefined },
      },
    ]);
  });
});
