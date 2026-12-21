/**
 * The static reading of the orphan-marker check's role (`046` task 10a.5; design D19; Resolved
 * decisions Q93, Q96, Q101), used by `apps/api/src/infra-identities.test.ts`. It answers what
 * policy `TAYZU_ID_006` cannot: that the role exists once, where it lives, that its one
 * assignable scope is the workspace of its own module, which identities its assignments reach
 * in each environment with the secrets gate off and on, and that no other role definition reads
 * a Log Analytics query.
 *
 * D19: "a user-assigned identity for the job, holding the custom role
 * `Tayzu Orphan Marker Reader` (`Microsoft.OperationalInsights/workspaces/read`,
 * `Microsoft.OperationalInsights/workspaces/query/read` and
 * `Microsoft.OperationalInsights/workspaces/query/AppTraces/read`, assignable only at the
 * workspace, id `uuidv5("url", "https://tayzu.dev/<environment>/role/orphan-marker-reader")` as
 * Q93 requires), so it reads `AppTraces` and no other table."
 *
 * The shape it reads (see the contract in `infra-identities.test.ts`):
 *
 * - one `azurerm_role_definition` named `Tayzu Orphan Marker Reader`, in the module that
 *   declares the `azurerm_log_analytics_workspace`, whose `permissions` hold exactly the three
 *   actions, no data action, and whose `assignable_scopes` is exactly
 *   `[azurerm_log_analytics_workspace.<name>.id]`, that module's workspace;
 * - the `azurerm_role_assignment`s of that role (by `role_definition_id =
 *   azurerm_role_definition.<name>[...].role_definition_resource_id`, or by its name, which is
 *   reported), each in the role's module, scoped to that same workspace reference, with
 *   `principal_type = "ServicePrincipal"`;
 * - each assignment's instances and principals, evaluated in every scenario of
 *   `email-infra.ts` (each environment's variables file, each sample host, the
 *   `workload_secrets_ready` gate off and on): a principal that evaluates to the identities
 *   module's `workload_identities["<workload>"].principal_id` (through the root's module
 *   argument) is that workload's identity; anything else is reported.
 *
 * Nothing here guesses: what it cannot read or evaluate is reported as a finding naming the
 * resource and the reason.
 */
import {
  attribute,
  childBlocks,
  evaluate,
  resourcesOf,
  type Expr,
  type HclBlock,
  type HclModule,
  type HclValue,
} from './hcl-eval.js';
import {
  checkovAddress,
  dotted,
  instancesOf,
  moduleVariables,
  scenarios,
  workloadOfPrincipal,
  type InfraTree,
  type Scenario,
} from './email-infra.js';
import { actionCovers } from './maintenance-role.js';

/** D19: the custom role of the orphan-marker check. */
export const ORPHAN_ROLE_NAME = 'Tayzu Orphan Marker Reader';

/** D19: exactly these three actions, spelled as D19 spells them. */
export const ORPHAN_ROLE_ACTIONS: readonly string[] = [
  'Microsoft.OperationalInsights/workspaces/read',
  'Microsoft.OperationalInsights/workspaces/query/read',
  'Microsoft.OperationalInsights/workspaces/query/AppTraces/read',
];

/** D19, Q93: the role key of its deterministic id. */
export const ORPHAN_ROLE_KEY = 'orphan-marker-reader';

/** D19: the check job's workload identity (`infra/workloads.json`, `tayzu-orphan-marker-check`). */
export const ORPHAN_CHECK_WORKLOAD = 'orphan-marker-check';

export const WORKSPACE_TYPE = 'azurerm_log_analytics_workspace';
export const ROLE_DEFINITION = 'azurerm_role_definition';
export const ROLE_ASSIGNMENT = 'azurerm_role_assignment';

/**
 * The operations a Log Analytics query is authorized by (lowercase): no role but the orphan
 * marker reader may cover them, not even through a wildcard.
 */
const QUERY_OPERATIONS: readonly string[] = [
  'microsoft.operationalinsights/workspaces/query/read',
  'microsoft.operationalinsights/workspaces/query/apptraces/read',
];
const QUERY_PREFIX = 'microsoft.operationalinsights/workspaces/query/';

export interface OrphanRoleAssignees {
  /** `<environment>, host <host>, gate <on|off>`. */
  readonly scenario: string;
  readonly gate: boolean;
  /** The workload of each assignment instance's principal, sorted (duplicates kept). */
  readonly assignees: readonly string[];
}

export interface OrphanRoleReading {
  /** Every role definition with the role's name, `<source>: <type>.<name>`. */
  readonly definitions: readonly string[];
  /** The `source` of the one definition's module (`''` for the root), when there is one. */
  readonly source: string | undefined;
  /** The `source` of every module that declares a Log Analytics workspace, sorted. */
  readonly workspaceSources: readonly string[];
  /** Checkov's address of the one definition, `module.<call>.<type>.<name>`. */
  readonly checkovAddress: string | undefined;
  /** Its static actions, sorted, or undefined when not static. */
  readonly actions: readonly string[] | undefined;
  /** Its static data actions, or undefined when not static. */
  readonly dataActions: readonly string[] | undefined;
  /** Each of its `assignable_scopes`, as a dotted reference, or its source text. */
  readonly assignableScopes: readonly string[];
  /** `azurerm_log_analytics_workspace.<name>.id` of the definition's module, when it has one. */
  readonly workspaceScope: string | undefined;
  /** Every assignment of the role, `<source>: <type>.<name>`. */
  readonly assignments: readonly string[];
  /** Per scenario, the workloads the role's assignment instances reach. */
  readonly assignees: readonly OrphanRoleAssignees[];
  readonly findings: readonly string[];
}

interface Located {
  readonly source: string;
  readonly module: HclModule;
  readonly block: HclBlock;
}

function located(source: string, block: HclBlock): string {
  return `${source === '' ? 'infra (root)' : source}: ${block.labels.join('.')}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function modulesOf(tree: InfraTree): [string, HclModule][] {
  return [['', tree.root], ...tree.children];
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

/** The static strings of a tuple attribute of each `permissions` block, or undefined. */
function permissionList(definition: HclBlock, name: string): string[] | undefined {
  if (childBlocks(definition.body, 'dynamic').length > 0) return undefined;
  const out: string[] = [];
  for (const permissions of childBlocks(definition.body, 'permissions')) {
    const found = attribute(permissions.body, name);
    if (found === undefined) continue;
    if (found.expression.kind !== 'tuple') return undefined;
    for (const item of found.expression.items) {
      const value = staticString(item);
      if (value === undefined) return undefined;
      out.push(value);
    }
  }
  return out;
}

/** The expression inside a template made of one interpolation, or the expression itself. */
function unwrapped(expr: Expr | undefined): Expr | undefined {
  if (expr?.kind === 'template' && expr.parts.length === 1) {
    const only = expr.parts[0];
    return only?.kind === 'interpolation' ? only.expression : undefined;
  }
  return expr;
}

/** `<name>` of `azurerm_role_definition.<name>[...].role_definition_resource_id`, or undefined. */
function definitionReference(expr: Expr | undefined): string | undefined {
  const current = unwrapped(expr);
  if (current?.kind !== 'attr' || current.name !== 'role_definition_resource_id') return undefined;
  let target = current.target;
  if (target.kind === 'index') target = target.target;
  if (target.kind !== 'attr' || target.target.kind !== 'ref') return undefined;
  return target.target.name === ROLE_DEFINITION ? target.name : undefined;
}

/** Whether an action covers a Log Analytics query, by name, prefix or wildcard (any case). */
function readsQuery(action: string): boolean {
  const lower = action.trim().toLowerCase();
  return (
    lower.startsWith(QUERY_PREFIX) ||
    QUERY_OPERATIONS.some((operation) => actionCovers(action, operation))
  );
}

function scenarioLabel(scenario: Scenario): string {
  return `${scenario.environment}, host ${scenario.host}, gate ${scenario.gate ? 'on' : 'off'}`;
}

/**
 * The orphan marker reader role, its assignments and their assignees, read from the tree, in
 * the scenarios given (by default each environment's variables file, each sample host, the gate
 * off and on).
 */
export function readOrphanMarkerRole(
  tree: InfraTree,
  all: readonly Scenario[] = scenarios(tree),
): OrphanRoleReading {
  const findings: string[] = [];

  const workspaceSources = modulesOf(tree)
    .filter(([, module]) => resourcesOf(module, WORKSPACE_TYPE).length > 0)
    .map(([source]) => source)
    .sort();

  const found: Located[] = [];
  for (const [source, module] of modulesOf(tree)) {
    for (const block of resourcesOf(module, ROLE_DEFINITION)) {
      if (staticString(attribute(block.body, 'name')?.expression) === ORPHAN_ROLE_NAME) {
        found.push({ source, module, block });
      }
    }
  }
  const definitions = found.map(({ source, block }) => located(source, block));
  const [only] = found;
  if (only === undefined || found.length !== 1) {
    findings.push(
      `${String(found.length)} role definitions named "${ORPHAN_ROLE_NAME}" under infra/, ` +
        `not exactly one: [${definitions.join(', ')}]`,
    );
  }
  const definition = found.length === 1 ? only : undefined;
  const definitionName =
    definition === undefined ? '' : located(definition.source, definition.block);

  let actions: string[] | undefined;
  let dataActions: string[] | undefined;
  const assignableScopes: string[] = [];
  let workspaceScope: string | undefined;

  if (definition !== undefined) {
    const { module, block } = definition;
    const workspaces = resourcesOf(module, WORKSPACE_TYPE);
    if (workspaces.length === 0) {
      findings.push(
        `${definitionName} is not declared in the module that declares the Log Analytics workspace`,
      );
    } else if (workspaces.length > 1) {
      findings.push(
        `${definitionName}: its module declares ${String(workspaces.length)} workspaces`,
      );
    } else {
      workspaceScope = `${WORKSPACE_TYPE}.${workspaces[0]?.labels[1] ?? ''}.id`;
    }

    const read = permissionList(block, 'actions');
    actions = read === undefined ? undefined : [...read].sort();
    const expected = [...ORPHAN_ROLE_ACTIONS].sort();
    if (actions === undefined) {
      findings.push(`${definitionName}: its actions are not static`);
    } else if (
      actions.length !== expected.length ||
      actions.some((action, i) => action !== expected[i])
    ) {
      findings.push(
        `${definitionName}: its actions are [${actions.join(', ')}], not exactly ` +
          `[${ORPHAN_ROLE_ACTIONS.join(', ')}]`,
      );
    }
    dataActions = permissionList(block, 'data_actions');
    if (dataActions === undefined || dataActions.length > 0) {
      findings.push(`${definitionName}: it holds data actions`);
    }

    const scopes = attribute(block.body, 'assignable_scopes');
    if (scopes?.expression.kind === 'tuple') {
      for (const item of scopes.expression.items) {
        assignableScopes.push(dotted(item) ?? '<not a reference>');
      }
    } else {
      assignableScopes.push(scopes === undefined ? '<none>' : `<${scopes.source}>`);
    }
    if (
      workspaceScope === undefined ||
      assignableScopes.length !== 1 ||
      assignableScopes[0] !== workspaceScope
    ) {
      findings.push(
        `${definitionName}: its assignable_scopes are [${assignableScopes.join(', ')}], not ` +
          `exactly [${workspaceScope ?? `${WORKSPACE_TYPE}.<name>.id`}], its module's workspace`,
      );
    }
  }

  // No other role definition reads a Log Analytics query.
  for (const [source, module] of modulesOf(tree)) {
    for (const block of resourcesOf(module, ROLE_DEFINITION)) {
      const name = staticString(attribute(block.body, 'name')?.expression);
      if (name === ORPHAN_ROLE_NAME) continue;
      const other = permissionList(block, 'actions');
      if (other === undefined) {
        findings.push(`${located(source, block)}: its actions are not static`);
      } else if (other.some(readsQuery)) {
        findings.push(
          `${located(source, block)} is not the orphan marker reader, but an action reads a ` +
            'Log Analytics query',
        );
      }
    }
  }

  // The role's assignments.
  const assignmentBlocks: Located[] = [];
  for (const [source, module] of modulesOf(tree)) {
    for (const block of resourcesOf(module, ROLE_ASSIGNMENT)) {
      const name = located(source, block);
      const byId = definitionReference(attribute(block.body, 'role_definition_id')?.expression);
      const byName = staticString(attribute(block.body, 'role_definition_name')?.expression);
      const ofRole =
        byName === ORPHAN_ROLE_NAME ||
        (byId !== undefined &&
          definition !== undefined &&
          source === definition.source &&
          byId === definition.block.labels[1]);
      if (!ofRole) continue;
      assignmentBlocks.push({ source, module, block });
      if (definition === undefined || source !== definition.source) {
        findings.push(`${name} is not declared in the module of the role "${ORPHAN_ROLE_NAME}"`);
      }
      if (byName !== undefined) {
        findings.push(
          `${name} names the role by name, not role_definition_id = ` +
            `${ROLE_DEFINITION}.<name>.role_definition_resource_id`,
        );
      }
      const scope = dotted(attribute(block.body, 'scope')?.expression);
      if (workspaceScope === undefined || scope !== workspaceScope) {
        findings.push(
          `${name}: its scope = ${attribute(block.body, 'scope')?.source ?? '(none)'} is not ` +
            `${workspaceScope ?? `${WORKSPACE_TYPE}.<name>.id`}, the workspace`,
        );
      }
      const principalType = staticString(attribute(block.body, 'principal_type')?.expression);
      if (principalType !== 'ServicePrincipal') {
        findings.push(
          `${name}: principal_type = ${principalType ?? '(none)'}, not "ServicePrincipal"`,
        );
      }
    }
  }

  const assignees: OrphanRoleAssignees[] = [];
  for (const scenario of all) {
    const label = scenarioLabel(scenario);
    const holders: string[] = [];
    for (const { source, module, block } of assignmentBlocks) {
      const name = `${located(source, block)} (${label})`;
      const variables = moduleVariables(tree, source, scenario);
      let instances: ReadonlyMap<string, HclValue>[];
      try {
        instances = instancesOf(block, module, variables);
      } catch (error) {
        findings.push(`${name}: cannot evaluate its instances: ${messageOf(error)}`);
        continue;
      }
      for (const bindings of instances) {
        const principal = attribute(block.body, 'principal_id');
        let value: HclValue;
        try {
          if (principal === undefined) throw new Error('no principal_id');
          value = evaluate(principal.expression, { module, variables, bindings });
        } catch (error) {
          findings.push(`${name}: cannot evaluate its principal: ${messageOf(error)}`);
          continue;
        }
        const workload = workloadOfPrincipal(value);
        if (workload === undefined) {
          findings.push(`${name}: its principal is not a workload identity`);
          continue;
        }
        holders.push(workload);
      }
    }
    assignees.push({ scenario: label, gate: scenario.gate, assignees: holders.sort() });
  }

  return {
    definitions,
    source: definition?.source,
    workspaceSources,
    checkovAddress:
      definition === undefined
        ? undefined
        : checkovAddress(tree, definition.source, definition.block),
    actions,
    dataActions,
    assignableScopes,
    workspaceScope,
    assignments: assignmentBlocks.map(({ source, block }) => located(source, block)),
    assignees,
    findings: [...new Set(findings)],
  };
}
