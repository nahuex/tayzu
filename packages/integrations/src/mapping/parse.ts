/**
 * Reads a mapping with Port's structure from untrusted input (004 design D3): its size first, then
 * its keys, its limits, and what an expression may not use. It runs no jq.
 */
import { CatalogError, parseSafeInput } from '@tayzu/catalog';
import { readJqSource } from '@tayzu/expressions';

import { MAPPING_LIMITS } from './limits.js';

/** The name of an element of `itemsToParse` when the mapping has none, as in Port. */
const DEFAULT_ITEM_NAME = 'item';

export interface Expression {
  /** Where it is in the mapping, as a JSON Pointer. */
  readonly path: string;
  /** Its name in a problem of a sync. */
  readonly field: string;
  readonly code: string;
  /** If false, it would change the program around it, and it never runs. */
  readonly contained: boolean;
}

export interface NamedExpression extends Expression {
  readonly name: string;
}

export interface MappingResource {
  readonly path: string;
  readonly kind: string;
  readonly selector: Expression;
  readonly itemsToParse?: Expression;
  readonly itemsToParseName: string;
  readonly identifier: Expression;
  readonly title?: Expression;
  /** The identifier itself: it is a literal text, never calculated. */
  readonly blueprint: string;
  readonly properties: readonly NamedExpression[];
  readonly relations: readonly NamedExpression[];
}

export interface Mapping {
  readonly resources: readonly MappingResource[];
}

export interface ParseMappingOptions {
  /** The kinds of object that the source has. */
  readonly kinds: readonly string[];
}

/** A refusal of one part of a mapping. `message` never has text of the tenant. */
export function mappingRefusal(path: string, message: string): CatalogError {
  return new CatalogError('CATALOG_VALIDATION_FAILED', 'The mapping is not valid', {
    issues: [{ path, message }],
  });
}

function childPath(path: string, key: string): string {
  return `${path}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`;
}

/** Checks the size before anything else, and rebuilds the input with safe keys. */
function readSafely(input: unknown): unknown {
  let text: string | undefined;
  try {
    text = JSON.stringify(input);
  } catch {
    // Too deep to write, or not JSON.
  }
  if (text === undefined) throw mappingRefusal('', 'Must be JSON');
  if (Buffer.byteLength(text) > MAPPING_LIMITS.bytes) throw mappingRefusal('', 'Is too large');
  try {
    return parseSafeInput(input);
  } catch (error: unknown) {
    if (error instanceof CatalogError && error.issues !== undefined) throw error;
    throw mappingRefusal('', 'Is nested too deep');
  }
}

function readObject(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw mappingRefusal(path, 'Must be an object');
  }
  return value as Record<string, unknown>;
}

/** An object with only `keys`: what is not supported is refused by name, never ignored. */
function readStructure<Key extends string>(
  value: unknown,
  path: string,
  keys: readonly Key[],
): Partial<Record<Key, unknown>> {
  const object = readObject(value, path);
  const unknown = Object.keys(object).find((key) => !(keys as readonly string[]).includes(key));
  if (unknown !== undefined) throw mappingRefusal(childPath(path, unknown), 'Is not supported');
  return object as Partial<Record<Key, unknown>>;
}

function readText(value: unknown, path: string): string {
  if (typeof value !== 'string') throw mappingRefusal(path, 'Must be a text');
  return value;
}

function readExpressionText(value: unknown, path: string): string {
  const text = readText(value, path);
  if (text.length > MAPPING_LIMITS.expressionLength) throw mappingRefusal(path, 'Is too long');
  return text;
}

function readExpression(value: unknown, path: string, field: string): Expression {
  const { code, usesForbiddenName, contained } = readJqSource(readExpressionText(value, path));
  if (usesForbiddenName) {
    throw mappingRefusal(path, 'Uses a function that is not allowed');
  }
  return { path, field, code, contained };
}

/** The expressions of `properties` or `relations`. `refused` is a name that would give access. */
function readNamed(
  value: unknown,
  path: string,
  group: 'properties' | 'relations',
  refused: string,
): NamedExpression[] {
  if (value === undefined) return [];
  return Object.entries(readObject(value, path)).map(([name, expression]) => {
    const at = childPath(path, name);
    if (name === refused) throw mappingRefusal(at, 'Cannot be written by a mapping');
    return { name, ...readExpression(expression, at, `${group}.${name}`) };
  });
}

/** A literal text between quotes, with the escapes that JSON and jq share. */
function readBlueprint(value: unknown, path: string): string {
  const text = readExpressionText(value, path);
  let blueprint: unknown;
  try {
    blueprint = JSON.parse(text);
  } catch {
    // Reported below, with no text of the expression.
  }
  if (typeof blueprint !== 'string') {
    throw mappingRefusal(path, 'Must be a literal text between quotes');
  }
  if (blueprint.startsWith('_')) {
    throw mappingRefusal(path, 'A system blueprint cannot be written by a mapping');
  }
  return blueprint;
}

function readResource(value: unknown, path: string, kinds: readonly string[]): MappingResource {
  const { kind, selector, port } = readStructure(value, path, ['kind', 'selector', 'port']);
  const { query } = readStructure(selector, `${path}/selector`, ['query']);
  const portPath = `${path}/port`;
  const { itemsToParse, itemsToParseName, entity } = readStructure(port, portPath, [
    'itemsToParse',
    'itemsToParseName',
    'entity',
  ]);
  const { mappings } = readStructure(entity, `${portPath}/entity`, ['mappings']);
  const at = `${portPath}/entity/mappings`;
  const { identifier, title, blueprint, properties, relations } = readStructure(mappings, at, [
    'identifier',
    'title',
    'blueprint',
    'properties',
    'relations',
  ]);

  const kindText = readText(kind, `${path}/kind`);
  if (!kinds.includes(kindText)) {
    throw mappingRefusal(`${path}/kind`, 'Is not a kind of this source');
  }
  const resource: MappingResource = {
    path,
    kind: kindText,
    selector: readExpression(query, `${path}/selector/query`, 'selector'),
    ...(itemsToParse !== undefined && {
      itemsToParse: readExpression(itemsToParse, `${portPath}/itemsToParse`, 'itemsToParse'),
    }),
    itemsToParseName:
      itemsToParseName === undefined
        ? DEFAULT_ITEM_NAME
        : readText(itemsToParseName, `${portPath}/itemsToParseName`),
    identifier: readExpression(identifier, `${at}/identifier`, 'identifier'),
    ...(title !== undefined && { title: readExpression(title, `${at}/title`, 'title') }),
    blueprint: readBlueprint(blueprint, `${at}/blueprint`),
    properties: readNamed(properties, `${at}/properties`, 'properties', 'locked'),
    relations: readNamed(relations, `${at}/relations`, 'relations', 'ownerTeam'),
  };
  if (countExpressions(resource) > MAPPING_LIMITS.expressionsPerResource) {
    throw mappingRefusal(path, 'Has too many expressions');
  }
  return resource;
}

/** Every expression that jq runs, in the order of the mapping. */
export function expressionsOf(resource: MappingResource): readonly Expression[] {
  const { selector, itemsToParse, identifier, title, properties, relations } = resource;
  return [selector, itemsToParse, identifier, title, ...properties, ...relations].filter(
    (expression) => expression !== undefined,
  );
}

/** The blueprint counts too: the person who writes the mapping sees it as one more. */
function countExpressions(resource: MappingResource): number {
  return expressionsOf(resource).length + 1;
}

/** Throws a `CatalogError` with one issue at the first part that is refused. */
export function parseMapping(input: unknown, { kinds }: ParseMappingOptions): Mapping {
  const { resources } = readStructure(readSafely(input), '', ['resources']);
  if (!Array.isArray(resources) || resources.length === 0) {
    throw mappingRefusal('/resources', 'Must be a list with at least one resource');
  }
  if (resources.length > MAPPING_LIMITS.resources) {
    throw mappingRefusal('/resources', 'Has too many resources');
  }
  let expressions = 0;
  const parsed = resources.map((resource: unknown, index) => {
    const result = readResource(resource, `/resources/${String(index)}`, kinds);
    expressions += countExpressions(result);
    if (expressions > MAPPING_LIMITS.expressions) {
      throw mappingRefusal('/resources', 'Have too many expressions in all');
    }
    return result;
  });
  return { resources: parsed };
}
