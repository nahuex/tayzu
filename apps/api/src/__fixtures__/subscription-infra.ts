/**
 * The static reading of the subscription-level resources (`046` task 8.3; design D10, D16;
 * Resolved decisions Q35, Q45), for `apps/api/src/infra-subscription.test.ts`. It answers
 * what the pinned Checkov cannot (`TAYZU_SUB_002`): how many diagnostic settings target the
 * subscription and where, what `count` they are counted on and what the root feeds it, which
 * data block they target, and the workspace id and name each evaluates to per environment.
 * Task 8.9 adds the Defender for Cloud plans (`TAYZU_SUB_001`): where each is declared, its
 * `resource_type` and `tier`, and what `count` it is counted on.
 *
 * The tree is evaluated per scenario with `email-infra.ts` and `hcl-eval.ts` (the root's
 * variables from each environment file, `data.azurerm_resource_group.environment` bound to a
 * sentinel id). Nothing here guesses: what cannot be evaluated becomes a finding that names
 * the resource and the reason.
 */
import {
  checkovAddress,
  dotted,
  instancesOf,
  moduleCall,
  moduleVariables,
  rootBindings,
  type InfraTree,
  type Scenario,
} from './email-infra.js';
import {
  attribute,
  childBlocks,
  evaluate,
  type Expr,
  type HclBlock,
  type HclModule,
  type HclValue,
} from './hcl-eval.js';

// ---------------------------------------------------------------------------------------
// What the design names.
// ---------------------------------------------------------------------------------------

/**
 * Task 8.3's placement: design D16 groups "Subscription-level resources (the plans, the
 * Activity Log diagnostic setting and the budget)"; task 8.9's Defender plans join it.
 */
export const SUBSCRIPTION_SOURCE = './modules/subscription';
/** The root's `module` block label for it, so Checkov's address is `module.subscription.`. */
export const SUBSCRIPTION_CALL = 'subscription';

/** D10, Q45: the root variable the setting is counted on. */
export const ACTIVITY_LOG_VARIABLE = 'activity_log_export_enabled';

/** D10, Q45: the Activity Log categories the setting must send. */
export const ACTIVITY_LOG_CATEGORIES: readonly string[] = [
  'Administrative',
  'Security',
  'Policy',
  'Alert',
];

/** D10, Q45: the table every Activity Log category lands in. */
export const ACTIVITY_LOG_TABLE = 'AzureActivity';

export const DIAGNOSTIC_SETTING = 'azurerm_monitor_diagnostic_setting';
export const SUBSCRIPTION_DATA = 'azurerm_subscription';

/** `data.azurerm_subscription.<label>.id`, the subscription's id `/subscriptions/<id>`. */
const SUBSCRIPTION_DATA_ID = /^data\.azurerm_subscription\.([A-Za-z0-9_-]+)\.id$/;

// ---------------------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------------------

interface Located {
  readonly source: string;
  readonly module: HclModule;
  readonly block: HclBlock;
}

function modulesOf(tree: InfraTree): [string, HclModule][] {
  return [['', tree.root], ...tree.children];
}

function resourcesOfType(tree: InfraTree, type: string): Located[] {
  return modulesOf(tree).flatMap(([source, module]) =>
    module.blocks
      .filter((block) => block.type === 'resource' && block.labels[0] === type)
      .map((block) => ({ source, module, block })),
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * A template's text with each interpolation written back as `${<reference>}`, or undefined
 * when an interpolation is not a plain reference.
 */
function templateText(expr: Expr | undefined): string | undefined {
  if (expr?.kind === 'literal' && typeof expr.value === 'string') return expr.value;
  if (expr?.kind !== 'template') return undefined;
  let text = '';
  for (const part of expr.parts) {
    if (part.kind === 'literal') {
      text += part.text;
      continue;
    }
    const reference = dotted(part.expression);
    if (reference === undefined) return undefined;
    text += `\${${reference}}`;
  }
  return text;
}

/**
 * Whether a `target_resource_id` expression names a subscription: a reference to
 * `data.azurerm_subscription.<label>.id`, or a string `/subscriptions/<one segment>` (a
 * literal id, or one built from `data.azurerm_client_config.<label>.subscription_id`).
 */
export function targetsSubscription(expr: Expr | undefined): boolean {
  if (SUBSCRIPTION_DATA_ID.test(dotted(expr) ?? '')) return true;
  const text = templateText(expr);
  return text !== undefined && /^\/subscriptions\/[^/]+\/?$/i.test(text);
}

// ---------------------------------------------------------------------------------------
// The subscription's diagnostic settings (TAYZU_SUB_002's what-a-YAML-check-cannot-see).
// ---------------------------------------------------------------------------------------

/** `count = var.<variable> ? 1 : 0`, read from the setting's own module. */
export interface CountReading {
  /** The module variable of the condition, or undefined when `count` has another shape. */
  readonly variable: string | undefined;
  /**
   * What the variable is fed: in the root, the variable itself (`var.<variable>`); in a
   * child module, the root's argument of its `module` block, as a reference
   * (`var.activity_log_export_enabled`), or undefined.
   */
  readonly rootReference: string | undefined;
}

export interface SubscriptionSettingReading {
  readonly source: string;
  readonly label: string;
  /** Checkov's address of the resource, without an instance key. */
  readonly address: string;
  readonly instances: number;
  /** `target_resource_id` as a reference (`data.azurerm_subscription.current.id`) or text. */
  readonly target: string | undefined;
  /** The `data "azurerm_subscription"` label the target references, or undefined. */
  readonly dataLabel: string | undefined;
  /** Whether that data block is declared in the setting's own module. */
  readonly dataDeclared: boolean;
  /** Whether that data block sets `subscription_id` (reads a subscription other than the current one). */
  readonly dataNamesSubscription: boolean;
  /** `count` as `var.<x> ? 1 : 0`, or undefined when there is no `count`. */
  readonly count: CountReading | undefined;
  readonly name: HclValue | undefined;
  readonly workspaceId: HclValue | undefined;
  /** The `category` of each static `enabled_log` block, in order. */
  readonly categories: readonly HclValue[];
  /** `dynamic "enabled_log"` blocks, whose categories this reading does not expand. */
  readonly dynamicLogBlocks: number;
}

export interface SubscriptionSettingsReading {
  /** Every diagnostic setting whose target names a subscription (`targetsSubscription`). */
  readonly settings: readonly SubscriptionSettingReading[];
  /** What could not be evaluated, each naming the resource and the reason. */
  readonly findings: readonly string[];
}

function readCount(tree: InfraTree, entry: Located): CountReading | undefined {
  const count = attribute(entry.block.body, 'count')?.expression;
  if (count === undefined) return undefined;
  const shaped =
    count.kind === 'conditional' &&
    count.whenTrue.kind === 'literal' &&
    count.whenTrue.value === 1 &&
    count.whenFalse.kind === 'literal' &&
    count.whenFalse.value === 0;
  const condition = shaped ? dotted(count.condition) : undefined;
  const variable = condition?.startsWith('var.') === true ? condition.slice(4) : undefined;
  if (variable === undefined || variable.includes('.')) {
    return { variable: undefined, rootReference: undefined };
  }
  if (entry.source === '') return { variable, rootReference: `var.${variable}` };
  const call = moduleCall(tree, entry.source);
  const fed = call === undefined ? undefined : attribute(call.body, variable)?.expression;
  return { variable, rootReference: dotted(fed) };
}

/** Every diagnostic setting of the tree that targets a subscription, in a scenario. */
export function readSubscriptionSettings(
  tree: InfraTree,
  scenario: Scenario,
): SubscriptionSettingsReading {
  const settings: SubscriptionSettingReading[] = [];
  const findings: string[] = [];
  for (const entry of resourcesOfType(tree, DIAGNOSTIC_SETTING)) {
    const targetExpr = attribute(entry.block.body, 'target_resource_id')?.expression;
    if (!targetsSubscription(targetExpr)) continue;
    const address = checkovAddress(tree, entry.source, entry.block);
    try {
      const variables = moduleVariables(tree, entry.source, scenario);
      // The root's own expressions may also read the resource group's data block.
      const bindings = entry.source === '' ? rootBindings(tree, scenario) : undefined;
      const read = (expr: Expr | undefined): HclValue | undefined =>
        expr === undefined
          ? undefined
          : evaluate(expr, {
              module: entry.module,
              variables,
              ...(bindings === undefined ? {} : { bindings }),
            });
      const dataLabel = SUBSCRIPTION_DATA_ID.exec(dotted(targetExpr) ?? '')?.[1];
      const data = entry.module.blocks.find(
        (block) =>
          block.type === 'data' &&
          block.labels[0] === SUBSCRIPTION_DATA &&
          block.labels[1] === dataLabel,
      );
      const logBlocks = childBlocks(entry.block.body, 'enabled_log');
      settings.push({
        source: entry.source,
        label: entry.block.labels[1] ?? '',
        address,
        instances: instancesOf(entry.block, entry.module, variables).length,
        target: dotted(targetExpr) ?? templateText(targetExpr),
        dataLabel,
        dataDeclared: data !== undefined,
        dataNamesSubscription:
          data !== undefined && attribute(data.body, 'subscription_id') !== undefined,
        count: readCount(tree, entry),
        name: read(attribute(entry.block.body, 'name')?.expression),
        workspaceId: read(attribute(entry.block.body, 'log_analytics_workspace_id')?.expression),
        categories: logBlocks
          .map((block) => attribute(block.body, 'category')?.expression)
          .filter((expr): expr is Expr => expr !== undefined)
          .map((expr) => read(expr) ?? null),
        dynamicLogBlocks: childBlocks(entry.block.body, 'dynamic', 'enabled_log').length,
      });
    } catch (error) {
      findings.push(`${address}: cannot be evaluated (${messageOf(error)})`);
    }
  }
  return { settings, findings };
}

/** A scenario with one root variable overridden (the export switched on or off). */
export function withVariable(scenario: Scenario, name: string, value: HclValue): Scenario {
  return { ...scenario, variables: { ...scenario.variables, [name]: value } };
}

// ---------------------------------------------------------------------------------------
// The Defender for Cloud plans (task 8.9; TAYZU_SUB_001's what-a-YAML-check-cannot-see).
// ---------------------------------------------------------------------------------------

/** D16, Q35: the root variable the plans are counted on. */
export const DEFENDER_VARIABLE = 'defender_plans_enabled';

/** azurerm 5.14.0's subscription-scoped Defender for Cloud plan. */
export const DEFENDER_PRICING = 'azurerm_security_center_subscription_pricing';

/**
 * D16: "Defender for Cloud plans for Key Vault, open-source relational databases, Resource
 * Manager and storage", as azurerm's `resource_type` names them. D16 names no sub-plan.
 */
export const DEFENDER_PLANS: readonly { readonly plan: string; readonly resourceType: string }[] = [
  { plan: 'Key Vault', resourceType: 'KeyVaults' },
  { plan: 'open-source relational databases', resourceType: 'OpenSourceRelationalDatabases' },
  { plan: 'Resource Manager', resourceType: 'Arm' },
  { plan: 'storage', resourceType: 'StorageAccounts' },
];

/** The tier that turns a plan on (`Free` is off). */
export const DEFENDER_TIER_ON = 'Standard';

export interface DefenderPlanReading {
  readonly source: string;
  readonly label: string;
  /** Checkov's address of the resource, without an instance key. */
  readonly address: string;
  readonly instances: number;
  readonly resourceType: HclValue | undefined;
  /** Whether `resource_type` is written as a string literal (what the static checks see). */
  readonly resourceTypeLiteral: boolean;
  readonly tier: HclValue | undefined;
  /** Whether `tier` is written as a string literal. */
  readonly tierLiteral: boolean;
  /** `count` as `var.<x> ? 1 : 0`, or undefined when there is no `count`. */
  readonly count: CountReading | undefined;
}

export interface DefenderPlansReading {
  /** Every `azurerm_security_center_subscription_pricing` of the tree. */
  readonly plans: readonly DefenderPlanReading[];
  /** What could not be evaluated, each naming the resource and the reason. */
  readonly findings: readonly string[];
}

/** A quoted string with no interpolation (`"KeyVaults"`), which the static checks read as is. */
function isStringLiteral(expr: Expr | undefined): boolean {
  if (expr?.kind === 'literal') return typeof expr.value === 'string';
  return expr?.kind === 'template' && expr.parts.every((part) => part.kind === 'literal');
}

/** Every Defender for Cloud plan of the tree, in a scenario. */
export function readDefenderPlans(tree: InfraTree, scenario: Scenario): DefenderPlansReading {
  const plans: DefenderPlanReading[] = [];
  const findings: string[] = [];
  for (const entry of resourcesOfType(tree, DEFENDER_PRICING)) {
    const address = checkovAddress(tree, entry.source, entry.block);
    try {
      const variables = moduleVariables(tree, entry.source, scenario);
      const bindings = entry.source === '' ? rootBindings(tree, scenario) : undefined;
      const read = (expr: Expr | undefined): HclValue | undefined =>
        expr === undefined
          ? undefined
          : evaluate(expr, {
              module: entry.module,
              variables,
              ...(bindings === undefined ? {} : { bindings }),
            });
      const resourceType = attribute(entry.block.body, 'resource_type')?.expression;
      const tier = attribute(entry.block.body, 'tier')?.expression;
      plans.push({
        source: entry.source,
        label: entry.block.labels[1] ?? '',
        address,
        instances: instancesOf(entry.block, entry.module, variables).length,
        resourceType: read(resourceType),
        resourceTypeLiteral: isStringLiteral(resourceType),
        tier: read(tier),
        tierLiteral: isStringLiteral(tier),
        count: readCount(tree, entry),
      });
    } catch (error) {
      findings.push(`${address}: cannot be evaluated (${messageOf(error)})`);
    }
  }
  return { plans, findings };
}
