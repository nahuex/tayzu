/**
 * The rules about a scorecard of `./filter.js` (012 task 4.4, design D5; spec catalog-query, "A filter
 * can ask for a level"):
 *
 * ```ts
 * { scorecard: 'ready', operator: '=' | '!=' | 'in' | 'notIn', value: 'Bronze' | ['Basic', 'Bronze'] }
 * { scorecard: 'ready', scorecardRule: 'has-owner', operator: '=', value: true | false }
 * ```
 *
 * `resolveFilter` finds the scorecards with its option `scorecards`, and gives the indexes of the levels.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  and,
  expectInvalid,
  expectInvalidWithin,
  expectLimit,
  MARKER,
  or,
  resolve,
  resolveRule,
  type ResolveOptions,
} from './__fixtures__/filter-test-helpers.js';
import { countFilterRules, parseFilter } from './filter.js';

type Json = Record<string, unknown>;

const level = (operator: unknown, value?: unknown, scorecard: unknown = 'ready'): Json => ({
  scorecard,
  operator,
  value,
});
const passes = (scorecardRule: unknown, value?: unknown): Json => ({
  scorecard: 'ready',
  scorecardRule,
  operator: '=',
  value,
});
const fill = (count: number, rule: unknown): unknown[] => Array<unknown>(count).fill(rule);

const BRONZE = level('=', 'Bronze');
const OWNED = passes('has-owner', true);
const TIER = { property: 'tier', operator: '=', value: 'critical' };
const SYSTEM = { relation: 'system', operator: 'isNotEmpty' };

describe('parseFilter', () => {
  it.each([
    BRONZE,
    level('!=', 'Gold'),
    level('in', ['Basic', 'Bronze']),
    level('notIn', ['Gold']),
    OWNED,
    passes('has-owner', false),
  ])('accepts %j, as it was written', (rule) => {
    expect(parseFilter(and(rule))).toEqual(and(rule));
  });

  it.each([
    ...['>', 'contains', 'containsAny', 'between', 'isEmpty', 'isNotEmpty', 'matchAny'].map(
      (operator) => ({ rule: level(operator, 'Gold'), path: '/operator' }),
    ),
    { rule: level(MARKER, 'Gold'), path: '/operator' },
    { rule: level(undefined, 'Gold'), path: '/operator' },
    ...['!=', 'in', 'notIn', 'isEmpty', MARKER, undefined].map((operator) => ({
      rule: { ...OWNED, operator },
      path: '/operator',
    })),
    { rule: level('=', 'Gold', 7), path: '/scorecard' },
    { rule: level('=', 'Gold', null), path: '/scorecard' },
    { rule: level('=', 'Gold', ['ready']), path: '/scorecard' },
    { rule: passes(7, true), path: '/scorecardRule' },
    { rule: passes(null, true), path: '/scorecardRule' },
    { rule: { ...BRONZE, [MARKER]: 1 }, path: '' },
    { rule: { ...OWNED, level: 'Gold' }, path: '' },
  ])('refuses $rule at "$path"', ({ rule, path }) => {
    expectInvalid(() => parseFilter(and(TIER, rule)), `/rules/1${path}`);
  });

  it.each([
    { ...BRONZE, property: 'tier' },
    { ...BRONZE, relation: 'system' },
    { ...BRONZE, operator: 'relatedTo', blueprint: 'system' },
    { scorecardRule: 'has-owner', operator: '=', value: true },
  ])('refuses the keys of two kinds of rule, or half of one: %j', (rule) => {
    expectInvalidWithin(() => parseFilter(and(rule)), '/rules/0');
  });

  it('takes 2 in a filter, at any depth and of both kinds', () => {
    const limit = 'filter.maxScorecardRules';
    expect(() => parseFilter(and(BRONZE, or(OWNED)))).not.toThrow();
    expectLimit(() => parseFilter(and(BRONZE, BRONZE, BRONZE)), limit);
    expectLimit(() => parseFilter(and(BRONZE, or(OWNED, and(OWNED)))), limit);
  });

  it('counts each as one rule, and as none about a relation', () => {
    const both = [BRONZE, OWNED];
    expect(countFilterRules(parseFilter(and(...both, SYSTEM)))).toEqual({ rules: 3, relations: 1 });
    expect(() => parseFilter(and(...both, ...fill(5, SYSTEM)))).not.toThrow();
    expect(() => parseFilter(and(...both, ...fill(48, TIER)))).not.toThrow();
    expectLimit(() => parseFilter(and(...both, ...fill(49, TIER))), 'filter.maxRules');
  });
});

describe('resolveFilter', () => {
  const levels = ['Basic', 'Bronze', 'Gold'].map((title) => ({ title }));
  const rules = [{ identifier: 'has-owner' }, { identifier: 'has-docs' }];
  const only =
    (found: ReturnType<NonNullable<ResolveOptions['scorecards']>>) => (identifier: string) =>
      identifier === 'ready' ? found : undefined;
  const scorecards = only({ levels, rules });
  const refused = (rule: unknown, path: string, options: ResolveOptions = { scorecards }) => {
    expectInvalid(() => resolve(and(TIER, or(rule)), options), `/rules/1/rules/0${path}`);
  };

  it.each([
    { operator: '=', value: 'Basic', indexes: [0] },
    { operator: '!=', value: 'Gold', indexes: [2] },
    { operator: 'in', value: ['Basic', 'Bronze'], indexes: [0, 1] },
    { operator: 'notIn', value: ['Gold'], indexes: [2] },
  ])('a level, with $operator $value', ({ operator, value, indexes }) => {
    expect(resolveRule(level(operator, value), { scorecards })).toEqual({
      kind: 'scorecard',
      scorecard: 'ready',
      operator,
      levels: indexes,
    });
  });

  it.each([true, false])('a rule, with %s', (value) => {
    const resolved = {
      kind: 'scorecardRule',
      scorecard: 'ready',
      rule: 'has-docs',
      passed: value,
    };
    expect(resolveRule(passes('has-docs', value), { scorecards })).toEqual(resolved);
    // Who gives no rules accepts any.
    const unknown = passes('unknown', value);
    expect(resolveRule(unknown, { scorecards: only({ levels }) })).toEqual({
      ...resolved,
      rule: 'unknown',
    });
  });

  it('refuses a scorecard that does not exist, and every one without the option', () => {
    for (const rule of [BRONZE, OWNED]) {
      refused({ ...rule, scorecard: MARKER }, '/scorecard');
      refused(rule, '/scorecard', {});
    }
    // The scorecard comes first: its levels and rules cannot be known.
    refused(level('=', MARKER, 'other'), '/scorecard');
    refused({ ...passes(MARKER, 7), scorecard: 'other' }, '/scorecard');
  });

  it('asks only for a name that a scorecard can have', () => {
    const find = vi.fn(scorecards);
    for (const name of ['', '.a', 'a/b', 'a b', '__proto__', 'año', 'x'.repeat(101)]) {
      refused(level('=', 'Gold', name), '/scorecard', { scorecards: find });
    }
    expect(find).not.toHaveBeenCalled();
    resolve(and(BRONZE), { scorecards: find });
    expect(find).toHaveBeenCalledWith('ready');
  });

  it.each([
    ...[MARKER, 'bronze', 'toString', '', 1, null, undefined, ['Bronze']].flatMap((value) =>
      ['=', '!='].map((operator) => ({ rule: level(operator, value), path: '/value' })),
    ),
    ...['in', 'notIn'].flatMap((operator) => [
      { rule: level(operator, 'Bronze'), path: '/value' },
      { rule: level(operator, []), path: '/value' },
      { rule: level(operator), path: '/value' },
      { rule: level(operator, ['Bronze', MARKER]), path: '/value/1' },
      { rule: level(operator, ['Bronze', 1]), path: '/value/1' },
    ]),
    ...[MARKER, 'toString', 'Has-owner', ''].map((name) => ({
      rule: passes(name, true),
      path: '/scorecardRule',
    })),
    ...['true', 1, null, undefined, [true]].map((value) => ({
      rule: passes('has-owner', value),
      path: '/value',
    })),
  ])('refuses $rule at "$path"', ({ rule, path }) => {
    refused(rule, path);
  });
});
