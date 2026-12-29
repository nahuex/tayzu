/**
 * What the form of a blueprint does to its definition (061 design D2), as small changes of the JSON
 * that `blueprints.update` takes. What the form does not know stays as it was.
 */
import { asList, asObject, type Json } from '../workflow-graph/json.js';

export type Definition = Json;
export type Path = readonly string[];

const PLACES = {
  properties: ['schema', 'properties'],
  status: ['statusSchema', 'properties'],
  relations: ['relations'],
  mirrors: ['mirrorProperties'],
  calculations: ['calculationProperties'],
  aggregations: ['aggregationProperties'],
} as const satisfies Record<string, Path>;

export type Kind = keyof typeof PLACES;
export const KINDS = Object.keys(PLACES) as Kind[];
export const placeOfKind = (kind: Kind): Path => PLACES[kind];

/** Gone when nothing is in them. The API always gives the other ones. */
const OPTIONAL: Partial<Record<Kind, Path>> = {
  status: ['statusSchema'],
  mirrors: PLACES.mirrors,
  calculations: PLACES.calculations,
  aggregations: PLACES.aggregations,
};

const MAX_NAME = 64;
const UNSAFE: ReadonlySet<string> = new Set(['constructor', 'prototype', '__proto__']);
const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

export const isGoodName = (name: string): boolean => NAME_PATTERN.test(name) && !UNSAFE.has(name);

/** What `blueprints.update` takes. */
const PARTS = [
  'title',
  'description',
  'icon',
  'schema',
  'statusSchema',
  'relations',
  'mirrorProperties',
  'calculationProperties',
  'aggregationProperties',
];

export function definitionOf(blueprint: object): Definition {
  const written = blueprint as Json;
  return Object.fromEntries(
    PARTS.flatMap((part) => (written[part] === undefined ? [] : [[part, written[part]]])),
  );
}

export const valueAt = (object: unknown, path: Path): unknown =>
  path.reduce<unknown>((value, name) => {
    const json = asObject(value);
    return json !== undefined && Object.hasOwn(json, name) ? json[name] : undefined;
  }, object);

export const without = (object: Json, ...names: readonly string[]): Json =>
  Object.fromEntries(Object.entries(object).filter(([name]) => !names.includes(name)));

/** `object` with `value` at `path`. `undefined` takes it out. */
export function setAt(object: Json, path: Path, value: unknown): Json {
  const [name, ...rest] = path;
  if (name === undefined) return asObject(value) ?? {};
  const next = rest.length === 0 ? value : setAt(asObject(object[name]) ?? {}, rest, value);
  return next === undefined ? without(object, name) : { ...object, [name]: next };
}

const isTexts = (value: unknown): boolean =>
  value === undefined || asList(value)?.every((item) => typeof item === 'string') === true;

/** False when a part of it is only for the JSON. */
export function isReadable(definition: Definition): boolean {
  const areObjects = [...Object.values(PLACES), ['schema'], ['statusSchema']].every((path) => {
    const value = valueAt(definition, path);
    return value === undefined || asObject(value) !== undefined;
  });
  return (
    areObjects &&
    KINDS.every((kind) =>
      Object.values(asObject(valueAt(definition, PLACES[kind])) ?? {}).every(
        (item) => asObject(item) !== undefined,
      ),
    ) &&
    isTexts(valueAt(definition, ['schema', 'required'])) &&
    isTexts(valueAt(definition, ['statusSchema', 'required']))
  );
}

export function itemsOf(definition: Definition, kind: Kind): readonly (readonly [string, Json])[] {
  const items = asObject(valueAt(definition, PLACES[kind])) ?? {};
  return Object.entries(items).map(([name, item]) => [name, asObject(item) ?? {}]);
}

/** The API takes nothing without a title in English. */
export const titleIsEmpty = (item: Json): boolean => {
  const title = valueAt(item, ['title', 'en']);
  return typeof title !== 'string' || title.trim() === '';
};

export function itemOf(definition: Definition, kind: Kind, name: string): Json | undefined {
  return asObject(valueAt(definition, [...PLACES[kind], name]));
}

const withItems = (
  definition: Definition,
  kind: Kind,
  items: readonly (readonly [string, Json])[],
): Definition => {
  const optional = items.length === 0 ? OPTIONAL[kind] : undefined;
  return optional === undefined
    ? setAt(definition, PLACES[kind], Object.fromEntries(items))
    : setAt(definition, optional, undefined);
};

/** A property, a relation and what Tayzu works out cannot have the same name. */
export function takenNames(definition: Definition): ReadonlySet<string> {
  return new Set(KINDS.flatMap((kind) => itemsOf(definition, kind).map(([name]) => name)));
}

/** A name for `title`, as somebody would write it: "Open incidents" is `openIncidents`. */
export function nameFrom(title: string, taken: ReadonlySet<string>, fallback: string): string {
  const words = title
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word !== '');
  const joined = words
    .map((word, index) => {
      const lower = word.toLowerCase();
      return index === 0 ? lower : lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join('')
    .replace(/^[0-9]+/, '')
    .replace(/^[A-Z]/, (first) => first.toLowerCase())
    .slice(0, MAX_NAME);
  const name = joined === '' ? fallback : joined;
  const isTaken = (one: string): boolean => taken.has(one) || UNSAFE.has(one);
  let next = name;
  for (let count = 2; isTaken(next); count += 1) {
    const end = String(count);
    next = name.slice(0, MAX_NAME - end.length) + end;
  }
  return next;
}

export function addItem(
  definition: Definition,
  kind: Kind,
  title: string,
  start: Json,
): { readonly definition: Definition; readonly name: string } {
  const fallback = kind === 'relations' ? 'relation' : 'property';
  const name = nameFrom(title, takenNames(definition), fallback);
  const item = { title: { en: title }, ...start };
  return {
    definition: withItems(definition, kind, [...itemsOf(definition, kind), [name, item]]),
    name,
  };
}

export function setItem(definition: Definition, kind: Kind, name: string, item: Json): Definition {
  return setAt(definition, [...PLACES[kind], name], item);
}

/** Where the names of the required ones are, for the kinds that have them in a list. */
const requiredPath = (kind: Kind): Path | undefined => {
  if (kind === 'properties') return ['schema', 'required'];
  return kind === 'status' ? ['statusSchema', 'required'] : undefined;
};

const requiredNames = (definition: Definition, kind: Kind): readonly unknown[] => {
  const path = requiredPath(kind);
  return path === undefined ? [] : (asList(valueAt(definition, path)) ?? []);
};

export function removeItem(definition: Definition, kind: Kind, name: string): Definition {
  const items = itemsOf(definition, kind).filter(([each]) => each !== name);
  const path = requiredPath(kind);
  const required = requiredNames(definition, kind);
  const left =
    path !== undefined && required.includes(name)
      ? setAt(
          definition,
          path,
          required.filter((each) => each !== name),
        )
      : definition;
  return withItems(left, kind, items);
}

/** One place up or down. The same definition when it cannot. */
export function moveItem(definition: Definition, kind: Kind, name: string, by: -1 | 1): Definition {
  const items = [...itemsOf(definition, kind)];
  const at = items.findIndex(([each]) => each === name);
  const item = items[at];
  const other = items[at + by];
  if (item === undefined || other === undefined) return definition;
  items[at] = other;
  items[at + by] = item;
  return withItems(definition, kind, items);
}

/** The same definition when another one has that name. */
export function renameItem(
  definition: Definition,
  kind: Kind,
  name: string,
  to: string,
): Definition {
  if (takenNames(definition).has(to)) return definition;
  const items = itemsOf(definition, kind).map(
    ([each, item]) => [each === name ? to : each, item] as const,
  );
  const next = withItems(definition, kind, items);
  const path = requiredPath(kind);
  const required = requiredNames(definition, kind);
  if (path === undefined || !required.includes(name)) return next;
  return setAt(
    next,
    path,
    required.map((each) => (each === name ? to : each)),
  );
}

export function isRequired(definition: Definition, kind: Kind, name: string): boolean {
  return kind === 'relations'
    ? itemOf(definition, kind, name)?.['required'] === true
    : requiredNames(definition, kind).includes(name);
}

export function setRequired(
  definition: Definition,
  kind: Kind,
  name: string,
  isWanted: boolean,
): Definition {
  if (kind === 'relations') {
    return setAt(definition, [...PLACES[kind], name, 'required'], isWanted);
  }
  const path = requiredPath(kind);
  if (path === undefined) return definition;
  if (isRequired(definition, kind, name) === isWanted) return definition;
  const names = requiredNames(definition, kind);
  return setAt(
    definition,
    path,
    isWanted ? [...names, name] : names.filter((each) => each !== name),
  );
}
