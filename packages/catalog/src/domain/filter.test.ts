/**
 * Assumed API of `./filter.js` (005 tasks 2.1 to 2.9; design D1 to D4 and D6):
 *
 * ```ts
 * type Combinator = 'and' | 'or';
 * // Depth and unsafe keys, then limits, then shape. Knows no blueprint. Returns null-prototype data.
 * function parseFilter(input: unknown, limits?: CatalogLimits): Filter;
 * // The part of ParsedBlueprintDefinition a filter needs, declared structurally (filter-imports.test.ts).
 * interface FilterBlueprint { identifier: string; schema; statusSchema?; relations }
 * // Checks every rule against the blueprint; `blueprints` finds another one of the tenant.
 * function resolveFilter(filter: Filter, options: {
 *   blueprint: FilterBlueprint;
 *   blueprints: (identifier: string) => FilterBlueprint | undefined;
 *   now: Date;
 *   timeZone?: string;
 * }): ResolvedGroup;
 * // For the editor: the operators a property accepts, [] when unknown.
 * function filterOperators(blueprint: FilterBlueprint, property: string): readonly FilterOperator[];
 * function countFilterRules(filter: Filter): { rules: number; relations: number };
 *
 * type ResolvedRule =
 *   ResolvedGroup | ResolvedProperty | ResolvedRelation | ResolvedRelatedTo | ResolvedPath;
 * interface ResolvedGroup { kind: 'group'; combinator: Combinator; rules: ResolvedRule[] }
 * interface ResolvedProperty {
 *   kind: 'property';
 *   field:
 *     | { source: 'spec' | 'status'; name: string;
 *         valueType: 'text' | 'number' | 'boolean' | 'date' | 'list' | 'object' }
 *     | { source: 'meta'; name: 'identifier' | 'title' | 'createdAt' | 'updatedAt' | 'createdBy'
 *         | 'updatedBy' | 'team' };
 *   operator: FilterOperator;
 *   value?: string | number | boolean | Date | (string | number | boolean)[] | DateRange | ContextValue;
 * }
 * // Explicit from/to: both inclusive. Day presets: [start of day, start of next day).
 * interface DateRange { from: Date; to: Date; toInclusive: boolean }
 * interface ContextValue { context: 'user' | 'userTeams' }
 * interface ResolvedRelation {
 *   kind: 'relation'; relation: string; operator; value?: string | string[] | ContextValue }
 * interface ResolvedRelatedTo {
 *   kind: 'relatedTo'; blueprint: string; values: string[] | ContextValue;
 *   direction?: 'upstream' | 'downstream'; required?: boolean }
 * // maxHops is 1 for a plain step.
 * interface ResolvedPath {
 *   kind: 'path'; from?: string; steps: { relation: string; maxHops: number }[];
 *   values: string[] | ContextValue }
 * ```
 *
 * Counting. The top-level filter is not a rule: `maxRules` counts every item of
 * every `rules` list, groups included. Its group is depth 1. A plain step costs
 * one hop and a step with `maxHops` that many; `relation` and `relatedTo` rules
 * cost none. All three kinds of relation rule count for `maxRelationRules`, and
 * so does a rule on `$team`, which is compiled to a relation subquery.
 *
 * Size. The walk stops as soon as what it has read cannot fit in `maxBytes`.
 *
 * Failures. A limit is `CATALOG_LIMIT_EXCEEDED` with `details.limit`
 * `filter.<name>`. Anything else is `CATALOG_VALIDATION_FAILED` with one issue,
 * whose path is a JSON Pointer into the filter. An unknown key is reported at
 * the object that holds it, a missing or wrong field at the field.
 *
 * Dates are in `filter-dates.test.ts`, relation rules in
 * `filter-relations.test.ts`, the messages in `filter-messages.test.ts` and the
 * imports in `filter-imports.test.ts`.
 */
import { describe, expect, it } from 'vitest';

import {
  and,
  expectInvalid,
  expectInvalidWithin,
  expectLimit,
  MARKER,
  or,
  resolve,
  resolveRule,
  service,
  system,
} from './__fixtures__/filter-test-helpers.js';
import { countFilterRules, filterOperators, parseFilter } from './filter.js';
import { mergeCatalogLimits } from './limits.js';

const tier = { property: 'tier', operator: '=', value: 'critical' };
const system1 = { relation: 'system', operator: '=', value: 'payments' };
const times = (count: number, item: unknown): unknown[] =>
  Array.from({ length: count }, () => item);

/** `rule` inside `count` groups, built without recursion. */
function nested(count: number, rule: unknown = tier): unknown {
  let result = rule;
  for (let index = 0; index < count; index += 1) result = and(result);
  return result;
}

const languageIn = (value: string[]) => and({ property: 'language', operator: 'in', value });

/** A filter within every other limit whose JSON has exactly `bytes` bytes. */
function filterOfBytes(bytes: number): unknown {
  const values = Array.from({ length: 64 }, () => 'a'.repeat(250));
  const rest = bytes - JSON.stringify(languageIn([...values, ''])).length;
  return languageIn([...values, 'a'.repeat(rest)]);
}

/** `target`, and how many times one of its items or fields was read. */
function countReads(target: object): { spied: object; reads: () => number } {
  let count = 0;
  const spied = new Proxy(target, {
    get(from, key, receiver): unknown {
      if (key !== 'length' && Object.hasOwn(from, key)) count += 1;
      return Reflect.get(from, key, receiver);
    },
  });
  return { spied, reads: () => count };
}

describe('limits (2.1)', () => {
  it('Too many rules: one more than the limit, in nested groups', () => {
    expect(() => parseFilter(and(...times(50, tier)))).not.toThrow();
    expect(() => parseFilter(and(or(...times(49, tier))))).not.toThrow();
    expectLimit(() => parseFilter(and(...times(51, tier))), 'filter.maxRules');
    expectLimit(() => parseFilter(and(or(...times(50, tier)))), 'filter.maxRules');
    expectLimit(
      () => parseFilter(and(or(...times(24, tier)), or(...times(25, tier)))),
      'filter.maxRules',
    );
  });

  it('accepts 16 KiB and refuses one byte more', () => {
    expect(() => parseFilter(filterOfBytes(16 * 1024))).not.toThrow();
    expectLimit(() => parseFilter(filterOfBytes(16 * 1024 + 1)), 'filter.maxBytes');
  });

  it('measures the JSON of every kind of value, to the byte', () => {
    const filter = and(
      { ...tier, value: '"\\/\n\u0001\u007f\u2028 \u00e9 \u20ac \u{1f600} \ud800' },
      { ...tier, value: [0, -0, -1.5, 1e21, 1e-7, true, false, null, '', [], {}] },
      or({ ...tier, value: { from: 'a', to: undefined, other: { '\u00e9"': [1, 2] } } }),
      { property: 'tier', operator: 'isEmpty', value: undefined },
    );
    const bytes = Buffer.byteLength(JSON.stringify(filter));
    const limits = (maxBytes: number) => mergeCatalogLimits({ filter: { maxBytes } });
    expect(() => parseFilter(filter, limits(bytes))).not.toThrow();
    expectLimit(() => parseFilter(filter, limits(bytes - 1)), 'filter.maxBytes');
  });

  describe.each([16 * 1024, 1024])('stops reading at a size of %i bytes', (maxBytes) => {
    const limits = mergeCatalogLimits({ filter: { maxBytes } });
    const manyKeys = Object.fromEntries(
      Array.from({ length: 100_000 }, (_, index) => [`key${String(index)}`, 1]),
    );

    it.each<[string, object, (spied: object) => unknown]>([
      ['rules', times(100_000, {}), (rules) => ({ combinator: 'and', rules })],
      ['keys in a rule', manyKeys, (rule) => and(rule)],
      ['keys in a value', manyKeys, (value) => and({ ...tier, value })],
      ['values in a list', times(100_000, 'a'), (value) => and({ ...tier, value })],
    ])('100,000 %s', (_name, target, filterWith) => {
      const { spied, reads } = countReads(target);
      expectLimit(() => parseFilter(filterWith(spied), limits), 'filter.maxBytes');
      expect(reads()).toBeLessThanOrEqual(maxBytes);
    });

    it('nothing after a text that does not fit', () => {
      const { spied, reads } = countReads(['a'.repeat(maxBytes), ...times(1000, 'a')]);
      expectLimit(() => parseFilter(and({ ...tier, value: spied }), limits), 'filter.maxBytes');
      expect(reads()).toBe(1);
    });
  });

  it('keeps the order of the other checks under the size', () => {
    const list = { ...tier, value: times(101, 'a') };
    const relations = [...times(6, system1), list];
    const rules = [...relations, ...times(50, tier)];
    const deep = [...rules, nested(5)];
    const unsafe: unknown = JSON.parse('{"__proto__":1}');
    expectLimit(() => parseFilter(and(...relations)), 'filter.maxRelationRules');
    expectLimit(() => parseFilter(and(...rules)), 'filter.maxRules');
    expectLimit(() => parseFilter(and(...deep)), 'filter.maxDepth');
    expectInvalid(() => parseFilter(and(...deep, unsafe)), '/rules/58');
  });

  it('counts UTF-8 bytes, not characters', () => {
    expect(() => parseFilter(languageIn(Array<string>(90).fill('e'.repeat(100))))).not.toThrow();
    expectLimit(
      () => parseFilter(languageIn(Array<string>(90).fill('\u00e9'.repeat(100)))),
      'filter.maxBytes',
    );
  });

  it('accepts five levels of groups, whatever the rule inside, and refuses six', () => {
    const path = {
      property: { path: [{ relation: 'dependsOn', maxHops: 2 }] },
      operator: 'matchAny',
      value: ['a'],
    };
    expect(() => parseFilter(nested(5))).not.toThrow();
    expect(() => parseFilter(nested(5, path))).not.toThrow();
    expectLimit(() => parseFilter(nested(6)), 'filter.maxDepth');
  });

  it('checks the depth first, without overflowing the stack', () => {
    let list: unknown = 'a';
    let object: unknown = 'a';
    for (let index = 0; index < 100_000; index += 1) {
      list = [list];
      object = { a: object };
    }
    expectLimit(() => parseFilter(nested(100_000)), 'filter.maxDepth');
    expectLimit(() => parseFilter(and({ ...tier, value: list })), 'filter.maxDepth');
    expectLimit(() => parseFilter(and({ ...tier, value: object })), 'filter.maxDepth');
  });

  it('accepts 100 values in a list and refuses 101, in every kind of rule', () => {
    const values = (count: number) => times(count, 'a');
    const rules = (count: number) => [
      { property: 'language', operator: 'in', value: values(count) },
      { relation: 'system', operator: 'in', value: values(count) },
      { operator: 'relatedTo', blueprint: 'system', value: values(count) },
      { property: { path: ['system'] }, operator: 'matchAny', value: values(count) },
    ];
    for (const rule of rules(100)) expect(() => parseFilter(and(rule))).not.toThrow();
    for (const rule of rules(101)) {
      expectLimit(() => parseFilter(and(rule)), 'filter.maxListValues');
    }
  });

  it('accepts a text of 256 characters and refuses 257, alone and in a list', () => {
    const long = 'a'.repeat(257);
    expect(() => parseFilter(and({ ...tier, value: 'a'.repeat(256) }))).not.toThrow();
    expectLimit(() => parseFilter(and({ ...tier, value: long })), 'filter.maxTextLength');
    expectLimit(() => parseFilter(languageIn(['a', long])), 'filter.maxTextLength');
    expectLimit(() => parseFilter(and({ ...system1, value: long })), 'filter.maxTextLength');
  });

  it('takes the limits of the deployment', () => {
    const limits = mergeCatalogLimits({ filter: { maxRules: 2 } });
    expect(() => parseFilter(and(tier, tier), limits)).not.toThrow();
    expectLimit(() => parseFilter(and(tier, tier, tier), limits), 'filter.maxRules');
  });

  it('checks the limits before the shape', () => {
    expectLimit(() => parseFilter(and({ [MARKER]: 1 }, ...times(50, tier))), 'filter.maxRules');
  });
});

describe('unsafe keys (2.1)', () => {
  it.each(['__proto__', 'constructor', 'prototype'])('An unsafe key: %s, at any depth', (key) => {
    const unsafe = `{"${key}":{"a":1}}`;
    const rule = JSON.stringify(tier);
    for (const json of [
      `{"combinator":"and","rules":[${rule}],"${key}":{}}`,
      `{"combinator":"and","rules":[{"property":"tier","operator":"=","value":"a","${key}":1}]}`,
      `{"combinator":"and","rules":[{"property":"tier","operator":"=","value":${unsafe}}]}`,
      `{"combinator":"and","rules":[{"property":"tier","operator":"in","value":[${unsafe}]}]}`,
      `{"combinator":"and","rules":[{"combinator":"or","rules":[${unsafe}]}]}`,
    ]) {
      expectInvalidWithin(() => parseFilter(JSON.parse(json)), '');
    }
  });

  it('comes before the other limits', () => {
    const json = `{"combinator":"and","rules":[{"__proto__":1},${times(50, JSON.stringify(tier)).join()}]}`;
    expectInvalidWithin(() => parseFilter(JSON.parse(json)), '');
  });
});

describe('groups and the shape of a condition (2.2)', () => {
  it('returns the same data, without a prototype at any level', () => {
    const input = and(tier, or({ property: 'tier', operator: 'in', value: ['low'] }));
    const filter = parseFilter(input);
    expect(filter).toEqual(input);
    expect(Object.getPrototypeOf(filter)).toBeNull();
    for (const rule of filter.rules) expect(Object.getPrototypeOf(rule)).toBeNull();
  });

  it('Nested groups', () => {
    expect(
      resolve(
        and(
          { property: 'language', operator: '=', value: 'go' },
          or(tier, { ...tier, value: 'low' }),
        ),
      ),
    ).toEqual({
      kind: 'group',
      combinator: 'and',
      rules: [
        {
          kind: 'property',
          field: { source: 'spec', name: 'language', valueType: 'text' },
          operator: '=',
          value: 'go',
        },
        {
          kind: 'group',
          combinator: 'or',
          rules: ['critical', 'low'].map((value) => ({
            kind: 'property',
            field: { source: 'spec', name: 'tier', valueType: 'text' },
            operator: '=',
            value,
          })),
        },
      ],
    });
  });

  it.each([
    ['nothing', undefined, ''],
    ['null', null, ''],
    ['a text', MARKER, ''],
    ['a list', [tier], ''],
    ['an unknown key of the filter', { ...and(tier), [MARKER]: 1 }, ''],
    ['no combinator', { rules: [tier] }, '/combinator'],
    ['an unknown combinator', { combinator: MARKER, rules: [tier] }, '/combinator'],
    ['a combinator in capitals', { combinator: 'AND', rules: [tier] }, '/combinator'],
    ['no rules', { combinator: 'and' }, '/rules'],
    ['rules that are no list', { combinator: 'and', rules: tier }, '/rules'],
    ['empty rules', and(), '/rules'],
    ['empty rules in a nested group', and(tier, or()), '/rules/1/rules'],
    ['an unknown key of a nested group', and(tier, { ...or(tier), [MARKER]: 1 }), '/rules/1'],
    ['a rule that is no object', and(tier, MARKER), '/rules/1'],
    ['a rule that is a list', and([tier]), '/rules/0'],
    ['an empty rule', and({}), '/rules/0'],
    ['an unknown key of a rule', and(tier, { ...tier, [MARKER]: 1 }), '/rules/1'],
    ['a property and a relation at once', and({ ...tier, relation: 'system' }), '/rules/0'],
    ['a rule and a group at once', and({ ...tier, ...or(tier) }), '/rules/0'],
    ['no operator', and({ property: 'tier', value: 'a' }), '/rules/0/operator'],
    ['an unknown operator', and({ ...tier, operator: MARKER }), '/rules/0/operator'],
    ['an inherited name as operator', and({ ...tier, operator: 'toString' }), '/rules/0/operator'],
    ['the correct spelling', and({ ...tier, operator: 'doesNotContain' }), '/rules/0/operator'],
    ['a property that is a number', and({ ...tier, property: 3 }), '/rules/0/property'],
  ])('refuses %s', (_name, input, path) => {
    expectInvalid(() => parseFilter(input), path);
  });

  it('refuses a condition as the filter', () => {
    expectInvalidWithin(() => parseFilter(tier), '');
  });

  it('counts the rules, groups included, and the relation rules of the three kinds', () => {
    const filter = parseFilter(
      and(
        tier,
        system1,
        or(
          { operator: 'relatedTo', blueprint: 'system', value: 'a' },
          { property: { path: ['system'] }, operator: 'matchAny', value: 'a' },
        ),
      ),
    );
    expect(countFilterRules(filter)).toEqual({ rules: 5, relations: 3 });
    expect(countFilterRules(parseFilter(and(tier)))).toEqual({ rules: 1, relations: 0 });
  });

  it('counts a rule on $team as a relation rule, and no other meta-property', () => {
    const onTeam = { property: '$team', operator: '=', value: 'platform' };
    const createdBy = { property: '$createdBy', operator: '=', value: 'ana' };
    const updatedBy = { property: '$updatedBy', operator: '=', value: 'ana' };
    const filter = parseFilter(and(tier, system1, onTeam, createdBy, or(onTeam, updatedBy)));
    expect(countFilterRules(filter)).toEqual({ rules: 7, relations: 3 });
  });
});

const EMPTY = ['isEmpty', 'isNotEmpty'];
const EXACT = ['=', '!=', 'in', 'notIn'];
const COMPARE = ['=', '!=', '>', '>=', '<', '<='];
const TEXT = [
  ...EXACT,
  'contains',
  'doesNotContains',
  'beginsWith',
  'doesNotBeginsWith',
  'endsWith',
  'doesNotEndsWith',
];
const NUMBER = [...COMPARE, 'in', 'notIn'];
const DATE = [...COMPARE, 'between', 'notBetween'];
const LIST = ['contains', 'doesNotContains', 'containsAny'];
const OPERATORS = [...new Set([...TEXT, ...NUMBER, ...DATE, ...LIST, ...EMPTY])];

const ISO = '2026-12-23T08:00:00Z';
const spec = (name: string, valueType: string) => ({ source: 'spec', name, valueType });
const meta = (name: string) => ({ source: 'meta', name });

/** The table of D1: property, field, accepted operators, a value of its type. */
const MATRIX: [string, object, string[], string | number | boolean][] = [
  ['tier', spec('tier', 'text'), [...TEXT, ...EMPTY], 'critical'],
  ['language', spec('language', 'text'), [...TEXT, ...EMPTY], 'go'],
  ['url', spec('url', 'text'), [...TEXT, ...EMPTY], 'https://a.example'],
  ['replicas', spec('replicas', 'number'), [...NUMBER, ...EMPTY], 1.5],
  ['instances', spec('instances', 'number'), [...NUMBER, ...EMPTY], 3],
  ['priority', spec('priority', 'number'), [...NUMBER, ...EMPTY], 2],
  ['active', spec('active', 'boolean'), ['=', '!=', ...EMPTY], false],
  ['releasedAt', spec('releasedAt', 'date'), [...DATE, ...EMPTY], ISO],
  ['tags', spec('tags', 'list'), [...LIST, ...EMPTY], 'a'],
  ['ports', spec('ports', 'list'), [...LIST, ...EMPTY], 80],
  ['flags', spec('flags', 'list'), [...LIST, ...EMPTY], true],
  ['config', spec('config', 'object'), EMPTY, 'a'],
  [
    'status:health',
    { source: 'status', name: 'health', valueType: 'text' },
    [...TEXT, ...EMPTY],
    'ok',
  ],
  ['$identifier', meta('identifier'), TEXT, 'a'],
  ['$title', meta('title'), TEXT, 'a'],
  ['$createdAt', meta('createdAt'), DATE, ISO],
  ['$updatedAt', meta('updatedAt'), DATE, ISO],
  ['$createdBy', meta('createdBy'), EXACT, 'a@example.com'],
  ['$updatedBy', meta('updatedBy'), EXACT, 'a@example.com'],
  ['$team', meta('team'), [...EXACT, ...EMPTY], 'platform'],
];

/** The value an operator takes, as written and as resolved. */
function valueFor(operator: string, sample: string | number | boolean) {
  const resolved = sample === ISO ? new Date(ISO) : sample;
  if (EMPTY.includes(operator)) return { written: {}, resolved: {} };
  if (['in', 'notIn', 'containsAny'].includes(operator)) {
    return { written: { value: [sample] }, resolved: { value: [resolved] } };
  }
  if (operator === 'between' || operator === 'notBetween') {
    return {
      written: { value: { from: ISO, to: ISO } },
      resolved: { value: { from: new Date(ISO), to: new Date(ISO), toInclusive: true } },
    };
  }
  return { written: { value: sample }, resolved: { value: resolved } };
}

describe('properties and operators by type (2.3, 2.4, 2.5)', () => {
  it.each(MATRIX)('%s accepts the operators of its type', (property, field, accepted, sample) => {
    expect([...filterOperators(service, property)].sort()).toEqual([...accepted].sort());
    for (const operator of accepted) {
      const { written, resolved } = valueFor(operator, sample);
      expect(resolveRule({ property, operator, ...written }), operator).toEqual({
        kind: 'property',
        field,
        operator,
        ...resolved,
      });
    }
  });

  it.each(MATRIX)('%s refuses every other operator', (property, _field, accepted, sample) => {
    for (const operator of OPERATORS.filter((item) => !accepted.includes(item))) {
      const { written } = valueFor(operator, sample);
      expectInvalid(() => resolve(and({ property, operator, ...written })), '/rules/0/operator');
    }
  });

  it('An operator that does not fit: contains on a number, in the second rule', () => {
    expectInvalid(
      () => resolve(and(tier, { property: 'replicas', operator: 'contains', value: '3' })),
      '/rules/1/operator',
    );
  });

  it('gives the path inside a nested group', () => {
    expectInvalid(
      () => resolve(and(tier, or(tier, { ...tier, property: MARKER }))),
      '/rules/1/rules/1/property',
    );
  });

  it.each([
    MARKER,
    '',
    '$nope',
    '$identifier ',
    'toString',
    'system',
    'spec:tier',
    `tier"' OR 1=1 --`,
  ])('refuses the unknown property %j', (property) => {
    expectInvalid(() => resolve(and({ ...tier, property })), '/rules/0/property');
    expect(filterOperators(service, property)).toEqual([]);
  });

  it.each(['__proto__', 'constructor', 'prototype'])(
    'refuses the inherited name %s as a property',
    (property) => {
      expectInvalid(() => resolve(and({ ...tier, property })), '/rules/0/property');
      expect(filterOperators(service, property)).toEqual([]);
    },
  );

  it('A value that looks like SQL: is kept as plain text', () => {
    const value = `%_\\'"; drop table catalog_entity; --`;
    expect(resolveRule({ property: 'language', operator: 'contains', value })).toMatchObject({
      value,
    });
  });

  it.each([
    ['tier', '=', 3],
    ['tier', '=', null],
    ['tier', '=', ['critical']],
    ['tier', '=', { [MARKER]: 1 }],
    ['tier', 'contains', true],
    ['tier', 'in', 'critical'],
    ['tier', 'in', []],
    ['tier', 'in', ['critical', 3]],
    ['tier', 'notIn', [null]],
    ['replicas', '=', '3'],
    ['replicas', '>', true],
    ['replicas', 'in', []],
    ['replicas', 'in', [1, '3']],
    ['active', '=', 'true'],
    ['active', '=', 1],
    ['tags', 'contains', 3],
    ['tags', 'contains', ['a']],
    ['tags', 'containsAny', 'a'],
    ['tags', 'containsAny', []],
    ['tags', 'containsAny', ['a', 3]],
    ['ports', 'contains', '80'],
    ['$title', '=', 3],
    ['$team', 'in', 'platform'],
    ['$team', 'in', []],
    ['$createdBy', '=', ['a']],
  ])('refuses the value of %s %s %j', (property, operator, value) => {
    expectInvalidWithin(() => resolve(and({ property, operator, value })), '/rules/0/value');
  });

  it('refuses a missing value, and a value where there is none to take', () => {
    expectInvalid(() => resolve(and({ property: 'tier', operator: '=' })), '/rules/0/value');
    for (const operator of EMPTY) {
      expectInvalid(
        () => resolve(and({ property: 'tier', operator, value: MARKER })),
        '/rules/0/value',
      );
    }
  });

  it('A property of the observed status', () => {
    const rule = { operator: '=', value: 'ok' };
    expect(resolveRule({ property: 'status:health', ...rule })).toMatchObject({
      field: { source: 'status', name: 'health' },
    });
    expectInvalid(() => resolve(and({ property: 'health', ...rule })), '/rules/0/property');
  });

  it.each(['status:tier', 'status:', 'status:toString', `status:${MARKER}`])(
    'refuses %s, which the status does not have',
    (property) => {
      expectInvalid(() => resolve(and({ ...tier, property })), '/rules/0/property');
      expect(filterOperators(service, property)).toEqual([]);
    },
  );

  it('refuses a status property when the blueprint has no status', () => {
    expectInvalid(
      () => resolve(and({ ...tier, property: 'status:health' }), { blueprint: system }),
      '/rules/0/property',
    );
  });
});

describe('the caller, on properties (2.8)', () => {
  const user = { context: 'user', property: '$identifier' };
  const userTeams = { context: 'userTeams', property: '$identifier' };

  it.each([
    ['$createdBy', '='],
    ['$createdBy', '!='],
    ['$updatedBy', '='],
    ['$updatedBy', '!='],
  ])('accepts the caller on %s %s', (property, operator) => {
    expect(resolveRule({ property, operator, value: user })).toEqual({
      kind: 'property',
      field: { source: 'meta', name: property.slice(1) },
      operator,
      value: { context: 'user' },
    });
  });

  it.each(['in', 'notIn'])('accepts the teams of the caller on $team %s', (operator) => {
    const expected = {
      kind: 'property',
      field: { source: 'meta', name: 'team' },
      operator,
      value: { context: 'userTeams' },
    };
    expect(resolveRule({ property: '$team', operator, value: userTeams })).toEqual(expected);
    expect(resolveRule({ property: '$team', operator, value: ['My Teams'] })).toEqual(expected);
  });

  it('takes "My Teams" as plain text on any other property', () => {
    expect(
      resolveRule({ property: 'language', operator: 'in', value: ['My Teams'] }),
    ).toMatchObject({ value: ['My Teams'] });
  });

  it.each([
    ['the caller on $team', '$team', 'in', user],
    ['the teams on $createdBy', '$createdBy', 'in', userTeams],
    ['the caller on $identifier', '$identifier', '=', user],
    ['the caller on a text property', 'language', '=', user],
    ['the teams on a text property', 'language', 'in', userTeams],
    ['the teams on a list', 'tags', 'containsAny', userTeams],
    ['another property of the user', '$createdBy', '=', { ...user, property: '$title' }],
    ['a named property of the user', '$createdBy', '=', { ...user, property: MARKER }],
    ['no property of the user', '$createdBy', '=', { context: 'user' }],
    ['an unknown context', '$createdBy', '=', { ...user, context: MARKER }],
    ['an unknown key', '$createdBy', '=', { ...user, [MARKER]: 1 }],
    ['the caller in a list', '$createdBy', 'in', [user]],
  ])('refuses %s', (_name, property, operator, value) => {
    expectInvalidWithin(() => resolve(and({ property, operator, value })), '/rules/0/value');
  });
});
