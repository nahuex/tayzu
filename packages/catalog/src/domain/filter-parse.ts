/**
 * The checks of a filter that need no blueprint (005 design D6), in this
 * order: depth and unsafe keys, limits, shape.
 */
import {
  allowKeys,
  exceeded,
  invalid,
  isRecord,
  ownValue,
  type UnknownRecord,
} from './filter-checks.js';
import { isFilterOperator } from './filter-operators.js';
import type { Filter, ScorecardFilterRule } from './filter-types.js';
import { defaultCatalogLimits, type CatalogLimits } from './limits.js';
import { UNSAFE_KEYS } from './safe-parse.js';

/** The keys a path may name. Any other key is caller text. */
const KNOWN_KEYS: ReadonlySet<string> = new Set([
  'combinator',
  'rules',
  'property',
  'path',
  'fromBlueprint',
  'relation',
  'maxHops',
  'operator',
  'blueprint',
  'direction',
  'required',
  'value',
  'from',
  'to',
  'preset',
  'context',
  'scorecard',
  'scorecardRule',
]);

const LEVEL_OPERATORS: readonly unknown[] = ['=', '!=', 'in', 'notIn'];

/** The bytes that `maxBytes` leaves for the rest of the filter. */
interface Budget {
  left: number;
}

function spend(budget: Budget, bytes: number): void {
  budget.left -= bytes;
  if (budget.left < 0) exceeded('maxBytes');
}

/**
 * Copies JSON data into null-prototype objects. `depthLeft` bounds the
 * recursion. Below an unknown key, `path` stays at the object that holds it.
 *
 * `budget` stops the copy of a filter that cannot fit. It spends the least that
 * JSON can take: a byte per value, and one per character of a text or a key.
 * `checkLimits` measures the exact size.
 */
function copyJson(
  value: unknown,
  path: string,
  depthLeft: number,
  budget: Budget,
  pathIsKnown = true,
): unknown {
  spend(budget, typeof value === 'string' ? 1 + value.length : 1);
  if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) return value;
  if (typeof value !== 'object') invalid(path, 'Must be JSON data');
  if (depthLeft === 0) exceeded('maxDepth');

  if (Array.isArray(value)) {
    const items: unknown[] = [];
    for (const [index, item] of (value as unknown[]).entries()) {
      const itemPath = pathIsKnown ? `${path}/${String(index)}` : path;
      items.push(copyJson(item, itemPath, depthLeft - 1, budget, pathIsKnown));
    }
    return items;
  }

  const copy = Object.create(null) as UnknownRecord;
  for (const key of Object.keys(value)) {
    if (UNSAFE_KEYS.has(key)) invalid(path, 'Unsafe key');
    const item = (value as UnknownRecord)[key];
    // As in JSON, an undefined field is a missing one.
    if (item === undefined) continue;
    spend(budget, key.length);
    const isKnown = pathIsKnown && KNOWN_KEYS.has(key);
    copy[key] = copyJson(item, isKnown ? `${path}/${key}` : path, depthLeft - 1, budget, isKnown);
  }
  return copy;
}

function isGroup(rule: unknown): rule is UnknownRecord {
  return isRecord(rule) && ('rules' in rule || 'combinator' in rule);
}

/** A rule that costs a relation subquery. `$team` is one, and it has no path. */
function isRelationRule(rule: unknown): rule is UnknownRecord {
  return (
    isRecord(rule) &&
    !isGroup(rule) &&
    !isScorecardRule(rule) &&
    (rule['operator'] === 'relatedTo' ||
      'relation' in rule ||
      rule['property'] === '$team' ||
      isRecord(rule['property']))
  );
}

function isScorecardRule(rule: unknown): rule is UnknownRecord {
  return isRecord(rule) && !isGroup(rule) && 'scorecard' in rule;
}

/** Every rule of every group, with the depth of its group. The shape may still be wrong. */
function* rulesOf(group: object, depth = 1): Generator<{ rule: unknown; depth: number }> {
  const rules = 'rules' in group ? group.rules : undefined;
  if (!Array.isArray(rules)) return;
  for (const rule of rules as unknown[]) {
    yield { rule, depth };
    if (isGroup(rule)) yield* rulesOf(rule, depth + 1);
  }
}

function pathOf(rule: UnknownRecord): unknown[] {
  const property = rule['property'];
  const path = isRecord(property) ? property['path'] : undefined;
  return Array.isArray(path) ? path : [];
}

/** A wrong `maxHops` counts as one here, and the shape refuses it later. */
function hopsOf(step: unknown): number {
  const maxHops = isRecord(step) ? step['maxHops'] : undefined;
  return typeof maxHops === 'number' && Number.isInteger(maxHops) ? Math.max(1, maxHops) : 1;
}

function checkLimits(filter: UnknownRecord, limits: CatalogLimits['filter']): void {
  const items = [...rulesOf(filter)];
  if (items.some(({ rule, depth }) => isGroup(rule) && depth >= limits.maxDepth)) {
    exceeded('maxDepth');
  }
  if (new TextEncoder().encode(JSON.stringify(filter)).length > limits.maxBytes) {
    exceeded('maxBytes');
  }
  if (items.length > limits.maxRules) exceeded('maxRules');

  if (items.filter(({ rule }) => isScorecardRule(rule)).length > limits.maxScorecardRules) {
    exceeded('maxScorecardRules');
  }

  const relationRules = items.map(({ rule }) => rule).filter(isRelationRule);
  if (relationRules.length > limits.maxRelationRules) exceeded('maxRelationRules');

  const paths = relationRules.map(pathOf);
  if (paths.some((path) => path.length > limits.maxPathSteps)) exceeded('maxPathSteps');
  const hops = paths.flat().reduce<number>((total, step) => total + hopsOf(step), 0);
  if (hops > limits.maxHops) exceeded('maxHops');

  for (const { rule } of items) {
    const value = isRecord(rule) ? rule['value'] : undefined;
    const values: unknown[] = Array.isArray(value) ? value : [value];
    if (values.length > limits.maxListValues) exceeded('maxListValues');
    if (values.some((item) => typeof item === 'string' && item.length > limits.maxTextLength)) {
      exceeded('maxTextLength');
    }
  }
}

function checkText(record: UnknownRecord, key: string, path: string): void {
  if (typeof record[key] !== 'string') invalid(`${path}/${key}`, 'Must be a text');
}

function checkOperator(rule: UnknownRecord, path: string): void {
  if (!isFilterOperator(rule['operator'])) invalid(`${path}/operator`, 'Unknown operator');
}

function checkRelatedTo(rule: UnknownRecord, path: string): void {
  allowKeys(rule, ['operator', 'blueprint', 'value', 'direction', 'required'], path);
  checkText(rule, 'blueprint', path);
  const { direction, required } = rule;
  if (direction !== undefined && direction !== 'upstream' && direction !== 'downstream') {
    invalid(`${path}/direction`, 'Must be "upstream" or "downstream"');
  }
  if (required !== undefined && typeof required !== 'boolean') {
    invalid(`${path}/required`, 'Must be true or false');
  }
}

function checkStep(step: unknown, path: string): void {
  if (typeof step === 'string') return;
  if (!isRecord(step)) invalid(path, 'Must be a relation, or an object with one');
  allowKeys(step, ['relation', 'maxHops'], path);
  checkText(step, 'relation', path);
  const maxHops = step['maxHops'];
  if (maxHops !== undefined && !(Number.isInteger(maxHops) && Number(maxHops) >= 1)) {
    invalid(`${path}/maxHops`, 'Must be a whole number from 1');
  }
}

function checkPathRule(rule: UnknownRecord, property: UnknownRecord, path: string): void {
  allowKeys(rule, ['property', 'operator', 'value'], path);
  allowKeys(property, ['path', 'fromBlueprint'], `${path}/property`);
  if (rule['operator'] !== 'matchAny') invalid(`${path}/operator`, 'A path takes "matchAny"');
  if ('fromBlueprint' in property) checkText(property, 'fromBlueprint', `${path}/property`);

  const stepsPath = `${path}/property/path`;
  const steps = property['path'];
  if (!Array.isArray(steps) || steps.length === 0) {
    invalid(stepsPath, 'Must be a list with at least one step');
  }
  for (const [index, step] of steps.entries()) checkStep(step, `${stepsPath}/${String(index)}`);
  if (steps.filter((step) => isRecord(step) && 'maxHops' in step).length > 1) {
    invalid(stepsPath, 'Only one step can have "maxHops"');
  }
}

function checkScorecardRule(rule: UnknownRecord, path: string): void {
  allowKeys(rule, ['scorecard', 'scorecardRule', 'operator', 'value'], path);
  checkText(rule, 'scorecard', path);
  const isAboutRule = 'scorecardRule' in rule;
  if (isAboutRule) checkText(rule, 'scorecardRule', path);
  if (!(isAboutRule ? ['='] : LEVEL_OPERATORS).includes(rule['operator'])) {
    invalid(`${path}/operator`, 'A scorecard does not accept this operator');
  }
}

function checkRule(rule: unknown, path: string): void {
  if (!isRecord(rule)) invalid(path, 'Must be a condition or a group');
  if (isGroup(rule)) {
    checkGroup(rule, path);
  } else if (isScorecardRule(rule)) {
    checkScorecardRule(rule, path);
  } else if (rule['operator'] === 'relatedTo') {
    checkRelatedTo(rule, path);
  } else if ('relation' in rule) {
    allowKeys(rule, ['relation', 'operator', 'value'], path);
    checkText(rule, 'relation', path);
    checkOperator(rule, path);
  } else if (isRecord(rule['property'])) {
    checkPathRule(rule, rule['property'], path);
  } else if ('property' in rule) {
    allowKeys(rule, ['property', 'operator', 'value'], path);
    checkText(rule, 'property', path);
    checkOperator(rule, path);
  } else {
    invalid(path, 'Must name a property or a relation');
  }
}

function checkGroup(group: UnknownRecord, path: string): void {
  allowKeys(group, ['combinator', 'rules'], path);
  const combinator = ownValue(group, 'combinator');
  if (combinator !== 'and' && combinator !== 'or') {
    invalid(`${path}/combinator`, 'Must be "and" or "or"');
  }
  const rules = group['rules'];
  if (!Array.isArray(rules) || rules.length === 0) {
    invalid(`${path}/rules`, 'Must be a list with at least one rule');
  }
  for (const [index, rule] of rules.entries()) checkRule(rule, `${path}/rules/${String(index)}`);
}

/**
 * Checks an untrusted filter and returns a copy of it without prototypes.
 * Names and values are still to be checked, by `resolveFilter`.
 */
export function parseFilter(input: unknown, limits: CatalogLimits = defaultCatalogLimits): Filter {
  // A group and its list take two levels. The deepest rule adds four: itself,
  // a path object, its list and a step.
  const filter = copyJson(input, '', 2 * limits.filter.maxDepth + 4, {
    left: limits.filter.maxBytes,
  });
  if (!isRecord(filter)) invalid('', 'Must be an object');
  checkLimits(filter, limits.filter);
  checkGroup(filter, '');
  return filter as unknown as Filter;
}

/** The scorecards that a filter names, each one once (012 design D5). */
export function scorecardsOf(filter: Filter): string[] {
  const names = [...rulesOf(filter)]
    .filter(({ rule }) => isScorecardRule(rule))
    .map(({ rule }) => (rule as ScorecardFilterRule).scorecard);
  return [...new Set(names)];
}

/** The size of a filter, for telemetry. Groups are rules, the filter itself is not. */
export function countFilterRules(filter: Filter): { rules: number; relations: number } {
  const rules = [...rulesOf(filter)].map(({ rule }) => rule);
  return { rules: rules.length, relations: rules.filter(isRelationRule).length };
}
