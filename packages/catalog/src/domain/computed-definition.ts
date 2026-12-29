/**
 * The properties that Tayzu works out, as somebody wrote them (011 design D2): mirrors, calculations
 * and aggregations, with the JSON of Port. What they point at is checked in `computed-resolve.ts`.
 */
import { readJqSource, type JqSource } from '@tayzu/expressions';

import {
  invalidField,
  isIconName,
  isRecord,
  limitExceeded,
  parseObject,
} from './customization-document.js';
import { withIssuePaths } from './errors.js';
import { parseFilter } from './filter-parse.js';
import type { Combinator, PropertyRule, RelationRule } from './filter-types.js';
import {
  BLUEPRINT_IDENTIFIER_PATTERN,
  parsePropertyIdentifier,
  parseRelationIdentifier,
} from './identifiers.js';
import type { CatalogLimits } from './limits.js';
import { parseLocalizedText, type LocalizedText } from './localized-text.js';
import {
  ENUM_COLORS,
  STRING_FORMATS,
  type EnumColor,
  type EnumColors,
  type StringFormat,
} from './property-schema.js';

export const COMPUTED_KINDS = [
  'mirrorProperties',
  'calculationProperties',
  'aggregationProperties',
] as const;
export type ComputedList = (typeof COMPUTED_KINDS)[number];

/** Types, and no interfaces, because the contract gives them as records. */
type Labels = {
  title: LocalizedText;
  icon?: string;
};

export type MirrorDefinition = Labels & {
  /** Relations, and what is read at the end, with dots: `system.domain.$title`. */
  path: string;
};

export type CalculationType = 'string' | 'number' | 'boolean' | 'array' | 'object';

export type CalculationDefinition = Labels & {
  type: CalculationType;
  format?: StringFormat;
  items?: { type: 'string' | 'number' | 'boolean' };
  /** A jq expression. */
  calculation: string;
  colorized?: boolean;
  colors?: EnumColors;
};

export type Period = 'hour' | 'day' | 'week' | 'month';

export type CalculationSpec =
  | { calculationBy: 'entities'; func: 'count' }
  | { calculationBy: 'entities'; func: 'average'; averageOf: Period; measureTimeBy: string }
  | { calculationBy: 'property'; func: 'sum' | 'min' | 'max' | 'median'; property: string }
  | { calculationBy: 'property'; func: 'average'; property: string; averageOf: 'total' }
  | {
      calculationBy: 'property';
      func: 'average';
      property: string;
      averageOf: Period;
      measureTimeBy: string;
    };

export interface AggregationQuery {
  combinator: Combinator;
  rules: (PropertyRule | RelationRule)[];
}

export interface AggregationPath {
  path: string[];
  /** The target. Without it, the path starts at the blueprint of the property. */
  fromBlueprint?: string;
}

export type AggregationDefinition = Labels & {
  target: string;
  calculationSpec: CalculationSpec;
  query?: AggregationQuery;
  /** Always one. A list, as in Port. */
  pathFilter?: [AggregationPath];
};

export interface ComputedDefinitions {
  mirrorProperties: Record<string, MirrorDefinition>;
  calculationProperties: Record<string, CalculationDefinition>;
  aggregationProperties: Record<string, AggregationDefinition>;
}

/** The meta-properties that a mirror can show. An author is left out: it can be an email. */
export const MIRRORED_META = [
  '$identifier',
  '$title',
  '$team',
  '$createdAt',
  '$updatedAt',
] as const;

const PERIODS: readonly unknown[] = ['hour', 'day', 'week', 'month'] satisfies Period[];
const CALCULATION_TYPES: readonly unknown[] = [
  'string',
  'number',
  'boolean',
  'array',
  'object',
] satisfies CalculationType[];
const ITEM_TYPES: readonly unknown[] = ['string', 'number', 'boolean'];
/** Port's, that Tayzu does not have. */
const FORMATS_NOT_HERE: readonly unknown[] = ['user', 'team', 'ipv6'];

const DATE_OF_CREATION = '$createdAt';

function exceeded(limit: keyof CatalogLimits['computed']): never {
  limitExceeded(`computed.${limit}`, 'Blueprint definition exceeds a limit');
}

const newRecord = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;

function readText(value: unknown, path: string): string {
  if (typeof value !== 'string' || value === '') invalidField(path, 'Must be a text');
  return value;
}

/** Port has one text, and Tayzu one for each language. */
function parseLabels(
  { title, icon }: Record<string, unknown>,
  path: string,
  limits: CatalogLimits,
): Labels {
  const written = typeof title === 'string' ? { en: title } : title;
  const labels: Labels = {
    title: parseLocalizedText(written, `${path}/title`, limits.localizedText.title.maxLength),
  };
  if (icon === undefined) return labels;
  if (!isIconName(icon, limits.icon.maxLength)) invalidField(`${path}/icon`, 'Must be an icon');
  return { ...labels, icon };
}

/** The relations of a mirror, and what it reads at the end. */
export function splitPath(path: string): { steps: string[]; end: string } {
  const steps = path.split('.');
  return { end: steps.pop() ?? '', steps };
}

function parseMirror(value: unknown, path: string, limits: CatalogLimits): MirrorDefinition {
  const definition = parseObject(value, path, ['title', 'icon', 'path']);
  const written = readText(definition['path'], `${path}/path`);
  const { steps, end } = splitPath(written);
  if (steps.length === 0) {
    invalidField(`${path}/path`, 'Must have a relation and then what is read, with a dot between');
  }
  if (steps.length > limits.computed.maxPathSteps) exceeded('maxPathSteps');
  for (const step of steps) parseRelationIdentifier(step, `${path}/path`);
  if (end.startsWith('$')) {
    if (!(MIRRORED_META as readonly string[]).includes(end)) {
      invalidField(`${path}/path`, `Of the meta-properties, only ${MIRRORED_META.join(', ')}`);
    }
  } else {
    parsePropertyIdentifier(end.replace(/^status:/, ''), `${path}/path`);
  }
  return { ...parseLabels(definition, path, limits), path: written };
}

function parseColors(value: unknown, path: string): EnumColors {
  if (!isRecord(value)) invalidField(path, 'Must be an object');
  const colors = newRecord<EnumColor>();
  for (const [key, color] of Object.entries(value)) {
    const known = ENUM_COLORS.find((name) => name === color);
    // At the object: a key is a value of the tenant.
    if (known === undefined) invalidField(path, `Must be one of ${ENUM_COLORS.join(', ')}`);
    colors[key] = known;
  }
  return colors;
}

/** The token after `.properties` at `index`, without a `?` between them. */
function nameAfter(tokens: readonly string[], index: number): string | undefined {
  let at = index + 1;
  if (tokens[at] === '?') at += 1;
  const [first] = tokens.slice(at);
  if (first === undefined) return undefined;
  if (/^\.[A-Za-z_]/.test(first)) return first.slice(1);
  if (first === '.') at += 1;
  if (tokens[at] === '[') at += 1;
  const [quote, name, end] = tokens.slice(at, at + 3);
  return quote === '"' && end === '"' ? name : undefined;
}

function namesIn(source: JqSource): Set<string> {
  const names = new Set<string>();
  for (const [index, token] of source.tokens.entries()) {
    if (token !== '.properties') continue;
    const name = nameAfter(source.tokens, index);
    if (name !== undefined) names.add(name);
  }
  return names;
}

/** The properties that an expression reads as `.properties.name` or `.properties["name"]`. */
export function namedInputs(expression: string): Set<string> {
  return namesIn(readJqSource(expression));
}

/** Whether its result can change with no change of the entity. */
export function usesTime(expression: string): boolean {
  let isText = false;
  // Each open interpolation, as how many parentheses it has open.
  const interpolations: number[] = [];
  for (const token of readJqSource(expression).tokens) {
    if (isText) {
      if (token === '"') isText = false;
      else if (token === String.raw`\(`) {
        interpolations.push(0);
        isText = false;
      }
      continue;
    }
    if (token === 'now') return true;
    if (token === '"') isText = true;
    const open = interpolations.at(-1);
    if (open === undefined) continue;
    if (token === '(') interpolations[interpolations.length - 1] = open + 1;
    if (token !== ')') continue;
    if (open > 0) interpolations[interpolations.length - 1] = open - 1;
    else {
      interpolations.pop();
      isText = true;
    }
  }
  return false;
}

/** jq itself compiles it afterwards, out of any transaction. */
function parseExpression(value: unknown, path: string, limits: CatalogLimits): string {
  const expression = readText(value, path);
  if (expression.length > limits.computed.maxExpressionLength) exceeded('maxExpressionLength');
  const { usesForbiddenName, contained } = readJqSource(expression);
  if (usesForbiddenName) {
    invalidField(path, 'Uses a function that reaches outside the entity');
  }
  if (!contained) invalidField(path, 'Does not close everything that it opens');
  return expression;
}

function parseCalculation(
  value: unknown,
  path: string,
  limits: CatalogLimits,
): CalculationDefinition {
  if (isRecord(value) && 'spec' in value) {
    invalidField(`${path}/spec`, 'A calculation that shows a page is not supported yet');
  }
  const { type, format, items, calculation, colorized, colors, ...labels } = parseObject(
    value,
    path,
    ['title', 'icon', 'type', 'format', 'items', 'calculation', 'colorized', 'colors'],
  );
  if (!CALCULATION_TYPES.includes(type)) invalidField(`${path}/type`, 'Unknown type');

  const definition: CalculationDefinition = {
    ...parseLabels(labels, path, limits),
    type: type as CalculationType,
    calculation: parseExpression(calculation, `${path}/calculation`, limits),
  };
  if (format !== undefined) {
    if (FORMATS_NOT_HERE.includes(format)) {
      invalidField(`${path}/format`, 'The formats "user", "team" and "ipv6" are not supported');
    }
    // Nothing would happen when one that Tayzu works out ends.
    const isKnown = typeof format === 'string' && STRING_FORMATS.has(format) && format !== 'timer';
    if (type !== 'string' || !isKnown) {
      invalidField(`${path}/format`, 'Unknown format, or one that does not fit the type');
    }
    definition.format = format as StringFormat;
  }
  if (type === 'array') {
    const item =
      items === undefined ? 'string' : parseObject(items, `${path}/items`, ['type']).type;
    if (!ITEM_TYPES.includes(item)) invalidField(`${path}/items/type`, 'Unknown type');
    definition.items = { type: item as 'string' };
  } else if (items !== undefined) {
    invalidField(`${path}/items`, 'Only for the type "array"');
  }
  if (colorized !== undefined) {
    if (typeof colorized !== 'boolean') invalidField(`${path}/colorized`, 'Must be true or false');
    definition.colorized = colorized;
  }
  if (colors !== undefined) definition.colors = parseColors(colors, `${path}/colors`);
  return definition;
}

function parsePeriod<Extra>(value: unknown, path: string, extra: readonly Extra[]): Period | Extra {
  const isKnown = PERIODS.includes(value) || (extra as readonly unknown[]).includes(value);
  if (!isKnown) invalidField(path, 'Unknown period');
  return value as Period | Extra;
}

function parseSpec(value: unknown, path: string): CalculationSpec {
  if (!isRecord(value)) invalidField(path, 'Must be an object');
  const { calculationBy: kind, func } = value;
  if (func === 'countDistinct') invalidField(`${path}/func`, '"countDistinct" is not supported');
  const timed = ['averageOf', 'measureTimeBy'];
  const readTime = (written: unknown) =>
    written === undefined ? DATE_OF_CREATION : readText(written, `${path}/measureTimeBy`);

  if (kind === 'entities') {
    if (func === 'count') {
      parseObject(value, path, ['calculationBy', 'func']);
      return { calculationBy: kind, func };
    }
    if (func !== 'average') invalidField(`${path}/func`, 'Of entities, "count" or "average"');
    const { averageOf, measureTimeBy } = parseObject(value, path, [
      'calculationBy',
      'func',
      ...timed,
    ]);
    return {
      calculationBy: kind,
      func,
      averageOf: parsePeriod(averageOf, `${path}/averageOf`, []),
      measureTimeBy: readTime(measureTimeBy),
    };
  }
  if (kind !== 'property')
    invalidField(`${path}/calculationBy`, 'Must be "entities" or "property"');
  if (func === 'average') {
    const {
      property,
      averageOf = 'total',
      measureTimeBy,
    } = parseObject(value, path, ['calculationBy', 'func', 'property', ...timed]);
    const period = parsePeriod(averageOf, `${path}/averageOf`, ['total'] as const);
    const own = {
      calculationBy: kind as 'property',
      func: func as 'average',
      property: readText(property, `${path}/property`),
    };
    if (period !== 'total') {
      return { ...own, averageOf: period, measureTimeBy: readTime(measureTimeBy) };
    }
    if (measureTimeBy !== undefined) {
      invalidField(`${path}/measureTimeBy`, 'Only for an average of a period');
    }
    return { ...own, averageOf: period };
  }
  if (func !== 'sum' && func !== 'min' && func !== 'max' && func !== 'median') {
    invalidField(`${path}/func`, 'Unknown function');
  }
  const { property } = parseObject(value, path, ['calculationBy', 'func', 'property']);
  return { calculationBy: kind, func, property: readText(property, `${path}/property`) };
}

/** As the query of a rule of a scorecard: conditions on the target itself. */
function parseQuery(value: unknown, path: string, limits: CatalogLimits): AggregationQuery {
  const { rules } = parseObject(value, path, ['combinator', 'rules']);
  const written: unknown[] = Array.isArray(rules) ? rules : [];
  const { maxQueryRules } = limits.computed;
  if (written.length > maxQueryRules) exceeded('maxQueryRules');
  for (const [index, rule] of written.entries()) {
    const isPlain =
      isRecord(rule) &&
      !['rules', 'combinator', 'scorecard'].some((key) => key in rule) &&
      !isRecord(rule['property']) &&
      rule['operator'] !== 'relatedTo';
    if (!isPlain) {
      invalidField(
        `${path}/rules/${String(index)}`,
        'Must be a condition on a property or a relation of the target itself',
      );
    }
  }
  const filter = { ...limits.filter, maxRules: maxQueryRules, maxRelationRules: maxQueryRules };
  const parsed = withIssuePaths(
    (own) => `${path}${own}`,
    () => parseFilter(value, { ...limits, filter }),
  );
  return { combinator: parsed.combinator, rules: parsed.rules as AggregationQuery['rules'] };
}

function parsePathFilter(
  value: unknown,
  path: string,
  target: string,
  limits: CatalogLimits,
): [AggregationPath] {
  if (!Array.isArray(value) || value.length !== 1) {
    invalidField(path, 'Must be a list with one path: several are not supported');
  }
  const { path: steps, fromBlueprint } = parseObject(value[0], `${path}/0`, [
    'path',
    'fromBlueprint',
  ]);
  const stepsPath = `${path}/0/path`;
  if (!Array.isArray(steps) || steps.length === 0) {
    invalidField(stepsPath, 'Must be a list with at least one relation');
  }
  if (steps.length > limits.computed.maxPathSteps) exceeded('maxPathSteps');
  const relations = steps.map((step: unknown, index) =>
    parseRelationIdentifier(step, `${stepsPath}/${String(index)}`),
  );
  if (fromBlueprint === undefined) return [{ path: relations }];
  if (fromBlueprint !== target) {
    invalidField(`${path}/0/fromBlueprint`, 'Must be the target, or leave it out');
  }
  return [{ path: relations, fromBlueprint: target }];
}

function parseAggregation(
  value: unknown,
  path: string,
  limits: CatalogLimits,
): AggregationDefinition {
  const { target, calculationSpec, query, pathFilter, ...labels } = parseObject(value, path, [
    'title',
    'icon',
    'target',
    'calculationSpec',
    'query',
    'pathFilter',
  ]);
  if (typeof target !== 'string' || !BLUEPRINT_IDENTIFIER_PATTERN.test(target)) {
    invalidField(`${path}/target`, 'Must be a blueprint');
  }
  return {
    ...parseLabels(labels, path, limits),
    target,
    calculationSpec: parseSpec(calculationSpec, `${path}/calculationSpec`),
    ...(query === undefined ? {} : { query: parseQuery(query, `${path}/query`, limits) }),
    ...(pathFilter === undefined
      ? {}
      : { pathFilter: parsePathFilter(pathFilter, `${path}/pathFilter`, target, limits) }),
  };
}

const LIMITS = {
  mirrorProperties: 'maxMirrors',
  calculationProperties: 'maxCalculations',
  aggregationProperties: 'maxAggregations',
} as const satisfies Record<ComputedList, keyof CatalogLimits['computed']>;

/** As it is stored: `jsonb` does not keep the order of the keys of an object, and it does of a list. */
export function storeComputedDefinitions(definitions: ComputedDefinitions): unknown {
  return Object.fromEntries(
    COMPUTED_KINDS.map((list) => [list, Object.entries(definitions[list])]),
  );
}

/** What `storeComputedDefinitions` gave. */
export function readComputedDefinitions(stored: unknown): ComputedDefinitions | undefined {
  if (stored === null || stored === undefined) return undefined;
  const lists = stored as Record<ComputedList, [string, never][]>;
  const read = (list: ComputedList) => Object.fromEntries(lists[list]);
  return {
    mirrorProperties: read('mirrorProperties'),
    calculationProperties: read('calculationProperties'),
    aggregationProperties: read('aggregationProperties'),
  };
}

/** The names of every property that Tayzu works out. */
export function computedNames(definitions: ComputedDefinitions | undefined): string[] {
  return definitions === undefined
    ? []
    : COMPUTED_KINDS.flatMap((list) => Object.keys(definitions[list]));
}

/**
 * The three lists of the input of a blueprint, or `undefined` when it has none. `taken` has the
 * names of its properties and relations.
 */
export function parseComputedDefinitions(
  input: Record<string, unknown>,
  { taken, limits }: { readonly taken: ReadonlySet<string>; readonly limits: CatalogLimits },
): ComputedDefinitions | undefined {
  const lists = COMPUTED_KINDS.map((list) => {
    const value = input[list];
    if (value !== undefined && !isRecord(value)) invalidField(`/${list}`, 'Must be an object');
    const entries = Object.entries(value ?? {});
    if (entries.length > limits.computed[LIMITS[list]]) exceeded(LIMITS[list]);
    return { list, entries };
  });

  const names = new Set(taken);
  /** Checks the names first, because an expression must not use the ones of other calculations. */
  for (const { list, entries } of lists) {
    for (const [name] of entries) {
      parsePropertyIdentifier(name, `/${list}/${name}`);
      if (names.has(name)) invalidField(`/${list}/${name}`, 'Another property has this name');
      names.add(name);
    }
  }
  if (lists.every(({ entries }) => entries.length === 0)) return undefined;

  const parseList = <T>(
    list: ComputedList,
    parse: (value: unknown, path: string, limits: CatalogLimits) => T,
  ): Record<string, T> => {
    const parsed = newRecord<T>();
    for (const [name, value] of Object.entries(input[list] ?? {})) {
      parsed[name] = parse(value, `/${list}/${name}`, limits);
    }
    return parsed;
  };
  const calculationProperties = parseList('calculationProperties', parseCalculation);
  for (const [name, { calculation }] of Object.entries(calculationProperties)) {
    if ([...namedInputs(calculation)].some((used) => Object.hasOwn(calculationProperties, used))) {
      invalidField(
        `/calculationProperties/${name}/calculation`,
        'Cannot use another calculation of the same blueprint',
      );
    }
  }
  return {
    mirrorProperties: parseList('mirrorProperties', parseMirror),
    calculationProperties,
    aggregationProperties: parseList('aggregationProperties', parseAggregation),
  };
}
