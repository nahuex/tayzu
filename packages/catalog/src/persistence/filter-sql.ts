/**
 * Turns a checked filter into one SQL condition on `catalog_entity` (005 design
 * D6). Every name and value is a bind parameter, and the operators come from the
 * tables below.
 *
 * A rule is true or false, never null. A negative operator is the `not` of its
 * positive one, so it also matches an entity without a value (D2).
 */
import { sql, type SQL } from 'drizzle-orm';

import { planOf, type ComputedProperty } from '../domain/computed-resolve.js';
import type { FilterOperator } from '../domain/filter-operators.js';
import type {
  ContextValue,
  PlainValue,
  ResolvedField,
  ResolvedGroup,
  ResolvedProperty,
  ResolvedRule,
  ResolvedScorecardLevel,
  ResolvedScorecardRule,
} from '../domain/filter-types.js';
import { OWNER_TEAM_RELATION } from '../domain/identifiers.js';
import type { ResolvedScorecard } from '../domain/scorecard.js';
import {
  ofEntity,
  pathSet,
  relatedToSet,
  listedRelationSet,
  relationSet,
  type RelationScope,
} from './filter-relations-sql.js';
import { type ComputedScope, valuesOf } from './computed-sql.js';
import { catalogEntity } from './schema.js';
import { hasLevel, hasPassed, type CompiledScorecard } from './scorecard-sql.js';
import { storedInstant } from './stored-instant-sql.js';

/** Who is asking, from the trusted context. Only a person has a `userIdentifier`. */
export interface FilterCaller {
  readonly actorId: string;
  readonly userIdentifier?: string;
  readonly teams: readonly string[];
}

export interface CompileFilterOptions extends RelationScope {
  readonly caller: FilterCaller;
  /** Whether a relation counts only when the caller may list what it points at (011 design D5). */
  readonly areTargetsListed?: boolean;
  /**
   * The ids of the entities that the filter is about, when they are few: only their values are worked
   * out. Without it, those of the whole blueprint (011 design D3).
   */
  readonly among?: SQL | undefined;
  /** Those that the filter names (012 design D5). */
  readonly scorecards?: ReadonlyMap<string, ResolvedScorecard>;
}

export interface CompileScorecardOptions {
  readonly tenantId: string;
  /** For a few entities: looks a relation up from each one, and not as a set (012 design D2). */
  readonly fromEntity?: boolean;
  /** As in a filter. */
  readonly among?: SQL | undefined;
}

type ScorecardRule = ResolvedScorecardLevel | ResolvedScorecardRule;
type Rule = Exclude<ResolvedRule, ResolvedGroup | ScorecardRule>;
type Value = ResolvedProperty['value'];
type MetaName = Extract<ResolvedField, { source: 'meta' }>['name'];

const NEGATED: Partial<Record<FilterOperator, FilterOperator>> = {
  '!=': '=',
  notIn: 'in',
  doesNotContains: 'contains',
  doesNotBeginsWith: 'beginsWith',
  doesNotEndsWith: 'endsWith',
  notBetween: 'between',
  isEmpty: 'isNotEmpty',
};

const COMPARISONS: Partial<Record<FilterOperator, SQL>> = {
  '=': sql`=`,
  '>': sql`>`,
  '>=': sql`>=`,
  '<': sql`<`,
  '<=': sql`<=`,
};

const JSON_TYPES = {
  text: 'string',
  number: 'number',
  boolean: 'boolean',
  date: 'string',
  list: 'array',
  object: 'object',
} as const;

const META_COLUMNS = {
  identifier: catalogEntity.identifier,
  title: catalogEntity.title,
  createdAt: catalogEntity.createdAt,
  updatedAt: catalogEntity.updatedAt,
  createdBy: catalogEntity.createdById,
  updatedBy: catalogEntity.updatedById,
} as const satisfies Record<Exclude<MetaName, 'team'>, unknown>;

/** The parser refuses these first. The message has no value and no name in it. */
function unsupported(): never {
  throw new Error('Unsupported filter rule');
}

function listOf(value: Value): PlainValue[] {
  if (Array.isArray(value)) return value;
  return value === undefined || typeof value === 'object' ? unsupported() : [value];
}

const textsOf = (value: Value): string[] => listOf(value).map(String);

const textArray = (value: Value): SQL => sql`${sql.param(textsOf(value))}::text[]`;

const jsonArray = (value: Value): SQL =>
  sql`${sql.param(listOf(value).map((item) => JSON.stringify(item)))}::jsonb[]`;

function comparison(operator: FilterOperator): SQL {
  return COMPARISONS[operator] ?? unsupported();
}

/** Ignores letter case. Not `like`, where `%` and `_` in the value would be patterns. */
function searchText(text: SQL, operator: FilterOperator, value: Value): SQL {
  const [searched] = textsOf(value);
  const lower = sql`lower(${searched}::text)`;
  switch (operator) {
    case 'contains':
      return sql`strpos(lower(${text}), ${lower}) > 0`;
    case 'beginsWith':
      return sql`starts_with(lower(${text}), ${lower})`;
    case 'endsWith':
      return sql`right(lower(${text}), length(${lower})) = ${lower}`;
    default:
      return unsupported();
  }
}

function compareInstant(instant: SQL, operator: FilterOperator, value: Value): SQL {
  const bind = (date: Date) => sql`${date.toISOString()}::timestamptz`;
  if (value instanceof Date) return sql`${instant} ${comparison(operator)} ${bind(value)}`;
  if (operator !== 'between' || typeof value !== 'object' || !('from' in value)) {
    return unsupported();
  }
  const end = value.toInclusive ? sql`<=` : sql`<`;
  return sql`${instant} >= ${bind(value.from)} and ${instant} ${end} ${bind(value.to)}`;
}

function matchMeta(name: MetaName, operator: FilterOperator, value: Value): SQL {
  if (name === 'team') return unsupported();
  const column = sql`${META_COLUMNS[name]}`;
  if (name === 'createdAt' || name === 'updatedAt') return compareInstant(column, operator, value);
  if (operator === '=' || operator === 'in') return sql`${column} = any(${textArray(value)})`;
  return searchText(column, operator, value);
}

/** A positive operator on a property. Null when a key is missing. */
function matchProperty({ field, operator, value }: ResolvedProperty): SQL {
  if (field.source === 'meta') return matchMeta(field.name, operator, value);
  if (field.source === 'computed') return unsupported();

  const { source, name, valueType } = field;
  const properties =
    source === 'spec' ? catalogEntity.specProperties : catalogEntity.statusProperties;
  // Reading a key decompresses the whole document, so each row reads it once.
  // `offset 0` stops the planner from copying the expression to every use.
  return sql`(select ${matchStored(valueType, operator, value)}
    from (select ${properties} -> ${name}::text as value offset 0) stored)`;
}

/** The condition on `stored.value`, the JSON value of a property. */
function matchStored(
  valueType: keyof typeof JSON_TYPES,
  operator: FilterOperator,
  value: Value,
): SQL {
  // `jsonb` orders and contains across types, so only `=` can go without this.
  const hasType = sql`jsonb_typeof(stored.value) = ${JSON_TYPES[valueType]}`;
  const text = sql`(stored.value #>> '{}')`;
  if (valueType === 'date') {
    const matches =
      operator === 'isNotEmpty'
        ? sql`instant.value is not null`
        : compareInstant(sql`instant.value`, operator, value);
    return sql`${hasType} and (select ${matches}
      from (select ${storedInstant(text)} as value offset 0) instant)`;
  }
  if (operator === 'isNotEmpty') {
    return sql`${hasType} and stored.value <> all('{"\\"\\"","[]","{}"}'::jsonb[])`;
  }
  if (valueType === 'list') {
    return sql`${hasType} and stored.value @> any(${jsonArray(value)})`;
  }
  if (operator === '=' || operator === 'in') return sql`stored.value = any(${jsonArray(value)})`;
  if (valueType === 'number') {
    const [number] = listOf(value);
    return sql`${hasType} and stored.value ${comparison(operator)} ${JSON.stringify(number)}::jsonb`;
  }
  return sql`${hasType} and ${searchText(text, operator, value)}`;
}

/** Every entity of the blueprint that has `plan`. */
const everyEntityOf = ({ blueprint }: ComputedProperty, tenantId: string): SQL => sql`
  select every.id from catalog_entity every
  where every.tenant_id = ${tenantId} and every.blueprint_id = (
    select own.id from catalog_blueprint own
    where own.tenant_id = ${tenantId} and own.identifier = ${blueprint}
  )`;

/** Worked out for all of them at once, and not one by one (011 design D3). */
function matchComputed(rule: ResolvedProperty, scope: CompileFilterOptions): SQL {
  const plan = planOf(rule.field);
  if (plan === undefined || rule.field.source !== 'computed') return unsupported();
  const base = scope.among ?? everyEntityOf(plan, scope.tenantId);
  return isIn(sql`
    select stored.id from (${computedValues(plan, base, scope)}) stored
    where coalesce(${matchStored(rule.field.valueType, rule.operator, rule.value)}, false)`);
}

/** Both id columns are `not null`, so `in` and its `not` are never null. */
const isIn = (ids: SQL): SQL => sql`${catalogEntity.id} in (${ids})`;

/** A rule with a positive operator, and no contextual value left in it. */
function matchRule(rule: Rule, scope: CompileFilterOptions): SQL {
  switch (rule.kind) {
    case 'property':
      if (rule.field.source === 'meta' && rule.field.name === 'team') {
        return matchRelation(OWNER_TEAM_RELATION, rule.operator, rule.value, scope);
      }
      if (rule.field.source === 'computed') return matchComputed(rule, scope);
      return sql`coalesce(${matchProperty(rule)}, false)`;
    case 'relation':
      return matchRelation(rule.relation, rule.operator, rule.value, scope);
    case 'relatedTo':
      return isIn(relatedToSet(rule, textsOf(rule.values), scope));
    case 'path':
      return isIn(pathSet(rule, textsOf(rule.values), scope));
  }
}

function matchRelation(
  relation: string,
  operator: FilterOperator,
  value: Value,
  scope: CompileFilterOptions,
): SQL {
  const names = operator === 'isNotEmpty' ? undefined : textsOf(value);
  // The team of an entity is one of its own fields, as in a mirror.
  if (scope.areTargetsListed === true && relation !== OWNER_TEAM_RELATION) {
    return isIn(listedRelationSet(relation, names, scope));
  }
  return scope.fromEntity === true
    ? ofEntity(relation, names, scope)
    : isIn(relationSet(relation, names, scope));
}

function isContextValue(value: Value): value is ContextValue {
  return typeof value === 'object' && 'context' in value;
}

/** Puts the caller in a contextual rule. `undefined` when the caller is not a person (D4). */
function fillCaller(rule: Rule, caller: FilterCaller): Rule | undefined {
  const value = 'values' in rule ? rule.values : rule.value;
  if (!isContextValue(value)) return rule;
  const { actorId, userIdentifier, teams } = caller;
  if (userIdentifier === undefined) return undefined;

  const names =
    value.context === 'userTeams'
      ? [...teams]
      : // `$createdBy` and `$updatedBy` store the actor, not the `_user` entity.
        [rule.kind === 'property' ? actorId : userIdentifier];
  return 'values' in rule ? { ...rule, values: names } : { ...rule, value: names };
}

/** Nobody has a level when the filter of the scorecard cannot be checked (012 design D3). */
function matchScorecard(rule: ScorecardRule, options: CompileFilterOptions): SQL {
  const scorecard = options.scorecards?.get(rule.scorecard) ?? unsupported();
  const compiled = compileScorecard(scorecard, options);
  if (rule.kind === 'scorecardRule') {
    const index = scorecard.rules.findIndex(({ identifier }) => identifier === rule.rule);
    return hasPassed(compiled, compiled.rules[index]?.passed ?? unsupported(), rule.passed);
  }
  const has = hasLevel(compiled, rule.levels);
  return NEGATED[rule.operator] === undefined ? has : sql`not ${has}`;
}

function compileRule(rule: ResolvedRule, options: CompileFilterOptions): SQL {
  if (rule.kind === 'group') return compileFilter(rule, options);
  if (rule.kind === 'scorecard' || rule.kind === 'scorecardRule') {
    return matchScorecard(rule, options);
  }

  const filled = fillCaller(rule, options.caller);
  // Also with a negative operator: a rule about nobody matches nothing.
  if (filled === undefined) return sql`false`;
  if ('operator' in filled) {
    const positive = NEGATED[filled.operator];
    if (positive !== undefined) {
      return sql`not (${matchRule({ ...filled, operator: positive }, options)})`;
    }
  }
  return matchRule(filled, options);
}

/**
 * One condition in parentheses, on the row of `catalog_entity` without an alias.
 * The query must also check `authorizationFilter` on that row, with `and`: a rule
 * on a relation of the row itself does not repeat it.
 */
export function compileFilter(filter: ResolvedGroup, options: CompileFilterOptions): SQL {
  const rules = filter.rules.map((rule) => compileRule(rule, options));
  return sql`(${sql.join(rules, filter.combinator === 'and' ? sql` and ` : sql` or `)})`;
}

/** Nobody is looking: a scorecard has no contextual value (012 design D1). */
const NO_CALLER: FilterCaller = { actorId: '', teams: [] };

/**
 * The values of a property that Tayzu works out, for each id of `base`: `id`, `value`, `problem` and
 * `stale` (`computed-sql.ts`).
 */
export function computedValues(plan: ComputedProperty, base: SQL, scope: ComputedScope): SQL {
  const { tenantId, authorizationFilter } = scope;
  return valuesOf(plan, base, {
    tenantId,
    authorizationFilter,
    compileQuery: (query, { authorizationFilter: listed }) =>
      compileFilter(query, {
        tenantId,
        caller: NO_CALLER,
        authorizationFilter: listed,
        areTargetsListed: listed !== undefined,
      }),
  });
}

/** The conditions of a scorecard on the row of `catalog_entity`. What cannot be checked is false. */
export function compileScorecard(
  { filter, rules }: ResolvedScorecard,
  { tenantId, fromEntity = false, among }: CompileScorecardOptions,
): CompiledScorecard {
  const compile = (query: ResolvedGroup | null): SQL =>
    query === null
      ? sql`false`
      : compileFilter(query, { tenantId, fromEntity, among, caller: NO_CALLER });
  return {
    filter: filter === undefined ? sql`true` : compile(filter),
    rules: rules.map(({ level, query }) => ({ level, passed: compile(query) })),
  };
}
