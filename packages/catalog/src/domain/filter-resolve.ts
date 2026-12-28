/**
 * Checks every rule of a parsed filter against the blueprint, and turns it into
 * what the SQL compiler reads (005 design D1 to D4).
 */
import { allowKeys, invalid, isRecord, ownValue } from './filter-checks.js';
import { createClock, readDate, readDateRange, type Clock } from './filter-dates.js';
import { findField, operandOf, RELATION_OPERATORS, type ValueType } from './filter-operators.js';
import type {
  ContextValue,
  Filter,
  FilterBlueprint,
  FilterRule,
  FilterScorecard,
  PathRule,
  PlainValue,
  PropertyRule,
  RelatedToRule,
  RelationRule,
  ResolvedGroup,
  ResolvedPath,
  ResolvedProperty,
  ResolvedRelatedTo,
  ResolvedRelation,
  ResolvedRule,
  ResolvedScorecardLevel,
  ResolvedScorecardRule,
  ScorecardFilterRule,
} from './filter-types.js';
import { BLUEPRINT_IDENTIFIER_PATTERN, SCORECARD_IDENTIFIER_PATTERN } from './identifiers.js';

export interface ResolveFilterOptions {
  blueprint: FilterBlueprint;
  /** Finds another blueprint of the tenant. */
  blueprints: (identifier: string) => FilterBlueprint | undefined;
  /** Finds a scorecard of `blueprint`. Without it, a filter cannot name one. */
  scorecards?: (identifier: string) => FilterScorecard | undefined;
  now: Date;
  /** An IANA name. UTC without it. */
  timeZone?: string;
}

interface Scope {
  blueprint: FilterBlueprint;
  find: (identifier: string) => FilterBlueprint | undefined;
  findScorecard: (identifier: string) => FilterScorecard | undefined;
  clock: Clock;
}

type ContextName = ContextValue['context'];

/** The contextual value that means entities of this blueprint. */
const CONTEXT_OF_BLUEPRINT: Readonly<Record<string, ContextName>> = {
  _user: 'user',
  _team: 'userTeams',
};

/** The contextual value that a relation to `blueprint` accepts, if any. */
export function contextOfTarget(blueprint: string): ContextName | undefined {
  return ownValue(CONTEXT_OF_BLUEPRINT, blueprint);
}

/** Port's other way to write the teams of the caller. */
const MY_TEAMS = 'My Teams';

/** PostgreSQL stores neither a NUL character nor half of a surrogate pair. */
function readText(value: unknown, path: string): string {
  if (typeof value !== 'string') invalid(path, 'Must be a text');
  if (value.includes('\0') || /\p{Surrogate}/u.test(value)) {
    invalid(path, 'Has a character that cannot be stored');
  }
  return value.normalize('NFC');
}

function readPlain(type: Exclude<ValueType, 'date'>, value: unknown, path: string): PlainValue {
  switch (type) {
    case 'text':
      return readText(value, path);
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) invalid(path, 'Must be a number');
      return value;
    case 'boolean':
      if (typeof value !== 'boolean') invalid(path, 'Must be true or false');
      return value;
  }
}

function readList<T>(value: unknown, path: string, read: (item: unknown, path: string) => T): T[] {
  if (!Array.isArray(value) || value.length === 0) {
    invalid(path, 'Must be a list with at least one value');
  }
  return value.map((item: unknown, index) => read(item, `${path}/${String(index)}`));
}

/** The contextual value, or `undefined` when `value` is an ordinary one. */
function readContext(
  value: unknown,
  path: string,
  accepted: ContextName | undefined,
): ContextValue | undefined {
  if (!isRecord(value) || !('context' in value)) return undefined;
  allowKeys(value, ['context', 'property'], path);
  if (value['property'] !== '$identifier') {
    invalid(`${path}/property`, 'Only "$identifier" is supported');
  }
  if (accepted === undefined || value['context'] !== accepted) {
    invalid(`${path}/context`, 'Unknown context, or one that does not fit here');
  }
  return { context: accepted };
}

function resolveProperty(rule: PropertyRule, path: string, scope: Scope): ResolvedProperty {
  const found = findField(scope.blueprint, rule.property);
  if (found === undefined) invalid(`${path}/property`, 'Unknown property');
  const { operator, value } = rule;
  if (!found.operators.includes(operator)) {
    invalid(`${path}/operator`, 'The property does not accept this operator');
  }

  const { field, valueType, context } = found;
  const resolved: ResolvedProperty = { kind: 'property', field, operator };
  const valuePath = `${path}/value`;
  const operand = operandOf(operator);
  if (operand === 'none' || valueType === undefined) {
    rejectValue(value, valuePath);
    return resolved;
  }
  if (operand === 'range') {
    return { ...resolved, value: readDateRange(value, valuePath, scope.clock) };
  }
  if (context === 'userTeams' && isMyTeams(value)) return { ...resolved, value: { context } };

  const contextual = readContext(value, valuePath, context);
  if (contextual) return { ...resolved, value: contextual };
  if (valueType === 'date') return { ...resolved, value: readDate(value, valuePath) };
  return {
    ...resolved,
    value:
      operand === 'many'
        ? readList(value, valuePath, (item, itemPath) => readPlain(valueType, item, itemPath))
        : readPlain(valueType, value, valuePath),
  };
}

function rejectValue(value: unknown, path: string): void {
  if (value !== undefined) invalid(path, 'This operator takes no value');
}

function isMyTeams(value: unknown): boolean {
  return Array.isArray(value) && value.length === 1 && value[0] === MY_TEAMS;
}

function resolveRelation(rule: RelationRule, path: string, scope: Scope): ResolvedRelation {
  const { relation, operator, value } = rule;
  const definition = ownValue(scope.blueprint.relations, relation);
  if (definition === undefined) invalid(`${path}/relation`, 'Unknown relation');
  if (!RELATION_OPERATORS.includes(operator)) {
    invalid(`${path}/operator`, 'A relation does not accept this operator');
  }

  const resolved: ResolvedRelation = { kind: 'relation', relation, operator };
  const valuePath = `${path}/value`;
  const operand = operandOf(operator);
  if (operand === 'none') {
    rejectValue(value, valuePath);
    return resolved;
  }
  return {
    ...resolved,
    value:
      readContext(value, valuePath, contextOfTarget(definition.target)) ??
      (operand === 'many' ? readList(value, valuePath, readText) : readText(value, valuePath)),
  };
}

/** The entities of `blueprint` that `relatedTo` and `matchAny` look for: one, a list or the caller. */
function readTargets(value: unknown, path: string, blueprint: string): string[] | ContextValue {
  const contextual = readContext(value, path, contextOfTarget(blueprint));
  if (contextual) return contextual;
  return Array.isArray(value) ? readList(value, path, readText) : [readText(value, path)];
}

function resolveRelatedTo(rule: RelatedToRule, path: string, scope: Scope): ResolvedRelatedTo {
  const { blueprint, value, direction, required } = rule;
  if (scope.find(blueprint) === undefined) invalid(`${path}/blueprint`, 'Unknown blueprint');
  return {
    kind: 'relatedTo',
    blueprint,
    values: readTargets(value, `${path}/value`, blueprint),
    ...(direction === undefined ? {} : { direction }),
    ...(required === undefined ? {} : { required }),
  };
}

function resolvePath(rule: PathRule, path: string, scope: Scope): ResolvedPath {
  const { path: written, fromBlueprint } = rule.property;
  const stepsPath = `${path}/property/path`;
  const start = fromBlueprint === undefined ? scope.blueprint : scope.find(fromBlueprint);
  if (start === undefined) invalid(`${path}/property/fromBlueprint`, 'Unknown blueprint');

  const steps: ResolvedPath['steps'] = [];
  let end = start.identifier;
  for (const [index, item] of written.entries()) {
    const stepPath = `${stepsPath}/${String(index)}`;
    const step = typeof item === 'string' ? { relation: item } : item;
    const current = index === 0 ? start : scope.find(end);
    const definition = current && ownValue(current.relations, step.relation);
    if (current === undefined || definition === undefined) {
      invalid(stepPath, 'Not a relation of the blueprint that the path has reached');
    }
    if (step.maxHops !== undefined && definition.target !== current.identifier) {
      invalid(`${stepPath}/maxHops`, 'Needs a relation from a blueprint to itself');
    }
    steps.push({ relation: step.relation, maxHops: step.maxHops ?? 1 });
    end = definition.target;
  }

  // With `fromBlueprint` the values are where the path starts, and the results where it ends.
  if (fromBlueprint !== undefined && end !== scope.blueprint.identifier) {
    invalid(stepsPath, 'Must end in the blueprint that is filtered');
  }
  return {
    kind: 'path',
    ...(fromBlueprint === undefined ? {} : { from: fromBlueprint }),
    steps,
    values: readTargets(rule.value, `${path}/value`, fromBlueprint ?? end),
  };
}

function resolveScorecardRule(
  rule: ScorecardFilterRule,
  path: string,
  scope: Scope,
): ResolvedScorecardLevel | ResolvedScorecardRule {
  const { scorecard, scorecardRule, operator, value } = rule;
  const valuePath = `${path}/value`;
  const found = scope.findScorecard(scorecard);
  if (found === undefined) invalid(`${path}/scorecard`, 'Unknown scorecard');

  if (scorecardRule !== undefined) {
    if (found.rules?.every(({ identifier }) => identifier !== scorecardRule)) {
      invalid(`${path}/scorecardRule`, 'Unknown rule');
    }
    if (typeof value !== 'boolean') invalid(valuePath, 'Must be true or false');
    return { kind: 'scorecardRule', scorecard, rule: scorecardRule, passed: value };
  }

  const readLevel = (item: unknown, itemPath: string): number => {
    const title = readText(item, itemPath);
    const index = found.levels.findIndex((level) => level.title === title);
    if (index === -1) invalid(itemPath, 'Unknown level');
    return index;
  };
  const levels =
    operandOf(operator) === 'many'
      ? readList(value, valuePath, readLevel)
      : [readLevel(value, valuePath)];
  return { kind: 'scorecard', scorecard, operator, levels };
}

function resolveRule(rule: FilterRule, path: string, scope: Scope): ResolvedRule {
  if ('rules' in rule) return resolveGroup(rule, path, scope);
  if ('scorecard' in rule) return resolveScorecardRule(rule, path, scope);
  if (rule.operator === 'relatedTo') return resolveRelatedTo(rule, path, scope);
  if (rule.operator === 'matchAny') return resolvePath(rule, path, scope);
  if ('relation' in rule) return resolveRelation(rule, path, scope);
  return resolveProperty(rule, path, scope);
}

function resolveGroup(group: Filter, path: string, scope: Scope): ResolvedGroup {
  return {
    kind: 'group',
    combinator: group.combinator,
    rules: group.rules.map((rule, index) =>
      resolveRule(rule, `${path}/rules/${String(index)}`, scope),
    ),
  };
}

/** Checks a parsed filter against `options.blueprint`. */
export function resolveFilter(filter: Filter, options: ResolveFilterOptions): ResolvedGroup {
  const { blueprint, blueprints, scorecards, now, timeZone } = options;
  return resolveGroup(filter, '', {
    blueprint,
    // `blueprints` may read the database, so it only gets well-formed identifiers.
    find: (identifier) => {
      if (identifier === blueprint.identifier) return blueprint;
      return BLUEPRINT_IDENTIFIER_PATTERN.test(identifier) ? blueprints(identifier) : undefined;
    },
    findScorecard: (identifier) =>
      SCORECARD_IDENTIFIER_PATTERN.test(identifier) ? scorecards?.(identifier) : undefined,
    clock: createClock(now, timeZone),
  });
}
