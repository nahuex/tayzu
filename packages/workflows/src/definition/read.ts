/** Reads parts of a definition. An error has the place of a problem, and never what is there. */
import { CatalogError } from '@tayzu/catalog';
import { parseLabel } from '@tayzu/catalog/pipeline';

import { WORKFLOW_LIMITS } from './limits.js';

/** Of a workflow, a node, an outlet and a button. */
export const IDENTIFIER_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

/** In JSON, a null character or half of a pair: PostgreSQL stores neither. An escaped `\` is not one. */
const NOT_STORED = /(?:^|[^\\])(?:\\\\)*\\u(?:0000|d[89a-f])/;

/** Whether PostgreSQL can store `text`, which is JSON. */
export function isStorable(text: string): boolean {
  return !NOT_STORED.test(text);
}

export function refuse(path: string, message: string): never {
  throw new CatalogError('CATALOG_VALIDATION_FAILED', message, { issues: [{ path, message }] });
}

/** A JSON Pointer to `key` inside `path`. */
export function childPath(path: string, key: string | number): string {
  return `${path}/${String(key).replaceAll('~', '~0').replaceAll('/', '~1')}`;
}

export function readObject(value: unknown, path: string): Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    refuse(path, 'Must be an object');
  }
  return value as Record<string, unknown>;
}

/** An object with only `keys`: what is not supported is refused by name, never ignored. */
export function readStructure<Key extends string>(
  value: unknown,
  path: string,
  keys: readonly Key[],
): Partial<Record<Key, unknown>> {
  const object = readObject(value, path);
  const unknown = Object.keys(object).find((key) => !(keys as readonly string[]).includes(key));
  if (unknown !== undefined) refuse(childPath(path, unknown), 'Is not supported');
  return object as Partial<Record<Key, unknown>>;
}

export function readList(value: unknown, path: string): readonly unknown[] {
  if (!Array.isArray(value)) refuse(path, 'Must be a list');
  return value;
}

export function readText(value: unknown, path: string): string {
  if (typeof value !== 'string') refuse(path, 'Must be a text');
  return value;
}

export function readMatch(value: unknown, path: string, pattern: RegExp): string {
  const text = readText(value, path);
  if (!pattern.test(text)) refuse(path, 'Is not a valid identifier');
  return text;
}

export function readBoolean(value: unknown, path: string, byDefault: boolean): boolean {
  if (value === undefined) return byDefault;
  if (typeof value !== 'boolean') refuse(path, 'Must be true or false');
  return value;
}

export function readTitle(value: unknown, path: string): string {
  return parseLabel(readText(value, path), path, WORKFLOW_LIMITS.titleLength);
}

export function readInteger(
  value: unknown,
  path: string,
  {
    from,
    to,
    byDefault,
  }: { readonly from: number; readonly to: number; readonly byDefault?: number },
): number {
  if (value === undefined && byDefault !== undefined) return byDefault;
  if (typeof value !== 'number' || !Number.isInteger(value)) refuse(path, 'Must be a whole number');
  if (value < from || value > to) refuse(path, `Must be from ${String(from)} to ${String(to)}`);
  return value;
}

/** Throws when `value` is missing and there is no `byDefault`. */
export function readChoice<Choice extends string>(
  value: unknown,
  path: string,
  choices: readonly Choice[],
  byDefault?: Choice,
): Choice {
  if (value === undefined && byDefault !== undefined) return byDefault;
  const choice = choices.find((candidate) => candidate === value);
  if (choice === undefined) refuse(path, `Must be one of ${choices.join(', ')}`);
  return choice;
}

/** An object whose names the user chose, so it has no prototype. */
export function mapNamed<Value>(
  value: unknown,
  path: string,
  read: (value: unknown, path: string, name: string) => Value,
): Readonly<Record<string, Value>> {
  const result = Object.create(null) as Record<string, Value>;
  for (const [name, item] of Object.entries(readObject(value, path))) {
    result[name] = read(item, childPath(path, name), name);
  }
  return result;
}
