/**
 * The static readings of the alert rules, the action group and the budget (`046` task 8.8;
 * design D1, D2, D11, D16; Resolved decisions Q11, Q13, Q96 to Q98, Q103, Q104; N5, N10), for
 * `apps/api/src/infra-monitoring.test.ts`. They answer what the pinned Checkov cannot
 * (`TAYZU_MON_004` to `TAYZU_MON_006` say which part each policy covers): Checkov 3.4.6 grades a
 * rule declared with a for_each over `jsondecode(file(...))` once, unexpanded, so it cannot
 * tell which manifest entries became rules, with which settings and which query; it makes no
 * connection across modules; and it does not render an id the root builds from `data.*`.
 *
 * The tree is evaluated per scenario with `hcl-eval.ts` and the bindings of `email-infra.ts`
 * (the root's variables, `data.azurerm_resource_group.environment` bound to a sentinel id and
 * name). Inside a module, `azurerm_monitor_action_group.<label>.id` evaluates to
 * `actionGroupIdMarker(<label>)`; a `dynamic` block is expanded over its `for_each`, its
 * iterator bound to `{ key, value }`. Only the arguments a check reads are evaluated, and one
 * that cannot be evaluated is reported as a finding naming the resource and the reason, never
 * guessed.
 *
 * ## The manifest-to-HCL mapping (D11; Q96 to Q98, Q103)
 *
 * Every entry of `infra/alerts/alerts.json` becomes exactly one rule instance, of type
 * `azurerm_monitor_scheduled_query_rules_alert_v2` for `scheduled_query` and
 * `azurerm_monitor_metric_alert` for `metric`, whose instance key is the entry's `name` and
 * whose `name` is the entry's name or ends with `-<name>`; no rule instance exists without an
 * entry. Each rule has `enabled` unset or true and one `action` naming the one action group.
 *
 * - A scheduled query rule: `severity`, `evaluation_frequency` (`frequency`),
 *   `window_duration` (`window`) and `query_time_range_override` (the entry's, else unset)
 *   are the entry's; `scopes` is the environment's workspace; one `criteria` block whose
 *   `query` is the text of the entry's `.kql` file, unchanged, and whose `operator` and
 *   `threshold` are the entry's. `050` task 4.8: an entry with `threshold_variable` (the Sev 2
 *   email provider rule's per-environment threshold) expects, instead of its `threshold`, the
 *   value of that root variable in the scenario (the environment's variables file); a missing
 *   or non-positive value is a finding.
 * - The measure (Q103): a count-only query such as `q44-api-telemetry-absent.kql` returns one
 *   row holding 0 on silence, so a rule that counted rows would see 1 and never fire on "below
 *   one", and a rule on "above zero" would fire on every evaluation. So every scheduled query
 *   rule evaluates the value its query returns: `metric_measure_column` is the query's result
 *   column (`queryShape`), `time_aggregation_method` is `Average`, `Maximum`, `Minimum` or
 *   `Total` (never `Count`, which counts rows), and the rule splits by exactly the columns of
 *   the query's final `by` clause, each `dimension` with operator `Include` and values `["*"]`,
 *   so a "per reason" threshold (the D11 table's G9 rows) is applied per reason. A query that
 *   groups by no column has no dimension (Q98: no actor id reaches the dimensions).
 * - A metric alert: `severity`, `frequency`, `window_size`, and one `criteria` block whose
 *   `metric_namespace`, `metric_name`, `aggregation`, `operator`, `threshold` and `dimension`
 *   blocks (name, operator, values) are the entry's; `scopes` is exactly one id,
 *   `<resource group id>/providers/<metric_namespace>/<name>`, where `<name>` is the entry's
 *   `resource` when it names one, else the name of the one resource of that namespace's type
 *   the tree declares (`METRIC_TARGET_TYPES`); that resource has an instance in the scenario
 *   (so a rule on an app gated by `workload_secrets_ready` is gated too).
 *
 * ## The rules that read a workload (Q104)
 *
 * With the gate off (the bootstrap window, N10) the apps and the jobs do not exist, so every
 * rule that reads one (`workloadReasons`: an app or job metric alert, a job's execution rules,
 * a query naming an app or a job, reading an app's console log or the collector's own metrics)
 * has no instance; every other entry still becomes exactly one rule, and the action group and
 * the budget exist. With the gate on, every entry becomes one rule. The workloads are derived
 * from the tree (`gatedWorkloads`), not listed.
 *
 * ## The query's result (`queryShape`, textual: no Kusto parser runs offline, D11)
 *
 * Comments and string literals removed, the last statement's last top-level operator is:
 * `count` (the column `Count`); `summarize <Name> = <aggregate> [by <columns>]`, one named
 * aggregate (the measure) and the `by` columns (each `<Name> = <expr>` or a bare column); or
 * `project <Name> = <expr>` (or a bare column), one column. Anything else is a problem.
 */
import type { AlertDefinition } from './alerts-manifest.js';
import { stripKql } from './alert-gates.js';
import {
  checkovAddress,
  dotted,
  instancesOf,
  moduleCall,
  moduleVariables,
  type InfraTree,
  type Scenario,
} from './email-infra.js';
import {
  attribute,
  childBlocks,
  evaluate,
  isMap,
  toPlain,
  type Expr,
  type HclBlock,
  type HclBody,
  type HclModule,
  type HclValue,
} from './hcl-eval.js';

// ---------------------------------------------------------------------------------------
// What the design names.
// ---------------------------------------------------------------------------------------

/** D1: the modules of the alerts and the budget. */
export const ALERTS_SOURCE = './modules/alerts';
export const BUDGET_SOURCE = './modules/budget';

export const ACTION_GROUP = 'azurerm_monitor_action_group';
export const SCHEDULED_QUERY_RULE = 'azurerm_monitor_scheduled_query_rules_alert_v2';
export const METRIC_ALERT = 'azurerm_monitor_metric_alert';
export const BUDGET = 'azurerm_consumption_budget_subscription';
export const SUBSCRIPTION_DATA = 'azurerm_subscription';

/** The Azure resource provider path of an action group id. */
export const ACTION_GROUP_PROVIDER = 'Microsoft.Insights/actionGroups';

/** Q103: the aggregations that read the measure column (`Count` counts rows instead). */
export const MEASURE_AGGREGATIONS: readonly string[] = ['Average', 'Maximum', 'Minimum', 'Total'];

/** D11, Q11: the budget's notifications. */
export const BUDGET_NOTIFICATIONS: readonly {
  readonly threshold: number;
  readonly type: 'Actual' | 'Forecasted';
}[] = [
  { threshold: 50, type: 'Actual' },
  { threshold: 80, type: 'Actual' },
  { threshold: 100, type: 'Actual' },
  { threshold: 100, type: 'Forecasted' },
];

/** The operators that notify once the threshold is reached. */
export const BUDGET_OPERATORS: readonly string[] = ['GreaterThan', 'GreaterThanOrEqualTo'];

/** The azurerm type of the resource a metric alert of each namespace targets (lowercase keys). */
export const METRIC_TARGET_TYPES: ReadonlyMap<string, string> = new Map([
  ['microsoft.app/containerapps', 'azurerm_container_app'],
  ['microsoft.app/jobs', 'azurerm_container_app_job'],
  ['microsoft.dbforpostgresql/flexibleservers', 'azurerm_postgresql_flexible_server'],
  ['microsoft.keyvault/vaults', 'azurerm_key_vault'],
  ['microsoft.cdn/profiles', 'azurerm_cdn_frontdoor_profile'],
]);

/** What `azurerm_monitor_action_group.<label>.id` evaluates to inside its module. */
export function actionGroupIdMarker(label: string): string {
  return `action-group-id:${label}`;
}

/** `<resource group id>/providers/Microsoft.Insights/actionGroups/<name>`. */
export function actionGroupResourceId(resourceGroupId: string, name: string): string {
  return `${resourceGroupId}/providers/${ACTION_GROUP_PROVIDER}/${name}`;
}

// ---------------------------------------------------------------------------------------
// The query's result (Q103).
// ---------------------------------------------------------------------------------------

export interface QueryShape {
  /** The column the rule evaluates. */
  readonly measure: string;
  /** The columns of the final `by` clause, in order. */
  readonly dimensions: readonly string[];
}

/** Splits at top level (outside parentheses and brackets) on `separator`. */
function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of text) {
    if (char === '(' || char === '[' || char === '{') depth += 1;
    if (char === ')' || char === ']' || char === '}') depth -= 1;
    if (char === separator && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter((part) => part !== '');
}

/** The index of the top-level keyword `by` in a `summarize` argument list, or -1. */
function topLevelBy(text: string): number {
  let depth = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (char === '(' || char === '[' || char === '{') depth += 1;
    if (char === ')' || char === ']' || char === '}') depth -= 1;
    if (
      depth === 0 &&
      /\s/.test(text.charAt(index - 1) || ' ') &&
      text.startsWith('by', index) &&
      /\s/.test(text.charAt(index + 2) || ' ')
    ) {
      return index;
    }
  }
  return -1;
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The column a `Name = expr` or bare `Name` item produces, or undefined. */
function columnOf(item: string): string | undefined {
  const named = /^([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)/.exec(item);
  if (named?.[1] !== undefined) return named[1];
  return IDENTIFIER.test(item) ? item : undefined;
}

/** The measure column and the `by` columns of a query (see this file's header), or a problem. */
export function queryShape(text: string): QueryShape | string {
  const statements = splitTopLevel(stripKql(text), ';');
  const last = statements.at(-1);
  if (last === undefined) return 'the query is empty';
  const operators = splitTopLevel(last, '|');
  const final = (operators.at(-1) ?? '').replace(/\s+/g, ' ').trim();
  if (final === 'count') return { measure: 'Count', dimensions: [] };
  const summarize = /^summarize (.*)$/.exec(final);
  if (summarize?.[1] !== undefined) {
    const args = summarize[1];
    const by = topLevelBy(args);
    const aggregates = splitTopLevel(by === -1 ? args : args.slice(0, by), ',');
    const groups = by === -1 ? [] : splitTopLevel(args.slice(by + 2), ',');
    if (aggregates.length !== 1) {
      return `the final summarize has ${String(aggregates.length)} aggregates, not one`;
    }
    const measure = /^([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)/.exec(aggregates[0] ?? '')?.[1];
    if (measure === undefined) return 'the final summarize does not name its aggregate';
    const dimensions = groups.map(columnOf);
    if (dimensions.some((column) => column === undefined)) {
      return 'a column of the final by clause is neither named nor a bare column';
    }
    return { measure, dimensions: dimensions.filter((c): c is string => c !== undefined) };
  }
  const project = /^project (.*)$/.exec(final);
  if (project?.[1] !== undefined) {
    const columns = splitTopLevel(project[1], ',');
    const measure = columns.length === 1 ? columnOf(columns[0] ?? '') : undefined;
    if (measure === undefined) return 'the final project does not produce one named column';
    return { measure, dimensions: [] };
  }
  return `the last operator (${final.split(' ')[0] ?? ''}) is not count, summarize or project`;
}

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

/** A value as text, for a message or a comparison. */
export function shown(value: HclValue | undefined): string {
  if (typeof value === 'string') return value;
  return value === undefined ? 'unset' : JSON.stringify(toPlain(value));
}

function sameText(left: HclValue | undefined, right: string): boolean {
  return typeof left === 'string' && left.toLowerCase() === right.toLowerCase();
}

/** `azurerm_monitor_action_group.<label>.id` of each action group of a module, as markers. */
function actionGroupBindings(module: HclModule): Map<string, HclValue> {
  const groups = new Map<string, HclValue>();
  for (const block of module.blocks) {
    if (block.type !== 'resource' || block.labels[0] !== ACTION_GROUP) continue;
    const label = block.labels[1] ?? '';
    groups.set(label, new Map<string, HclValue>([['id', actionGroupIdMarker(label)]]));
  }
  return new Map<string, HclValue>([[ACTION_GROUP, groups]]);
}

interface Context {
  readonly module: HclModule;
  readonly variables: Readonly<Record<string, HclValue>>;
  readonly bindings: ReadonlyMap<string, HclValue>;
}

function withBindings(context: Context, extra: ReadonlyMap<string, HclValue>): Context {
  return { ...context, bindings: new Map([...context.bindings, ...extra]) };
}

function evaluateIn(context: Context, expr: Expr): HclValue {
  return evaluate(expr, context);
}

/** The named arguments of a body, evaluated; an absent one is left out. Throws on failure. */
function readArguments(
  body: HclBody,
  names: readonly string[],
  context: Context,
): Map<string, HclValue> {
  const out = new Map<string, HclValue>();
  for (const name of names) {
    const found = attribute(body, name);
    if (found === undefined) continue;
    try {
      out.set(name, evaluateIn(context, found.expression));
    } catch (error) {
      throw new Error(`${name}: ${messageOf(error)}`, { cause: error });
    }
  }
  return out;
}

function entriesOf(collection: HclValue): [HclValue, HclValue][] {
  if (Array.isArray(collection)) return collection.map((item, index) => [index, item]);
  if (isMap(collection)) {
    return [...collection.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  }
  if (collection === null) return [];
  throw new Error(`a dynamic block iterates a ${typeof collection}`);
}

/** The static `<type>` blocks of a body and the expanded `dynamic "<type>"` ones. */
function blocksOf(
  body: HclBody,
  type: string,
  context: Context,
): { readonly body: HclBody; readonly context: Context }[] {
  const out = childBlocks(body, type).map((block) => ({ body: block.body, context }));
  for (const dynamic of childBlocks(body, 'dynamic', type)) {
    const forEach = attribute(dynamic.body, 'for_each');
    const content = childBlocks(dynamic.body, 'content')[0];
    if (forEach === undefined || content === undefined) {
      throw new Error(`dynamic "${type}" has no for_each or no content`);
    }
    const iterator = dotted(attribute(dynamic.body, 'iterator')?.expression) ?? type;
    for (const [key, value] of entriesOf(evaluateIn(context, forEach.expression))) {
      out.push({
        body: content.body,
        context: withBindings(
          context,
          new Map([
            [
              iterator,
              new Map<string, HclValue>([
                ['key', key],
                ['value', value],
              ]),
            ],
          ]),
        ),
      });
    }
  }
  return out;
}

/** The root variable a module argument `var.<x>` is fed from, through the root's call. */
function rootVariableFeeding(tree: InfraTree, source: string, expr: Expr | undefined): string {
  const reference = dotted(expr);
  if (reference?.startsWith('var.') !== true) return '';
  const variable = reference.slice('var.'.length);
  if (variable.includes('.')) return '';
  if (source === '') return variable;
  const call = moduleCall(tree, source);
  const fed = dotted(call === undefined ? undefined : attribute(call.body, variable)?.expression);
  if (fed?.startsWith('var.') !== true) return '';
  const root = fed.slice('var.'.length);
  return root.includes('.') ? '' : root;
}

// ---------------------------------------------------------------------------------------
// Root variables (N5).
// ---------------------------------------------------------------------------------------

export interface RootVariableReading {
  readonly name: string;
  readonly declared: boolean;
  /** `sensitive = true`, written as the literal. */
  readonly sensitive: boolean;
  readonly hasDefault: boolean;
  readonly type: string | undefined;
}

export function readRootVariable(tree: InfraTree, name: string): RootVariableReading {
  const block = tree.root.blocks.find(
    (found) => found.type === 'variable' && found.labels[0] === name,
  );
  const sensitive = block === undefined ? undefined : attribute(block.body, 'sensitive');
  return {
    name,
    declared: block !== undefined,
    sensitive: sensitive?.expression.kind === 'literal' && sensitive.expression.value === true,
    hasDefault: block !== undefined && attribute(block.body, 'default') !== undefined,
    type: block === undefined ? undefined : attribute(block.body, 'type')?.source,
  };
}

// ---------------------------------------------------------------------------------------
// The action groups.
// ---------------------------------------------------------------------------------------

export interface ReceiverReading {
  /** `email_address` as a reference (`var.owner_email`), or undefined for anything else. */
  readonly reference: string | undefined;
  /** The root variable it is fed from, or `''` when it is not a chain of plain variables. */
  readonly rootVariable: string;
}

export interface ActionGroupReading {
  readonly source: string;
  readonly label: string;
  readonly address: string;
  readonly instances: number;
  readonly name: HclValue | undefined;
  readonly enabled: HclValue | undefined;
  /** The static `email_receiver` blocks. */
  readonly receivers: readonly ReceiverReading[];
  /** `dynamic "email_receiver"` blocks, which this reading does not trace. */
  readonly dynamicReceivers: number;
}

// ---------------------------------------------------------------------------------------
// The rules.
// ---------------------------------------------------------------------------------------

export interface DimensionReading {
  readonly name: HclValue | undefined;
  readonly operator: HclValue | undefined;
  readonly values: HclValue | undefined;
}

export interface CriteriaReading {
  /** The criteria's evaluated arguments (absent ones are left out). */
  readonly values: ReadonlyMap<string, HclValue>;
  readonly dimensions: readonly DimensionReading[];
}

export interface RuleReading {
  readonly type: string;
  readonly source: string;
  readonly label: string;
  /** Checkov's address of the resource, without an instance key. */
  readonly address: string;
  /** The instance key (`each.key`), or `''` for a resource with neither for_each nor count. */
  readonly key: string;
  /** The rule's evaluated arguments (absent ones are left out). */
  readonly values: ReadonlyMap<string, HclValue>;
  readonly criteria: readonly CriteriaReading[];
  /** Each `action` block's evaluated arguments. */
  readonly actions: readonly ReadonlyMap<string, HclValue>[];
}

export interface AlertsReading {
  readonly actionGroups: readonly ActionGroupReading[];
  readonly rules: readonly RuleReading[];
  /** Every rule resource, with its address, whatever its instances. */
  readonly ruleResources: readonly {
    readonly type: string;
    readonly source: string;
    readonly address: string;
  }[];
  /** What could not be evaluated, each naming the resource and the reason. */
  readonly findings: readonly string[];
}

const RULE_ARGUMENTS: Readonly<Record<string, readonly string[]>> = {
  [SCHEDULED_QUERY_RULE]: [
    'name',
    'enabled',
    'severity',
    'evaluation_frequency',
    'window_duration',
    'query_time_range_override',
    'scopes',
  ],
  [METRIC_ALERT]: ['name', 'enabled', 'severity', 'frequency', 'window_size', 'scopes'],
};

const CRITERIA_ARGUMENTS: readonly string[] = [
  'query',
  'time_aggregation_method',
  'metric_measure_column',
  'operator',
  'threshold',
  'metric_namespace',
  'metric_name',
  'aggregation',
];

const ACTION_ARGUMENTS: readonly string[] = ['action_groups', 'action_group_id'];

function keyOf(binding: ReadonlyMap<string, HclValue>): string {
  const each = binding.get('each');
  if (each !== undefined && isMap(each)) return shown(each.get('key'));
  const count = binding.get('count');
  if (count !== undefined && isMap(count)) return shown(count.get('index'));
  return '';
}

function readRule(entry: Located, base: Context, binding: ReadonlyMap<string, HclValue>) {
  const context = withBindings(base, binding);
  const type = entry.block.labels[0] ?? '';
  const values = readArguments(entry.block.body, RULE_ARGUMENTS[type] ?? [], context);
  const criteria = blocksOf(entry.block.body, 'criteria', context).map((criterion) => ({
    values: readArguments(criterion.body, CRITERIA_ARGUMENTS, criterion.context),
    dimensions: blocksOf(criterion.body, 'dimension', criterion.context).map((dimension) => {
      const read = readArguments(dimension.body, ['name', 'operator', 'values'], dimension.context);
      return { name: read.get('name'), operator: read.get('operator'), values: read.get('values') };
    }),
  }));
  const actions = blocksOf(entry.block.body, 'action', context).map((action) =>
    readArguments(action.body, ACTION_ARGUMENTS, action.context),
  );
  return { values, criteria, actions };
}

/** The action groups and every alert rule instance of the tree, in a scenario. */
export function readAlerts(tree: InfraTree, scenario: Scenario): AlertsReading {
  const findings: string[] = [];
  const actionGroups: ActionGroupReading[] = [];
  for (const entry of resourcesOfType(tree, ACTION_GROUP)) {
    const address = checkovAddress(tree, entry.source, entry.block);
    try {
      const variables = moduleVariables(tree, entry.source, scenario);
      const context: Context = { module: entry.module, variables, bindings: new Map() };
      const read = readArguments(entry.block.body, ['name', 'enabled'], context);
      actionGroups.push({
        source: entry.source,
        label: entry.block.labels[1] ?? '',
        address,
        instances: instancesOf(entry.block, entry.module, variables).length,
        name: read.get('name'),
        enabled: read.get('enabled'),
        receivers: childBlocks(entry.block.body, 'email_receiver').map((receiver) => {
          const expr = attribute(receiver.body, 'email_address')?.expression;
          return {
            reference: dotted(expr),
            rootVariable: rootVariableFeeding(tree, entry.source, expr),
          };
        }),
        dynamicReceivers: childBlocks(entry.block.body, 'dynamic', 'email_receiver').length,
      });
    } catch (error) {
      findings.push(`${address}: cannot be evaluated (${messageOf(error)})`);
    }
  }

  const rules: RuleReading[] = [];
  const ruleResources: { type: string; source: string; address: string }[] = [];
  for (const type of [SCHEDULED_QUERY_RULE, METRIC_ALERT]) {
    for (const entry of resourcesOfType(tree, type)) {
      const address = checkovAddress(tree, entry.source, entry.block);
      ruleResources.push({ type, source: entry.source, address });
      try {
        const variables = moduleVariables(tree, entry.source, scenario);
        const base: Context = {
          module: entry.module,
          variables,
          bindings: actionGroupBindings(entry.module),
        };
        for (const binding of instancesOf(entry.block, entry.module, variables)) {
          const key = keyOf(binding);
          try {
            rules.push({
              type,
              source: entry.source,
              label: entry.block.labels[1] ?? '',
              address,
              key,
              ...readRule(entry, base, binding),
            });
          } catch (error) {
            findings.push(`${address}[${key}]: cannot be evaluated (${messageOf(error)})`);
          }
        }
      } catch (error) {
        findings.push(`${address}: its instances cannot be evaluated (${messageOf(error)})`);
      }
    }
  }
  return { actionGroups, rules, ruleResources, findings };
}

// ---------------------------------------------------------------------------------------
// The resources a metric alert may target.
// ---------------------------------------------------------------------------------------

export interface MetricTarget {
  /** The azurerm type. */
  readonly type: string;
  readonly address: string;
  /** The resource's name in one of its instances. */
  readonly name: HclValue | undefined;
}

/** One entry per instance of every resource of a `METRIC_TARGET_TYPES` type, in a scenario. */
export function readMetricTargets(
  tree: InfraTree,
  scenario: Scenario,
): { readonly targets: readonly MetricTarget[]; readonly findings: readonly string[] } {
  const targets: MetricTarget[] = [];
  const findings: string[] = [];
  for (const type of new Set(METRIC_TARGET_TYPES.values())) {
    for (const entry of resourcesOfType(tree, type)) {
      const address = checkovAddress(tree, entry.source, entry.block);
      try {
        const variables = moduleVariables(tree, entry.source, scenario);
        for (const binding of instancesOf(entry.block, entry.module, variables)) {
          const context: Context = { module: entry.module, variables, bindings: binding };
          targets.push({
            type,
            address,
            name: readArguments(entry.block.body, ['name'], context).get('name'),
          });
        }
      } catch (error) {
        findings.push(`${address}: cannot be evaluated (${messageOf(error)})`);
      }
    }
  }
  return { targets, findings };
}

// ---------------------------------------------------------------------------------------
// The rules that read a workload (Q104).
// ---------------------------------------------------------------------------------------

/** The azurerm types of the workloads: the container apps and the container app jobs. */
export const WORKLOAD_TYPES: readonly string[] = [
  'azurerm_container_app',
  'azurerm_container_app_job',
];

/** The Container Apps table that holds an app's own standard output and error. */
export const CONSOLE_LOG_TABLE = 'ContainerAppConsoleLogs';

/** The OpenTelemetry Collector names its own metrics with this prefix (Q44). */
export const COLLECTOR_METRIC_PREFIX = 'otelcol_';

/**
 * The workloads the `workload_secrets_ready` gate controls: the names of the apps and jobs
 * that have an instance with the gate on and none with the gate off, sorted.
 */
export function gatedWorkloads(
  gateOn: readonly MetricTarget[],
  gateOff: readonly MetricTarget[],
): string[] {
  const names = (targets: readonly MetricTarget[]): Set<string> =>
    new Set(
      targets
        .filter((target) => WORKLOAD_TYPES.includes(target.type))
        .map((target) => target.name)
        .filter((name): name is string => typeof name === 'string'),
    );
  const off = names(gateOff);
  return [...names(gateOn)].filter((name) => !off.has(name)).sort();
}

/** The string literals of a KQL text, its `//` comments removed. */
export function kqlStrings(text: string): string[] {
  const literals: string[] = [];
  for (const match of stripKql(text, true).matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/g)) {
    literals.push(match[1] ?? match[2] ?? '');
  }
  return literals;
}

/**
 * Why a manifest entry reads a workload (Q104), one reason per finding; none when it reads
 * no workload. An entry reads a workload when:
 * - it is a metric alert on an app or a job (its namespace's target type is a workload type);
 * - it names a job (`job`): the job's execution rules;
 * - its query, comments removed, holds a string literal that is a workload's name (a filter
 *   on `AppRoleName`, `JobName` or `ContainerAppName`);
 * - its query reads an app's console log (`ContainerAppConsoleLogs`);
 * - its query reads the collector's own metrics (a literal starting with `otelcol_`).
 * Reading the environment's system log (`ContainerAppSystemLogs`) without naming a workload,
 * or a telemetry signal the API emits, is not reading a workload.
 */
export function workloadReasons(
  alert: AlertDefinition,
  queryText: string | undefined,
  workloads: readonly string[],
): string[] {
  const reasons: string[] = [];
  if (alert.kind === 'metric') {
    const namespace = String(alertValue(alert, 'metric_namespace'));
    const type = METRIC_TARGET_TYPES.get(namespace.toLowerCase());
    if (type !== undefined && WORKLOAD_TYPES.includes(type)) {
      const resource = alertValue(alert, 'resource');
      reasons.push(
        `a metric alert on the ${type} ${typeof resource === 'string' ? resource : namespace}`,
      );
    }
  }
  const job = alertValue(alert, 'job');
  if (typeof job === 'string' && job !== '') reasons.push(`the execution of the job ${job}`);
  if (queryText !== undefined) {
    const literals = kqlStrings(queryText);
    for (const name of workloads) {
      if (literals.includes(name)) reasons.push(`its query names the workload ${name}`);
    }
    if (new RegExp(`\\b${CONSOLE_LOG_TABLE}\\b`).test(stripKql(queryText))) {
      reasons.push(`its query reads ${CONSOLE_LOG_TABLE}`);
    }
    if (literals.some((literal) => literal.startsWith(COLLECTOR_METRIC_PREFIX))) {
      reasons.push(`its query reads the collector's own metrics (${COLLECTOR_METRIC_PREFIX}*)`);
    }
  }
  return reasons;
}

// ---------------------------------------------------------------------------------------
// The budgets.
// ---------------------------------------------------------------------------------------

export interface NotificationReading {
  readonly threshold: HclValue | undefined;
  readonly thresholdType: HclValue | undefined;
  readonly operator: HclValue | undefined;
  readonly enabled: HclValue | undefined;
  readonly contactGroups: HclValue | undefined;
}

export interface BudgetReading {
  readonly source: string;
  readonly label: string;
  readonly address: string;
  readonly instances: number;
  readonly name: HclValue | undefined;
  /** `subscription_id` as a reference (`data.azurerm_subscription.current.id`), or undefined. */
  readonly subscription: string | undefined;
  /** Whether the data block it references is declared in the budget's own module. */
  readonly dataDeclared: boolean;
  /** Whether that data block sets `subscription_id` (another subscription). */
  readonly dataNamesSubscription: boolean;
  readonly timeGrain: HclValue | undefined;
  /** The root variable `amount` is fed from, or `''` when it is not a chain of plain variables. */
  readonly amountRootVariable: string;
  readonly notifications: readonly NotificationReading[];
}

const SUBSCRIPTION_DATA_ID = /^data\.azurerm_subscription\.([A-Za-z0-9_-]+)\.id$/;

/** Every subscription budget of the tree, in a scenario (its first instance's values). */
export function readBudgets(
  tree: InfraTree,
  scenario: Scenario,
): { readonly budgets: readonly BudgetReading[]; readonly findings: readonly string[] } {
  const budgets: BudgetReading[] = [];
  const findings: string[] = [];
  for (const entry of resourcesOfType(tree, BUDGET)) {
    const address = checkovAddress(tree, entry.source, entry.block);
    try {
      const variables = moduleVariables(tree, entry.source, scenario);
      const instances = instancesOf(entry.block, entry.module, variables);
      const context: Context = {
        module: entry.module,
        variables,
        bindings: new Map([...actionGroupBindings(entry.module), ...(instances[0] ?? new Map())]),
      };
      const read = readArguments(entry.block.body, ['name', 'time_grain'], context);
      const subscription = dotted(attribute(entry.block.body, 'subscription_id')?.expression);
      const dataLabel = SUBSCRIPTION_DATA_ID.exec(subscription ?? '')?.[1];
      const data = entry.module.blocks.find(
        (block) =>
          block.type === 'data' &&
          block.labels[0] === SUBSCRIPTION_DATA &&
          block.labels[1] === dataLabel,
      );
      budgets.push({
        source: entry.source,
        label: entry.block.labels[1] ?? '',
        address,
        instances: instances.length,
        name: read.get('name'),
        subscription,
        dataDeclared: data !== undefined,
        dataNamesSubscription:
          data !== undefined && attribute(data.body, 'subscription_id') !== undefined,
        timeGrain: read.get('time_grain'),
        amountRootVariable: rootVariableFeeding(
          tree,
          entry.source,
          attribute(entry.block.body, 'amount')?.expression,
        ),
        notifications: blocksOf(entry.block.body, 'notification', context).map((found) => {
          const values = readArguments(
            found.body,
            ['threshold', 'threshold_type', 'operator', 'enabled', 'contact_groups'],
            found.context,
          );
          return {
            threshold: values.get('threshold'),
            thresholdType: values.get('threshold_type'),
            operator: values.get('operator'),
            enabled: values.get('enabled'),
            contactGroups: values.get('contact_groups'),
          };
        }),
      });
    } catch (error) {
      findings.push(`${address}: cannot be evaluated (${messageOf(error)})`);
    }
  }
  return { budgets, findings };
}

// ---------------------------------------------------------------------------------------
// The checks (pure, over the readings).
// ---------------------------------------------------------------------------------------

function ruleId(rule: RuleReading): string {
  return `${rule.address}[${JSON.stringify(rule.key)}]`;
}

function alertValue(alert: AlertDefinition, key: string): unknown {
  return (alert as unknown as Readonly<Record<string, unknown>>)[key];
}

function differs(
  problems: string[],
  id: string,
  argument: string,
  actual: HclValue | undefined,
  expected: unknown,
): void {
  const plain = actual === undefined ? undefined : toPlain(actual);
  if (JSON.stringify(plain) !== JSON.stringify(expected)) {
    problems.push(
      `${id}: ${argument} is ${shown(actual)}, the manifest says ${JSON.stringify(expected)}`,
    );
  }
}

/** The rule's `enabled` (unset or true) and its one action naming `marker`. */
export function actionProblems(rule: RuleReading, marker: string): string[] {
  const id = ruleId(rule);
  const problems: string[] = [];
  const enabled = rule.values.get('enabled');
  if (enabled !== undefined && enabled !== null && enabled !== true) {
    problems.push(`${id}: enabled is ${shown(enabled)} (a disabled rule notifies no one)`);
  }
  if (rule.actions.length !== 1) {
    problems.push(`${id}: ${String(rule.actions.length)} action blocks, not one`);
    return problems;
  }
  const [action] = rule.actions;
  const named =
    rule.type === SCHEDULED_QUERY_RULE
      ? action?.get('action_groups')
      : [action?.get('action_group_id') ?? null];
  if (
    JSON.stringify(named === undefined ? undefined : toPlain(named)) !== JSON.stringify([marker])
  ) {
    problems.push(`${id}: its action names ${shown(named)}, not the one action group (${marker})`);
  }
  return problems;
}

/** Q103: the rule evaluates its query's measure column and splits by its `by` columns. */
export function measureProblems(rule: RuleReading, queryText: string): string[] {
  const id = ruleId(rule);
  const shape = queryShape(queryText);
  if (typeof shape === 'string') return [`${id}: its query's result cannot be read (${shape})`];
  const [criteria] = rule.criteria;
  if (criteria === undefined || rule.criteria.length !== 1) {
    return [`${id}: ${String(rule.criteria.length)} criteria blocks, not one`];
  }
  const problems: string[] = [];
  const aggregation = criteria.values.get('time_aggregation_method');
  if (typeof aggregation !== 'string' || !MEASURE_AGGREGATIONS.includes(aggregation)) {
    problems.push(
      `${id}: time_aggregation_method is ${shown(aggregation)}, not one of ` +
        `${MEASURE_AGGREGATIONS.join(', ')} (Q103: Count counts rows, not the measure)`,
    );
  }
  const measure = criteria.values.get('metric_measure_column');
  if (measure !== shape.measure) {
    problems.push(
      `${id}: metric_measure_column is ${shown(measure)}, not the query's result column ` +
        `${shape.measure} (Q103: the row count of a count-only query is always one)`,
    );
  }
  const dimensions = criteria.dimensions.map((dimension) => ({
    name: dimension.name === undefined ? undefined : toPlain(dimension.name),
    operator: dimension.operator === undefined ? undefined : toPlain(dimension.operator),
    values: dimension.values === undefined ? undefined : toPlain(dimension.values),
  }));
  const expected = shape.dimensions.map((name) => ({ name, operator: 'Include', values: ['*'] }));
  const byName = (a: { name: unknown }, b: { name: unknown }): number =>
    String(a.name) < String(b.name) ? -1 : String(a.name) > String(b.name) ? 1 : 0;
  if (JSON.stringify([...dimensions].sort(byName)) !== JSON.stringify([...expected].sort(byName))) {
    problems.push(
      `${id}: its dimensions are ${JSON.stringify(dimensions)}, not the query's by columns ` +
        JSON.stringify(expected),
    );
  }
  return problems;
}

/**
 * The threshold a scheduled query rule must carry: the entry's `threshold`, or, when the entry
 * names a `threshold_variable`, that root variable's value (`050` task 4.8), which must be a
 * positive number.
 */
function expectedThreshold(
  id: string,
  alert: AlertDefinition,
  variables: Readonly<Record<string, HclValue>>,
  problems: string[],
): unknown {
  const variable = alertValue(alert, 'threshold_variable');
  if (variable === undefined) return alertValue(alert, 'threshold');
  if (typeof variable !== 'string' || variable === '') {
    problems.push(`${id}: threshold_variable is ${JSON.stringify(variable)}, not a variable name`);
    return undefined;
  }
  const value = Object.hasOwn(variables, variable) ? variables[variable] : undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    problems.push(
      `${id}: the threshold variable ${variable} is ${value === undefined ? 'not set' : shown(value)}, not a positive number`,
    );
    return undefined;
  }
  return value;
}

/** A scheduled query rule against its manifest entry (settings, scope and query). */
export function scheduledRuleProblems(
  rule: RuleReading,
  alert: AlertDefinition,
  queryText: string | undefined,
  workspaceId: string,
  variables: Readonly<Record<string, HclValue>> = {},
): string[] {
  const id = ruleId(rule);
  const problems: string[] = [];
  differs(problems, id, 'severity', rule.values.get('severity'), alertValue(alert, 'severity'));
  differs(
    problems,
    id,
    'evaluation_frequency',
    rule.values.get('evaluation_frequency'),
    alertValue(alert, 'frequency'),
  );
  differs(
    problems,
    id,
    'window_duration',
    rule.values.get('window_duration'),
    alertValue(alert, 'window'),
  );
  const override = alertValue(alert, 'query_time_range_override');
  const actualOverride = rule.values.get('query_time_range_override');
  if (override === undefined) {
    if (actualOverride !== undefined && actualOverride !== null) {
      problems.push(
        `${id}: query_time_range_override is ${shown(actualOverride)}, the manifest sets none`,
      );
    }
  } else {
    differs(problems, id, 'query_time_range_override', actualOverride, override);
  }
  const scopes = rule.values.get('scopes');
  if (!Array.isArray(scopes) || scopes.length !== 1 || !sameText(scopes[0], workspaceId)) {
    problems.push(`${id}: scopes is ${shown(scopes)}, not the workspace [${workspaceId}]`);
  }
  if (rule.criteria.length !== 1) {
    problems.push(`${id}: ${String(rule.criteria.length)} criteria blocks, not one`);
    return problems;
  }
  const criteria = rule.criteria[0]?.values ?? new Map<string, HclValue>();
  differs(problems, id, 'operator', criteria.get('operator'), alertValue(alert, 'operator'));
  const threshold = expectedThreshold(id, alert, variables, problems);
  if (threshold !== undefined) {
    differs(problems, id, 'threshold', criteria.get('threshold'), threshold);
  }
  if (queryText === undefined) {
    problems.push(
      `${id}: the manifest's query file ${shown(String(alertValue(alert, 'query')))} cannot be read`,
    );
  } else if (criteria.get('query') !== queryText) {
    problems.push(
      `${id}: its criteria query is not the text of ${String(alertValue(alert, 'query'))}`,
    );
  }
  return problems;
}

/** The id a metric alert's scope must be, or a problem. */
export function expectedMetricScope(
  alert: AlertDefinition,
  resourceGroupId: string,
  targets: readonly MetricTarget[],
): { readonly id: string; readonly type: string; readonly name: string } | string {
  const namespace = String(alertValue(alert, 'metric_namespace'));
  const type = METRIC_TARGET_TYPES.get(namespace.toLowerCase());
  if (type === undefined) return `no target type is known for the namespace ${namespace}`;
  const resource = alertValue(alert, 'resource');
  let name: string;
  if (typeof resource === 'string') {
    name = resource;
  } else {
    const names = [
      ...new Set(
        targets
          .filter((target) => target.type === type)
          .map((target) => target.name)
          .filter((found): found is string => typeof found === 'string'),
      ),
    ];
    if (names.length !== 1) {
      return `the manifest names no resource and the tree declares ${String(names.length)} ${type} names`;
    }
    name = names[0] ?? '';
  }
  return { id: `${resourceGroupId}/providers/${namespace}/${name}`, type, name };
}

/** A metric alert against its manifest entry (settings, criteria and scope). */
export function metricRuleProblems(
  rule: RuleReading,
  alert: AlertDefinition,
  resourceGroupId: string,
  targets: readonly MetricTarget[],
): string[] {
  const id = ruleId(rule);
  const problems: string[] = [];
  differs(problems, id, 'severity', rule.values.get('severity'), alertValue(alert, 'severity'));
  differs(problems, id, 'frequency', rule.values.get('frequency'), alertValue(alert, 'frequency'));
  differs(problems, id, 'window_size', rule.values.get('window_size'), alertValue(alert, 'window'));
  const scope = expectedMetricScope(alert, resourceGroupId, targets);
  const scopes = rule.values.get('scopes');
  if (typeof scope === 'string') {
    problems.push(`${id}: its scope cannot be resolved (${scope})`);
  } else {
    if (!Array.isArray(scopes) || scopes.length !== 1 || !sameText(scopes[0], scope.id)) {
      problems.push(`${id}: scopes is ${shown(scopes)}, not [${scope.id}]`);
    }
    const present = targets.some(
      (target) =>
        target.type === scope.type && typeof target.name === 'string' && target.name === scope.name,
    );
    if (!present) {
      problems.push(
        `${id}: its target, the ${scope.type} named ${scope.name}, has no instance in this scenario`,
      );
    }
  }
  if (rule.criteria.length !== 1) {
    problems.push(`${id}: ${String(rule.criteria.length)} criteria blocks, not one`);
    return problems;
  }
  const criteria = rule.criteria[0];
  const values = criteria?.values ?? new Map<string, HclValue>();
  for (const key of ['metric_namespace', 'metric_name', 'aggregation', 'operator', 'threshold']) {
    differs(problems, id, key, values.get(key), alertValue(alert, key));
  }
  const dimensions = (criteria?.dimensions ?? []).map((dimension) => ({
    name: dimension.name === undefined ? undefined : toPlain(dimension.name),
    operator: dimension.operator === undefined ? undefined : toPlain(dimension.operator),
    values: dimension.values === undefined ? undefined : toPlain(dimension.values),
  }));
  const expected = alertValue(alert, 'dimensions') ?? [];
  if (JSON.stringify(dimensions) !== JSON.stringify(expected)) {
    problems.push(
      `${id}: its dimensions are ${JSON.stringify(dimensions)}, the manifest says ${JSON.stringify(expected)}`,
    );
  }
  return problems;
}

/**
 * The one-rule-per-entry mapping: each rule instance is an entry's, by key, of the entry's
 * kind, named after it; no entry has two; with `complete`, every entry has one.
 */
export function mappingProblems(
  rules: readonly RuleReading[],
  alerts: readonly AlertDefinition[],
  complete: boolean,
): string[] {
  const problems: string[] = [];
  const byName = new Map(alerts.map((alert) => [alert.name, alert]));
  const counts = new Map<string, number>();
  for (const rule of rules) {
    const id = ruleId(rule);
    const alert = byName.get(rule.key);
    if (alert === undefined) {
      problems.push(
        `${id}: no entry of infra/alerts/alerts.json is named ${JSON.stringify(rule.key)}`,
      );
      continue;
    }
    const type = alert.kind === 'metric' ? METRIC_ALERT : SCHEDULED_QUERY_RULE;
    if (rule.type !== type) {
      problems.push(`${id}: the entry ${alert.name} is a ${alert.kind} alert, so a ${type}`);
    }
    const name = rule.values.get('name');
    if (typeof name !== 'string' || !(name === alert.name || name.endsWith(`-${alert.name}`))) {
      problems.push(`${id}: name is ${shown(name)}, not ${alert.name} or <prefix>-${alert.name}`);
    }
    counts.set(alert.name, (counts.get(alert.name) ?? 0) + 1);
  }
  for (const alert of alerts) {
    const count = counts.get(alert.name) ?? 0;
    if (count > 1) problems.push(`alert "${alert.name}": ${String(count)} rule instances, not one`);
    if (complete && count === 0) problems.push(`alert "${alert.name}": no rule instance`);
  }
  return problems;
}

/** A budget's notifications, against D11's four and the action group's id. */
export function notificationProblems(budget: BudgetReading, actionGroupId: string): string[] {
  const problems: string[] = [];
  const typeOf = (notification: NotificationReading): HclValue =>
    notification.thresholdType === undefined || notification.thresholdType === null
      ? 'Actual'
      : notification.thresholdType;
  for (const required of BUDGET_NOTIFICATIONS) {
    const found = budget.notifications.filter(
      (notification) =>
        notification.threshold === required.threshold && typeOf(notification) === required.type,
    );
    if (found.length === 0) {
      problems.push(
        `${budget.address}: no ${String(required.threshold)} % ${required.type} notification`,
      );
    }
    for (const notification of found) {
      if (
        typeof notification.operator !== 'string' ||
        !BUDGET_OPERATORS.includes(notification.operator)
      ) {
        problems.push(
          `${budget.address}: the ${String(required.threshold)} % ${required.type} notification's ` +
            `operator is ${shown(notification.operator)}, not ${BUDGET_OPERATORS.join(' or ')}`,
        );
      }
    }
  }
  budget.notifications.forEach((notification, index) => {
    const where = `${budget.address}: notification #${String(index)} (${shown(notification.threshold)} %)`;
    if (notification.enabled === false) problems.push(`${where} is disabled`);
    const groups = notification.contactGroups;
    if (!Array.isArray(groups) || groups.length !== 1 || !sameText(groups[0], actionGroupId)) {
      problems.push(`${where}: contact_groups is ${shown(groups)}, not [${actionGroupId}]`);
    }
  });
  return problems;
}
