/**
 * The static reading of the release identity's roles (`046` task 7.5; design D5, D9;
 * Resolved decisions Q46, Q75, Q76), used by `apps/api/src/infra-identities.test.ts`. It
 * answers what policy `TAYZU_ID_005` cannot: that the release role exists once, where it
 * lives, that it and its assignments follow the secrets gate as the apps and jobs do, which
 * apps and jobs its assignments reach, that their principal is the root variable
 * `release_identity_principal_id`, that this principal holds nothing but the release role and
 * its one `AcrPush` on the registry, and that no assignment in the root targets the plan,
 * apply or maintenance identities' principal variables.
 *
 * D5: "the **release** identity (`AcrPush` and write on the environment's container apps and
 * jobs only)". Q46: "a separate release identity (`AcrPush` and write on the apps and jobs
 * only) runs the image and `az containerapp update` steps". Q75: the apply identity's
 * condition "still forbids any assignment to the plan and apply identities".
 *
 * The shape it reads (see the contract in `infra-identities.test.ts`):
 *
 * - one `azurerm_role_definition` named `Tayzu Release`, in the module that declares the apps
 *   (`azurerm_container_app`) and the jobs (`azurerm_container_app_job`), whose `permissions`
 *   hold exactly the four actions, no data action, and whose `assignable_scopes` is a list of
 *   `azurerm_container_app.<label>[<index>].id` and `azurerm_container_app_job.<name>[<job>].id`
 *   references;
 * - the `azurerm_role_assignment`s of that role (by `role_definition_id =
 *   azurerm_role_definition.<name>[...].role_definition_resource_id`, or by its name), each
 *   scoped to one such reference, with `principal_type = "ServicePrincipal"` and `principal_id`
 *   the root variable (in the root) or a module variable the root's module call sets to it;
 * - every other assignment whose principal reaches the release variable, through locals or a
 *   module call: only the one `AcrPush` on an `azurerm_container_registry` of its module;
 * - the instances of the definition, its assignments, the apps and the jobs, evaluated with
 *   `workload_secrets_ready` on and off.
 *
 * Q91 adds a second custom role, `Tayzu Migration Starter`, read the same way: exactly
 * `Microsoft.App/jobs/read`, `Microsoft.App/jobs/start/action` and
 * `Microsoft.App/jobs/executions/read`, assignable only at `tayzu-migrate`, one gated
 * assignment to the release principal. The release principal then holds exactly its `AcrPush`,
 * the release role's assignments and that one assignment.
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
import { dotted, instancesOf, moduleCall, type InfraTree } from './email-infra.js';
import { actionCovers, MIGRATION_JOB, MIGRATION_STARTER_ROLE_NAME } from './maintenance-role.js';

/** Q91: the migration starter role and its one job, shared with the maintenance reading. */
export { MIGRATION_JOB, MIGRATION_STARTER_ROLE_NAME };

/** The custom release role of task 7.5. */
export const RELEASE_ROLE_NAME = 'Tayzu Release';

/**
 * Task 7.5: "whose actions are reading and writing apps and jobs", spelled as Microsoft's
 * operations list spells them.
 */
export const RELEASE_ACTIONS: readonly string[] = [
  'Microsoft.App/containerApps/read',
  'Microsoft.App/containerApps/write',
  'Microsoft.App/jobs/read',
  'Microsoft.App/jobs/write',
];

/** Q91: "holds only `Microsoft.App/jobs/read`, `Microsoft.App/jobs/start/action` and `Microsoft.App/jobs/executions/read`". */
export const MIGRATION_STARTER_ACTIONS: readonly string[] = [
  'Microsoft.App/jobs/read',
  'Microsoft.App/jobs/start/action',
  'Microsoft.App/jobs/executions/read',
];

/** Q76: the required, uncommitted root variable of the release identity's principal. */
export const RELEASE_VARIABLE = 'release_identity_principal_id';

/** D5, Q39: the release identity's one push assignment. */
export const PUSH_ROLE = 'AcrPush';

/** D5, N10: the per-environment gate of the apps, the jobs and what needs them. */
export const GATE_VARIABLE = 'workload_secrets_ready';
/** `004` task 9.3: the integrations worker, one more app, exists only with this one on too. */
export const GITHUB_VARIABLE = 'github_app_enabled';

export const ROLE_DEFINITION = 'azurerm_role_definition';
export const ROLE_ASSIGNMENT = 'azurerm_role_assignment';
export const APP_TYPE = 'azurerm_container_app';
export const JOB_TYPE = 'azurerm_container_app_job';
export const REGISTRY_TYPE = 'azurerm_container_registry';

/**
 * A root variable that holds a plan, apply or maintenance identity's principal (D5, Q75,
 * Q76): its name has `plan`, `apply` or `maintenance` as a whole word and names a principal,
 * an object id or an identity.
 */
const PIPELINE_WORD = /(?:^|_)(plan|apply|maintenance)(?:_|$)/;
const PRINCIPAL_WORD = /principal|object_id|identity/;

/** The operations the release role exists to grant: no other role may cover them. */
const APP_WRITE = 'microsoft.app/containerapps/write';
const JOB_WRITE = 'microsoft.app/jobs/write';

/** One custom role of the release principal: its definition and its assignments. */
export interface CustomRoleReading {
  /** Every role definition with the role's name, `<source>: <type>.<name>`. */
  readonly definitions: readonly string[];
  /** The `source` of the one definition's module (`''` for the root), when there is one. */
  readonly source: string | undefined;
  /** Checkov's address of the one definition, `module.<call>.<type>.<name>`. */
  readonly checkovAddress: string | undefined;
  /** Its static actions, sorted, or undefined when not static. */
  readonly actions: readonly string[] | undefined;
  /** The app and job names of its `assignable_scopes`, sorted (duplicates kept). */
  readonly scopeTargets: readonly string[];
  /** Its number of instances with the gate on and off. */
  readonly definitionInstances: { readonly on: number; readonly off: number };
  /** Every assignment of the role, `<source>: <type>.<name>`. */
  readonly assignments: readonly string[];
  /** The app or job of each assignment instance with the gate on, sorted (duplicates kept). */
  readonly assignedTargets: readonly string[];
  /** The app or job of each assignment instance with the gate off, sorted. */
  readonly assignedTargetsWithGateOff: readonly string[];
  /** `scopeTargets` and `assignedTargets` with the gate on and GitHub off (`004` task 9.3). */
  readonly withoutGithub: {
    readonly scopeTargets: readonly string[];
    readonly assignedTargets: readonly string[];
  };
  /** The apps and jobs the definition's module creates with the gate on, sorted. */
  readonly createdTargets: readonly string[];
  readonly findings: readonly string[];
}

/** The release role's reading, the migration starter role's, and the release principal's roles. */
export interface ReleaseRoleReading extends CustomRoleReading {
  /** Q91: the migration starter role's own reading. */
  readonly migration: CustomRoleReading;
  /** Every assignment whose principal reaches the release variable, `<source>: <type>.<name>`. */
  readonly releasePrincipalAssignments: readonly string[];
  /** The `AcrPush` assignments among them. */
  readonly pushAssignments: readonly string[];
  /** The release role's findings, another role that writes, and the principal's findings. */
  readonly findings: readonly string[];
}

export interface PipelinePrincipalReading {
  /** The root variables that hold a plan, apply or maintenance identity's principal, sorted. */
  readonly variables: readonly string[];
  /** Every role assignment declared in the root module itself, `infra (root): <type>.<name>`. */
  readonly rootAssignments: readonly string[];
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

/** The root and each child, with the source the root calls it by (`''` for the root). */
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

/** Every `<root>.<name>` (`var.x`, `local.x`) an expression mentions. */
function mentioned(expr: Expr | undefined, root: string, out = new Set<string>()): Set<string> {
  if (expr === undefined) return out;
  switch (expr.kind) {
    case 'literal':
    case 'ref':
      break;
    case 'template':
      for (const part of expr.parts) {
        if (part.kind === 'interpolation') mentioned(part.expression, root, out);
      }
      break;
    case 'attr':
      if (expr.target.kind === 'ref' && expr.target.name === root) out.add(expr.name);
      else mentioned(expr.target, root, out);
      break;
    case 'index':
      mentioned(expr.target, root, out);
      mentioned(expr.key, root, out);
      break;
    case 'splat':
      mentioned(expr.target, root, out);
      break;
    case 'call':
      for (const arg of expr.args) mentioned(arg, root, out);
      break;
    case 'tuple':
      for (const item of expr.items) mentioned(item, root, out);
      break;
    case 'object':
      for (const item of expr.items) {
        mentioned(item.key, root, out);
        mentioned(item.value, root, out);
      }
      break;
    case 'forTuple':
      mentioned(expr.collection, root, out);
      mentioned(expr.value, root, out);
      mentioned(expr.condition, root, out);
      break;
    case 'forObject':
      mentioned(expr.collection, root, out);
      mentioned(expr.key, root, out);
      mentioned(expr.value, root, out);
      mentioned(expr.condition, root, out);
      break;
    case 'conditional':
      mentioned(expr.condition, root, out);
      mentioned(expr.whenTrue, root, out);
      mentioned(expr.whenFalse, root, out);
      break;
    case 'binary':
      mentioned(expr.left, root, out);
      mentioned(expr.right, root, out);
      break;
    case 'unary':
      mentioned(expr.operand, root, out);
      break;
  }
  return out;
}

/** The module variables an expression reaches, directly or through the module's locals. */
function variablesReached(expr: Expr | undefined, module: HclModule): Set<string> {
  const variables = mentioned(expr, 'var');
  const seen = new Set<string>();
  const pending = [...mentioned(expr, 'local')];
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    if (seen.has(name)) continue;
    seen.add(name);
    const local = module.locals.get(name);
    for (const variable of mentioned(local, 'var')) variables.add(variable);
    pending.push(...mentioned(local, 'local'));
  }
  return variables;
}

/** The root variables an assignment's principal reaches, through locals and a module call. */
function rootVariablesOfPrincipal(tree: InfraTree, source: string, block: HclBlock): Set<string> {
  const module = source === '' ? tree.root : tree.children.get(source);
  if (module === undefined) return new Set();
  const reached = variablesReached(attribute(block.body, 'principal_id')?.expression, module);
  if (source === '') return reached;
  const call = moduleCall(tree, source);
  const out = new Set<string>();
  for (const variable of reached) {
    const passed = call === undefined ? undefined : attribute(call.body, variable);
    for (const root of variablesReached(passed?.expression, tree.root)) out.add(root);
  }
  return out;
}

/** Whether an assignment's principal is the root variable itself, or a module variable set to it. */
function isDirectReleasePrincipal(tree: InfraTree, source: string, block: HclBlock): boolean {
  const path = dotted(attribute(block.body, 'principal_id')?.expression)?.split('.');
  if (path?.length !== 2 || path[0] !== 'var') return false;
  if (source === '') return path[1] === RELEASE_VARIABLE;
  const call = moduleCall(tree, source);
  const passed = call === undefined ? undefined : attribute(call.body, path[1] ?? '');
  return dotted(passed?.expression) === `var.${RELEASE_VARIABLE}`;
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

/**
 * A scope that names one app or one job of `module`: `azurerm_container_app.<label>[<i>].id`
 * or `.<label>.id` (the app's static `name`), or `azurerm_container_app_job.<name>[<key>].id`
 * (the key, evaluated). Undefined when the scope is neither.
 */
type TargetReference =
  | { readonly kind: 'app'; readonly label: string }
  | { readonly kind: 'job'; readonly label: string; readonly key: Expr };

function targetReference(expr: Expr | undefined): TargetReference | undefined {
  const current = unwrapped(expr);
  if (current?.kind !== 'attr' || current.name !== 'id') return undefined;
  const indexed = current.target;
  const resource = indexed.kind === 'index' ? indexed.target : indexed;
  if (resource.kind !== 'attr' || resource.target.kind !== 'ref') return undefined;
  if (resource.target.name === APP_TYPE) return { kind: 'app', label: resource.name };
  if (resource.target.name === JOB_TYPE && indexed.kind === 'index') {
    return { kind: 'job', label: resource.name, key: indexed.key };
  }
  return undefined;
}

function gateVariables(gate: boolean, github = gate): Record<string, HclValue> {
  return { [GATE_VARIABLE]: gate, [GITHUB_VARIABLE]: github };
}

/**
 * The scopes of a role with GitHub on or off: a list, or `var.github_app_enabled ? [...] : [...]`,
 * the one conditional form the pinned Checkov renders (it does not render a `concat`).
 */
function scopesWith(
  expr: Expr | undefined,
  module: HclModule,
  github: boolean,
): readonly Expr[] | undefined {
  if (expr?.kind === 'tuple') return expr.items;
  if (expr?.kind !== 'conditional') return undefined;
  const on = evaluate(expr.condition, { module, variables: gateVariables(true, github) });
  const branch = on === true ? expr.whenTrue : expr.whenFalse;
  return branch.kind === 'tuple' ? branch.items : undefined;
}

/** The app or job name a target reference names in `module`; throws when it cannot. */
function targetName(
  reference: TargetReference,
  module: HclModule,
  bindings: ReadonlyMap<string, HclValue>,
): string {
  const type = reference.kind === 'app' ? APP_TYPE : JOB_TYPE;
  const block = resourcesOf(module, type).find((found) => found.labels[1] === reference.label);
  if (block === undefined) throw new Error(`no ${type}.${reference.label} in the module`);
  if (reference.kind === 'app') {
    const name = staticString(attribute(block.body, 'name')?.expression);
    if (name === undefined) throw new Error(`${type}.${reference.label} has no static name`);
    return name;
  }
  const value = evaluate(reference.key, { module, variables: gateVariables(true), bindings });
  if (typeof value !== 'string') throw new Error('a job key is not a string');
  return value;
}

/** The apps (by static name) and jobs (by key) a module creates with the gate on. */
function createdTargetsOf(module: HclModule): string[] {
  const out: string[] = [];
  for (const block of resourcesOf(module, APP_TYPE)) {
    if (instancesOf(block, module, gateVariables(true)).length === 0) continue;
    const name = staticString(attribute(block.body, 'name')?.expression);
    if (name === undefined) throw new Error(`${block.labels.join('.')} has no static name`);
    out.push(name);
  }
  for (const block of resourcesOf(module, JOB_TYPE)) {
    for (const bindings of instancesOf(block, module, gateVariables(true))) {
      const each = bindings.get('each');
      const key = each instanceof Map ? each.get('key') : undefined;
      if (typeof key !== 'string')
        throw new Error(`${block.labels.join('.')} is not keyed by name`);
      out.push(key);
    }
  }
  return out.sort();
}

interface RoleSpec {
  readonly name: string;
  readonly actions: readonly string[];
}

/** A custom role of the release principal's: its definition and its own assignments. */
function readCustomRole(tree: InfraTree, spec: RoleSpec): CustomRoleReading {
  const findings: string[] = [];
  const found: Located[] = [];
  for (const [source, module] of modulesOf(tree)) {
    for (const block of resourcesOf(module, ROLE_DEFINITION)) {
      if (staticString(attribute(block.body, 'name')?.expression) === spec.name) {
        found.push({ source, module, block });
      }
    }
  }
  const definitions = found.map(({ source, block }) => located(source, block));
  const scopeTargets: string[] = [];
  const scopeTargetsWithoutGithub: string[] = [];
  const definitionInstances = { on: 0, off: 0 };
  let createdTargets: string[] = [];
  let actions: string[] | undefined;
  const [only] = found;
  if (only === undefined || found.length !== 1) {
    findings.push(
      `${String(found.length)} role definitions named "${spec.name}" under ` +
        `infra/, not exactly one: [${definitions.join(', ')}]`,
    );
  }
  const definition = found.length === 1 ? only : undefined;
  const definitionName =
    definition === undefined ? '' : located(definition.source, definition.block);

  if (definition !== undefined) {
    const { module, block } = definition;
    if (resourcesOf(module, APP_TYPE).length === 0 || resourcesOf(module, JOB_TYPE).length === 0) {
      findings.push(
        `${definitionName} is not declared in the module that declares the apps and the jobs`,
      );
    }
    const read = permissionList(block, 'actions');
    actions = read === undefined ? undefined : [...read].sort();
    const expected = [...spec.actions].sort();
    if (actions === undefined) {
      findings.push(`${definitionName}: its actions are not static`);
    } else if (
      actions.length !== expected.length ||
      actions.some((action, i) => action !== expected[i])
    ) {
      findings.push(
        `${definitionName}: its actions are [${actions.join(', ')}], not exactly ` +
          `[${spec.actions.join(', ')}]`,
      );
    }
    const dataActions = permissionList(block, 'data_actions');
    if (dataActions === undefined || dataActions.length > 0) {
      findings.push(`${definitionName}: it holds data actions`);
    }
    const scopes = attribute(block.body, 'assignable_scopes');
    for (const [github, targets] of [
      [true, scopeTargets],
      [false, scopeTargetsWithoutGithub],
    ] as const) {
      const items = scopesWith(scopes?.expression, module, github);
      if (items === undefined) {
        // Reported once: a list that cannot be read cannot be read with either value.
        if (github) {
          findings.push(
            `${definitionName}: assignable_scopes = ${scopes?.source ?? '(none)'} is not a list ` +
              `of ${APP_TYPE}.<label>[0].id and ${JOB_TYPE}.<name>[<job>].id`,
          );
        }
        continue;
      }
      for (const item of items) {
        const reference = targetReference(item);
        if (reference === undefined) {
          findings.push(
            `${definitionName}: an assignable scope is not ${APP_TYPE}.<label>[0].id or ` +
              `${JOB_TYPE}.<name>[<job>].id`,
          );
          continue;
        }
        try {
          targets.push(targetName(reference, module, new Map()));
        } catch (error) {
          findings.push(`${definitionName}: cannot read an assignable scope: ${messageOf(error)}`);
        }
      }
    }
    try {
      definitionInstances.on = instancesOf(block, module, gateVariables(true)).length;
      definitionInstances.off = instancesOf(block, module, gateVariables(false)).length;
    } catch (error) {
      findings.push(`${definitionName}: cannot evaluate its instances: ${messageOf(error)}`);
    }
    try {
      createdTargets = createdTargetsOf(module);
    } catch (error) {
      findings.push(
        `${definitionName}: cannot evaluate the module's apps and jobs: ${messageOf(error)}`,
      );
    }
  }

  const assignments: string[] = [];
  const assignedTargets: string[] = [];
  const assignedTargetsWithGateOff: string[] = [];
  const assignedTargetsWithoutGithub: string[] = [];
  for (const [source, module] of modulesOf(tree)) {
    for (const block of resourcesOf(module, ROLE_ASSIGNMENT)) {
      const name = located(source, block);
      const byId = definitionReference(attribute(block.body, 'role_definition_id')?.expression);
      const byName = staticString(attribute(block.body, 'role_definition_name')?.expression);
      const ofRole =
        byName === spec.name ||
        (byId !== undefined &&
          definition !== undefined &&
          source === definition.source &&
          byId === definition.block.labels[1]);
      if (!ofRole) continue;
      assignments.push(name);
      if (definition === undefined || source !== definition.source) {
        findings.push(`${name} is not declared in the module of the role "${spec.name}"`);
      }
      if (byName !== undefined) {
        findings.push(
          `${name} names the role by name, not role_definition_id = ` +
            `${ROLE_DEFINITION}.<name>.role_definition_resource_id`,
        );
      }
      if (!isDirectReleasePrincipal(tree, source, block)) {
        findings.push(
          `${name}: principal_id = ${attribute(block.body, 'principal_id')?.source ?? '(none)'} ` +
            `is not the root variable ${RELEASE_VARIABLE}`,
        );
      }
      const principalType = staticString(attribute(block.body, 'principal_type')?.expression);
      if (principalType !== 'ServicePrincipal') {
        findings.push(
          `${name}: principal_type = ${principalType ?? '(none)'}, not "ServicePrincipal"`,
        );
      }
      const reference = targetReference(attribute(block.body, 'scope')?.expression);
      if (reference === undefined) {
        findings.push(
          `${name}: scope = ${attribute(block.body, 'scope')?.source ?? '(none)'} is not ` +
            `${APP_TYPE}.<label>[0].id or ${JOB_TYPE}.<name>[<job>].id`,
        );
        continue;
      }
      for (const [variables, target] of [
        [gateVariables(true), assignedTargets],
        [gateVariables(false), assignedTargetsWithGateOff],
        [gateVariables(true, false), assignedTargetsWithoutGithub],
      ] as const) {
        try {
          for (const bindings of instancesOf(block, module, variables)) {
            target.push(targetName(reference, module, bindings));
          }
        } catch (error) {
          findings.push(`${name}: cannot evaluate its instances: ${messageOf(error)}`);
        }
      }
    }
  }

  return {
    definitions,
    source: definition?.source,
    checkovAddress:
      definition === undefined
        ? undefined
        : `${
            definition.source === ''
              ? ''
              : `module.${moduleCall(tree, definition.source)?.labels[0] ?? '?'}.`
          }${definition.block.labels.join('.')}`,
    actions,
    scopeTargets: scopeTargets.sort(),
    definitionInstances,
    assignments,
    assignedTargets: assignedTargets.sort(),
    assignedTargetsWithGateOff: assignedTargetsWithGateOff.sort(),
    withoutGithub: {
      scopeTargets: scopeTargetsWithoutGithub.sort(),
      assignedTargets: assignedTargetsWithoutGithub.sort(),
    },
    createdTargets,
    findings,
  };
}

/**
 * The release role, the migration starter role (Q91), their assignments and the release
 * principal's roles, read from the tree. The top-level fields and findings are the release
 * role's and the principal's; `migration` holds the migration starter role's.
 */
export function readReleaseRole(tree: InfraTree): ReleaseRoleReading {
  const release = readCustomRole(tree, { name: RELEASE_ROLE_NAME, actions: RELEASE_ACTIONS });
  const migration = readCustomRole(tree, {
    name: MIGRATION_STARTER_ROLE_NAME,
    actions: MIGRATION_STARTER_ACTIONS,
  });
  const findings = [...release.findings];
  for (const [source, module] of modulesOf(tree)) {
    for (const block of resourcesOf(module, ROLE_DEFINITION)) {
      const name = staticString(attribute(block.body, 'name')?.expression);
      if (name === RELEASE_ROLE_NAME) continue;
      const actions = permissionList(block, 'actions');
      if (name === undefined) findings.push(`${located(source, block)}: its name is not static`);
      if (actions === undefined) {
        findings.push(`${located(source, block)}: its actions are not static`);
      } else if (
        actions.some((action) => actionCovers(action, APP_WRITE) || actionCovers(action, JOB_WRITE))
      ) {
        findings.push(
          `${located(source, block)} is not the release role, but an action writes an app or a job`,
        );
      }
    }
  }

  const roleAssignments = new Set([...release.assignments, ...migration.assignments]);
  const releasePrincipalAssignments: string[] = [];
  const pushAssignments: string[] = [];
  for (const [source, module] of modulesOf(tree)) {
    for (const block of resourcesOf(module, ROLE_ASSIGNMENT)) {
      const name = located(source, block);
      if (!rootVariablesOfPrincipal(tree, source, block).has(RELEASE_VARIABLE)) continue;
      releasePrincipalAssignments.push(name);
      if (roleAssignments.has(name)) continue;
      const byName = staticString(attribute(block.body, 'role_definition_name')?.expression);
      if (byName !== PUSH_ROLE) {
        findings.push(
          `${name} gives the release principal a role other than ${PUSH_ROLE}, the release role ` +
            `and the migration starter role`,
        );
        continue;
      }
      pushAssignments.push(name);
      const scope = dotted(attribute(block.body, 'scope')?.expression)?.split('.');
      if (
        scope?.length !== 3 ||
        scope[0] !== REGISTRY_TYPE ||
        scope[2] !== 'id' ||
        !resourcesOf(module, REGISTRY_TYPE).some((registry) => registry.labels[1] === scope[1])
      ) {
        findings.push(
          `${name}: the release principal's ${PUSH_ROLE} scope = ` +
            `${attribute(block.body, 'scope')?.source ?? '(none)'} is not ${REGISTRY_TYPE}.<name>.id`,
        );
      }
    }
  }
  if (pushAssignments.length !== 1) {
    findings.push(
      `the release principal holds ${String(pushAssignments.length)} ${PUSH_ROLE} ` +
        `assignments, not exactly one: [${pushAssignments.join(', ')}]`,
    );
  }

  return {
    ...release,
    migration,
    releasePrincipalAssignments,
    pushAssignments,
    findings,
  };
}

/**
 * The pipeline identities' principal variables and the root's own role assignments (Q75,
 * Q76): no assignment in the root module targets a plan, apply or maintenance principal
 * variable, and no assignment anywhere under `infra/` targets a plan or apply one.
 */
export function readPipelinePrincipals(tree: InfraTree): PipelinePrincipalReading {
  const variables = tree.root.blocks
    .filter((block) => block.type === 'variable')
    .map((block) => block.labels[0] ?? '')
    .filter((name) => PIPELINE_WORD.test(name) && PRINCIPAL_WORD.test(name))
    .sort();
  const findings: string[] = [];
  const rootAssignments: string[] = [];
  for (const [source, module] of modulesOf(tree)) {
    for (const block of resourcesOf(module, ROLE_ASSIGNMENT)) {
      const name = located(source, block);
      if (source === '') rootAssignments.push(name);
      for (const variable of rootVariablesOfPrincipal(tree, source, block)) {
        if (!variables.includes(variable)) continue;
        const kind = PIPELINE_WORD.exec(variable)?.[1] ?? '';
        if (source === '') {
          findings.push(`${name} targets the ${kind} identity's principal variable ${variable}`);
        } else if (kind !== 'maintenance') {
          findings.push(
            `${name} targets the ${kind} identity's principal variable ${variable}, which the ` +
              `IaC never assigns (Q75)`,
          );
        }
      }
    }
  }
  return { variables, rootAssignments, findings };
}
