/**
 * What the last result of the rules of a scorecard was, and how it changes (013 design D2). Pure.
 */
import { createHash } from 'node:crypto';

import type { FilterBlueprint, FilterPropertyDefinition } from './filter.js';
import type { ScorecardDefinition, ScorecardQuery } from './scorecard.js';

/** The name that a trigger has for them, as Port. No blueprint has it. */
export const RULE_RESULT_IDENTIFIER = '_rule_result';

/** What is stored for an entity that is in the filter. */
export interface StoredResult {
  /** Since when each rule that is not passed is not, by its identifier. */
  readonly failed: Readonly<Record<string, string>>;
  /** An index in the levels. */
  readonly level: number;
  readonly basis: string;
}

export interface RuleState {
  readonly result: 'Passed' | 'Not passed';
  /** Null when it is not stored: it was passed. */
  readonly result_last_change: string | null;
  readonly scorecard_level: string | null;
}

export interface RuleChange {
  /** An index in the rules. */
  readonly rule: number;
  readonly before: RuleState;
  readonly after: RuleState;
}

const queriesOf = ({ filter, rules }: ScorecardDefinition): readonly ScorecardQuery[] => [
  ...(filter === undefined ? [] : [filter]),
  ...rules.map(({ query }) => query),
];

/** What decides how the values of a property are compared. */
function typeOf(definition: FilterPropertyDefinition | undefined): unknown {
  if (definition === undefined) return null;
  return [
    definition.type,
    'format' in definition ? definition.format : null,
    'items' in definition ? definition.items.type : null,
  ];
}

const own = <Value>(record: Record<string, Value> | undefined, key: string): Value | undefined =>
  record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;

/** A hash of everything that gives a result, and of nothing else: a title is not a new start. */
export function basisOf(definition: ScorecardDefinition, blueprint: FilterBlueprint): string {
  const { filter, levels, rules } = definition;
  const used = queriesOf(definition)
    .flatMap(({ conditions }) => conditions)
    .map((condition) =>
      'relation' in condition
        ? (own(blueprint.relations, condition.relation)?.target ?? null)
        : [
            typeOf(own(blueprint.schema.properties, condition.property)),
            typeOf(own(blueprint.statusSchema?.properties, condition.property)),
            // Nothing without one, so the hash of the other rules stays.
            ...[own(blueprint.computed, condition.property)?.plan?.basis].filter(Boolean),
          ],
    );
  const parts = [
    filter ?? null,
    levels.map(({ title }) => title),
    rules.map(({ identifier, level, query }) => [identifier, level, query]),
    used,
  ];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/** The names of the properties that Tayzu works out and a scorecard uses. */
export function computedUsedBy(
  definition: ScorecardDefinition,
  { computed }: FilterBlueprint,
): string[] {
  return queriesOf(definition)
    .flatMap(({ conditions }) => conditions)
    .flatMap((condition) => ('property' in condition ? [condition.property] : []))
    .filter((name) => own(computed, name) !== undefined);
}

/** Whether a result can change when nobody changes the entity. */
export function dependsOnTime(
  definition: ScorecardDefinition,
  blueprint: FilterBlueprint,
): boolean {
  const isAboutNow = queriesOf(definition)
    .flatMap(({ conditions }) => conditions)
    .some(({ value }) => typeof value === 'object' && value !== null && 'preset' in value);
  return isAboutNow || computedUsedBy(definition, blueprint).length > 0;
}

export interface CompareInput {
  readonly definition: Pick<ScorecardDefinition, 'levels' | 'rules'>;
  readonly basis: string;
  readonly stored: StoredResult | undefined;
  /** In the order of the rules, or null when the filter leaves the entity out. */
  readonly passed: readonly boolean[] | null;
  /** The index of the level with these results. */
  readonly level: number;
  readonly now: Date;
  /** It is only stored: there is nothing before to compare with. */
  readonly isFirst: boolean;
}

export interface Comparison {
  /** `undefined` when what is stored is right, and null when nothing has to be. */
  readonly store: StoredResult | null | undefined;
  readonly changes: readonly RuleChange[];
}

export function compareResults(input: CompareInput): Comparison {
  const { definition, basis, stored, passed, level, now, isFirst } = input;
  if (passed === null) return { store: stored && null, changes: [] };
  const previous = stored?.basis === basis ? stored : undefined;
  const at = now.toISOString();
  const levelAt = (index: number): string | null => definition.levels[index]?.title ?? null;
  const failed: Record<string, string> = {};
  const changes: RuleChange[] = [];
  let isSame = previous?.level === level;
  for (const [rule, { identifier }] of definition.rules.entries()) {
    const since = previous && own(previous.failed, identifier);
    const isPassed = passed[rule] === true;
    if (!isPassed) failed[identifier] = since ?? at;
    if (previous === undefined || isPassed === (since === undefined)) continue;
    isSame = false;
    changes.push({
      rule,
      before: {
        result: since === undefined ? 'Passed' : 'Not passed',
        result_last_change: since ?? null,
        scorecard_level: levelAt(previous.level),
      },
      after: {
        result: isPassed ? 'Passed' : 'Not passed',
        result_last_change: at,
        scorecard_level: levelAt(level),
      },
    });
  }
  return { store: isSame ? undefined : { failed, level, basis }, changes: isFirst ? [] : changes };
}
