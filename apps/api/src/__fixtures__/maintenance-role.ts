/**
 * The static reading of the maintenance identity's role (`046` task 7.4; design D5, C4 item
 * 4; Resolved decisions Q75, Q76), shared by `apps/api/src/infra-identities.test.ts` and
 * `apps/api/src/identity-maintenance-workflow.test.ts`. It answers what policy `TAYZU_ID_004`
 * cannot: that the role exists once, where it lives, that it and its assignments follow the
 * secrets gate as the jobs do, which jobs its assignments reach, and that the principal is
 * the root variable `maintenance_identity_principal_id`, which holds no other role.
 *
 * D5: "a custom role allowing only to read and start jobs (`Microsoft.App/jobs/read`,
 * `Microsoft.App/jobs/start/action`; task 1.2 confirms the names), assigned at the scope of
 * the three jobs to the maintenance workflow's federated identity."
 *
 * The shape it reads (see the contract in `infra-identities.test.ts`):
 *
 * - one `azurerm_role_definition` named `Tayzu Maintenance Job Starter`, in the module that
 *   declares the jobs (`azurerm_container_app_job`), whose `permissions` hold exactly the two
 *   actions, no data action, and whose `assignable_scopes` is a list of
 *   `azurerm_container_app_job.<name>[<job>].id` references;
 * - the `azurerm_role_assignment`s of that role (by `role_definition_id =
 *   azurerm_role_definition.<name>[...].role_definition_resource_id`, or by its name), each
 *   scoped to `azurerm_container_app_job.<name>[<job>].id`, with `principal_type =
 *   "ServicePrincipal"` and `principal_id` the root variable (in the root) or a module
 *   variable the root's module call sets to it;
 * - the instances of the definition, its assignments and the jobs, evaluated with
 *   `workload_secrets_ready` on and off.
 *
 * No other role definition may start a job, except `Tayzu Migration Starter` (task 7.5,
 * Resolved decision Q91) when its `assignable_scopes` are exactly the `tayzu-migrate` job of its
 * own module and no start-covering action is a wildcard; its exact actions and assignment are
 * read by `release-role.ts`.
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

/** D5's job-start role. */
export const MAINTENANCE_ROLE_NAME = 'Tayzu Maintenance Job Starter';

/** D5: "allowing only to read and start jobs", spelled as D5 spells them. */
export const MAINTENANCE_ACTIONS: readonly string[] = [
  'Microsoft.App/jobs/read',
  'Microsoft.App/jobs/start/action',
];

/**
 * Q91: the only other role that may start a job, assignable only at the migration job (the
 * release identity starts it and waits for its execution, D9).
 */
export const MIGRATION_STARTER_ROLE_NAME = 'Tayzu Migration Starter';

/** Q91, D6: the one job the migration starter role may start. */
export const MIGRATION_JOB = 'tayzu-migrate';

/** Q76: the required, uncommitted root variable of the maintenance identity's principal. */
export const MAINTENANCE_VARIABLE = 'maintenance_identity_principal_id';

/** D5, N10: the per-environment gate of the apps, the jobs and what needs them. */
export const GATE_VARIABLE = 'workload_secrets_ready';

export const ROLE_DEFINITION = 'azurerm_role_definition';
export const ROLE_ASSIGNMENT = 'azurerm_role_assignment';
export const JOB_TYPE = 'azurerm_container_app_job';

/** The operation the role exists to grant. */
const JOB_START = 'microsoft.app/jobs/start/action';

export interface MaintenanceRoleReading {
  /** Every role definition named the maintenance role, `<source>: <type>.<name>`. */
  readonly definitions: readonly string[];
  /** The `source` of the one definition's module (`''` for the root), when there is one. */
  readonly source: string | undefined;
  /** Checkov's address of the one definition, `module.<call>.<type>.<name>`. */
  readonly checkovAddress: string | undefined;
  /** Its static actions, sorted, or undefined when not static. */
  readonly actions: readonly string[] | undefined;
  /** The jobs of its `assignable_scopes`, sorted (duplicates kept). */
  readonly scopeJobs: readonly string[];
  /** Its number of instances with the gate on and off. */
  readonly definitionInstances: { readonly on: number; readonly off: number };
  /** Every assignment of the role, `<source>: <type>.<name>`. */
  readonly assignments: readonly string[];
  /** The job of each assignment instance with the gate on, sorted (duplicates kept). */
  readonly assignedJobs: readonly string[];
  /** The job of each assignment instance with the gate off, sorted. */
  readonly assignedJobsWithGateOff: readonly string[];
  /** The jobs the definition's module creates with the gate on, sorted. */
  readonly createdJobs: readonly string[];
  /** Every assignment whose principal is the maintenance variable, `<source>: <type>.<name>`. */
  readonly maintenancePrincipalAssignments: readonly string[];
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

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Whether an action pattern (`*` a wildcard, any case) covers `operation`. */
export function actionCovers(action: string, operation: string): boolean {
  const pattern = action.trim().toLowerCase().split('*').map(escapeRegExp).join('.*');
  return new RegExp(`^${pattern}$`).test(operation);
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

/** `[<name>, <key>]` of `<JOB_TYPE>.<name>[<key>].id`, or undefined. */
function jobReference(expr: Expr | undefined): [string, Expr] | undefined {
  let current = expr;
  if (current?.kind === 'template' && current.parts.length === 1) {
    const only = current.parts[0];
    current = only?.kind === 'interpolation' ? only.expression : undefined;
  }
  if (current?.kind !== 'attr' || current.name !== 'id') return undefined;
  const indexed = current.target;
  if (indexed.kind !== 'index') return undefined;
  const resource = indexed.target;
  if (resource.kind !== 'attr' || resource.target.kind !== 'ref') return undefined;
  if (resource.target.name !== JOB_TYPE) return undefined;
  return [resource.name, indexed.key];
}

/** `<name>` of `azurerm_role_definition.<name>[...].role_definition_resource_id`, or undefined. */
function definitionReference(expr: Expr | undefined): string | undefined {
  let current = expr;
  if (current?.kind === 'template' && current.parts.length === 1) {
    const only = current.parts[0];
    current = only?.kind === 'interpolation' ? only.expression : undefined;
  }
  if (current?.kind !== 'attr' || current.name !== 'role_definition_resource_id') return undefined;
  let target = current.target;
  if (target.kind === 'index') target = target.target;
  if (target.kind !== 'attr' || target.target.kind !== 'ref') return undefined;
  return target.target.name === ROLE_DEFINITION ? target.name : undefined;
}

/** Whether an assignment's principal is the root variable `maintenance_identity_principal_id`. */
function isMaintenancePrincipal(tree: InfraTree, source: string, block: HclBlock): boolean {
  const path = dotted(attribute(block.body, 'principal_id')?.expression)?.split('.');
  if (path?.length !== 2 || path[0] !== 'var') return false;
  if (source === '') return path[1] === MAINTENANCE_VARIABLE;
  const call = moduleCall(tree, source);
  const passed = call === undefined ? undefined : attribute(call.body, path[1] ?? '');
  return dotted(passed?.expression) === `var.${MAINTENANCE_VARIABLE}`;
}

function gateVariables(gate: boolean): Record<string, HclValue> {
  return { [GATE_VARIABLE]: gate };
}

/** The jobs a module's `<JOB_TYPE>.<name>` creates with the gate on. */
function createdJobsOf(module: HclModule, name: string): string[] {
  const block = resourcesOf(module, JOB_TYPE).find((found) => found.labels[1] === name);
  if (block === undefined) throw new Error(`no ${JOB_TYPE}.${name} in the module`);
  return instancesOf(block, module, gateVariables(true)).map((bindings) => {
    const each = bindings.get('each');
    const key = each instanceof Map ? each.get('key') : undefined;
    if (typeof key !== 'string') throw new Error(`${JOB_TYPE}.${name} is not keyed by name`);
    return key;
  });
}

function evaluateJob(
  key: Expr,
  module: HclModule,
  bindings: ReadonlyMap<string, HclValue>,
): string {
  const value = evaluate(key, { module, variables: gateVariables(true), bindings });
  if (typeof value !== 'string') throw new Error('a job key is not a string');
  return value;
}

/**
 * Why the migration starter role may not start a job (Q91), or undefined: it may only when
 * none of its start-covering actions is a wildcard and its `assignable_scopes` are exactly one
 * `<JOB_TYPE>.<name>[<job>].id` of its own module whose job is `tayzu-migrate`.
 */
function migrationStarterFinding(
  block: HclBlock,
  module: HclModule,
  actions: readonly string[],
): string | undefined {
  const wildcard = actions.find(
    (action) => action.includes('*') && actionCovers(action, JOB_START),
  );
  if (wildcard !== undefined) {
    return `is the migration starter role, but its action ${wildcard} starts jobs through a wildcard`;
  }
  const refused = `is the migration starter role, but its assignable scopes are not exactly ${JOB_TYPE}.<name>["${MIGRATION_JOB}"].id`;
  const scopes = attribute(block.body, 'assignable_scopes');
  if (scopes?.expression.kind !== 'tuple' || scopes.expression.items.length !== 1) return refused;
  const reference = jobReference(scopes.expression.items[0]);
  if (
    reference === undefined ||
    !resourcesOf(module, JOB_TYPE).some((job) => job.labels[1] === reference[0])
  ) {
    return refused;
  }
  try {
    return evaluateJob(reference[1], module, new Map()) === MIGRATION_JOB ? undefined : refused;
  } catch (error) {
    return `is the migration starter role, but its scope's job cannot be evaluated: ${messageOf(error)}`;
  }
}

/** The maintenance role, its assignments and its principal, read from the tree. */
export function readMaintenanceRole(tree: InfraTree): MaintenanceRoleReading {
  const findings: string[] = [];
  const found: Located[] = [];
  for (const [source, module] of modulesOf(tree)) {
    for (const block of resourcesOf(module, ROLE_DEFINITION)) {
      const name = staticString(attribute(block.body, 'name')?.expression);
      if (name === MAINTENANCE_ROLE_NAME) {
        found.push({ source, module, block });
        continue;
      }
      const actions = permissionList(block, 'actions');
      if (name === undefined) {
        findings.push(`${located(source, block)}: its name is not static`);
      }
      if (actions === undefined) {
        findings.push(`${located(source, block)}: its actions are not static`);
      } else if (actions.some((action) => actionCovers(action, JOB_START))) {
        if (name !== MIGRATION_STARTER_ROLE_NAME) {
          findings.push(
            `${located(source, block)} is not the maintenance role, but an action starts a job`,
          );
        } else {
          const finding = migrationStarterFinding(block, module, actions);
          if (finding !== undefined) findings.push(`${located(source, block)} ${finding}`);
        }
      }
    }
  }
  const definitions = found.map(({ source, block }) => located(source, block));
  const scopeJobs: string[] = [];
  const definitionInstances = { on: 0, off: 0 };
  let createdJobs: string[] = [];
  let actions: string[] | undefined;
  const [only] = found;
  if (only === undefined || found.length !== 1) {
    findings.push(
      `${String(found.length)} role definitions named "${MAINTENANCE_ROLE_NAME}" under ` +
        `infra/, not exactly one: [${definitions.join(', ')}]`,
    );
  }
  const definition = found.length === 1 ? only : undefined;
  const definitionName =
    definition === undefined ? '' : located(definition.source, definition.block);

  if (definition !== undefined) {
    const { module, block } = definition;
    const jobBlocks = resourcesOf(module, JOB_TYPE);
    if (jobBlocks.length === 0) {
      findings.push(`${definitionName} is not declared in the module that declares the jobs`);
    }
    const read = permissionList(block, 'actions');
    actions = read === undefined ? undefined : [...read].sort();
    if (actions === undefined) {
      findings.push(`${definitionName}: its actions are not static`);
    } else if (
      actions.length !== MAINTENANCE_ACTIONS.length ||
      actions.some((action, i) => action !== [...MAINTENANCE_ACTIONS].sort()[i])
    ) {
      findings.push(
        `${definitionName}: its actions are [${actions.join(', ')}], not exactly ` +
          `[${MAINTENANCE_ACTIONS.join(', ')}]`,
      );
    }
    const dataActions = permissionList(block, 'data_actions');
    if (dataActions === undefined || dataActions.length > 0) {
      findings.push(`${definitionName}: it holds data actions`);
    }
    const scopes = attribute(block.body, 'assignable_scopes');
    if (scopes?.expression.kind !== 'tuple') {
      findings.push(
        `${definitionName}: assignable_scopes = ${scopes?.source ?? '(none)'} is not a list ` +
          `of ${JOB_TYPE}.<name>[<job>].id`,
      );
    } else {
      for (const item of scopes.expression.items) {
        const reference = jobReference(item);
        if (reference === undefined || !jobBlocks.some((job) => job.labels[1] === reference[0])) {
          findings.push(
            `${definitionName}: an assignable scope is not ${JOB_TYPE}.<name>[<job>].id`,
          );
          continue;
        }
        try {
          scopeJobs.push(evaluateJob(reference[1], module, new Map()));
        } catch (error) {
          findings.push(`${definitionName}: cannot evaluate a scope's job: ${messageOf(error)}`);
        }
      }
    }
    try {
      definitionInstances.on = instancesOf(block, module, gateVariables(true)).length;
      definitionInstances.off = instancesOf(block, module, gateVariables(false)).length;
    } catch (error) {
      findings.push(`${definitionName}: cannot evaluate its instances: ${messageOf(error)}`);
    }
    const jobsName = jobBlocks[0]?.labels[1];
    if (jobsName !== undefined) {
      try {
        createdJobs = createdJobsOf(module, jobsName).sort();
      } catch (error) {
        findings.push(`${definitionName}: cannot evaluate the module's jobs: ${messageOf(error)}`);
      }
    }
  }

  const assignments: string[] = [];
  const assignedJobs: string[] = [];
  const assignedJobsWithGateOff: string[] = [];
  const maintenancePrincipalAssignments: string[] = [];
  for (const [source, module] of modulesOf(tree)) {
    for (const block of resourcesOf(module, ROLE_ASSIGNMENT)) {
      const name = located(source, block);
      const byId = definitionReference(attribute(block.body, 'role_definition_id')?.expression);
      const byName = staticString(attribute(block.body, 'role_definition_name')?.expression);
      const ofRole =
        byName === MAINTENANCE_ROLE_NAME ||
        (byId !== undefined &&
          definition !== undefined &&
          source === definition.source &&
          byId === definition.block.labels[1]);
      const toMaintenance = isMaintenancePrincipal(tree, source, block);
      if (toMaintenance) maintenancePrincipalAssignments.push(name);
      if (!ofRole) {
        if (toMaintenance) {
          findings.push(`${name} gives the maintenance principal a role other than the job start`);
        }
        continue;
      }
      assignments.push(name);
      if (definition === undefined || source !== definition.source) {
        findings.push(`${name} is not declared in the module of the maintenance role`);
      }
      if (byName !== undefined) {
        findings.push(
          `${name} names the role by name, not role_definition_id = ` +
            `${ROLE_DEFINITION}.<name>.role_definition_resource_id`,
        );
      }
      if (!toMaintenance) {
        findings.push(
          `${name}: principal_id = ${attribute(block.body, 'principal_id')?.source ?? '(none)'} ` +
            `is not the root variable ${MAINTENANCE_VARIABLE}`,
        );
      }
      const principalType = staticString(attribute(block.body, 'principal_type')?.expression);
      if (principalType !== 'ServicePrincipal') {
        findings.push(
          `${name}: principal_type = ${principalType ?? '(none)'}, not "ServicePrincipal"`,
        );
      }
      const reference = jobReference(attribute(block.body, 'scope')?.expression);
      if (
        reference === undefined ||
        !resourcesOf(module, JOB_TYPE).some((job) => job.labels[1] === reference[0])
      ) {
        findings.push(
          `${name}: scope = ${attribute(block.body, 'scope')?.source ?? '(none)'} is not ` +
            `${JOB_TYPE}.<name>[<job>].id`,
        );
        continue;
      }
      for (const [gate, target] of [
        [true, assignedJobs],
        [false, assignedJobsWithGateOff],
      ] as const) {
        try {
          for (const bindings of instancesOf(block, module, gateVariables(gate))) {
            target.push(evaluateJob(reference[1], module, bindings));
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
    scopeJobs: scopeJobs.sort(),
    definitionInstances,
    assignments,
    assignedJobs: assignedJobs.sort(),
    assignedJobsWithGateOff: assignedJobsWithGateOff.sort(),
    createdJobs,
    maintenancePrincipalAssignments,
    findings,
  };
}
