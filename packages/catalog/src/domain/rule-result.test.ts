/**
 * Task 5.2 of 011-catalog-advanced-properties (design D6): which scorecards are evaluated every hour.
 * Task 2.1 of 057-scorecard-deadlines (design D1): a deadline does not start the results again.
 * The rest of `rule-result.ts` is tested in `../service/rule-results.int.test.ts`.
 */
import { describe, expect, it } from 'vitest';

import type { FilterBlueprint } from './filter.js';
import { basisOf, dependsOnTime } from './rule-result.js';
import {
  DEFAULT_LEVELS,
  parseScorecard,
  type ScorecardDefinition,
  type ScorecardQuery,
} from './scorecard.js';

const TEXT = { type: 'string' } as const;
const blueprint = (
  identifier: string,
  properties: string[],
  computed?: string[],
): FilterBlueprint => ({
  identifier,
  schema: { properties: Object.fromEntries(properties.map((name) => [name, TEXT])) },
  relations: {},
  ...(computed && {
    computed: Object.fromEntries(computed.map((name) => [name, { property: TEXT }])),
  }),
});
const SERVICE = blueprint('service', ['tier'], ['docs']);

const isSet = (property: string): ScorecardQuery => ({
  combinator: 'and',
  conditions: [{ property, operator: '=', value: 'a' }],
});
const scorecard = (rule: ScorecardQuery, filter?: ScorecardQuery): ScorecardDefinition => ({
  identifier: 'ready',
  title: 'Ready',
  levels: [...DEFAULT_LEVELS],
  rules: [
    { identifier: 'tier', title: 'Tier', level: 'Bronze', query: isSet('tier') },
    { identifier: 'other', title: 'Other', level: 'Gold', query: rule },
  ],
  ...(filter && { filter }),
});

describe('dependsOnTime', () => {
  it('is true with a property that Tayzu works out, in a rule or in the filter', () => {
    expect(dependsOnTime(scorecard(isSet('docs')), SERVICE)).toBe(true);
    expect(dependsOnTime(scorecard(isSet('tier'), isSet('docs')), SERVICE)).toBe(true);
  });

  it('is true with a date that moves, as before', () => {
    const recent: ScorecardQuery = {
      combinator: 'and',
      conditions: [{ property: 'tier', operator: 'between', value: { preset: 'lastMonth' } }],
    };
    expect(dependsOnTime(scorecard(recent), blueprint('service', ['tier']))).toBe(true);
  });

  it('is false with written properties only', () => {
    expect(dependsOnTime(scorecard(isSet('tier'), isSet('tier')), SERVICE)).toBe(false);
    // It has the name that another blueprint gives to a calculation.
    const other = blueprint('system', ['tier', 'docs'], ['label']);
    expect(dependsOnTime(scorecard(isSet('docs')), other)).toBe(false);
  });

  it('is false with the name of something that every object has', () => {
    expect(dependsOnTime(scorecard(isSet('toString')), SERVICE)).toBe(false);
  });
});

describe('basisOf', () => {
  /** The basis of a scorecard whose first rule has `overrides`, as it is saved. */
  const basisWith = (overrides: Record<string, unknown>): string => {
    const written = scorecard(isSet('tier'));
    const rules = written.rules.map((rule, index) =>
      index === 0 ? { ...rule, ...overrides } : rule,
    );
    return basisOf(parseScorecard({ ...written, rules }), SERVICE);
  };

  it('is the same when a deadline is added, changed or removed', () => {
    const without = basisWith({});
    const added = basisWith({ deadline: { days: 30 } });

    expect(added).toBe(without);
    expect(basisWith({ deadline: { days: 60 } })).toBe(added);
    expect(basisWith({ deadline: { days: 60, remindDays: [7, 1] } })).toBe(added);
    // Another query is still another basis, with the deadline or without it.
    expect(basisWith({ deadline: { days: 30 }, query: isSet('docs') })).not.toBe(added);
  });
});
