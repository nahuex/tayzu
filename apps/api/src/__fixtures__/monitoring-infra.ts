/**
 * The static readings of the monitoring setup (`046` task 8.1; design D2, D8, D10; Resolved
 * decisions Q38, Q41, Q45, Q56, Q65), shared by `apps/api/src/infra-monitoring.test.ts` and
 * `apps/api/src/infra-alerts.test.ts`. They answer what the pinned Checkov cannot
 * (`TAYZU_MON_001`, `TAYZU_MON_002`): which tables a for_each over `infra/retention.json`
 * declares, how many workspaces and components there are, and whether names and ids agree
 * across the root and its modules.
 *
 * The tree is evaluated per scenario with `email-infra.ts` and `hcl-eval.ts` (the root's
 * variables from each environment file, `data.azurerm_resource_group.environment` bound to
 * a sentinel id). Nothing here guesses: what cannot be evaluated becomes a finding that
 * names the resource and the reason.
 */
import { join } from 'node:path';

import { INFRA_DIR } from './checkov-runner.js';
import {
  checkovAddress,
  dotted,
  instancesOf,
  moduleVariables,
  type InfraTree,
  type Scenario,
} from './email-infra.js';
import {
  attribute,
  evaluate,
  type Expr,
  type HclBlock,
  type HclModule,
  type HclValue,
} from './hcl-eval.js';

// ---------------------------------------------------------------------------------------
// What the design names.
// ---------------------------------------------------------------------------------------

export const MONITORING_SOURCE = './modules/monitoring';
export const IDENTITIES_SOURCE = './modules/identities';

/** D1, D10: the data the HCL reads the tables from. */
export const RETENTION_PATH = join(INFRA_DIR, 'retention.json');
/**
 * How a module reads it, as `workloads.json` is read (`infra/modules/identities/main.tf`,
 * `infra/modules/containers/main.tf`).
 */
export const RETENTION_FILE_READ =
  /\bfile\(\s*"\$\{path\.module\}\/\.\.\/\.\.\/retention\.json"\s*\)/;

/** D10, Q38: 365 days interactive. */
export const INTERACTIVE_DAYS = 365;
/** D10, Q38: "archive to 24 months" read as 24 months in total. */
export const TOTAL_DAYS = 730;

/**
 * The tables D10 lists, by the names task 1.2 recorded (design Context), each with the
 * records it holds.
 *
 * The PostgreSQL log table: D10 says "resource-specific if one exists, otherwise
 * `AzureDiagnostics`". Azure Monitor's table reference documents the resource-specific
 * `PGSQLServerLogs` for `microsoft.dbforpostgresql/flexibleservers`
 * (<https://learn.microsoft.com/en-us/azure/azure-monitor/reference/tables/pgsqlserverlogs>),
 * so it is in the list; `AzureDiagnostics` is in it anyway (Front Door, Q56), so the
 * database's logs keep 365/730 whichever table task 8.2's diagnostic setting writes to.
 */
export const REQUIRED_TABLES: readonly { readonly name: string; readonly holds: string }[] = [
  { name: 'AppTraces', holds: 'Application Insights traces and logs (D8, D10)' },
  { name: 'AppExceptions', holds: 'Application Insights exceptions (D10)' },
  { name: 'AppRequests', holds: 'Application Insights requests (D10)' },
  { name: 'AppDependencies', holds: 'Application Insights dependencies (D10)' },
  { name: 'AppMetrics', holds: 'Application Insights metrics (D10)' },
  {
    name: 'ContainerAppConsoleLogs',
    holds: "every container's stdout, Cerbos's decision log included (D8, D10)",
  },
  { name: 'ContainerAppSystemLogs', holds: 'the Container Apps environment (D10)' },
  { name: 'AZKVAuditLogs', holds: 'the Key Vault audit log (D10)' },
  { name: 'AzureActivity', holds: 'the subscription Activity Log (D10, Q45)' },
  { name: 'AzureDiagnostics', holds: "Front Door's access, health-probe and WAF logs (Q56)" },
  {
    name: 'PGSQLServerLogs',
    holds: "the PostgreSQL server's logs, connections and disconnections (D4, D10, Q45)",
  },
];

const TABLE = 'azurerm_log_analytics_workspace_table';
const WORKSPACE = 'azurerm_log_analytics_workspace';
const AZAPI = 'azapi_resource';
const AZURERM_COMPONENT = 'azurerm_application_insights';
/** Q41: the Application Insights component's azapi type. */
export const COMPONENT_TYPE = /^Microsoft\.Insights\/components@/i;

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

/** `infra (root): type.name` or `./modules/x: type.name`, for messages. */
export function describeLocated(entry: {
  readonly source: string;
  readonly block: HclBlock;
}): string {
  return `${entry.source === '' ? 'infra (root)' : entry.source}: ${entry.block.labels.join('.')}`;
}

function staticString(expr: Expr | undefined): string | undefined {
  if (expr?.kind === 'literal' && typeof expr.value === 'string') return expr.value;
  if (expr?.kind !== 'template') return undefined;
  let text = '';
  for (const part of expr.parts) {
    if (part.kind !== 'literal') return undefined;
    text += part.text;
  }
  return text;
}

/** The value expression of `key` in an object expression, or undefined. */
export function objectItem(expr: Expr | undefined, key: string): Expr | undefined {
  if (expr?.kind !== 'object') return undefined;
  return expr.items.find((item) => staticString(item.key) === key)?.value;
}

function variablesOf(
  tree: InfraTree,
  source: string,
  scenario: Scenario,
): Record<string, HclValue> {
  return moduleVariables(tree, source, scenario);
}

/** Evaluates an argument of a located resource; `undefined` when the argument is absent. */
function evaluateArgument(
  tree: InfraTree,
  entry: Located,
  expr: Expr | undefined,
  scenario: Scenario,
  bindings?: ReadonlyMap<string, HclValue>,
): HclValue | undefined {
  if (expr === undefined) return undefined;
  return evaluate(expr, {
    module: entry.module,
    variables: variablesOf(tree, entry.source, scenario),
    ...(bindings === undefined ? {} : { bindings }),
  });
}

// ---------------------------------------------------------------------------------------
// The tables (TAYZU_MON_001's what-a-YAML-check-cannot-see).
// ---------------------------------------------------------------------------------------

export interface RetentionTable {
  readonly source: string;
  readonly label: string;
  /** Checkov's address of the instance, `module.<call>.<type>.<label>["<key>"]`. */
  readonly address: string;
  readonly name: HclValue | undefined;
  readonly retentionInDays: HclValue | undefined;
  readonly totalRetentionInDays: HclValue | undefined;
  readonly plan: HclValue | undefined;
  /** `workspace_id` as a reference, for example `azurerm_log_analytics_workspace.this.id`. */
  readonly workspaceReference: string | undefined;
}

export interface RetentionReading {
  readonly tables: readonly RetentionTable[];
  /** What could not be evaluated, each naming the resource and the reason. */
  readonly findings: readonly string[];
}

function instanceAddress(base: string, key: string | number | undefined): string {
  if (key === undefined) return base;
  return typeof key === 'number' ? `${base}[${String(key)}]` : `${base}["${key}"]`;
}

/** Every `azurerm_log_analytics_workspace_table` instance of the tree in a scenario. */
export function readRetentionTables(tree: InfraTree, scenario: Scenario): RetentionReading {
  const tables: RetentionTable[] = [];
  const findings: string[] = [];
  for (const entry of resourcesOfType(tree, TABLE)) {
    const where = describeLocated(entry);
    let instances: ReadonlyMap<string, HclValue>[];
    try {
      instances = instancesOf(entry.block, entry.module, variablesOf(tree, entry.source, scenario));
    } catch (error) {
      findings.push(`${where}: its instances cannot be evaluated (${messageOf(error)})`);
      continue;
    }
    const base = checkovAddress(tree, entry.source, entry.block);
    for (const bindings of instances) {
      const each = bindings.get('each');
      const countValue = bindings.get('count');
      const key =
        each instanceof Map
          ? (each.get('key') as string | undefined)
          : countValue instanceof Map
            ? (countValue.get('index') as number | undefined)
            : undefined;
      const address = instanceAddress(base, key);
      try {
        const read = (name: string): HclValue | undefined =>
          evaluateArgument(
            tree,
            entry,
            attribute(entry.block.body, name)?.expression,
            scenario,
            bindings,
          );
        tables.push({
          source: entry.source,
          label: entry.block.labels[1] ?? '',
          address,
          name: read('name'),
          retentionInDays: read('retention_in_days'),
          totalRetentionInDays: read('total_retention_in_days'),
          plan: read('plan'),
          workspaceReference: dotted(attribute(entry.block.body, 'workspace_id')?.expression),
        });
      } catch (error) {
        findings.push(`${address}: cannot be evaluated (${messageOf(error)})`);
      }
    }
  }
  return { tables, findings };
}

/** A table that keeps 365 interactive and 730 total days on the Analytics plan. */
export function keepsRetention(table: RetentionTable): boolean {
  return (
    table.retentionInDays === INTERACTIVE_DAYS &&
    table.totalRetentionInDays === TOTAL_DAYS &&
    (table.plan === undefined || table.plan === null || table.plan === 'Analytics')
  );
}

/**
 * The retention list the HCL reads in a scenario: the names of the tables that keep
 * 365/730, in a workspace of their own module. A table that does not is left out, so a
 * caller that requires a name finds it missing.
 */
export function retainedTableNames(tree: InfraTree, scenario: Scenario): Set<string> {
  const workspaces = new Map<string, Set<string>>();
  for (const entry of resourcesOfType(tree, WORKSPACE)) {
    const labels = workspaces.get(entry.source) ?? new Set<string>();
    labels.add(`${WORKSPACE}.${entry.block.labels[1] ?? ''}.id`);
    workspaces.set(entry.source, labels);
  }
  const names = new Set<string>();
  for (const table of readRetentionTables(tree, scenario).tables) {
    if (typeof table.name !== 'string' || !keepsRetention(table)) continue;
    if (!(workspaces.get(table.source)?.has(table.workspaceReference ?? '') ?? false)) continue;
    names.add(table.name);
  }
  return names;
}

// ---------------------------------------------------------------------------------------
// The workspace and the component (TAYZU_MON_002's what-a-YAML-check-cannot-see).
// ---------------------------------------------------------------------------------------

export interface WorkspaceReading {
  readonly source: string;
  readonly label: string;
  readonly instances: number;
  readonly location: HclValue | undefined;
}

export interface ComponentReading {
  readonly source: string;
  readonly label: string;
  readonly instances: number;
  /** The `name` argument as a reference, for example `var.application_insights_name`. */
  readonly nameReference: string | undefined;
  readonly name: HclValue | undefined;
  readonly parentId: HclValue | undefined;
  readonly location: HclValue | undefined;
  readonly workspaceReference: string | undefined;
  readonly disableLocalAuth: HclValue | undefined;
  readonly ingestionMode: HclValue | undefined;
  readonly responseExportValues: HclValue | undefined;
}

export interface MonitoringReading {
  readonly workspaces: readonly WorkspaceReading[];
  readonly components: readonly ComponentReading[];
  /** Every `azurerm_application_insights`, which Q41 rules out. */
  readonly azurermComponents: readonly string[];
  readonly findings: readonly string[];
}

function instanceCount(tree: InfraTree, entry: Located, scenario: Scenario): number {
  return instancesOf(entry.block, entry.module, variablesOf(tree, entry.source, scenario)).length;
}

/** The workspaces, the azapi components and any azurerm component, in a scenario. */
export function readMonitoring(tree: InfraTree, scenario: Scenario): MonitoringReading {
  const findings: string[] = [];
  const workspaces: WorkspaceReading[] = [];
  for (const entry of resourcesOfType(tree, WORKSPACE)) {
    try {
      workspaces.push({
        source: entry.source,
        label: entry.block.labels[1] ?? '',
        instances: instanceCount(tree, entry, scenario),
        location: evaluateArgument(
          tree,
          entry,
          attribute(entry.block.body, 'location')?.expression,
          scenario,
        ),
      });
    } catch (error) {
      findings.push(`${describeLocated(entry)}: cannot be evaluated (${messageOf(error)})`);
    }
  }

  const components: ComponentReading[] = [];
  for (const entry of resourcesOfType(tree, AZAPI)) {
    const type = attribute(entry.block.body, 'type')?.expression;
    let typeValue: HclValue | undefined;
    try {
      typeValue = staticString(type) ?? evaluateArgument(tree, entry, type, scenario);
    } catch (error) {
      findings.push(
        `${describeLocated(entry)}: its type cannot be evaluated (${messageOf(error)})`,
      );
      continue;
    }
    if (typeof typeValue !== 'string' || !COMPONENT_TYPE.test(typeValue)) continue;
    const body = attribute(entry.block.body, 'body')?.expression;
    const properties = objectItem(body, 'properties');
    try {
      const read = (expr: Expr | undefined): HclValue | undefined =>
        evaluateArgument(tree, entry, expr, scenario);
      const nameExpr = attribute(entry.block.body, 'name')?.expression;
      components.push({
        source: entry.source,
        label: entry.block.labels[1] ?? '',
        instances: instanceCount(tree, entry, scenario),
        nameReference: dotted(nameExpr),
        name: read(nameExpr),
        parentId: read(attribute(entry.block.body, 'parent_id')?.expression),
        location: read(attribute(entry.block.body, 'location')?.expression),
        workspaceReference: dotted(objectItem(properties, 'WorkspaceResourceId')),
        disableLocalAuth: read(objectItem(properties, 'DisableLocalAuth')),
        ingestionMode: read(objectItem(properties, 'IngestionMode')),
        responseExportValues: read(
          attribute(entry.block.body, 'response_export_values')?.expression,
        ),
      });
    } catch (error) {
      findings.push(`${describeLocated(entry)}: cannot be evaluated (${messageOf(error)})`);
    }
  }

  return {
    workspaces,
    components,
    azurermComponents: resourcesOfType(tree, AZURERM_COMPONENT).map(describeLocated),
    findings,
  };
}

/** Q41: an export path or query that brings a key (or everything) into the state. */
const KEY_BEARING_EXPORT = /instrumentationkey|connectionstring|\*|^\s*@\s*$|^\s*properties\s*$/i;

/** The key-bearing entries of `response_export_values` (a list of paths, or a map of queries). */
export function keyBearingExports(value: HclValue | undefined): string[] {
  if (value === undefined || value === null) return [];
  const entries: HclValue[] = Array.isArray(value)
    ? value
    : value instanceof Map
      ? [...value.values()]
      : [value];
  return entries
    .map((entry) => (typeof entry === 'string' ? entry : JSON.stringify(entry)))
    .filter((entry) => KEY_BEARING_EXPORT.test(entry));
}
