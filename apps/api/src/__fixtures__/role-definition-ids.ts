/**
 * The static reading of the custom roles' ids (`046` Resolved decision Q93, amending D5 and
 * Q75): every `azurerm_role_definition` under `infra/` sets a deterministic
 * `role_definition_id`, derived from the environment and the role only, so the bootstrap can
 * name each role in the apply identity's Role Based Access Control Administrator condition
 * before the first apply, and a recreated definition keeps its id.
 *
 * For each role definition of the tree (the root and each module under `modules/`) the
 * reading:
 *
 * - reports a definition without a `role_definition_id`;
 * - follows the expression's references: `local.*` through the module's locals, `var.*` of a
 *   child module through the root's argument of its `module` block, and then the root's
 *   `local.*`; it records the root variables reached, and reports any other reference (a
 *   resource, a data source, another module's output, `each`, `count`, `path`, `self`) and
 *   any call of a function that is not deterministic (`uuid`, `timestamp`,
 *   `plantimestamp`, `bcrypt`);
 * - reports an id that reaches a root variable other than `environment`, or that does not
 *   reach `environment` at all (a literal shared by every environment);
 * - evaluates the id in every scenario of `email-infra.ts` (each environment's variables
 *   file, each sample host, the `workload_secrets_ready` gate off and on), whether or not the
 *   gate creates the definition, and records the values, or reports why it cannot.
 *
 * What the values must be (Q93's derivation, distinct roles, distinct environments, one id
 * per environment and role) is compared by the test, with its own RFC 4122 computation.
 */
import { attribute, evaluate, type Expr, type HclBlock, type HclModule } from './hcl-eval.js';
import {
  moduleCall,
  moduleVariables,
  scenarios,
  type InfraTree,
  type Scenario,
} from './email-infra.js';

export const ROLE_DEFINITION = 'azurerm_role_definition';
/** The root variable an id may depend on: the environment's name (design D1, Q2). */
export const ENVIRONMENT_VARIABLE = 'environment';
/** Functions whose value is not a function of their arguments. */
export const NONDETERMINISTIC_FUNCTIONS: readonly string[] = [
  'bcrypt',
  'plantimestamp',
  'timestamp',
  'uuid',
];

export interface RoleDefinitionEntry {
  /** `<source>: azurerm_role_definition.<label>`, the source `infra (root)` for the root. */
  readonly where: string;
  /** The static `name`, or undefined when it is not a literal. */
  readonly name: string | undefined;
  readonly hasId: boolean;
  /** The root variables the id reaches, sorted. */
  readonly rootVariables: readonly string[];
}

export interface RoleDefinitionIdValue {
  /** The definition's name, or its `where` when the name is not a literal. */
  readonly role: string;
  readonly environment: string;
  readonly host: string;
  readonly gate: boolean;
  readonly id: string;
}

export interface RoleDefinitionIdReading {
  readonly definitions: readonly RoleDefinitionEntry[];
  /** The evaluated ids, one per definition per scenario. */
  readonly values: readonly RoleDefinitionIdValue[];
  readonly findings: readonly string[];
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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function describeScenario(scenario: Scenario): string {
  return `${scenario.environment}, host ${scenario.host}, gate ${scenario.gate ? 'on' : 'off'}`;
}

interface References {
  readonly variables: Set<string>;
  readonly locals: Set<string>;
  /** Any other reference, by its first two steps (`azurerm_container_app.api`). */
  readonly others: Set<string>;
  readonly calls: Set<string>;
}

function emptyReferences(): References {
  return { variables: new Set(), locals: new Set(), others: new Set(), calls: new Set() };
}

/** The references and calls of an expression, for-expression names excluded. */
function collect(expr: Expr, bound: ReadonlySet<string>, out: References): void {
  switch (expr.kind) {
    case 'literal':
      return;
    case 'template':
      for (const part of expr.parts) {
        if (part.kind === 'interpolation') collect(part.expression, bound, out);
      }
      return;
    case 'ref':
      if (!bound.has(expr.name)) out.others.add(expr.name);
      return;
    case 'attr': {
      const target = expr.target;
      if (target.kind === 'ref' && !bound.has(target.name)) {
        if (target.name === 'var') out.variables.add(expr.name);
        else if (target.name === 'local') out.locals.add(expr.name);
        else out.others.add(`${target.name}.${expr.name}`);
        return;
      }
      // A for-expression name's attribute is data; anything else is a deeper traversal.
      if (target.kind !== 'ref') collect(target, bound, out);
      return;
    }
    case 'index':
      collect(expr.target, bound, out);
      collect(expr.key, bound, out);
      return;
    case 'splat':
      collect(expr.target, bound, out);
      return;
    case 'call':
      out.calls.add(expr.name);
      for (const arg of expr.args) collect(arg, bound, out);
      return;
    case 'tuple':
      for (const item of expr.items) collect(item, bound, out);
      return;
    case 'object':
      for (const item of expr.items) {
        collect(item.key, bound, out);
        collect(item.value, bound, out);
      }
      return;
    case 'forTuple':
    case 'forObject': {
      collect(expr.collection, bound, out);
      const inner = new Set(bound);
      inner.add(expr.valueVar);
      if (expr.keyVar !== undefined) inner.add(expr.keyVar);
      if (expr.kind === 'forObject') collect(expr.key, inner, out);
      collect(expr.value, inner, out);
      if (expr.condition !== undefined) collect(expr.condition, inner, out);
      return;
    }
    case 'conditional':
      collect(expr.condition, bound, out);
      collect(expr.whenTrue, bound, out);
      collect(expr.whenFalse, bound, out);
      return;
    case 'binary':
      collect(expr.left, bound, out);
      collect(expr.right, bound, out);
      return;
    case 'unary':
      collect(expr.operand, bound, out);
      return;
  }
}

/**
 * The references of an expression of `module`, its locals followed: the module's variables
 * reached, the other references and the functions called, or a reason it cannot be read.
 */
function referencesThroughLocals(
  module: HclModule,
  expr: Expr,
  findings: string[],
  where: string,
): References {
  const total = emptyReferences();
  const seen = new Set<string>();
  const pending: Expr[] = [expr];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const found = emptyReferences();
    collect(next, new Set(), found);
    for (const name of found.variables) total.variables.add(name);
    for (const name of found.others) total.others.add(name);
    for (const name of found.calls) total.calls.add(name);
    for (const name of found.locals) {
      if (seen.has(name)) continue;
      seen.add(name);
      total.locals.add(name);
      const local = module.locals.get(name);
      if (local === undefined) {
        findings.push(
          `${where}: role_definition_id reads local.${name}, which ${module.dir} does not declare`,
        );
        continue;
      }
      pending.push(local);
    }
  }
  return total;
}

function located(source: string, block: HclBlock): string {
  return `${source === '' ? 'infra (root)' : source}: ${block.labels.join('.')}`;
}

/** The root variables, other references and calls an id reaches, through the root. */
function reach(
  tree: InfraTree,
  source: string,
  module: HclModule,
  expr: Expr,
  findings: string[],
  where: string,
): { rootVariables: Set<string>; others: Set<string>; calls: Set<string> } {
  const inModule = referencesThroughLocals(module, expr, findings, where);
  const others = new Set(inModule.others);
  const calls = new Set(inModule.calls);
  if (source === '') return { rootVariables: new Set(inModule.variables), others, calls };

  const rootVariables = new Set<string>();
  const call = moduleCall(tree, source);
  for (const variable of inModule.variables) {
    const argument = call === undefined ? undefined : attribute(call.body, variable);
    if (argument === undefined) {
      findings.push(
        `${where}: role_definition_id reads var.${variable}, which the root does not pass to ${source}`,
      );
      continue;
    }
    const inRoot = referencesThroughLocals(tree.root, argument.expression, findings, where);
    for (const name of inRoot.variables) rootVariables.add(name);
    for (const name of inRoot.others) others.add(`${name} (the root's ${variable} argument)`);
    for (const name of inRoot.calls) calls.add(name);
  }
  return { rootVariables, others, calls };
}

/** Every role definition of the tree, its id's references, and its values in every scenario. */
export function readRoleDefinitionIds(tree: InfraTree): RoleDefinitionIdReading {
  const definitions: RoleDefinitionEntry[] = [];
  const values: RoleDefinitionIdValue[] = [];
  const findings: string[] = [];
  const all = scenarios(tree);
  const modules: [string, HclModule][] = [['', tree.root], ...tree.children];

  for (const [source, module] of modules) {
    for (const block of module.blocks) {
      if (block.type !== 'resource' || block.labels[0] !== ROLE_DEFINITION) continue;
      const where = located(source, block);
      const name = staticString(attribute(block.body, 'name')?.expression);
      const role = name ?? where;
      const id = attribute(block.body, 'role_definition_id');
      if (id === undefined) {
        definitions.push({ where, name, hasId: false, rootVariables: [] });
        findings.push(`${where} (${role}) has no role_definition_id`);
        continue;
      }

      const reached = reach(tree, source, module, id.expression, findings, where);
      const rootVariables = [...reached.rootVariables].sort();
      definitions.push({ where, name, hasId: true, rootVariables });
      for (const fn of [...reached.calls].sort()) {
        if (NONDETERMINISTIC_FUNCTIONS.includes(fn)) {
          findings.push(
            `${where} (${role}): role_definition_id calls ${fn}(), which is not deterministic`,
          );
        }
      }
      for (const other of [...reached.others].sort()) {
        findings.push(
          `${where} (${role}): role_definition_id references ${other}, not only the environment and the role`,
        );
      }
      for (const variable of rootVariables) {
        if (variable !== ENVIRONMENT_VARIABLE) {
          findings.push(
            `${where} (${role}): role_definition_id depends on var.${variable}, not only the environment and the role`,
          );
        }
      }
      if (!reached.rootVariables.has(ENVIRONMENT_VARIABLE)) {
        findings.push(
          `${where} (${role}): role_definition_id does not depend on var.${ENVIRONMENT_VARIABLE}, so every environment shares it`,
        );
      }

      for (const scenario of all) {
        let value: unknown;
        try {
          value = evaluate(id.expression, {
            module,
            variables: moduleVariables(tree, source, scenario),
          });
        } catch (error) {
          findings.push(
            `${where} (${role}): role_definition_id cannot be evaluated (${describeScenario(scenario)}): ${messageOf(error)}`,
          );
          continue;
        }
        if (typeof value !== 'string') {
          findings.push(
            `${where} (${role}): role_definition_id is not a string (${describeScenario(scenario)})`,
          );
          continue;
        }
        values.push({
          role,
          environment: scenario.environment,
          host: scenario.host,
          gate: scenario.gate,
          id: value,
        });
      }
    }
  }
  return { definitions, values, findings };
}
