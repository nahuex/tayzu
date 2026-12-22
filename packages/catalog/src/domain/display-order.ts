/**
 * The authored order of a blueprint (spec, "A blueprint keeps its authored
 * order"; 047 design D1). `jsonb` does not keep the order of keys, so the
 * order is stored next to the definition and applied again on every read.
 * Every function here is pure.
 */
import type { ParsedBlueprintDefinition } from './blueprint-definition.js';

/** The keys of the three objects of a definition, each list in authored order. */
export interface DisplayOrder {
  schema: string[];
  statusSchema: string[];
  relations: string[];
}

/** Reads the order from the key order of a parsed definition. */
export function displayOrderOf(definition: ParsedBlueprintDefinition): DisplayOrder {
  return {
    schema: Object.keys(definition.schema.properties),
    statusSchema: Object.keys(definition.statusSchema?.properties ?? {}),
    relations: Object.keys(definition.relations),
  };
}

/**
 * Rebuilds `record` with its keys in `order`. A key that `order` does not
 * know comes last, in the order `record` had; an entry of `order` with no own
 * key in `record` is ignored. Without an order, the order of `record` stays.
 */
export function applyDisplayOrder<T>(
  record: Readonly<Record<string, T>>,
  order: readonly string[] | undefined,
): Record<string, T> {
  const result = Object.create(null) as Record<string, T>;
  for (const key of [...(order ?? []), ...Object.keys(record)]) {
    // Assigning a key again keeps its first position, so repeats are harmless.
    if (Object.hasOwn(record, key)) result[key] = record[key] as T;
  }
  return result;
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/**
 * Reads a stored order. Anything malformed, `null` included, is `undefined`:
 * the order is presentation only, so it must never make a blueprint
 * unreadable.
 */
export function parseDisplayOrder(value: unknown): DisplayOrder | undefined {
  if (typeof value !== 'object' || value === null) return undefined;

  const { schema, statusSchema, relations } = value as Record<string, unknown>;
  if (!isStringList(schema) || !isStringList(statusSchema) || !isStringList(relations)) {
    return undefined;
  }
  return { schema, statusSchema, relations };
}
