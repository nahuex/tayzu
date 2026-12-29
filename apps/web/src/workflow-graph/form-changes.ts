/**
 * What can be done to a form in its panel (010 design D9), as small changes of its `userInputs`.
 * What the panel does not know stays as it was.
 */
import { asList, asObject, asText, type Json } from './json.js';

/** `userInputs`. */
export type Form = Json;

export const MAX_FIELDS = 30;
export const MAX_PAGES = 5;
export const MAX_RULES = 10;
export const MAX_PLACES = 10;
const MAX_NAME = 60;

const isListOf = (value: unknown, isGood: (item: unknown) => boolean): boolean =>
  value === undefined || asList(value)?.every(isGood) === true;
const isText = (value: unknown): boolean => typeof value === 'string';
const isObject = (value: unknown): boolean => asObject(value) !== undefined;

/** `value` as a form, or `undefined` when the panel cannot draw it. */
export function readForm(value: unknown): Form | undefined {
  const form = asObject(value ?? {});
  if (form === undefined) return undefined;
  const { properties = {}, required, order, validations, steps } = form;
  const areFields = Object.values(asObject(properties) ?? { none: null }).every(isObject);
  const arePages = isListOf(steps, (page) => {
    const { order: names, validations: rules } = asObject(page) ?? { order: null };
    return isListOf(names, isText) && isListOf(rules, isObject);
  });
  return areFields &&
    arePages &&
    isListOf(required, isText) &&
    isListOf(order, isText) &&
    isListOf(validations, isObject)
    ? form
    : undefined;
}

export const propertiesOf = (form: Form): Json => asObject(form['properties']) ?? {};
const stepsOf = (form: Form): readonly Json[] | undefined =>
  asList(form['steps'])?.map((step) => asObject(step) ?? {});
const namesIn = (value: unknown): readonly string[] =>
  (asList(value) ?? []).filter((name) => typeof name === 'string');
const without = (object: Json, ...names: readonly string[]): Json =>
  Object.fromEntries(Object.entries(object).filter(([name]) => !names.includes(name)));

export const hasPages = (form: Form): boolean => stepsOf(form) !== undefined;

/** The names of the fields of each page, or of the only one, as the form shows them. */
export function pagesOf(form: Form): readonly (readonly string[])[] {
  const properties = propertiesOf(form);
  const isThere = (name: string): boolean => Object.hasOwn(properties, name);
  const steps = stepsOf(form) ?? [{ order: form['order'] }];
  const pages = steps.map((step) => [...new Set(namesIn(step['order']).filter(isThere))]);
  const placed = new Set(pages.flat());
  const lost = Object.keys(properties)
    .filter((name) => !placed.has(name))
    .sort();
  return pages.map((names, index) => (index === pages.length - 1 ? [...names, ...lost] : names));
}

function withPages(form: Form, pages: readonly (readonly string[])[]): Form {
  const steps = stepsOf(form);
  if (steps === undefined) return { ...form, order: [...(pages[0] ?? [])] };
  return {
    ...form,
    steps: steps.map((step, index) => ({ ...step, order: [...(pages[index] ?? [])] })),
  };
}

export function fieldTitle(form: Form, name: string): string {
  const title = asObject(propertiesOf(form)[name])?.['title'];
  const text = asText(title) ?? asText(asObject(title)?.['en']);
  return text === undefined || text.trim() === '' ? name : text;
}

/** One that an expression can say after `.form.`. */
function newName(title: string, taken: ReadonlySet<string>): string {
  const name =
    title
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_/, '')
      .replace(/^(?=[0-9])/, 'field_')
      .slice(0, MAX_NAME)
      .replace(/_$/, '') || 'field';
  const isTaken = (one: string): boolean => taken.has(one) || UNSAFE.has(one);
  if (!isTaken(name)) return name;
  let count = 2;
  while (isTaken(`${name}_${String(count)}`)) count += 1;
  return `${name}_${String(count)}`;
}
const UNSAFE = new Set(['constructor', 'prototype']);

export function addField(
  form: Form,
  title: string,
): { readonly form: Form; readonly name: string } {
  const properties = propertiesOf(form);
  const name = newName(title, new Set(Object.keys(properties)));
  const pages = pagesOf(form);
  const placed = pages.map((names, index) =>
    index === pages.length - 1 ? [...names, name] : names,
  );
  const added = { ...form, properties: { ...properties, [name]: { type: 'string', title } } };
  return { form: withPages(added, placed), name };
}

export function removeField(form: Form, name: string): Form {
  const pages = pagesOf(form).map((names) => names.filter((one) => one !== name));
  const { required } = form;
  const left = {
    ...form,
    properties: without(propertiesOf(form), name),
    ...(required !== undefined && { required: namesIn(required).filter((one) => one !== name) }),
  };
  return withPages(left, pages);
}

/** One place up or down, also to the page next to it. The same form when it cannot. */
export function moveField(form: Form, name: string, by: -1 | 1): Form {
  const pages = pagesOf(form).map((names) => [...names]);
  const page = pages.findIndex((names) => names.includes(name));
  const names = pages[page];
  if (names === undefined) return form;
  const at = names.indexOf(name);
  const next = names[at + by];
  if (next !== undefined) {
    names[at] = next;
    names[at + by] = name;
    return withPages(form, pages);
  }
  const other = pages[page + by];
  if (other === undefined) return form;
  names.splice(at, 1);
  other.splice(by === 1 ? 0 : other.length, 0, name);
  return withPages(form, pages);
}

export const isRequired = (form: Form, name: string): boolean =>
  namesIn(form['required']).includes(name);

export function setRequired(form: Form, name: string, isWanted: boolean): Form {
  const others = namesIn(form['required']).filter((one) => one !== name);
  const required = isWanted ? [...others, name] : others;
  return required.length === 0 ? without(form, 'required') : { ...form, required };
}

/** The first time it makes two: the one that there was, and a new one. */
export function addPage(form: Form, titleOf: (number: number) => string): Form {
  const steps = stepsOf(form);
  if (steps !== undefined) {
    return { ...form, steps: [...steps, { title: titleOf(steps.length + 1), order: [] }] };
  }
  const { validations } = form;
  const first = {
    title: titleOf(1),
    order: [...(pagesOf(form)[0] ?? [])],
    ...(validations !== undefined && { validations }),
  };
  const others = without(form, 'order', 'validations');
  return { ...others, steps: [first, { title: titleOf(2), order: [] }] };
}

/** Its fields and its rules go to the page before, or to the one after. */
export function removePage(form: Form, index: number): Form {
  const steps = stepsOf(form);
  if (steps?.[index] === undefined) return form;
  const names = pagesOf(form);
  const join = (first: number, second: number, key: Json): Json => {
    const rules = [first, second].flatMap((at) => asList(steps[at]?.['validations']) ?? []);
    return {
      ...key,
      order: [first, second].flatMap((at) => names[at] ?? []),
      ...(rules.length > 0 && { validations: rules }),
    };
  };
  const to = index === 0 ? 1 : index - 1;
  const kept = steps[to];
  const joined =
    kept === undefined ? join(index, -1, {}) : join(Math.min(index, to), Math.max(index, to), kept);
  const left = steps.map((step, at) => (at === to ? joined : step)).filter((_, at) => at !== index);
  if (left.length > 1) return { ...form, steps: left };
  const { order, validations } = joined;
  return {
    ...without(form, 'steps'),
    order,
    ...(validations !== undefined && { validations }),
  };
}

// ---------------------------------------------------------------------------
// The type of a field
// ---------------------------------------------------------------------------

const text = (format?: string): Json => ({ type: 'string', ...(format && { format }) });
const several = (items: Json): Json => ({ type: 'array', items });

const TYPES = {
  text: text(),
  markdown: text('markdown'),
  yaml: text('yaml'),
  email: text('email'),
  url: text('url'),
  dateTime: text('date-time'),
  number: { type: 'number' },
  integer: { type: 'integer' },
  boolean: { type: 'boolean' },
  object: { type: 'object' },
  texts: several(text()),
  entity: text('entity'),
  entities: several(text('entity')),
  user: text('user'),
  users: several(text('user')),
  team: text('team'),
  teams: several(text('team')),
} as const satisfies Record<string, Json>;

export type FieldType = keyof typeof TYPES;
export const FIELD_TYPES = Object.keys(TYPES) as FieldType[];

/** `undefined` for one that is only in the JSON. */
export function typeOf(property: unknown): FieldType | undefined {
  const { type, format, items } = asObject(property) ?? {};
  const item = asObject(items);
  return FIELD_TYPES.find((name) => {
    const shape: Json = TYPES[name];
    const inner = asObject(shape['items']);
    if (shape['type'] !== type || shape['format'] !== format) return false;
    if (inner === undefined) return true;
    return (
      item !== undefined && inner['type'] === item['type'] && inner['format'] === item['format']
    );
  });
}

/** What only means something for the type before is taken out. */
export function setType(property: Json, type: FieldType): Json {
  const others = without(
    property,
    ...['type', 'format', 'items', 'blueprint', 'default', 'enum', 'dataset', 'sort'],
  );
  return { ...others, ...TYPES[type] };
}

export const isEntityType = (type: FieldType | undefined): boolean =>
  type === 'entity' || type === 'entities';

// ---------------------------------------------------------------------------
// The policy
// ---------------------------------------------------------------------------

/** The fields that the policy of `config` reads, and that can have no value because of the form. */
export function hiddenInPolicy(config: Json, form: Form): readonly string[] {
  const policy = asObject(asObject(config['permissions'])?.['policy']);
  const read = (asList(policy?.['rules']) ?? [])
    .flatMap((rule) => [asObject(rule)?.['property'], asObject(rule)?.['value']])
    .map(asObject)
    .filter((operand) => operand?.['context'] === 'form')
    // It can be something of the entity that a field names, as in `service.$team`.
    .map((operand) => asText(operand?.['property'])?.split('.')[0]);
  return Object.entries(propertiesOf(form)).flatMap(([name, value]) => {
    const { visible = true, disabled = false } = asObject(value) ?? {};
    return read.includes(name) && (visible !== true || disabled !== false) ? [name] : [];
  });
}
