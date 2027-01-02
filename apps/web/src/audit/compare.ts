/**
 * What changed between the two values of a record (015 design Q17): the innermost fields that
 * differ, in the order of the record. It is text only, and a hidden value says that it is.
 */

type Values = Readonly<Record<string, unknown>>;

/** What the server keeps of a value that can be a secret. */
export interface HiddenValue {
  readonly hidden: true;
  readonly host?: string;
  readonly secrets?: readonly string[];
  readonly changed?: true;
}

export type ComparedValue =
  | { readonly type: 'none' }
  | { readonly type: 'empty' }
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'boolean'; readonly value: boolean }
  | { readonly type: 'hidden'; readonly value: HiddenValue };

export interface ChangedField {
  readonly path: string;
  readonly before: ComparedValue;
  readonly after: ComparedValue;
}

const MAX_TEXT_LENGTH = 2000;
const HIDDEN_KEYS: ReadonlySet<string> = new Set(['hidden', 'host', 'secrets', 'changed']);

const isContainer = (value: unknown): value is object =>
  typeof value === 'object' && value !== null;

/** Somebody's own value with a field called `hidden` can have other fields. */
function isHidden(value: unknown): value is HiddenValue {
  if (!isContainer(value) || Array.isArray(value)) return false;
  const { hidden, host, secrets } = value as Partial<Record<keyof HiddenValue, unknown>>;
  return (
    hidden === true &&
    Object.keys(value).every((key) => HIDDEN_KEYS.has(key)) &&
    (host === undefined || typeof host === 'string') &&
    (secrets === undefined || Array.isArray(secrets))
  );
}

/** Its own fields, or none: a text, a number, an empty list and a hidden value have no fields. */
const fieldsOf = (value: unknown): readonly string[] =>
  isContainer(value) && !isHidden(value) ? Object.keys(value) : [];

const fieldOf = (value: unknown, field: string): unknown =>
  fieldsOf(value).length > 0 && Object.hasOwn(value as object, field)
    ? (value as Values)[field]
    : undefined;

function cut(text: string): string {
  if (text.length <= MAX_TEXT_LENGTH) return text;
  // Never half of a character.
  return `${text.slice(0, MAX_TEXT_LENGTH).replace(/[\uD800-\uDBFF]$/, '')}…`;
}

function shown(value: unknown): ComparedValue {
  if (value === undefined || value === null || fieldsOf(value).length > 0) return { type: 'none' };
  if (isHidden(value)) return { type: 'hidden', value };
  if (value === '' || isContainer(value)) return { type: 'empty' };
  if (typeof value === 'boolean') return { type: 'boolean', value };
  return { type: 'text', text: cut(typeof value === 'string' ? value : JSON.stringify(value)) };
}

const pathTo = (path: string, parent: unknown, field: string): string => {
  if (Array.isArray(parent)) return `${path}[${field}]`;
  return path === '' ? field : `${path}.${field}`;
};

export function changedFields(before: Values | null, after: Values | null): ChangedField[] {
  const changed: ChangedField[] = [];
  const compare = (path: string, old: unknown, now: unknown): void => {
    const fields = new Set([...fieldsOf(old), ...fieldsOf(now)]);
    const parent = fieldsOf(now).length > 0 ? now : old;
    // A list that was empty and has something now is told by what it has.
    const values = [old, now].map(shown);
    const isTold =
      fields.size > 0 && values.every(({ type }) => type === 'none' || type === 'empty');
    if (!isTold && JSON.stringify(values[0]) !== JSON.stringify(values[1])) {
      changed.push({ path, before: shown(old), after: shown(now) });
    }
    for (const field of fields) {
      compare(pathTo(path, parent, field), fieldOf(old, field), fieldOf(now, field));
    }
  };
  compare('', before, after);
  return changed;
}
