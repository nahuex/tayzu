/**
 * Tasks 2.1 and 2.2 of 012-scorecards-core (design D1, D3): the parser of a
 * scorecard, its conditions against a blueprint, and the level that a set of
 * passed rules gives.
 *
 * Failures. A limit is `CATALOG_LIMIT_EXCEEDED` with `details.limit`. Anything
 * else is `CATALOG_VALIDATION_FAILED` with one issue, whose path is a JSON
 * Pointer. `catchError` also checks that no failure repeats `MARKER`.
 */
import { describe, expect, it } from 'vitest';

import {
  catchError,
  expectInvalid,
  expectInvalidWithin,
  expectLimit,
  MARKER,
  service,
} from './__fixtures__/filter-test-helpers.js';
import type { FilterBlueprint } from './filter.js';
import { mergeCatalogLimits } from './limits.js';
import {
  assertScorecard,
  DEFAULT_LEVELS,
  levelOf,
  parseScorecard,
  resolveScorecard,
  SCORECARD_IDENTIFIER_PATTERN,
} from './scorecard.js';

type Json = Record<string, unknown>;

/** The limits of D1. */
const MAX = { levels: 10, rules: 30, inOneQuery: 10, inAll: 100, relations: 10, bytes: 32_768 };
const NOW = new Date('2026-12-28T23:30:00Z');

const tier = { property: 'tier', operator: '=', value: 'critical' };
const hasTeam = { property: '$team', operator: 'isNotEmpty' };
const hasSystem = { relation: 'system', operator: 'isNotEmpty' };

const times = <T>(count: number, make: (index: number) => T): T[] =>
  Array.from({ length: count }, (_, index) => make(index));
const query = (...conditions: unknown[]): Json => ({ combinator: 'and', conditions });
const level = (title: unknown, color: unknown = 'gold'): Json => ({ title, color });

function rule(identifier: unknown, overrides: Json = {}): Json {
  return { identifier, title: 'A rule', level: 'Bronze', query: query(tier), ...overrides };
}

function scorecard(overrides: Json = {}): Json {
  return {
    identifier: 'readiness',
    title: 'Readiness',
    levels: [level('Basic', 'paleBlue'), level('Bronze', 'bronze'), level('Gold')],
    rules: [rule('one')],
    ...overrides,
  };
}

/** One scorecard with a rule for each query. */
const withQueries = (...queries: unknown[]): Json =>
  scorecard({ rules: queries.map((item, index) => rule(`r${String(index)}`, { query: item })) });
const withCondition = (condition: unknown): Json => withQueries(query(condition));

/** `input` without `key`. */
const without = (input: Json, key: string): Json =>
  Object.fromEntries(Object.entries(input).filter(([name]) => name !== key));

const parsing = (input: unknown) => () => parseScorecard(input);
const CONDITION = '/rules/0/query/conditions/0';

/** The example of design D1. */
const EXAMPLE = {
  identifier: 'production-readiness',
  title: 'Production readiness',
  filter: query(tier),
  levels: [level('Basic', 'paleBlue'), level('Bronze', 'bronze'), level('Gold', 'gold')],
  rules: [
    {
      identifier: 'has-owner',
      title: 'Has an owner',
      description: 'Somebody answers for it',
      level: 'Bronze',
      query: query(hasTeam),
    },
  ],
};

describe('parseScorecard (012 task 2.1; design D1)', () => {
  it('Written for Port: the example of D1 comes back as it was written', () => {
    expect(parseScorecard(EXAMPLE)).toEqual(EXAMPLE);
  });

  it('gives copies without prototypes, at every depth', () => {
    const objects: object[] = [];
    const visit = (value: unknown): void => {
      if (typeof value !== 'object' || value === null) return;
      if (!Array.isArray(value)) objects.push(value);
      Object.values(value).forEach(visit);
    };
    visit(parseScorecard(EXAMPLE));
    // The scorecard, the filter and its condition, three levels, and a rule, its query and its condition.
    expect(objects).toHaveLength(9);
    for (const item of objects) expect(Object.getPrototypeOf(item)).toBeNull();
  });

  it.each([null, 'text', 1, []])('refuses %j, which is not an object', (input) => {
    expectInvalid(parsing(input), '');
  });

  describe('identifiers', () => {
    it.each(['a', '7', 'A.b:c=d@e_f-g', 'x'.repeat(100)])('a scorecard can be %s', (identifier) => {
      expect(SCORECARD_IDENTIFIER_PATTERN.test(identifier)).toBe(true);
      expect(parseScorecard(scorecard({ identifier })).identifier).toBe(identifier);
    });

    it.each(['', '.a', '-a', '_a', '@a', 'a/b', 'a b', 'a\n', 'año', 'x'.repeat(101)])(
      'a scorecard cannot be %j',
      (identifier) => {
        expect(SCORECARD_IDENTIFIER_PATTERN.test(identifier)).toBe(false);
        expectInvalid(parsing(scorecard({ identifier })), '/identifier');
      },
    );

    it.each(['a', '-a', '@_=-', 'x'.repeat(100)])('a rule can be %s', (identifier) => {
      const parsed = parseScorecard(scorecard({ rules: [rule(identifier)] }));
      expect(parsed.rules[0]?.identifier).toBe(identifier);
    });

    it.each(['', 'a.b', 'a:b', 'a/b', 'a b', 'a\n', 'año', 'x'.repeat(101), 7, undefined])(
      'a rule cannot be %j',
      (identifier) => {
        expectInvalid(parsing(scorecard({ rules: [rule(identifier)] })), '/rules/0/identifier');
      },
    );

    it('two rules cannot have the same one', () => {
      const rules = [rule('one'), rule('two'), rule('one', { level: 'Gold' })];
      expectInvalid(parsing(scorecard({ rules })), '/rules/2/identifier');
    });
  });

  describe('texts', () => {
    const PLACES = [
      { path: '/title', max: 256, put: (title: unknown) => scorecard({ title }) },
      {
        path: '/rules/0/title',
        max: 256,
        put: (title: unknown) => scorecard({ rules: [rule('one', { title })] }),
      },
      {
        path: '/levels/0/title',
        max: 64,
        put: (title: unknown) => scorecard({ levels: [level(title), level('Bronze')] }),
      },
      {
        path: '/rules/0/description',
        max: 4096,
        put: (description: unknown) => scorecard({ rules: [rule('one', { description })] }),
      },
    ];

    it.each(PLACES)('$path has 1 to $max characters', ({ path, max, put }) => {
      for (const text of ['x', 'x'.repeat(max)]) expect(parsing(put(text))).not.toThrow();
      for (const text of ['', '   ', 'x'.repeat(max + 1), 7, 'a\u202Eb']) {
        expectInvalid(parsing(put(text)), path);
      }
    });

    it('a description can have line breaks, and a title cannot', () => {
      const text = 'First line\nSecond line';
      const parsed = parseScorecard(scorecard({ rules: [rule('one', { description: text })] }));
      expect(parsed.rules[0]?.description).toBe(text);
      expectInvalid(parsing(scorecard({ title: text })), '/title');
    });

    it.each(['identifier', 'title'])('a scorecard needs its %s', (key) => {
      expectInvalid(parsing(without(scorecard(), key)), `/${key}`);
    });
  });

  describe('levels', () => {
    it("without them, Port's", () => {
      const levels = [
        level('Basic', 'paleBlue'),
        level('Bronze', 'bronze'),
        level('Silver', 'silver'),
        level('Gold', 'gold'),
      ];
      expect(DEFAULT_LEVELS).toEqual(levels);
      expect(parseScorecard(without(scorecard(), 'levels')).levels).toEqual(levels);
    });

    it("a rule of the first of Port's levels is refused too", () => {
      const rules = [rule('one', { level: 'Basic' })];
      expectInvalid(parsing(without(scorecard({ rules }), 'levels')), '/rules/0/level');
    });

    it.each([
      ...['blue', 'turquoise', 'orange', 'purple', 'pink', 'yellow', 'green', 'red', 'gold'],
      ...['silver', 'paleBlue', 'darkGray', 'lightGray', 'bronze', 'lime', 'olive', 'brown'],
    ])('one can be %s', (color) => {
      const levels = [level('Basic'), level('Bronze', color)];
      expect(parseScorecard(scorecard({ levels })).levels).toEqual(levels);
    });

    it.each([MARKER, 'Gold', '#fff', 'toString', 7, null])(
      'one cannot have the color %j',
      (color) => {
        const levels = [level('Basic'), level('Bronze', color)];
        expectInvalid(parsing(scorecard({ levels })), '/levels/1/color');
      },
    );

    it('one needs a color', () => {
      const levels = [level('Basic'), without(level('Bronze'), 'color')];
      expectInvalid(parsing(scorecard({ levels })), '/levels/1/color');
    });

    it.each([
      { what: 'an empty list', levels: [] },
      { what: 'only one', levels: [level('Bronze')] },
      { what: 'no list', levels: { 0: level('Basic') } },
    ])('refuses $what', ({ levels }) => {
      expectInvalid(parsing(scorecard({ levels })), '/levels');
    });

    it.each(['Bronze', ' Bronze '])('two cannot have the same title, as %j', (title) => {
      const levels = [level('Basic'), level('Bronze'), level(title)];
      expectInvalid(parsing(scorecard({ levels })), '/levels/2/title');
    });
  });

  describe('rules', () => {
    it.each([undefined, null, [], {}])('refuses %j instead of a list with one', (rules) => {
      expectInvalid(parsing(scorecard({ rules })), '/rules');
    });

    it.each([
      { what: 'the first level', name: 'Basic' },
      { what: 'a level that does not exist', name: MARKER },
      { what: 'no level', name: undefined },
    ])('one cannot be of $what', ({ name }) => {
      const rules = [rule('one'), rule('two', { level: name })];
      expectInvalid(parsing(scorecard({ rules })), '/rules/1/level');
    });
  });

  describe('the deadline of a rule (057 task 2.1; design D1)', () => {
    const DEADLINE = '/rules/1/deadline';
    const REMIND = `${DEADLINE}/remindDays`;
    /** The second of two rules has it. */
    const withDeadline = (deadline: unknown): Json =>
      scorecard({ rules: [rule('one'), rule('two', { deadline })] });
    const parsed = (deadline: unknown) => parseScorecard(withDeadline(deadline)).rules[1];

    it.each([1, 30, 365])('can be of %j days, with no reminder', (days) => {
      expect(parsed({ days })).toEqual(rule('two', { deadline: { days } }));
    });

    it.each([
      { days: 2, remindDays: [1] },
      { days: 30, remindDays: [7, 1] },
      { days: 365, remindDays: [364, 7, 1] },
    ])('keeps its reminders: %j', (deadline) => {
      expect(parsed(deadline)).toEqual(rule('two', { deadline }));
    });

    it('has its reminders from the largest to the smallest, as numbers', () => {
      expect(parsed({ days: 30, remindDays: [2, 14, 7] })).toEqual(
        rule('two', { deadline: { days: 30, remindDays: [14, 7, 2] } }),
      );
    });

    it('can have an empty list of reminders', () => {
      const deadline = parsed({ days: 1, remindDays: [] });
      expect(deadline).toMatchObject({ deadline: { days: 1 } });
      expect(deadline).not.toHaveProperty('deadline.remindDays.0');
    });

    it('is a copy without a prototype', () => {
      const own = parsed({ days: 30, remindDays: [7] }) as unknown as Json;
      expect(Object.getPrototypeOf(own['deadline'])).toBeNull();
    });

    it('a rule without it is as before, with no key for it', () => {
      const { rules } = parseScorecard(withDeadline({ days: 30 }));
      expect(rules[0]).toEqual(rule('one'));
      expect(rules[0]).not.toHaveProperty('deadline');
      expect(rules[1]).toHaveProperty('deadline');
    });

    // In objects: `it.each` would spread a list.
    it.each([
      { deadline: null },
      { deadline: [] },
      { deadline: [30] },
      { deadline: 30 },
      { deadline: MARKER },
    ])('cannot be another thing: %j', ({ deadline }) => {
      expectInvalid(parsing(withDeadline(deadline)), DEADLINE);
    });

    it('an unknown key is refused in it, and never named', () => {
      expectInvalid(parsing(withDeadline({ days: 30, [MARKER]: MARKER })), DEADLINE);
    });

    it.each([
      { days: 0 },
      { days: -1 },
      { days: 366 },
      { days: 1.5 },
      { days: '30' },
      { days: MARKER },
      { days: null },
      { days: [30] },
      {},
    ])('needs from 1 to 365 whole days, and not %j', (deadline) => {
      expectInvalid(parsing(withDeadline(deadline)), `${DEADLINE}/days`);
    });

    it.each<[string, unknown]>([
      ['four', [4, 3, 2, 1]],
      ['one repeated', [7, 1, 7]],
      ['one equal to the days', [30, 1]],
      ['one over the days', [1, 31]],
      ['zero', [0]],
      ['a negative number', [-1]],
      ['a part of a day', [1.5]],
      ['a text', ['7']],
      ['a text of the caller', [MARKER]],
      ['null in the list', [null]],
      ['a number, and not a list', 7],
      ['null, and not a list', null],
      ['an object, and not a list', { 0: 7 }],
    ])('cannot have as reminders: %s', (_name, remindDays) => {
      expectInvalidWithin(parsing(withDeadline({ days: 30, remindDays })), REMIND);
    });
  });

  describe('queries', () => {
    it.each([
      { what: 'no query', value: undefined, path: '' },
      { what: 'a list', value: [], path: '' },
      { what: 'no combinator', value: { conditions: [tier] }, path: '/combinator' },
      {
        what: 'another combinator',
        value: { ...query(tier), combinator: MARKER },
        path: '/combinator',
      },
      { what: 'no conditions', value: { combinator: 'and' }, path: '/conditions' },
      { what: 'an empty list', value: query(), path: '/conditions' },
    ])('$what is refused', ({ value, path }) => {
      expectInvalid(parsing(withQueries(value)), `/rules/0/query${path}`);
      if (value !== undefined) {
        expectInvalid(parsing(scorecard({ filter: value })), `/filter${path}`);
      }
    });

    it.each([
      { what: 'text', condition: MARKER },
      { what: 'an empty object', condition: {} },
      { what: 'a nested group', condition: query(tier) },
      { what: 'a nested group of a search', condition: { combinator: 'and', rules: [tier] } },
      { what: 'relatedTo', condition: { operator: 'relatedTo', blueprint: 'system', value: 'x' } },
      {
        what: 'a path to another entity',
        condition: { property: { path: ['system'] }, operator: 'matchAny', value: 'x' },
      },
      { what: "Port's old not", condition: { ...tier, not: true } },
      { what: 'a property and a relation', condition: { ...tier, relation: 'system' } },
      { what: 'an unknown operator', condition: { ...tier, operator: MARKER } },
      {
        what: 'an operator with no value of its own',
        condition: { ...tier, operator: 'toString' },
      },
      { what: 'no operator', condition: { property: 'tier' } },
      { what: 'a property that is not text', condition: { ...tier, property: 7 } },
    ])('A rule about something else: $what is refused at its condition', ({ condition }) => {
      expectInvalidWithin(
        parsing(withQueries(query(tier), query(tier, condition))),
        '/rules/1/query/conditions/1',
      );
      expectInvalidWithin(parsing(scorecard({ filter: query(condition) })), '/filter/conditions/0');
    });

    it.each([
      { scorecard: 'other', operator: '=', value: 'Bronze' },
      { scorecard: 'other', scorecardRule: 'one', operator: '=', value: true },
    ])('a condition cannot be about a scorecard: $operator $value (4.4, D5)', (condition) => {
      expectInvalid(
        parsing(withQueries(query(tier), query(tier, condition))),
        '/rules/1/query/conditions/1',
      );
      expectInvalid(parsing(scorecard({ filter: query(condition) })), '/filter/conditions/0');
    });
  });

  /** Every object of a scorecard, and a scorecard with `extra` added to that object. */
  const OBJECTS: { path: string; put: (extra: Json) => Json }[] = [
    { path: '', put: (extra) => scorecard(extra) },
    {
      path: '/levels/1',
      put: (extra) => scorecard({ levels: [level('Basic'), { ...level('Bronze'), ...extra }] }),
    },
    { path: '/rules/0', put: (extra) => scorecard({ rules: [rule('one', extra)] }) },
    { path: '/rules/0/query', put: (extra) => withQueries({ ...query(tier), ...extra }) },
    { path: CONDITION, put: (extra) => withCondition({ ...tier, ...extra }) },
    { path: '/filter', put: (extra) => scorecard({ filter: { ...query(tier), ...extra } }) },
  ];

  it.each(OBJECTS)(
    'an unknown key in "$path" is refused there, and never named',
    ({ path, put }) => {
      expectInvalid(parsing(put({ [MARKER]: MARKER })), path);
    },
  );

  it.each(['properties', 'relations'])("Port's %s are refused", (key) => {
    expectInvalid(parsing(scorecard({ [key]: {} })), '');
    expectInvalid(parsing(scorecard({ rules: [rule('one', { [key]: {} })] })), '/rules/0');
  });

  describe.each(['__proto__', 'constructor', 'prototype'])('the unsafe key %s', (key) => {
    /** As `JSON.parse` gives it: an own key. */
    const unsafe = Object.defineProperty({}, key, { value: 1, enumerable: true }) as Json;
    const withKey = (put: (extra: Json) => Json): unknown =>
      JSON.parse(JSON.stringify(put({ [MARKER]: 1 })).replace(MARKER, key));

    it.each(OBJECTS)('is refused in "$path"', ({ path, put }) => {
      expectInvalidWithin(parsing(withKey(put)), path);
    });

    it('is refused in a value', () => {
      expectInvalidWithin(parsing(withCondition({ ...tier, value: unsafe })), CONDITION);
    });
  });

  describe('limits, before the rest', () => {
    const levels = (count: number) =>
      times(count, (n) => level(n === 1 ? 'Bronze' : `L${String(n)}`));
    const rules = (count: number, overrides: Json = {}) =>
      times(count, (n) => rule(`r${String(n)}`, overrides));
    const conditions = (count: number, condition: unknown = tier) =>
      query(...times(count, () => condition));

    /** Exactly `bytes` bytes of JSON, and within every other limit. */
    function ofBytes(bytes: number): Json {
      const make = (last: number) =>
        scorecard({
          rules: times(9, (n) =>
            rule(`r${String(n)}`, { description: 'a'.repeat(n === 8 ? last : 3500) }),
          ),
        });
      const input = make(1 + bytes - JSON.stringify(make(1)).length);
      expect(JSON.stringify(input)).toHaveLength(bytes);
      return input;
    }

    it.each([
      {
        limit: 'scorecard.maxLevels',
        most: scorecard({ levels: levels(MAX.levels) }),
        over: scorecard({ levels: levels(MAX.levels + 1) }),
      },
      {
        limit: 'scorecard.maxRules',
        most: scorecard({ rules: rules(MAX.rules) }),
        over: scorecard({ rules: rules(MAX.rules + 1) }),
      },
      {
        limit: 'scorecard.maxConditions',
        most: withQueries(conditions(MAX.inOneQuery)),
        over: withQueries(query(tier), conditions(MAX.inOneQuery + 1)),
      },
      {
        limit: 'scorecard.maxConditions',
        most: scorecard({ filter: conditions(MAX.inOneQuery) }),
        over: scorecard({ filter: conditions(MAX.inOneQuery + 1) }),
      },
      {
        limit: 'scorecard.maxTotalConditions',
        most: withQueries(...times(MAX.inAll / 10, () => conditions(10))),
        // The filter counts.
        over: {
          ...withQueries(...times(MAX.inAll / 10, () => conditions(10))),
          filter: query(tier),
        },
      },
      {
        limit: 'scorecard.maxRelationConditions',
        most: {
          ...withQueries(conditions(5, hasSystem), conditions(4, hasTeam)),
          filter: query(hasTeam),
        },
        over: {
          ...withQueries(conditions(5, hasSystem), conditions(5, hasTeam)),
          filter: query(hasTeam),
        },
      },
      {
        limit: 'scorecard.maxBytes',
        most: ofBytes(MAX.bytes),
        over: ofBytes(MAX.bytes + 1),
      },
      {
        limit: 'filter.maxListValues',
        most: withCondition({ property: 'language', operator: 'in', value: times(100, String) }),
        over: withCondition({ property: 'language', operator: 'in', value: times(101, String) }),
      },
      {
        limit: 'filter.maxTextLength',
        most: withCondition({ ...tier, value: 'x'.repeat(256) }),
        over: withCondition({ ...tier, value: 'x'.repeat(257) }),
      },
    ])('$limit: the most that fits, and one more', ({ limit, most, over }) => {
      expect(parsing(most)).not.toThrow();
      expectLimit(parsing(over), limit);
    });

    it('counts bytes, not characters', () => {
      const input = scorecard({ rules: rules(5, { description: 'é'.repeat(4000) }) });
      expect(JSON.stringify(input).length).toBeLessThan(MAX.bytes);
      expectLimit(parsing(input), 'scorecard.maxBytes');
    });

    it('takes the limits of the deployment', () => {
      const input = withCondition({ property: 'language', operator: 'in', value: ['a', 'b'] });
      const limits = mergeCatalogLimits({ filter: { maxListValues: 1 } });
      expectLimit(() => parseScorecard(input, limits), 'filter.maxListValues');
    });

    it.each([
      { what: 'a value', put: (deep: unknown) => withCondition({ ...tier, value: deep }) },
      { what: 'a query', put: (deep: unknown) => withQueries(deep) },
      { what: 'an unknown key', put: (deep: unknown) => scorecard({ [MARKER]: deep }) },
    ])('refuses $what that is too deep without exhausting the stack', ({ put }) => {
      let deep: unknown = tier;
      for (let index = 0; index < 100_000; index += 1) deep = query(deep);
      expect(catchError(parsing(put(deep))).code).toBe('CATALOG_LIMIT_EXCEEDED');
    });

    it('checks the unsafe keys, then the size, then the counts, then the shape', () => {
      const long = { description: 'a'.repeat(2000), level: 'Nothing' };
      const tooMuch = scorecard({ rules: rules(MAX.rules + 1, long) });
      const unsafe = { ...tooMuch, identifier: JSON.parse('{"__proto__":1}') as unknown };
      expectInvalidWithin(parsing(unsafe), '/identifier');
      expectLimit(parsing(tooMuch), 'scorecard.maxBytes');
      expectLimit(
        parsing(scorecard({ identifier: '', rules: rules(MAX.rules + 1, { level: 'Nothing' }) })),
        'scorecard.maxRules',
      );
    });
  });
});

/** `service` after a change of its blueprint. */
const withProperties = (properties: FilterBlueprint['schema']['properties']): FilterBlueprint => ({
  ...service,
  schema: { properties },
});

const me = { context: 'user', property: '$identifier' };
const myTeams = { context: 'userTeams', property: '$identifier' };

/** What the parser takes and the blueprint refuses, with the place inside the condition. */
const REFUSED = [
  { what: 'an unknown property', at: '/property', condition: { ...tier, property: MARKER } },
  {
    what: 'an inherited name',
    at: '/property',
    condition: { ...tier, property: 'toString' },
  },
  { what: 'an unknown relation', at: '/relation', condition: { ...hasSystem, relation: MARKER } },
  {
    what: 'an operator of another type',
    at: '/operator',
    condition: { property: 'tags', operator: '=', value: 'x' },
  },
  {
    what: 'an operator that a relation does not have',
    at: '/operator',
    condition: { relation: 'system', operator: 'contains', value: 'x' },
  },
  {
    what: 'a value of another type',
    at: '/value',
    condition: { property: 'replicas', operator: '>', value: MARKER },
  },
  {
    what: 'an unknown preset',
    at: '/value',
    condition: { property: '$updatedAt', operator: 'between', value: { preset: MARKER } },
  },
  {
    what: 'me, in $createdBy',
    at: '/value',
    condition: { property: '$createdBy', operator: '=', value: me },
  },
  {
    what: 'me, in a relation',
    at: '/value',
    condition: { relation: 'lead', operator: '=', value: me },
  },
  {
    what: 'my teams, in a relation',
    at: '/value',
    condition: { relation: 'teams', operator: 'in', value: myTeams },
  },
  {
    what: 'my teams, in $team',
    at: '/value',
    condition: { property: '$team', operator: 'in', value: myTeams },
  },
  {
    what: "my teams, in Port's other way",
    at: '/value',
    condition: { property: '$team', operator: 'in', value: ['My Teams'] },
  },
  {
    what: "not my teams, in Port's other way",
    at: '/value',
    condition: { property: '$team', operator: 'notIn', value: ['My Teams'] },
  },
];

/** What a change of the blueprint leaves behind, for a rule that was right. */
const CHANGED = [
  { what: 'the property is gone', at: '/property', condition: tier, blueprint: withProperties({}) },
  {
    what: 'the property is a list now',
    at: '/operator',
    condition: tier,
    blueprint: withProperties({ tier: { type: 'array', items: { type: 'string' } } }),
  },
  {
    what: 'the property is a number now',
    at: '/value',
    condition: tier,
    blueprint: withProperties({ tier: { type: 'number' } }),
  },
  {
    what: 'the status is gone',
    at: '/property',
    condition: { property: 'status:health', operator: 'isNotEmpty' },
    blueprint: { ...service, statusSchema: undefined },
  },
  {
    what: 'the relation is gone',
    at: '/relation',
    condition: hasSystem,
    blueprint: { ...service, relations: {} },
  },
];

const ACCEPTED = [
  tier,
  hasTeam,
  hasSystem,
  { property: '$team', operator: 'in', value: ['payments'] },
  { property: 'status:health', operator: '=', value: 'ok' },
  { property: 'releasedAt', operator: 'between', value: { preset: 'lastMonth' } },
  { property: '$createdBy', operator: '=', value: 'user-1' },
  { relation: 'lead', operator: '=', value: 'user-1' },
];

describe('assertScorecard (012 task 2.2; design D1)', () => {
  const asserting =
    (input: unknown, blueprint: FilterBlueprint = service) =>
    () => {
      assertScorecard(parseScorecard(input), blueprint, NOW);
    };

  it('accepts properties, the status, relations, $team and what the catalog knows', () => {
    expect(
      asserting({ ...withQueries(...ACCEPTED.map((item) => query(item))), filter: query(tier) }),
    ).not.toThrow();
  });

  it.each(REFUSED)('refuses $what, at its place', ({ at, condition }) => {
    const inRule = withQueries(query(tier), query(tier), query(condition));
    expectInvalidWithin(asserting(inRule), `/rules/2/query/conditions/0${at}`);
    const inFilter = scorecard({ filter: query(tier, condition) });
    expectInvalidWithin(asserting(inFilter), `/filter/conditions/1${at}`);
  });

  it.each(CHANGED)('refuses it when $what', ({ at, condition, blueprint }) => {
    expect(asserting(withCondition(condition))).not.toThrow();
    expectInvalidWithin(asserting(withCondition(condition), blueprint), `${CONDITION}${at}`);
  });

  it('names the first condition that is wrong', () => {
    const bad = { ...tier, property: MARKER };
    const input = withQueries(query(tier), query(tier, bad, bad), query(bad));
    expectInvalid(asserting(input), '/rules/1/query/conditions/1/property');
  });
});

describe('resolveScorecard (012 task 2.2; design D3)', () => {
  const resolving = (input: unknown, blueprint: FilterBlueprint = service) =>
    resolveScorecard(parseScorecard(input), blueprint, NOW);

  const resolvedTier = {
    kind: 'property',
    field: { source: 'spec', name: 'tier', valueType: 'text' },
    operator: '=',
    value: 'critical',
  };
  const group = (...rules: unknown[]) => ({ kind: 'group', combinator: 'and', rules });

  it('gives each rule in the order of the definition, with the index of its level', () => {
    const rules = [
      rule('gold', { level: 'Gold', query: { combinator: 'or', conditions: [tier, hasSystem] } }),
      rule('bronze'),
    ];
    const resolved = resolving(scorecard({ rules, filter: query(tier) }));
    expect(resolved.filter).toEqual(group(resolvedTier));
    expect(resolved.rules).toEqual([
      {
        identifier: 'gold',
        level: 2,
        query: {
          kind: 'group',
          combinator: 'or',
          rules: [resolvedTier, { kind: 'relation', relation: 'system', operator: 'isNotEmpty' }],
        },
      },
      { identifier: 'bronze', level: 1, query: group(resolvedTier) },
    ]);
  });

  it('has an undefined filter when there is none', () => {
    expect(resolving(scorecard()).filter).toBeUndefined();
  });

  it.each([...REFUSED.map((item) => ({ ...item, blueprint: service })), ...CHANGED])(
    'The property is gone: only that rule cannot be checked, when $what',
    ({ condition, blueprint }) => {
      const good = { property: '$identifier', operator: '=', value: 'api' };
      const either = { combinator: 'or', conditions: [good, condition] };
      const { filter, rules } = resolving(
        { ...withQueries(query(good), either, query(good)), filter: query(good) },
        blueprint,
      );
      expect(filter).toMatchObject({ kind: 'group' });
      expect(rules.map((item) => item.identifier)).toEqual(['r0', 'r1', 'r2']);
      expect(rules.map((item) => item.query === null)).toEqual([false, true, false]);

      const inFilter = resolving(
        { ...withQueries(query(good)), filter: query(good, condition) },
        blueprint,
      );
      expect(inFilter.filter).toBeNull();
      expect(inFilter.rules[0]?.query).toMatchObject({ kind: 'group' });
    },
  );

  it.each([
    { preset: 'today', from: '2026-12-28T00:00:00.000Z', to: '2026-12-29T00:00:00.000Z' },
    { preset: 'lastMonth', from: '2026-11-28T23:30:00.000Z', to: '2026-12-28T23:30:00.000Z' },
  ])('reads $preset in UTC, from now', ({ preset, from, to }) => {
    const condition = { property: 'releasedAt', operator: 'between', value: { preset } };
    expect(resolving(withCondition(condition)).rules[0]?.query).toMatchObject({
      rules: [{ value: { from: new Date(from), to: new Date(to) } }],
    });
  });
});

describe('levelOf (012 task 2.2; design D3)', () => {
  const ofLevels = (...rules: [identifier: string, level: string][]) =>
    without(
      scorecard({ rules: rules.map(([identifier, name]) => rule(identifier, { level: name })) }),
      'levels',
    );

  /** The highest comes first, because the order of the rules says nothing. */
  const full = ofLevels(['g', 'Gold'], ['s', 'Silver'], ['b1', 'Bronze'], ['b2', 'Bronze']);
  const noSilver = ofLevels(['b', 'Bronze'], ['g', 'Gold']);
  const upToSilver = ofLevels(['b', 'Bronze'], ['s', 'Silver']);

  it.each([
    { name: 'Nothing passes', of: full, passed: [], expected: 'Basic' },
    { name: 'One rule is missing', of: full, passed: ['s', 'b1'], expected: 'Basic' },
    { name: 'The first level with rules', of: full, passed: ['b1', 'b2'], expected: 'Bronze' },
    { name: 'A gap before the last', of: full, passed: ['b1', 'b2', 'g'], expected: 'Bronze' },
    { name: 'Up to Silver', of: full, passed: ['b1', 'b2', 's'], expected: 'Silver' },
    { name: 'All of them', of: full, passed: ['b1', 'b2', 's', 'g'], expected: 'Gold' },
    { name: 'A level with no rules, below', of: noSilver, passed: ['b'], expected: 'Bronze' },
    { name: 'A level with no rules, passed', of: noSilver, passed: ['b', 'g'], expected: 'Gold' },
    { name: 'A level with no rules, Gold alone', of: noSilver, passed: ['g'], expected: 'Basic' },
    { name: 'The last level has no rules', of: upToSilver, passed: ['b', 's'], expected: 'Silver' },
  ])('$name: $expected', ({ of, passed, expected }) => {
    expect(levelOf(parseScorecard(of), new Set(passed))).toBe(expected);
  });
});
