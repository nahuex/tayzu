/**
 * The rules of a manual trigger over data (055 design D5). They only take away from what its lists
 * give, so a value that is missing or of another type never matches.
 */
import type { UserInput, UserInputs } from './inputs.js';
import { childPath, readChoice, readList, readStructure, readText, refuse } from './read.js';

const CONTEXTS = ['form', 'user', 'userTeams'] as const;
const COMPARISONS = ['>', '<', '>=', '<='] as const;
const OPERATORS = [
  '=',
  '!=',
  ...COMPARISONS,
  'in',
  'notIn',
  'contains',
  'notContains',
  'containsAny',
  'empty',
  'notEmpty',
] as const;
const MAX_RULES = 20;

export type PolicyContext = (typeof CONTEXTS)[number];
export type PolicyOperator = (typeof OPERATORS)[number];
type Scalar = string | number | boolean;

export interface PolicyProperty {
  readonly context: PolicyContext;
  /** Of `form`, an input, or `<input>.<property>` of the entity that it names. */
  readonly property: string;
}

export interface PolicyRule {
  readonly property: PolicyProperty;
  readonly operator: PolicyOperator;
  readonly value?: Scalar | readonly Scalar[] | PolicyProperty;
}

export interface Policy {
  readonly combinator: 'and' | 'or';
  readonly rules: readonly PolicyRule[];
}

/** By the `property` of each context. */
export type PolicyValues = Readonly<Record<PolicyContext, Readonly<Record<string, unknown>>>>;

function isScalar(value: unknown): value is Scalar {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

/** The input of a property of the form, and what follows it. */
export function splitFormProperty(property: string): readonly [input: string, inside?: string] {
  const dot = property.indexOf('.');
  return dot === -1 ? [property] : [property.slice(0, dot), property.slice(dot + 1)];
}

function assertFormProperty(property: string, path: string, inputs: UserInputs | undefined): void {
  const [name, inside] = splitFormProperty(property);
  const { properties = {} } = inputs ?? {};
  const input: UserInput | undefined = Object.hasOwn(properties, name)
    ? properties[name]
    : undefined;
  if (input === undefined) refuse(path, 'Is not an input');
  if (inside === undefined) return;
  // Of a list, nobody could tell which of them the value is of.
  if (input.reference?.type !== 'entity' || input.definition.type !== 'string') {
    refuse(path, 'Is not a property of an entity');
  }
  if (!/^(?:\$(?:identifier|title|team)|[^$.][^.]*)$/.test(inside)) {
    refuse(path, 'Is not a property of an entity');
  }
}

function readProperty(
  value: unknown,
  path: string,
  inputs: UserInputs | undefined,
): PolicyProperty {
  const { context, property } = readStructure(value, path, ['context', 'property']);
  const chosen = readChoice(context, `${path}/context`, CONTEXTS);
  const at = `${path}/property`;
  const name = readText(property, at);
  if (chosen === 'form') assertFormProperty(name, at, inputs);
  else if (name !== '$identifier') refuse(at, 'Is not supported');
  return { context: chosen, property: name };
}

function readValue(
  value: unknown,
  path: string,
  inputs: UserInputs | undefined,
): NonNullable<PolicyRule['value']> {
  if (isScalar(value)) return value;
  if (Array.isArray(value)) {
    return value.map((item: unknown, index) => {
      if (!isScalar(item)) refuse(childPath(path, index), 'Must be a text, a number or a boolean');
      return item;
    });
  }
  if (typeof value !== 'object' || value === null) {
    refuse(path, 'Must be a value, a list of values or a property');
  }
  return readProperty(value, path, inputs);
}

type Shape = 'text' | 'number' | 'boolean' | 'list' | 'object';

const TYPES: Readonly<Partial<Record<PolicyOperator, readonly Shape[]>>> = {
  '=': ['text', 'number', 'boolean'],
  '!=': ['text', 'number', 'boolean'],
  '>': ['text', 'number'],
  '<': ['text', 'number'],
  '>=': ['text', 'number'],
  '<=': ['text', 'number'],
  in: ['text', 'number', 'boolean'],
  notIn: ['text', 'number', 'boolean'],
  contains: ['text', 'list'],
  notContains: ['text', 'list'],
  containsAny: ['list'],
};

const SHAPES: Readonly<Record<string, Shape>> = {
  string: 'text',
  number: 'number',
  boolean: 'boolean',
  array: 'list',
  object: 'object',
};

/** Undefined for a property of an entity: its blueprint says it, and can change. */
function shapeOf(
  { context, property }: PolicyProperty,
  inputs: UserInputs | undefined,
): Shape | undefined {
  if (context !== 'form') return context === 'userTeams' ? 'list' : 'text';
  const [name, inside] = splitFormProperty(property);
  if (inside !== undefined) return inside.startsWith('$') ? 'text' : undefined;
  return SHAPES[inputs?.properties[name]?.definition.type ?? ''];
}

function assertOperator(
  operator: PolicyOperator,
  property: PolicyProperty,
  path: string,
  inputs: UserInputs | undefined,
): void {
  const shape = shapeOf(property, inputs);
  const shapes = TYPES[operator];
  if (shape !== undefined && shapes !== undefined && !shapes.includes(shape)) {
    refuse(path, 'Is not an operator of this property');
  }
}

function readRule(value: unknown, path: string, inputs: UserInputs | undefined): PolicyRule {
  const rule = readStructure(value, path, ['property', 'operator', 'value']);
  const property = readProperty(rule.property, `${path}/property`, inputs);
  const operator = readChoice(rule.operator, `${path}/operator`, OPERATORS);
  assertOperator(operator, property, `${path}/operator`, inputs);
  const at = `${path}/value`;
  if (operator === 'empty' || operator === 'notEmpty') {
    if (rule.value !== undefined) refuse(at, 'Is not supported with this operator');
    return { property, operator };
  }
  return { property, operator, value: readValue(rule.value, at, inputs) };
}

export function readPolicy(value: unknown, path: string, inputs: UserInputs | undefined): Policy {
  const { combinator, rules } = readStructure(value, path, ['combinator', 'rules']);
  const at = `${path}/rules`;
  const list = readList(rules, at);
  if (list.length < 1 || list.length > MAX_RULES) {
    refuse(at, `Must have from 1 to ${String(MAX_RULES)} rules`);
  }
  return {
    combinator: readChoice(combinator, `${path}/combinator`, ['and', 'or'], 'and'),
    rules: list.map((rule, index) => readRule(rule, childPath(at, index), inputs)),
  };
}

/** The properties of the form that `policy` reads. */
export function formPropertiesOf({ rules }: Policy): readonly string[] {
  const names = rules
    .flatMap(({ property, value }) => (isProperty(value) ? [property, value] : [property]))
    .filter(({ context }) => context === 'form')
    .map(({ property }) => property);
  return [...new Set(names)];
}

function isProperty(value: PolicyRule['value'] | undefined): value is PolicyProperty {
  return typeof value === 'object' && !Array.isArray(value);
}

function isMissing(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return true;
  return Array.isArray(value) && value.length === 0;
}

function compare(operator: (typeof COMPARISONS)[number], a: unknown, b: unknown): boolean {
  const isPair =
    (typeof a === 'number' && typeof b === 'number') ||
    (typeof a === 'string' && typeof b === 'string');
  if (!isPair) return false;
  switch (operator) {
    case '>':
      return a > b;
    case '<':
      return a < b;
    case '>=':
      return a >= b;
    case '<=':
      return a <= b;
  }
}

/** Undefined when nobody can tell. */
function contains(whole: unknown, part: unknown): boolean | undefined {
  if (!isScalar(part)) return undefined;
  if (Array.isArray(whole)) return whole.includes(part);
  if (typeof whole === 'string' && typeof part === 'string') return whole.includes(part);
  return undefined;
}

function matches(operator: PolicyOperator, a: unknown, b: unknown): boolean {
  switch (operator) {
    case '=':
      return isScalar(a) && a === b;
    case '!=':
      return isScalar(a) && typeof a === typeof b && a !== b;
    case '>':
    case '<':
    case '>=':
    case '<=':
      return compare(operator, a, b);
    case 'in':
      return Array.isArray(b) && isScalar(a) && b.includes(a);
    case 'notIn':
      return Array.isArray(b) && isScalar(a) && !b.includes(a);
    case 'contains':
      return contains(a, b) === true;
    case 'notContains':
      return contains(a, b) === false;
    case 'containsAny':
      return Array.isArray(a) && Array.isArray(b) && b.some((item) => a.includes(item));
    case 'empty':
      return isMissing(a);
    case 'notEmpty':
      return !isMissing(a);
  }
}

/** An email is the same in any case, as in the lists. */
function fold(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(fold);
  return typeof value === 'string' ? value.toLowerCase() : value;
}

const isOfPerson = (value: PolicyRule['value'] | undefined): boolean =>
  isProperty(value) && value.context === 'user';

export function matchesPolicy({ combinator, rules }: Policy, values: PolicyValues): boolean {
  const valueOf = ({ context, property }: PolicyProperty): unknown =>
    Object.hasOwn(values[context], property) ? values[context][property] : undefined;
  const isMatch = ({ property, operator, value }: PolicyRule): boolean => {
    const read = isOfPerson(property) || isOfPerson(value) ? fold : (given: unknown) => given;
    const other = isProperty(value) ? valueOf(value) : value;
    return matches(operator, read(valueOf(property)), read(other));
  };
  return combinator === 'and' ? rules.every(isMatch) : rules.some(isMatch);
}
