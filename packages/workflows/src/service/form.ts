/**
 * Works a form out from what is written in it, field by field (010 design D3, D4). The page asks for
 * it, and a launch does the same again. Nothing here has the code of an expression, nor an error of jq.
 */
import { isDeepStrictEqual } from 'node:util';

import { parseSafeInput } from '@tayzu/catalog';
import type { Filter } from '@tayzu/catalog/filter';
import {
  compileEntityValidator,
  isCatalogError,
  type PropertyDefinition,
} from '@tayzu/catalog/pipeline';
import { ExpressionError, type JqRunner } from '@tayzu/expressions';

import { type Dataset, type FormRule, type KeyPath, SWITCHES } from '../definition/form.js';
import { expressionsOfInput, type UserInput, type UserInputs } from '../definition/inputs.js';
import { childPath } from '../definition/read.js';
import {
  type EvaluatedExpression,
  evaluateExpressions,
  type ExpressionAt,
  OutputTooLargeError,
} from '../definition/template.js';

const FORM_TIMEOUT_MS = 2_000;
const MAX_BYTES = 256 * 1024;

export type FormOption = (typeof SWITCHES)[number] | 'default' | 'dataset';
export type FormFailure = 'error' | 'timeout' | 'too_large' | 'busy';

export interface FormField {
  readonly identifier: string;
  readonly visible: boolean;
  readonly disabled: boolean;
  readonly readOnly: boolean;
  /** Absent when it has none. */
  readonly default?: unknown;
  /** Of its list. Null when nothing can be chosen, and absent when it takes everything. */
  readonly filter?: Filter | null;
  /** What could not be worked out. */
  readonly failed: readonly FormOption[];
}

export interface FormRuleResult {
  /** Null for a rule of the whole form. */
  readonly page: number | null;
  readonly message: string;
  readonly state: 'met' | 'not_met' | 'failed';
}

/** A value that was sent and that the form does not let write. */
export interface FormRefusal {
  readonly path: string;
  readonly message: string;
  readonly reason: 'hidden' | 'read_only';
}

export interface Form {
  /** In the order of the form. */
  readonly fields: readonly FormField[];
  readonly rules: readonly FormRuleResult[];
  readonly refused: readonly FormRefusal[];
  /** The first one. */
  readonly failure: FormFailure | null;
  /** How many were evaluated. */
  readonly expressions: number;
}

export interface FormQuestion {
  readonly inputs: UserInputs | undefined;
  /** Not trusted. What is not of the type of its field is as if it was not there. */
  readonly given: unknown;
  /** Of the person who launches, from the session. Null for a machine. */
  readonly email: string | null;
}

export interface EvaluateFormOptions {
  readonly jq: JqRunner;
  /** Of the whole form, with the wait. */
  readonly timeoutMs?: number;
}

function failureOf(error: unknown): FormFailure {
  if (error instanceof OutputTooLargeError) return 'too_large';
  if (error instanceof ExpressionError) {
    if (error.code === 'timeout' || error.code === 'busy') return error.code;
    return 'error';
  }
  throw error;
}

type Answers = ReadonlyMap<string, EvaluatedExpression>;
const NO_ANSWERS: Answers = new Map();
const FAILED: EvaluatedExpression = { ok: false };

/** Asks jq with one deadline for everything. After it fails as a whole, it asks nothing more. */
function createEvaluator({ jq, timeoutMs = FORM_TIMEOUT_MS }: EvaluateFormOptions) {
  const until = performance.now() + timeoutMs;
  const state: { failure: FormFailure | null; isOver: boolean; count: number; bytes: number } = {
    failure: null,
    isOver: false,
    count: 0,
    /** What the results that come can still take. */
    bytes: MAX_BYTES,
  };

  async function ask(expressions: readonly ExpressionAt[], context: unknown): Promise<Answers> {
    if (expressions.length === 0 || state.isOver) return NO_ANSWERS;
    const left = until - performance.now();
    try {
      if (left <= 0) throw new ExpressionError('timeout');
      const codes = expressions.map(({ code }) => code);
      state.count += expressions.length;
      const answers = await evaluateExpressions(codes, context, jq, {
        timeoutMs: left,
        queueMs: left,
        endBy: until,
        maxBytes: state.bytes,
      });
      state.bytes -= Buffer.byteLength(JSON.stringify([...answers.values()]));
      if (state.bytes <= 0) throw new OutputTooLargeError();
      return answers;
    } catch (error: unknown) {
      state.failure ??= failureOf(error);
      state.isOver = true;
      return NO_ANSWERS;
    }
  }

  return { state, ask };
}

/** Says whether one value is good for its field. It compiles once. */
function createCheck(inputs: UserInputs) {
  const properties: Record<string, PropertyDefinition> = {};
  for (const [name, { definition }] of Object.entries(inputs.properties)) {
    properties[name] = withoutDefault(definition);
  }
  const validator = compileEntityValidator({ properties, required: [] });
  return (name: string, value: unknown): boolean => {
    try {
      validator.validate({ [name]: parseSafeInput(value) });
      return true;
    } catch (error: unknown) {
      if (isCatalogError(error)) return false;
      throw error;
    }
  };
}

function withoutDefault(definition: PropertyDefinition): PropertyDefinition {
  const copy: PropertyDefinition & { default?: unknown } = { ...definition };
  delete copy.default;
  return copy;
}

/** What was given, with safe keys. Nothing when it is not an object. */
function readGiven(given: unknown): Readonly<Record<string, unknown>> {
  try {
    const safe = parseSafeInput(given);
    if (typeof safe === 'object' && safe !== null && !Array.isArray(safe)) {
      return safe as Readonly<Record<string, unknown>>;
    }
  } catch (error: unknown) {
    if (!isCatalogError(error)) throw error;
  }
  return {};
}

const isScalar = (value: unknown): boolean =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';

/** A value that a filter can have. An object could become a contextual value (design D5). */
const isOperand = (value: unknown): boolean =>
  isScalar(value) || (Array.isArray(value) && value.length > 0 && value.every(isScalar));

function setAt(filter: unknown, keys: KeyPath, value: unknown): void {
  let at = filter as Record<string | number, unknown>;
  for (const key of keys.slice(0, -1)) at = at[key] as Record<string | number, unknown>;
  at[keys.at(-1) ?? ''] = value;
}

/** Null when a value is missing, because a rule that is left out would let everything pass. */
function fillDataset(
  { filter, computed }: Dataset,
  valueOf: (expression: ExpressionAt) => EvaluatedExpression,
): { readonly filter: Filter | null; readonly isFailed: boolean } {
  const filled = structuredClone(filter);
  let isWhole = true;
  for (const { keys, expression } of computed) {
    const answer = valueOf(expression);
    if (!answer.ok) return { filter: null, isFailed: true };
    if (isOperand(answer.value)) setAt(filled, keys, answer.value);
    else isWhole = false;
  }
  return { filter: isWhole ? filled : null, isFailed: false };
}

function fieldOf(
  identifier: string,
  input: UserInput,
  answers: Answers,
  isGood: (name: string, value: unknown) => boolean,
): FormField {
  const failed: FormOption[] = [];
  const valueOf = ({ code }: ExpressionAt) => answers.get(code) ?? FAILED;
  const read = (key: (typeof SWITCHES)[number], byDefault: boolean): boolean => {
    const written = input[key] ?? byDefault;
    if (typeof written === 'boolean') return written;
    const answer = valueOf(written);
    if (answer.ok && typeof answer.value === 'boolean') return answer.value;
    failed.push(key);
    return byDefault;
  };
  const switches = {
    visible: read('visible', true),
    disabled: read('disabled', false),
    readOnly: read('readOnly', false),
  };

  let byDefault: unknown = (input.definition as { default?: unknown }).default;
  if (input.computedDefault !== undefined) {
    const answer = valueOf(input.computedDefault);
    const isNothing = answer.ok && answer.value === null;
    if (answer.ok && !isNothing && isGood(identifier, answer.value)) byDefault = answer.value;
    else if (!isNothing) failed.push('default');
  }

  const list = input.dataset && fillDataset(input.dataset, valueOf);
  if (list?.isFailed) failed.push('dataset');
  return {
    identifier,
    ...switches,
    ...(byDefault !== undefined && { default: byDefault }),
    ...(list !== undefined && { filter: list.filter }),
    failed,
  };
}

const isWritten = ({ visible, disabled }: FormField): boolean => visible && !disabled;

/** As JSON: what was sent has other prototypes than what the definition has. */
function isSame(one: unknown, other: unknown): boolean {
  const asJson = (value: unknown): unknown =>
    value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  return isDeepStrictEqual(asJson(one), asJson(other));
}

function refusalOf(
  field: FormField,
  given: Readonly<Record<string, unknown>>,
): FormRefusal | undefined {
  const { identifier } = field;
  if (!Object.hasOwn(given, identifier)) return undefined;
  const path = childPath('/inputs', identifier);
  if (!isWritten(field)) return { path, message: 'Does not apply', reason: 'hidden' };
  if (!field.readOnly || isSame(given[identifier], field.default)) return undefined;
  return { path, message: 'Cannot be changed', reason: 'read_only' };
}

function resultOf({ constraint, message }: FormRule, page: number | null, answers: Answers) {
  const answer = answers.get(constraint.code) ?? FAILED;
  const isAnswer = answer.ok && (typeof answer.value === 'boolean' || answer.value === null);
  const state = isAnswer ? (answer.value === true ? 'met' : 'not_met') : 'failed';
  return { page, message, state } as const;
}

export async function evaluateForm(
  { inputs, given: sent, email }: FormQuestion,
  options: EvaluateFormOptions,
): Promise<Form> {
  if (inputs === undefined) {
    return { fields: [], rules: [], refused: [], failure: null, expressions: 0 };
  }
  const { state, ask } = createEvaluator(options);
  const isGood = createCheck(inputs);
  const given = readGiven(sent);
  /** What each field gives, for those after it. */
  const form: Record<string, unknown> = {};
  const context = { form, trigger: { by: { user: { email } } } };
  const fields: FormField[] = [];
  const rules: FormRuleResult[] = [];
  const refused: FormRefusal[] = [];

  const { order, validations = [], steps } = inputs;
  const pages = steps ?? [{ order, validations }];
  for (const [index, page] of pages.entries()) {
    for (const name of page.order) {
      const input = inputs.properties[name];
      if (input === undefined) continue;
      const answers = await ask(expressionsOfInput(input), context);
      const field = fieldOf(name, input, answers, isGood);
      if (field.failed.length > 0) state.failure ??= 'error';
      fields.push(field);
      const refusal = refusalOf(field, given);
      if (refusal !== undefined) refused.push(refusal);
      if (!isWritten(field)) continue;
      const isUsed = !field.readOnly && Object.hasOwn(given, name) && isGood(name, given[name]);
      const value = isUsed ? given[name] : field.default;
      if (value !== undefined) form[name] = value;
    }
    const constraints = page.validations.map(({ constraint }) => constraint);
    const answers = await ask(constraints, context);
    const results = page.validations.map((rule) =>
      resultOf(rule, steps === undefined ? null : index, answers),
    );
    if (results.some((result) => result.state === 'failed')) state.failure ??= 'error';
    rules.push(...results);
  }
  return { fields, rules, refused, failure: state.failure, expressions: state.count };
}

/**
 * The inputs as this form has them, for the checks that every launch had before: only the fields
 * that can be written, each with its default.
 */
export function effectiveInputs(
  inputs: UserInputs | undefined,
  form: Form,
): UserInputs | undefined {
  if (inputs === undefined) return undefined;
  const properties = Object.create(null) as Record<string, UserInput>;
  for (const field of form.fields) {
    const input = inputs.properties[field.identifier];
    if (input === undefined || !isWritten(field)) continue;
    properties[field.identifier] =
      input.computedDefault === undefined
        ? input
        : { ...input, definition: withDefault(input.definition, field.default) };
  }
  const isThere = (name: string) => Object.hasOwn(properties, name);
  return {
    ...inputs,
    properties,
    required: inputs.required.filter(isThere),
    order: inputs.order.filter(isThere),
  };
}

function withDefault(definition: PropertyDefinition, value: unknown): PropertyDefinition {
  if (value === undefined) return withoutDefault(definition);
  // It was checked against this same definition.
  return { ...definition, default: value } as PropertyDefinition;
}
