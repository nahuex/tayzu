/**
 * A group of scorecards as somebody wrote it (013 design D4): the same rules for several
 * blueprints, or rules of each one, always with the same levels. Pure.
 */
import {
  invalidField,
  isRecord,
  limitExceeded,
  parseLabel,
  parseObject,
} from './customization-document.js';
import { withIssuePaths } from './errors.js';
import { BLUEPRINT_IDENTIFIER_PATTERN } from './identifiers.js';
import { defaultCatalogLimits, type CatalogLimits } from './limits.js';
import { parseSafeInput, UNSAFE_KEYS } from './safe-parse.js';
import {
  checkScorecardLimits,
  parseScorecard,
  type ScorecardDefinition,
  type ScorecardLevel,
  type ScorecardRule,
} from './scorecard.js';

export interface ScorecardGroupDefinition {
  identifier: string;
  title: string;
  levels: ScorecardLevel[];
  /** Only when every blueprint has the same ones. */
  rules?: ScorecardRule[];
}

export interface GroupMember {
  blueprint: string;
  definition: ScorecardDefinition;
}

export interface ParsedScorecardGroup {
  /** What is stored: with no blueprint. The ones of a group are those of its scorecards. */
  definition: ScorecardGroupDefinition;
  /** In the order they are written. */
  scorecards: GroupMember[];
}

/** With the name of the longest blueprint, the one of its scorecard still has 100 characters. */
export const SCORECARD_GROUP_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,34}$/;

/** Where in a group a path of the scorecard of `blueprint` is. */
export function scorecardPathOf(blueprint: string, isShared: boolean): (path: string) => string {
  const own = `/scorecards/${blueprint}`;
  const rules = isShared ? '/rules' : `${own}/rules`;
  const filter = isShared ? `/filters/${blueprint}` : `${own}/filter`;
  return (path) => path.replace(/^\/rules(?=\/|$)/, rules).replace(/^\/filter(?=\/|$)/, filter);
}

const SHARED_KEYS = ['blueprints', 'rules', 'filters'] as const;

/** The scorecard of `blueprint` in `group`, as Port names it. */
export function memberIdentifier(blueprint: string, group: string): string {
  return `${blueprint}_${group}`;
}

/** A system blueprint has no scorecard of a group: its entities are people and teams. */
const isOwnBlueprint = (name: unknown): name is string =>
  typeof name === 'string' &&
  BLUEPRINT_IDENTIFIER_PATTERN.test(name) &&
  !name.startsWith('_') &&
  !UNSAFE_KEYS.has(name);

/** Before the shape, which can still be wrong. */
function checkLimits(document: unknown, limits: CatalogLimits): void {
  const json = JSON.stringify(document) as string | undefined;
  if (json !== undefined && Buffer.byteLength(json) > limits.scorecardGroup.maxBytes) {
    limitExceeded('scorecardGroup.maxBytes', 'Group exceeds the size limit');
  }
  const { blueprints, rules, filters, scorecards } = isRecord(document) ? document : {};
  const count = Math.max(
    Array.isArray(blueprints) ? blueprints.length : 0,
    isRecord(scorecards) ? Object.keys(scorecards).length : 0,
    // Each one costs a look at the rules, also when it is not a filter.
    isRecord(filters) ? Object.keys(filters).length : 0,
  );
  if (count > limits.scorecardGroup.maxBlueprints) {
    limitExceeded('scorecardGroup.maxBlueprints', 'Group has too many blueprints');
  }
  const valuesOf = (map: unknown): unknown[] => (isRecord(map) ? Object.values(map) : []);
  const shared = [undefined, ...valuesOf(filters)].map((filter) => ({ rules, filter }));
  for (const own of [...shared, ...valuesOf(scorecards)]) {
    checkScorecardLimits(own, limits.scorecard);
  }
}

/** What the document says of one blueprint. */
interface Written {
  readonly blueprint: string;
  readonly rules: unknown;
  readonly filter: unknown;
}

function readShared({ blueprints, rules, filters }: Record<string, unknown>): Written[] {
  if (!Array.isArray(blueprints) || blueprints.length === 0) {
    invalidField('/blueprints', 'Must be a list with at least one blueprint');
  }
  const names = new Set<string>();
  for (const [index, name] of (blueprints as unknown[]).entries()) {
    const path = `/blueprints/${String(index)}`;
    if (!isOwnBlueprint(name)) invalidField(path, 'Must be the identifier of a blueprint of yours');
    if (names.has(name)) invalidField(path, 'The blueprint is already in the group');
    names.add(name);
  }
  const own = filters === undefined ? {} : parseObject(filters, '/filters', [...names]);
  return [...names].map((blueprint) => ({ blueprint, rules, filter: own[blueprint] }));
}

function readEachOwn(scorecards: unknown): Written[] {
  if (!isRecord(scorecards) || Object.keys(scorecards).length === 0) {
    invalidField('/scorecards', 'Must be an object with at least one blueprint');
  }
  if (!Object.keys(scorecards).every(isOwnBlueprint)) {
    invalidField('/scorecards', 'Every key must be the identifier of a blueprint of yours');
  }
  return Object.entries(scorecards).map(([blueprint, value]) => {
    const { rules, filter } = parseObject(value, `/scorecards/${blueprint}`, ['rules', 'filter']);
    return { blueprint, rules, filter };
  });
}

/** Everything that needs no blueprint: the limits first, then the shape. */
export function parseScorecardGroup(
  input: unknown,
  limits: CatalogLimits = defaultCatalogLimits,
): ParsedScorecardGroup {
  const document = parseSafeInput(input, { maxDepth: limits.object.maxNestingDepth });
  checkLimits(document, limits);
  const { identifier, title, levels, scorecards, ...shared } = parseObject(document, '', [
    'identifier',
    'title',
    'levels',
    'scorecards',
    ...SHARED_KEYS,
  ]);
  const isShared = scorecards === undefined;
  if (!isShared && Object.keys(shared).length > 0) {
    invalidField('', 'Has either blueprints with the same rules, or scorecards, and never both');
  }
  if (typeof identifier !== 'string' || !SCORECARD_GROUP_IDENTIFIER_PATTERN.test(identifier)) {
    invalidField('/identifier', 'Invalid identifier');
  }
  parseLabel(title, '/title', 256);

  const written = isShared ? readShared(shared) : readEachOwn(scorecards);
  const members = written.map(({ blueprint, rules, filter }): GroupMember => {
    const toGroup = scorecardPathOf(blueprint, isShared);
    const own = {
      identifier: memberIdentifier(blueprint, identifier),
      title,
      ...(levels !== undefined && { levels }),
      ...(filter !== undefined && filter !== null && { filter }),
      rules,
    };
    return { blueprint, definition: withIssuePaths(toGroup, () => parseScorecard(own, limits)) };
  });
  const [first] = members;
  if (first === undefined) throw new Error('A group has at least one blueprint.');
  const { title: label, levels: parsedLevels, rules } = first.definition;
  return {
    definition: parseSafeInput({
      identifier,
      title: label,
      levels: parsedLevels,
      ...(isShared && { rules }),
    }) as ScorecardGroupDefinition,
    scorecards: members,
  };
}
