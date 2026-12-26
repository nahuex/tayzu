/**
 * The jq program of a resource, and the entities that its results are (004 design D3). The names
 * of properties and relations never enter the program: a result is found by its position.
 */
import { type Expression, type MappingResource, type NamedExpression } from './parse.js';

export interface MappedEntity {
  readonly identifier: string;
  readonly title?: string;
  readonly blueprint: string;
  /** `null` removes the property from the entity. */
  readonly properties: Readonly<Record<string, unknown>>;
  readonly relations: Readonly<Record<string, string | readonly string[] | null>>;
}

export interface MappingProblem {
  /** The part of the mapping, or `object` for the whole object. It never has a value. */
  readonly field: string;
  readonly code:
    | 'expression_failed'
    | 'many_results'
    | 'not_a_list'
    | 'not_a_text'
    | 'not_a_relation'
    | 'output_too_large';
}

/** An object with a problem gives no entity at all, so nothing is written by halves. */
export interface ObjectResult {
  readonly entities: readonly MappedEntity[];
  readonly problems: readonly MappingProblem[];
}

/** The results of one expression, at most two of them, or `null` when it failed. */
type Results = readonly unknown[] | null;

/** What the program gives for an object: its selector, its items, and a row for each entity. */
type ProgramOutput = readonly [selector: Results, items: Results, rows: readonly Results[][]];

/** Compiles `code` and runs nothing. Without `empty |`, jq drops an unused `def` unchecked. */
export function compileOnly(code: string): string {
  return `empty | (${code}\n)`;
}

function resultsOf({ code }: Expression): string {
  return `(try [limit(2; (${code}\n))] catch null)`;
}

/** The expressions of an entity, in the order in which `toEntity` reads their results. */
function rowOf({ identifier, title, properties, relations }: MappingResource): string {
  const expressions = [identifier, ...(title ? [title] : []), ...properties, ...relations];
  return `[${expressions.map(resultsOf).join(', ')}]`;
}

/**
 * Its variables are visible to the expressions, but one that uses them does not compile alone, so
 * it is refused when the mapping is saved.
 */
export function buildProgram(resource: MappingResource): string {
  const { selector, itemsToParse, itemsToParseName } = resource;
  const row = rowOf(resource);
  const selected = itemsToParse
    ? `. as $__object | ${resultsOf(itemsToParse)} as $__items
      | [$__selected, $__items, [
          (if ($__items | length) == 1 then $__items[0] else null end)
          | if type == "array" then .[] else empty end
          | . as $__item | $__object + {${JSON.stringify(itemsToParseName)}: $__item} | ${row}
        ]]`
    : `[$__selected, null, [${row}]]`;
  return `${resultsOf(selector)} as $__selected
    | if ($__selected | length) == 1 and $__selected[0] then ${selected}
      else [$__selected, null, []] end`;
}

/** Collects the problems of one object, each one once. */
class Problems {
  readonly #found = new Map<string, MappingProblem>();

  add(field: string, code: MappingProblem['code']): void {
    this.#found.set(`${code} ${field}`, { field, code });
  }

  get list(): readonly MappingProblem[] {
    return [...this.#found.values()];
  }

  /** The only result of an expression: `null` when there is none, `undefined` for a problem. */
  single({ field }: Expression, results: Results | undefined): unknown {
    if (results?.length === 0) return null;
    if (results?.length === 1) return results[0];
    this.add(field, results ? 'many_results' : 'expression_failed');
    return undefined;
  }
}

/** A number is accepted where a text goes: the ids of many sources are numbers. */
function toText(value: unknown): string | undefined {
  if (typeof value === 'number') return String(value);
  return typeof value === 'string' ? value : undefined;
}

function toRelation(value: unknown): string | string[] | undefined {
  if (!Array.isArray(value)) return toText(value);
  const targets = value.map(toText);
  return targets.every((target) => target !== undefined) ? targets : undefined;
}

/** The values of `expressions` by name. `read` gives `undefined` for a problem. */
function toValues<Value>(
  expressions: readonly NamedExpression[],
  read: (expression: NamedExpression) => Value | undefined,
): Record<string, Value> {
  const values = Object.create(null) as Record<string, Value>;
  for (const expression of expressions) {
    const value = read(expression);
    if (value !== undefined) values[expression.name] = value;
  }
  return values;
}

function toEntity(
  resource: MappingResource,
  row: readonly Results[],
  problems: Problems,
): MappedEntity {
  const results = row.values();
  const next = (expression: Expression) => problems.single(expression, results.next().value);

  const identifierValue = next(resource.identifier);
  const identifier = toText(identifierValue);
  if (identifierValue !== undefined && !identifier) problems.add('identifier', 'not_a_text');

  const titleValue = resource.title && next(resource.title);
  const title = toText(titleValue);
  if (titleValue !== undefined && titleValue !== null && title === undefined) {
    problems.add('title', 'not_a_text');
  }

  return {
    identifier: identifier ?? '',
    ...(title !== undefined && { title }),
    blueprint: resource.blueprint,
    properties: toValues(resource.properties, next),
    relations: toValues(resource.relations, (expression) => {
      const value = next(expression);
      if (value === undefined || value === null) return value;
      const relation = toRelation(value);
      if (relation === undefined) problems.add(expression.field, 'not_a_relation');
      return relation;
    }),
  };
}

export function failedObject(code: MappingProblem['code']): ObjectResult {
  return { entities: [], problems: [{ field: 'object', code }] };
}

/** Reads the output of the program for one object. */
export function toObjectResult(resource: MappingResource, output: string): ObjectResult {
  const [selector, items, rows] = JSON.parse(output) as ProgramOutput;
  const problems = new Problems();
  const selected = problems.single(resource.selector, selector);
  if (resource.itemsToParse && selected !== undefined && selected !== null && selected !== false) {
    const list = problems.single(resource.itemsToParse, items);
    if (list !== undefined && !Array.isArray(list)) problems.add('itemsToParse', 'not_a_list');
  }
  const entities = rows.map((row) => toEntity(resource, row, problems));
  return problems.list.length > 0
    ? { entities: [], problems: problems.list }
    : { entities, problems: [] };
}
