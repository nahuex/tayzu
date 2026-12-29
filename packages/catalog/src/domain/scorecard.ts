/**
 * A scorecard as somebody wrote it (012 design D1), what it asks of a blueprint, and the
 * level that the rules give (D3). Pure: the results come from `persistence/scorecard-sql.ts`.
 */
import {
  invalidField,
  isReadableText,
  isRecord,
  limitExceeded,
  parseLabel,
  parseObject,
} from './customization-document.js';
import { isCatalogError, withIssuePaths } from './errors.js';
import { parseFilter } from './filter-parse.js';
import { resolveFilter } from './filter-resolve.js';
import type {
  Combinator,
  Filter,
  FilterBlueprint,
  PropertyRule,
  RelationRule,
  ResolvedGroup,
  ResolvedRule,
} from './filter-types.js';
import { SCORECARD_IDENTIFIER_PATTERN } from './identifiers.js';
import { defaultCatalogLimits, type CatalogLimits } from './limits.js';
import { parseSafeInput } from './safe-parse.js';

export { SCORECARD_IDENTIFIER_PATTERN };

/** Port's. */
export const LEVEL_COLORS = [
  'blue',
  'turquoise',
  'orange',
  'purple',
  'pink',
  'yellow',
  'green',
  'red',
  'gold',
  'silver',
  'paleBlue',
  'darkGray',
  'lightGray',
  'bronze',
  'lime',
  'olive',
  'brown',
] as const;
export type LevelColor = (typeof LEVEL_COLORS)[number];

export interface ScorecardLevel {
  title: string;
  color: LevelColor;
}

/** Port's name for the rules of a filter, here. */
export interface ScorecardQuery {
  combinator: Combinator;
  conditions: (PropertyRule | RelationRule)[];
}

/** How long there is to repair a rule from when it breaks (057 design D1). */
export interface RuleDeadline {
  days: number;
  /** How many days before the end to remind, from the first reminder. */
  remindDays?: number[];
}

export interface ScorecardRule {
  identifier: string;
  title: string;
  description?: string;
  /** The title of a level, never the first. */
  level: string;
  query: ScorecardQuery;
  deadline?: RuleDeadline;
}

export interface ScorecardDefinition {
  identifier: string;
  title: string;
  /** Who it is about. Without it, every entity of the blueprint. */
  filter?: ScorecardQuery;
  /** From the lowest. */
  levels: ScorecardLevel[];
  rules: ScorecardRule[];
}

export interface ResolvedScorecard {
  /** `undefined` when it has none, and `null` when it cannot be checked. */
  filter: ResolvedGroup | null | undefined;
  /** In the order of the definition. `level` is an index, and a `null` query cannot be checked. */
  rules: { identifier: string; level: number; query: ResolvedGroup | null }[];
}

export const RULE_IDENTIFIER_PATTERN = /^[A-Za-z0-9@_=-]{1,100}$/;

export const DEFAULT_LEVELS: readonly ScorecardLevel[] = [
  { title: 'Basic', color: 'paleBlue' },
  { title: 'Bronze', color: 'bronze' },
  { title: 'Silver', color: 'silver' },
  { title: 'Gold', color: 'gold' },
];

const MAX_TITLE = 256;
const MAX_LEVEL_TITLE = 64;
const MAX_DESCRIPTION = 4096;
const MAX_DEADLINE_DAYS = 365;
const MAX_REMINDERS = 3;

type Limits = CatalogLimits['scorecard'];

function exceeded(limit: keyof Limits): never {
  limitExceeded(`scorecard.${limit}`, 'Scorecard exceeds a limit');
}

const listAt = (value: unknown, key: string): unknown[] => {
  const list = isRecord(value) ? value[key] : undefined;
  return Array.isArray(list) ? list : [];
};

const isAboutRelation = (condition: unknown): boolean =>
  isRecord(condition) && ('relation' in condition || condition['property'] === '$team');

/** Before the shape, which can still be wrong. */
export function checkScorecardLimits(document: unknown, limits: Limits): void {
  const json = JSON.stringify(document) as string | undefined;
  if (json !== undefined && Buffer.byteLength(json) > limits.maxBytes) exceeded('maxBytes');
  if (listAt(document, 'levels').length > limits.maxLevels) exceeded('maxLevels');
  const rules = listAt(document, 'rules');
  if (rules.length > limits.maxRules) exceeded('maxRules');

  const filter = isRecord(document) ? document['filter'] : undefined;
  const queries = [filter, ...rules.map((rule) => (isRecord(rule) ? rule['query'] : undefined))];
  const conditions = queries.map((query) => listAt(query, 'conditions'));
  if (conditions.some((own) => own.length > limits.maxConditions)) exceeded('maxConditions');
  if (conditions.flat().length > limits.maxTotalConditions) exceeded('maxTotalConditions');
  if (conditions.flat().filter(isAboutRelation).length > limits.maxRelationConditions) {
    exceeded('maxRelationConditions');
  }
}

/** The filter modules say `rules` where a scorecard says `conditions`. */
const inQuery =
  (path: string) =>
  (own: string): string =>
    `${path}${own.replace(/^\/rules(?=\/|$)/, '/conditions')}`;

function parseQuery(value: unknown, path: string, limits: CatalogLimits): ScorecardQuery {
  const { combinator, conditions } = parseObject(value, path, ['combinator', 'conditions']);
  for (const [index, condition] of (Array.isArray(conditions) ? conditions : []).entries()) {
    const isPlain =
      isRecord(condition) &&
      !['rules', 'combinator', 'conditions', 'scorecard'].some((key) => key in condition) &&
      !isRecord(condition['property']) &&
      condition['operator'] !== 'relatedTo';
    if (!isPlain) {
      invalidField(
        `${path}/conditions/${String(index)}`,
        'Must be a condition on a property or a relation of the entity itself',
      );
    }
  }
  const { maxConditions, maxRelationConditions } = limits.scorecard;
  const parsed = withIssuePaths(inQuery(path), () =>
    parseFilter(
      { combinator, rules: conditions },
      {
        ...limits,
        filter: {
          ...limits.filter,
          maxRules: maxConditions,
          maxRelationRules: maxRelationConditions,
        },
      },
    ),
  );
  return {
    combinator: parsed.combinator,
    conditions: parsed.rules as ScorecardQuery['conditions'],
  };
}

function parseIdentifier(value: unknown, path: string, pattern: RegExp): string {
  if (typeof value !== 'string' || !pattern.test(value)) invalidField(path, 'Invalid identifier');
  return value;
}

function parseLevels(value: unknown): ScorecardLevel[] {
  if (value === undefined) return DEFAULT_LEVELS.map((level) => ({ ...level }));
  if (!Array.isArray(value) || value.length < 2) {
    invalidField('/levels', 'Must be a list with at least two levels');
  }
  const titles = new Set<string>();
  return value.map((item: unknown, index) => {
    const path = `/levels/${String(index)}`;
    const { title: written, color } = parseObject(item, path, ['title', 'color']);
    const title = parseLabel(written, `${path}/title`, MAX_LEVEL_TITLE);
    if (titles.has(title)) invalidField(`${path}/title`, 'Another level has this title');
    titles.add(title);
    const known = LEVEL_COLORS.find((name) => name === color);
    if (known === undefined) invalidField(`${path}/color`, 'Unknown color');
    return { title, color: known };
  });
}

function parseDescription(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.length > MAX_DESCRIPTION || !isReadableText(value)) {
    invalidField(path, `Must be a text of 1 to ${String(MAX_DESCRIPTION)} characters`);
  }
  return value;
}

const isDays = (value: unknown, most: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= most;

function parseDeadline(value: unknown, path: string): RuleDeadline {
  const { days, remindDays } = parseObject(value, path, ['days', 'remindDays']);
  if (!isDays(days, MAX_DEADLINE_DAYS)) {
    invalidField(`${path}/days`, `Must be a whole number from 1 to ${String(MAX_DEADLINE_DAYS)}`);
  }
  if (remindDays === undefined) return { days };
  const isValid =
    Array.isArray(remindDays) &&
    remindDays.length <= MAX_REMINDERS &&
    new Set(remindDays).size === remindDays.length &&
    remindDays.every((before) => isDays(before, days - 1));
  if (!isValid) {
    invalidField(
      `${path}/remindDays`,
      `Must be up to ${String(MAX_REMINDERS)} different whole numbers, each one less than the days`,
    );
  }
  return { days, remindDays: remindDays.toSorted((a, b) => b - a) };
}

function parseRules(
  value: unknown,
  levels: readonly ScorecardLevel[],
  limits: CatalogLimits,
): ScorecardRule[] {
  if (!Array.isArray(value) || value.length === 0) {
    invalidField('/rules', 'Must be a list with at least one rule');
  }
  const identifiers = new Set<string>();
  return value.map((item: unknown, index) => {
    const path = `/rules/${String(index)}`;
    const rule = parseObject(item, path, [
      'identifier',
      'title',
      'description',
      'level',
      'query',
      'deadline',
    ]);
    const identifier = parseIdentifier(
      rule['identifier'],
      `${path}/identifier`,
      RULE_IDENTIFIER_PATTERN,
    );
    if (identifiers.has(identifier)) {
      invalidField(`${path}/identifier`, 'Another rule has this identifier');
    }
    identifiers.add(identifier);

    const title = parseLabel(rule['title'], `${path}/title`, MAX_TITLE);
    const written = rule['level'];
    // As `parseLabel` leaves the title of a level.
    const wanted = typeof written === 'string' ? written.trim().normalize('NFC') : undefined;
    const level = levels.findIndex((own) => own.title === wanted);
    if (level === -1) invalidField(`${path}/level`, 'Must be the title of a level');
    if (level === 0) invalidField(`${path}/level`, 'The first level has no rules');
    const deadline =
      rule['deadline'] === undefined
        ? undefined
        : parseDeadline(rule['deadline'], `${path}/deadline`);

    return {
      identifier,
      title,
      ...(rule['description'] === undefined
        ? {}
        : { description: parseDescription(rule['description'], `${path}/description`) }),
      level: wanted ?? '',
      query: parseQuery(rule['query'], `${path}/query`, limits),
      ...(deadline && { deadline }),
    };
  });
}

/** Everything that needs no blueprint: the limits first, then the shape. */
export function parseScorecard(
  input: unknown,
  limits: CatalogLimits = defaultCatalogLimits,
): ScorecardDefinition {
  // The depth comes first: `JSON.stringify` exhausts the stack on deep nesting.
  const document = parseSafeInput(input, { maxDepth: limits.object.maxNestingDepth });
  checkScorecardLimits(document, limits.scorecard);
  const { identifier, title, filter, levels, rules } = parseObject(document, '', [
    'identifier',
    'title',
    'filter',
    'levels',
    'rules',
  ]);
  const parsedLevels = parseLevels(levels);
  const definition: ScorecardDefinition = {
    identifier: parseIdentifier(identifier, '/identifier', SCORECARD_IDENTIFIER_PATTERN),
    title: parseLabel(title, '/title', MAX_TITLE),
    ...(filter === undefined ? {} : { filter: parseQuery(filter, '/filter', limits) }),
    levels: parsedLevels,
    rules: parseRules(rules, parsedLevels, limits),
  };
  // Again without prototypes, as every document that this package parses.
  return parseSafeInput(definition) as ScorecardDefinition;
}

/** A level is the same for everybody, so no condition can be about who is looking (D1). */
export function refuseCaller(rule: ResolvedRule, path: string, what = 'A scorecard'): void {
  if (rule.kind !== 'property' && rule.kind !== 'relation') return;
  if (typeof rule.value === 'object' && 'context' in rule.value) {
    invalidField(`${path}/value`, `${what} cannot refer to who is looking`);
  }
}

function resolveQuery(query: ScorecardQuery, blueprint: FilterBlueprint, now: Date): ResolvedGroup {
  const filter: Filter = { combinator: query.combinator, rules: query.conditions };
  // `parseQuery` lets no condition name another blueprint.
  const resolved = resolveFilter(filter, { blueprint, blueprints: () => undefined, now });
  for (const [index, rule] of resolved.rules.entries()) {
    refuseCaller(rule, `/rules/${String(index)}`);
  }
  return resolved;
}

/** Fails with the first condition that `blueprint` does not accept. */
export function assertScorecard(
  { filter, rules }: ScorecardDefinition,
  blueprint: FilterBlueprint,
  now: Date,
): void {
  const queries = rules.map((rule, index) => ({
    query: rule.query,
    path: `/rules/${String(index)}/query`,
  }));
  if (filter !== undefined) queries.unshift({ query: filter, path: '/filter' });
  for (const { query, path } of queries) {
    withIssuePaths(inQuery(path), () => resolveQuery(query, blueprint, now));
  }
}

/** The blueprint can have changed since the scorecard was saved (D3). */
function tryQuery(
  query: ScorecardQuery,
  blueprint: FilterBlueprint,
  now: Date,
): ResolvedGroup | null {
  try {
    return resolveQuery(query, blueprint, now);
  } catch (error) {
    if (isCatalogError(error)) return null;
    throw error;
  }
}

export function resolveScorecard(
  { filter, levels, rules }: ScorecardDefinition,
  blueprint: FilterBlueprint,
  now: Date,
): ResolvedScorecard {
  return {
    filter: filter && tryQuery(filter, blueprint, now),
    rules: rules.map(({ identifier, level, query }) => ({
      identifier,
      level: levels.findIndex(({ title }) => title === level),
      query: tryQuery(query, blueprint, now),
    })),
  };
}

/** The last level with rules such that those of it and of the ones before passed, or the first. */
export function levelOf(
  { levels, rules }: Pick<ScorecardDefinition, 'levels' | 'rules'>,
  passed: ReadonlySet<string>,
): string {
  let reached = levels[0]?.title ?? '';
  for (const { title } of levels) {
    const own = rules.filter(({ level }) => level === title);
    if (own.some(({ identifier }) => !passed.has(identifier))) break;
    if (own.length > 0) reached = title;
  }
  return reached;
}
