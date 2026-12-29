/**
 * Task 2.1 of 013-scorecards-integrations-and-groups (design D4): the parser of a group of
 * scorecards, in its two shapes, and the scorecard that each blueprint gets.
 *
 * Failures are as in `scorecard.test.ts`: `CATALOG_LIMIT_EXCEEDED` with `details.limit`, or
 * `CATALOG_VALIDATION_FAILED` with one issue at a JSON Pointer. No failure repeats `MARKER`.
 */
import { describe, expect, it } from 'vitest';

import {
  expectInvalid,
  expectInvalidWithin,
  expectLimit,
  MARKER,
} from './__fixtures__/filter-test-helpers.js';
import { defaultCatalogLimits, mergeCatalogLimits } from './limits.js';
import { memberIdentifier, parseScorecardGroup } from './scorecard-group.js';
import { DEFAULT_LEVELS, SCORECARD_IDENTIFIER_PATTERN } from './scorecard.js';

type Json = Record<string, unknown>;

/** The limits of D4. */
const MAX = { blueprints: 20, identifier: 35, bytes: 262_144 };

const tier = { property: 'tier', operator: '=', value: 'critical' };
const hasTeam = { property: '$team', operator: 'isNotEmpty' };

const times = <T>(count: number, make: (index: number) => T): T[] =>
  Array.from({ length: count }, (_, index) => make(index));
const query = (...conditions: unknown[]): Json => ({ combinator: 'and', conditions });
const rule = (identifier: string, overrides: Json = {}): Json => ({
  ...{ identifier, title: 'Has an owner', level: 'Bronze', query: query(hasTeam) },
  ...overrides,
});
const rules = (count: number, overrides: Json = {}): Json[] =>
  times(count, (n) => rule(`r${String(n)}`, overrides));

const LEVELS = [
  { title: 'Basic', color: 'paleBlue' },
  { title: 'Bronze', color: 'bronze' },
];
const HEAD = { identifier: 'readiness', title: 'Readiness', levels: LEVELS };

/** The same rules for every blueprint. */
const shared = (overrides: Json = {}): Json => ({
  ...HEAD,
  blueprints: ['service', 'library'],
  rules: [rule('has-owner')],
  ...overrides,
});
/** Each blueprint with its own. */
const own = (scorecards: unknown, overrides: Json = {}): Json => ({
  ...HEAD,
  scorecards,
  ...overrides,
});
/** `service` is right, and `library` has `overrides`. */
const ownLibrary = (overrides: Json): Json =>
  own({ service: { rules: rules(1) }, library: { rules: rules(1), ...overrides } });

const parsing = (input: unknown) => () => parseScorecardGroup(input);

const SHAPES = [
  { shape: 'shared', make: (overrides: Json) => shared(overrides) },
  { shape: 'own', make: (overrides: Json) => own({ service: { rules: rules(1) } }, overrides) },
];

describe('parseScorecardGroup (013 task 2.1; design D4)', () => {
  it('One standard for two blueprints: each one has a scorecard with the levels of the group', () => {
    const input = shared({
      blueprints: ['service', 'library', 'api'],
      filters: { library: query(tier), api: null },
    });
    const member = { title: 'Readiness', levels: LEVELS, rules: [rule('has-owner')] };

    const { definition, scorecards } = parseScorecardGroup(input);

    expect(definition).toEqual({ ...HEAD, rules: [rule('has-owner')] });
    expect(Object.keys(definition).sort()).toEqual(['identifier', 'levels', 'rules', 'title']);
    expect(scorecards).toEqual([
      { blueprint: 'service', definition: { ...member, identifier: 'service_readiness' } },
      {
        blueprint: 'library',
        definition: { ...member, identifier: 'library_readiness', filter: query(tier) },
      },
      { blueprint: 'api', definition: { ...member, identifier: 'api_readiness' } },
    ]);
  });

  it('with rules of each one, the group keeps none, and the order is the one written', () => {
    const { definition, scorecards } = parseScorecardGroup(
      own({
        service: { rules: [rule('a')], filter: query(tier) },
        library: { rules: [rule('b')], filter: null },
      }),
    );

    expect(definition).toEqual(HEAD);
    expect(definition).not.toHaveProperty('rules');
    const member = { title: 'Readiness', levels: LEVELS };
    expect(scorecards).toEqual([
      {
        blueprint: 'service',
        definition: {
          ...{ ...member, identifier: 'service_readiness' },
          ...{ rules: [rule('a')], filter: query(tier) },
        },
      },
      {
        blueprint: 'library',
        definition: { ...member, identifier: 'library_readiness', rules: [rule('b')] },
      },
    ]);
  });

  // 057 task 2.1 (design D1).
  it('the rules of the group can have a deadline, and each blueprint gets it', () => {
    const written = [
      rule('has-owner', { deadline: { days: 30, remindDays: [1, 7] } }),
      rule('no-deadline'),
    ];
    const kept = [
      rule('has-owner', { deadline: { days: 30, remindDays: [7, 1] } }),
      rule('no-deadline'),
    ];

    const { definition, scorecards } = parseScorecardGroup(shared({ rules: written }));

    expect(definition.rules).toEqual(kept);
    expect(scorecards.map(({ blueprint }) => blueprint)).toEqual(['service', 'library']);
    for (const member of scorecards) {
      expect(member.definition.rules).toEqual(kept);
      expect(member.definition.rules[1]).not.toHaveProperty('deadline');
    }
  });

  it('the rules of each blueprint can have their own deadline', () => {
    const ofService = [rule('a', { deadline: { days: 30, remindDays: [7, 1] } })];
    const ofLibrary = [rule('a', { deadline: { days: 90 } })];

    const { scorecards } = parseScorecardGroup(
      own({ service: { rules: ofService }, library: { rules: ofLibrary } }),
    );

    expect(scorecards.map(({ definition }) => definition.rules)).toEqual([ofService, ofLibrary]);
  });

  it.each(SHAPES)("$shape: without levels, Port's, in the group and in each one", ({ make }) => {
    const { definition, scorecards } = parseScorecardGroup(make({ levels: undefined }));
    expect(definition.levels).toEqual(DEFAULT_LEVELS);
    for (const member of scorecards) expect(member.definition.levels).toEqual(DEFAULT_LEVELS);
  });

  it.each(SHAPES)('$shape: gives objects without prototypes in every document', ({ make }) => {
    const visit = (value: unknown): void => {
      if (typeof value !== 'object' || value === null) return;
      if (!Array.isArray(value)) expect(Object.getPrototypeOf(value)).toBeNull();
      Object.values(value).forEach(visit);
    };
    const { definition, scorecards } = parseScorecardGroup(make({}));
    visit(definition);
    expect(scorecards).not.toHaveLength(0);
    for (const member of scorecards) visit(member.definition);
  });

  it('the longest identifiers still make one of a scorecard', () => {
    expect(memberIdentifier('service', 'readiness')).toBe('service_readiness');
    const longest = memberIdentifier('b'.repeat(64), 'g'.repeat(MAX.identifier));
    expect(longest).toHaveLength(100);
    expect(longest).toMatch(SCORECARD_IDENTIFIER_PATTERN);
  });

  it.each(['a', '7', 'A-b_c', 'x'.repeat(MAX.identifier)])('a group can be %s', (identifier) => {
    expect(parseScorecardGroup(shared({ identifier })).definition.identifier).toBe(identifier);
  });

  it.each([
    ...['', '_a', '-a', 'a.b', 'a:b', 'a b', 'a\n', 'año', 'x'.repeat(MAX.identifier + 1)],
    ...[7, undefined],
  ])('a group cannot be %j', (identifier) => {
    for (const { make } of SHAPES) expectInvalid(parsing(make({ identifier })), '/identifier');
  });

  it.each([null, 'text', 1, []])('refuses %j, which is not an object', (input) => {
    expectInvalid(parsing(input), '');
  });

  it.each<[string, Json]>([
    ['blueprints', { blueprints: ['library'] }],
    ['rules', { rules: rules(1) }],
    ['filters', { filters: {} }],
  ])('refuses the two shapes at once: scorecards and %s', (_key, extra) => {
    expectInvalid(parsing(own({ service: { rules: rules(1) } }, extra)), '');
  });

  it.each<[string, unknown]>([
    ['nothing', undefined],
    ['a text', 'service'],
    ['an object', { 0: 'service' }],
    ['an empty list', []],
  ])('refuses %s instead of the blueprints', (_name, blueprints) => {
    expectInvalid(parsing(shared({ blueprints })), '/blueprints');
  });

  it('refuses a group with neither shape', () => {
    expectInvalid(parsing(HEAD), '/blueprints');
  });

  it.each<[string, unknown]>([
    ['a repeated one', 'service'],
    ['a system one', '_user'],
    ['another with _', `_${MARKER}`],
    ['one that is not an identifier', `${MARKER} x`],
    ['one that is too long', 'x'.repeat(65)],
    ['a number', 7],
  ])('refuses in the blueprints %s', (_name, blueprint) => {
    expectInvalid(parsing(shared({ blueprints: ['service', blueprint] })), '/blueprints/1');
  });

  it('refuses a filter of a blueprint that is not in the group, and does not name it', () => {
    expectInvalid(parsing(shared({ filters: { [MARKER]: query(tier) } })), '/filters');
    expectInvalid(parsing(shared({ filters: { [MARKER]: null } })), '/filters');
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['a list', [{ rules: rules(1) }]],
    ['an empty object', {}],
    ['a system blueprint', { _user: { rules: rules(1) } }],
    ['another with _', { [`_${MARKER}`]: { rules: rules(1) } }],
    ['a name that is not an identifier', { [`${MARKER} x`]: { rules: rules(1) } }],
  ])('refuses as scorecards %s', (_name, scorecards) => {
    expectInvalid(parsing(own(scorecards)), '/scorecards');
  });

  it.each([
    ...['groupProperties', 'groupRelations', 'scorecardProperties', 'scorecardRelations'],
    ...['filter', MARKER],
  ])('refuses the key %s, in a group and in one of its scorecards', (key) => {
    for (const { make } of SHAPES) expectInvalid(parsing(make({ [key]: {} })), '');
    if (key !== 'filter') expectInvalid(parsing(ownLibrary({ [key]: {} })), '/scorecards/library');
  });

  it.each(['identifier', 'title', 'levels'])('a scorecard has no %s of its own', (key) => {
    expectInvalid(
      parsing(ownLibrary({ [key]: HEAD[key as keyof typeof HEAD] })),
      '/scorecards/library',
    );
  });

  const badLevel = [rule('one', { level: MARKER })];
  const badQuery = query({ ...tier, operator: MARKER });
  it.each<[string, Json]>([
    ['/title', shared({ title: ' ' })],
    ['/levels', shared({ levels: [] })],
    ['/levels/1/title', shared({ levels: [LEVELS[0], { title: '', color: 'gold' }] })],
    ['/rules', shared({ rules: undefined })],
    ['/rules/0/level', shared({ rules: badLevel })],
    ['/rules/0/query/conditions/0/operator', shared({ rules: [rule('one', { query: badQuery })] })],
    ['/filters/library/conditions/0/operator', shared({ filters: { library: badQuery } })],
    ['/title', own({ service: { rules: rules(1) } }, { title: undefined })],
    [
      '/levels/1/color',
      own({ service: { rules: rules(1) } }, { levels: [LEVELS[0], { title: 'Bronze' }] }),
    ],
    ['/scorecards/library/rules', ownLibrary({ rules: [] })],
    ['/scorecards/library/rules/0/level', ownLibrary({ rules: badLevel })],
    [
      '/scorecards/library/rules/0/query/conditions/0/operator',
      ownLibrary({ rules: [rule('one', { query: badQuery })] }),
    ],
    ['/scorecards/library/filter/conditions/0/operator', ownLibrary({ filter: badQuery })],
    ['/rules/0/deadline/days', shared({ rules: [rule('one', { deadline: { days: 366 } })] })],
    [
      '/scorecards/library/rules/0/deadline/days',
      ownLibrary({ rules: [rule('one', { deadline: { days: 366 } })] }),
    ],
  ])('a mistake is at its place in what was written: %s', (path, input) => {
    expectInvalid(parsing(input), path);
  });

  describe.each(['__proto__', 'constructor', 'prototype'])('the unsafe key %s', (key) => {
    /** `make` with `key`, as `JSON.parse` gives it: an own key. */
    const withKey = (make: (extra: Json) => Json): unknown =>
      JSON.parse(JSON.stringify(make({ [MARKER]: { rules: rules(1) } })).replace(MARKER, key));

    it.each<[string, (extra: Json) => Json]>([
      ['', shared],
      ['/rules/0', (extra) => shared({ rules: [rule('one', extra)] })],
      ['/filters', (extra) => shared({ filters: extra })],
      ['/scorecards', own],
      ['/scorecards/library', ownLibrary],
      [
        '/scorecards/library/filter/conditions/0',
        (extra) => ownLibrary({ filter: query({ ...tier, ...extra }) }),
      ],
    ])('is refused in "%s"', (path, make) => {
      expectInvalidWithin(parsing(withKey(make)), path);
    });

    it('is refused as the name of a blueprint in the list', () => {
      expectInvalid(parsing(shared({ blueprints: ['service', key] })), '/blueprints/1');
    });
  });

  describe('limits, before the rest', () => {
    const names = (count: number) => times(count, (n) => `b${String(n)}`);
    const filtersOf = (count: number) =>
      Object.fromEntries(names(count).map((name) => [name, query(tier)]));
    const ownOf = (count: number) =>
      own(Object.fromEntries(names(count).map((name) => [name, { rules: rules(1) }])));

    /** Exactly `bytes` bytes of JSON, with each scorecard within its own limits. */
    function ofBytes(bytes: number): Json {
      const COUNT = 9;
      const make = (last: number) =>
        own(
          Object.fromEntries(
            times(COUNT, (n) => [
              `b${String(n)}`,
              {
                rules: times(8, (r) =>
                  rule(`r${String(r)}`, {
                    description: 'a'.repeat(n === COUNT - 1 && r === 7 ? last : 3480),
                  }),
                ),
              },
            ]),
          ),
        );
      const last = 1 + bytes - JSON.stringify(make(1)).length;
      expect(last).toBeGreaterThan(0);
      expect(last).toBeLessThan(4096);
      return make(last);
    }

    it('are the ones of D4', () => {
      expect(defaultCatalogLimits.scorecardGroup).toEqual({
        maxPerTenant: 50,
        maxBlueprints: MAX.blueprints,
        maxBytes: MAX.bytes,
      });
    });

    /** Not about `$team`, which has a limit of its own. */
    const plain = (count: number) => rules(count, { query: query(tier) });
    const full = rules(10, { query: query(...times(10, () => tier)) });
    it.each<[string, Json, Json]>([
      [
        'scorecardGroup.maxBlueprints',
        shared({ blueprints: names(MAX.blueprints) }),
        shared({ blueprints: names(MAX.blueprints + 1) }),
      ],
      ['scorecardGroup.maxBlueprints', ownOf(MAX.blueprints), ownOf(MAX.blueprints + 1)],
      [
        // Also the ones that are not a filter: each one costs the rules once more.
        'scorecardGroup.maxBlueprints',
        shared({ blueprints: names(MAX.blueprints), filters: filtersOf(MAX.blueprints) }),
        shared({ filters: { ...filtersOf(MAX.blueprints), another: 0 } }),
      ],
      ['scorecardGroup.maxBytes', ofBytes(MAX.bytes), ofBytes(MAX.bytes + 1)],
      ['scorecard.maxRules', shared({ rules: plain(30) }), shared({ rules: plain(31) })],
      ['scorecard.maxRules', ownLibrary({ rules: plain(30) }), ownLibrary({ rules: plain(31) })],
      // Each blueprint counts apart, with its own filter.
      [
        'scorecard.maxTotalConditions',
        shared({ rules: full }),
        shared({ rules: full, filters: { library: query(tier) } }),
      ],
    ])('%s: the most that fits, and one more', (limit, most, over) => {
      expect(parsing(most)).not.toThrow();
      expectLimit(parsing(over), limit);
    });

    it('a scorecard that is too large is refused in a group that is not', () => {
      const large = { rules: rules(10, { description: 'a'.repeat(4000) }) };
      expectLimit(parsing(shared(large)), 'scorecard.maxBytes');
      expectLimit(parsing(ownLibrary(large)), 'scorecard.maxBytes');
    });

    it('come before the shape', () => {
      const wrong = { identifier: '', title: 7 };
      const many = names(MAX.blueprints + 1);
      expectLimit(parsing(shared({ ...wrong, blueprints: many })), 'scorecardGroup.maxBlueprints');
      expectLimit(parsing({ ...ofBytes(MAX.bytes + 100), ...wrong }), 'scorecardGroup.maxBytes');
      expectLimit(parsing(shared({ ...wrong, rules: plain(31) })), 'scorecard.maxRules');
      expectLimit(parsing({ ...ownLibrary({ rules: plain(31) }), ...wrong }), 'scorecard.maxRules');
    });

    it('are the ones of the deployment', () => {
      const limits = mergeCatalogLimits({ scorecardGroup: { maxBlueprints: 1 } });
      expectLimit(() => parseScorecardGroup(shared(), limits), 'scorecardGroup.maxBlueprints');
    });
  });
});
