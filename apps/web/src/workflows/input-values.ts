/**
 * The inputs of a launch (006 design D5): the control of each one, and what is sent of what the
 * person wrote. The server decides what is valid; here only what cannot be sent is refused.
 */
import { parseUntrustedJson } from '../lib/untrusted.js';

import type { LaunchInput } from './workflow-queries.js';

/** An entity that was chosen. */
export interface Choice {
  readonly identifier: string;
  readonly title: string;
}

/** What a control has. */
export type Draft = string | boolean | readonly Choice[];

/** `failed`: the server could not work it out. */
export type InputProblem = 'required' | 'invalid' | 'failed';

/** What is sent. Empty and with no problem, it is not. */
export type InputValue =
  | { readonly state: 'empty' }
  | { readonly state: 'problem'; readonly problem: InputProblem }
  | { readonly state: 'value'; readonly value: unknown };

export type InputKind =
  | 'reference'
  | 'choice'
  | 'boolean'
  | 'number'
  | 'list'
  | 'object'
  | 'lines'
  | 'date-time'
  | 'email'
  | 'url'
  | 'text';

/** The most that the API takes. */
const MAX_JSON_LENGTH = 256 * 1024;

const isNumeric = (type: unknown): boolean => type === 'number' || type === 'integer';

export function optionsOf({ definition }: LaunchInput): readonly unknown[] | undefined {
  const options = definition['enum'];
  return Array.isArray(options) ? (options as unknown[]) : undefined;
}

export const isList = ({ definition }: LaunchInput): boolean => definition['type'] === 'array';

export function kindOf(input: LaunchInput): InputKind {
  const { type, format } = input.definition;
  if (input.reference !== null) return 'reference';
  if (type === 'array') return 'list';
  if (type === 'object' || type === 'boolean') return type;
  if (optionsOf(input) !== undefined) return 'choice';
  if (isNumeric(type)) return 'number';
  if (format === 'markdown' || format === 'yaml' || format === 'proto') return 'lines';
  if (format === 'date-time' || format === 'email' || format === 'url') return format;
  return 'text';
}

/** A moment as a `datetime-local` has it, in the time zone of the browser. */
function localTime(moment: string): string {
  const date = new Date(moment);
  if (Number.isNaN(date.getTime())) return '';
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

/** `value` is untrusted: only a text, a number or a boolean has a text. */
function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';
}

/** What a control has for `start`, or for nothing. */
export function draftOf(input: LaunchInput, start: unknown): Draft {
  const items: readonly unknown[] = Array.isArray(start) ? start : [start];
  const texts = items.map(textOf).filter((text) => text !== '');
  switch (kindOf(input)) {
    case 'reference':
      return texts.map((identifier) => ({ identifier, title: identifier }));
    case 'boolean':
      return start === true;
    case 'list':
      return texts.join('\n');
    case 'object':
      return start === undefined ? '' : JSON.stringify(start, null, 2);
    case 'date-time':
      return localTime(textOf(start));
    default:
      return textOf(start);
  }
}

/** What a control starts with: the default, or nothing. */
export const startOf = (input: LaunchInput): Draft => draftOf(input, input.definition['default']);

const EMPTY: InputValue = { state: 'empty' };
const INVALID: InputValue = { state: 'problem', problem: 'invalid' };
const valued = (value: unknown): InputValue => ({ state: 'value', value });

function readNumber(text: string): InputValue {
  const value = Number(text);
  return Number.isFinite(value) ? valued(value) : INVALID;
}

function readItem(type: unknown, text: string): InputValue {
  if (isNumeric(type)) return readNumber(text);
  if (type !== 'boolean') return valued(text);
  return text === 'true' || text === 'false' ? valued(text === 'true') : INVALID;
}

function readLines(input: LaunchInput, text: string): InputValue {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  if (lines.length === 0) return EMPTY;
  const { type } = (input.definition['items'] ?? {}) as { readonly type?: unknown };
  const items = lines.map((line) => readItem(type, line));
  const values = items.flatMap((item) => (item.state === 'value' ? [item.value] : []));
  return values.length === items.length ? valued(values) : INVALID;
}

function readObject(text: string): InputValue {
  if (text.trim() === '') return EMPTY;
  const parsed = parseUntrustedJson(text, { maxLength: MAX_JSON_LENGTH });
  if (!parsed.ok) return INVALID;
  const { value } = parsed;
  const isObject = typeof value === 'object' && value !== null && !Array.isArray(value);
  return isObject ? valued(value) : INVALID;
}

function readText(input: LaunchInput, text: string): InputValue {
  const kind = kindOf(input);
  if (kind === 'list') return readLines(input, text);
  if (kind === 'object') return readObject(text);
  if (text === '') return EMPTY;
  if (kind === 'number') return readNumber(text);
  if (kind === 'choice') {
    const option = optionsOf(input)?.find((item) => textOf(item) === text);
    return option === undefined ? INVALID : valued(option);
  }
  if (kind !== 'date-time') return valued(text);
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? INVALID : valued(date.toISOString());
}

function read(input: LaunchInput, draft: Draft): InputValue {
  if (typeof draft === 'string') return readText(input, draft);
  if (typeof draft === 'boolean') {
    // Without a tick it is false only when that says something: the server fills in the default.
    const isSaid = draft || input.required || Object.hasOwn(input.definition, 'default');
    return isSaid ? valued(draft) : EMPTY;
  }
  const [first] = draft;
  if (first === undefined) return EMPTY;
  return valued(isList(input) ? draft.map(({ identifier }) => identifier) : first.identifier);
}

export function readInput(input: LaunchInput, draft: Draft): InputValue {
  const value = read(input, draft);
  return value.state === 'empty' && input.required
    ? { state: 'problem', problem: 'required' }
    : value;
}

/** A `datetime-local` has no seconds. */
const withoutSeconds = (value: unknown): unknown =>
  typeof value === 'string' ? value.slice(0, 'yyyy-mm-ddThh:mm'.length) : value;

/** With the order of the names of an object, which nothing changes on the way. */
const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** What a control has for `value`, or `undefined` when it cannot be a value of its input. */
export function fittingDraft(input: LaunchInput, value: unknown): Draft | undefined {
  const draft = draftOf(input, value);
  const result = read(input, draft);
  if (result.state !== 'value') return undefined;
  const isTime = kindOf(input) === 'date-time';
  const fits = isTime
    ? isSame(withoutSeconds(result.value), withoutSeconds(value))
    : isSame(result.value, value);
  return fits ? draft : undefined;
}

/** What each control starts with when there are `values`, which are not trusted. */
export function draftsFrom(inputs: readonly LaunchInput[], values: unknown): Map<string, Draft> {
  const drafts = new Map<string, Draft>();
  if (typeof values !== 'object' || values === null) return drafts;
  for (const input of inputs) {
    const name = input.identifier;
    if (!Object.hasOwn(values, name)) continue;
    const value = (values as Readonly<Record<string, unknown>>)[name];
    // One that does not fit any more has nothing.
    drafts.set(name, fittingDraft(input, value) ?? draftOf(input, undefined));
  }
  return drafts;
}
