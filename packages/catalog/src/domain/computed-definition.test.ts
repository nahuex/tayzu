/**
 * Task 2.1 of 011-catalog-advanced-properties (design D2, D4, Limits): the
 * three lists of a blueprint, without looking at any other blueprint.
 *
 * A limit is `CATALOG_LIMIT_EXCEEDED` with `details.limit`. Anything else is
 * `CATALOG_VALIDATION_FAILED` with one issue, whose path is a JSON Pointer.
 */
import { describe, expect, it } from 'vitest';

import {
  catchError,
  expectInvalid,
  expectInvalidWithin,
  expectLimit,
} from './__fixtures__/filter-test-helpers.js';
import { namedInputs, parseComputedDefinitions, usesTime } from './computed-definition.js';
import { defaultCatalogLimits } from './limits.js';

type Json = Record<string, unknown>;

const LISTS = ['mirrorProperties', 'calculationProperties', 'aggregationProperties'] as const;
const COUNT = { calculationBy: 'entities', func: 'count' };
const OPEN = { property: 'status', operator: '=', value: 'OPEN' };

const mirror = (rest: Json = {}): Json => ({ title: 'M', path: 'system.$title', ...rest });
const calculation = (rest: Json = {}): Json => ({
  title: 'C',
  type: 'string',
  calculation: '.identifier',
  ...rest,
});
const aggregation = (rest: Json = {}): Json => ({
  title: 'A',
  target: 'incident',
  calculationSpec: COUNT,
  ...rest,
});
const VALID = {
  mirrorProperties: mirror(),
  calculationProperties: calculation(),
  aggregationProperties: aggregation(),
};

const parse = (input: Json, taken: string[] = []) =>
  parseComputedDefinitions(input, { taken: new Set(taken), limits: defaultCatalogLimits });
const parsing =
  (input: Json, taken: string[] = []) =>
  () =>
    parse(input, taken);

const oneMirror = (rest: Json) => ({ mirrorProperties: { x: mirror(rest) } });
const oneCalculation = (rest: Json) => ({ calculationProperties: { x: calculation(rest) } });
const oneAggregation = (rest: Json) => ({ aggregationProperties: { x: aggregation(rest) } });
const withQuery = (...rules: unknown[]) => oneAggregation({ query: { combinator: 'and', rules } });

const MIRROR = '/mirrorProperties/x';
const CALCULATION = '/calculationProperties/x';
const AGGREGATION = '/aggregationProperties/x';

const many = (count: number, item: Json): Json =>
  Object.fromEntries(Array.from({ length: count }, (_, index) => [`p${String(index)}`, item]));
const messageOf = (input: Json) => catchError(parsing(input)).issues?.[0]?.message;

describe('the three lists (011 task 2.1; design D2)', () => {
  it('reads the example of D2, with a plain title as English', () => {
    const domain = { title: 'Domain', path: 'system.domain.$title' };
    const docs = {
      title: { en: 'Docs', es: 'Documentos' },
      type: 'string',
      format: 'url',
      calculation: '"https://docs.example.com/" + .identifier',
    };
    const query = { combinator: 'and', rules: [OPEN] };
    const openIncidents = aggregation({ title: 'Open incidents', query });

    expect(
      parse({
        identifier: 'service',
        mirrorProperties: { domain },
        calculationProperties: { docs },
        aggregationProperties: { openIncidents },
      }),
    ).toEqual({
      mirrorProperties: { domain: { ...domain, title: { en: 'Domain' } } },
      calculationProperties: { docs },
      aggregationProperties: {
        openIncidents: { ...openIncidents, title: { en: 'Open incidents' } },
      },
    });
  });

  it.each([
    ['absent', { identifier: 'service' }],
    ['empty', { mirrorProperties: {}, calculationProperties: {}, aggregationProperties: {} }],
  ])('gives nothing when the three are %s', (_, input) => {
    expect(parse(input)).toBeUndefined();
  });

  it('gives always the three lists, in the order in which they were written', () => {
    const result = parse({ mirrorProperties: { z: mirror(), a: mirror(), m: mirror() } });

    expect(Object.keys(result?.mirrorProperties ?? {})).toEqual(['z', 'a', 'm']);
    expect(result?.calculationProperties).toEqual({});
    expect(result?.aggregationProperties).toEqual({});
  });

  it.each(LISTS)('%s: the title, the icon, the keys and the name', (list) => {
    const one = (rest: Json, name = 'x') => ({ [list]: { [name]: { ...VALID[list], ...rest } } });

    expect(parse(one({ icon: 'Server' }))?.[list]['x']).toMatchObject({ icon: 'Server' });
    expectInvalidWithin(parsing(one({ icon: 7 })), `/${list}/x/icon`);
    expectInvalidWithin(parsing(one({ title: undefined })), `/${list}/x/title`);
    expectInvalidWithin(parsing(one({ title: { xx: 'No' } })), `/${list}/x/title`);
    expectInvalid(parsing(one({ surprise: true })), `/${list}/x`);
    expectInvalidWithin(parsing(one({}, '1x')), `/${list}`);
    expectInvalid(parsing(one({}, 'tier'), ['tier']), `/${list}/tier`);
    expectInvalid(parsing({ [list]: { x: 'text' } }), `/${list}/x`);
    expectInvalid(parsing({ [list]: [] }), `/${list}`);
  });

  it.each([
    [LISTS[0], LISTS[1]],
    [LISTS[0], LISTS[2]],
    [LISTS[1], LISTS[2]],
  ])('refuses a name that is in %s and in %s', (first, second) => {
    const error = catchError(
      parsing({ [first]: { same: VALID[first] }, [second]: { same: VALID[second] } }),
    );
    expect(error.code).toBe('CATALOG_VALIDATION_FAILED');
    expect([`/${first}/same`, `/${second}/same`]).toContain(error.issues?.[0]?.path);
  });

  it.each(LISTS)('%s: refuses __proto__, and inherits no name', (list) => {
    const unsafe = JSON.parse(`{"__proto__":${JSON.stringify(VALID[list])}}`) as Json;
    expect(catchError(parsing({ [list]: unsafe })).code).toBe('CATALOG_VALIDATION_FAILED');

    const names = parse({ [list]: { x: VALID[list] } })?.[list] ?? {};
    expect(Object.hasOwn(names, 'x')).toBe(true);
    expect(Object.hasOwn(names, 'toString')).toBe(false);
  });
});

describe('the limits (011 design, Limits)', () => {
  it('has the numbers of the design', () => {
    expect(defaultCatalogLimits).toMatchObject({
      computed: {
        maxMirrors: 20,
        maxCalculations: 20,
        maxAggregations: 10,
        maxPathSteps: 5,
        maxExpressionLength: 4096,
        maxQueryRules: 20,
      },
    });
  });

  const path = (steps: number) => 'r.'.repeat(steps) + '$title';
  const steps = (count: number) => ({ pathFilter: [{ path: Array<string>(count).fill('r') }] });
  const rules = (count: number) => withQuery(...Array<unknown>(count).fill(OPEN));

  it.each<[string, (count: number) => Json, number]>([
    ['maxMirrors', (count) => ({ mirrorProperties: many(count, mirror()) }), 20],
    ['maxCalculations', (count) => ({ calculationProperties: many(count, calculation()) }), 20],
    ['maxAggregations', (count) => ({ aggregationProperties: many(count, aggregation()) }), 10],
    ['maxPathSteps', (count) => oneMirror({ path: path(count) }), 5],
    ['maxPathSteps', (count) => oneAggregation(steps(count)), 5],
    ['maxExpressionLength', (count) => oneCalculation({ calculation: '1'.padEnd(count) }), 4096],
    ['maxQueryRules', rules, 20],
  ])('%s', (limit, make, max) => {
    expect(parse(make(max))).toBeDefined();
    expectLimit(parsing(make(max + 1)), `computed.${limit}`);
  });
});

describe('a mirror (011 design D2)', () => {
  it.each(['$identifier', '$title', '$team', '$createdAt', '$updatedAt', 'tier', 'status:health'])(
    'accepts a path that ends in %s',
    (end) => {
      const path = `system.${end}`;
      expect(parse(oneMirror({ path }))?.mirrorProperties['x']).toEqual({
        title: { en: 'M' },
        path,
      });
    },
  );

  it.each([
    ['no relation', '$title'],
    ['no relation, a property', 'tier'],
    ['another $', 'system.$createdBy'],
    ['a $ in the middle', 'system.$title.tier'],
    ['an empty step', 'system..tier'],
    ['no end', 'system.'],
    ['nothing', ''],
    ['no text', ['system', '$title']],
    ['missing', undefined],
  ])('refuses a path with %s', (_, path) => {
    expectInvalid(parsing(oneMirror({ path })), `${MIRROR}/path`);
  });
});

describe('a calculation (011 design D2, D4)', () => {
  it.each<[Json, Json]>([
    ...['string', 'number', 'boolean', 'object'].map((type): [Json, Json] => [{ type }, { type }]),
    ...['url', 'email', 'date-time', 'markdown', 'yaml'].map((format): [Json, Json] => [
      { format },
      { type: 'string', format },
    ]),
    [{ type: 'array' }, { type: 'array', items: { type: 'string' } }],
    [
      { type: 'array', items: { type: 'number' } },
      { type: 'array', items: { type: 'number' } },
    ],
    [
      { colorized: true, colors: { high: 'red' } },
      { colorized: true, colors: { high: 'red' } },
    ],
  ])('accepts %j', (rest, expected) => {
    expect(parse(oneCalculation(rest))?.calculationProperties['x']).toMatchObject(expected);
  });

  it.each<[string, Json]>([
    ['type', { type: 'integer' }],
    ['type', { type: undefined }],
    ['format', { format: 'surprise' }],
    ['format', { type: 'number', format: 'url' }],
    ['items', { items: { type: 'string' } }],
    ['items', { type: 'array', items: { type: 'surprise' } }],
    ['colorized', { colorized: 'yes' }],
    ['colors', { colorized: true, colors: { high: 'gold' } }],
    ['calculation', { calculation: undefined }],
    ['calculation', { calculation: 7 }],
    ['calculation', { calculation: '' }],
  ])('refuses at %s: %j', (key, rest) => {
    expectInvalidWithin(parsing(oneCalculation(rest)), `${CALCULATION}/${key}`);
  });

  it('says why it refuses what Port has and Tayzu does not', () => {
    const unknownFormat = messageOf(oneCalculation({ format: 'surprise' }));
    for (const format of ['user', 'team', 'ipv6']) {
      expectInvalid(parsing(oneCalculation({ format })), `${CALCULATION}/format`);
      expect(messageOf(oneCalculation({ format }))).not.toBe(unknownFormat);
    }
    expectInvalidWithin(parsing(oneCalculation({ spec: 'open-api' })), CALCULATION);
    expect(messageOf(oneCalculation({ spec: 'open-api' }))).not.toBe(
      messageOf(oneCalculation({ surprise: 'open-api' })),
    );
  });

  it.each(['env.HOME', '$ENV.HOME', 'input', '(.identifier', '.identifier)', '"\\(env)"'])(
    'refuses the expression %s',
    (expression) => {
      expectInvalid(
        parsing(oneCalculation({ calculation: expression })),
        `${CALCULATION}/calculation`,
      );
    },
  );

  it.each(['.properties.other', '.properties["other"]'])(
    'refuses %s when it is another calculation, and not when it is a mirror',
    (expression) => {
      const x = calculation({ calculation: `${expression} // ""` });
      expectInvalid(
        parsing({ calculationProperties: { x, other: calculation() } }),
        `${CALCULATION}/calculation`,
      );
      expect(
        parse({ calculationProperties: { x }, mirrorProperties: { other: mirror() } }),
      ).toBeDefined();
    },
  );
});

describe('an aggregation (011 design D2)', () => {
  const entities = (rest: Json): Json => ({ calculationBy: 'entities', ...rest });
  const property = (rest: Json): Json => ({
    calculationBy: 'property',
    property: 'hours',
    ...rest,
  });

  it.each<[Json, Json]>([
    [COUNT, {}],
    ...['hour', 'day', 'week', 'month'].map((averageOf): [Json, Json] => [
      entities({ func: 'average', averageOf }),
      { measureTimeBy: '$createdAt' },
    ]),
    [entities({ func: 'average', averageOf: 'day', measureTimeBy: 'at' }), {}],
    ...['sum', 'min', 'max', 'median'].map((func): [Json, Json] => [property({ func }), {}]),
    [property({ func: 'average' }), { averageOf: 'total' }],
    [property({ func: 'average', averageOf: 'total' }), {}],
    [property({ func: 'average', averageOf: 'week' }), { measureTimeBy: '$createdAt' }],
    [property({ func: 'average', averageOf: 'week', measureTimeBy: 'at' }), {}],
  ])('accepts %j, and adds %j', (calculationSpec, added) => {
    expect(
      parse(oneAggregation({ calculationSpec }))?.aggregationProperties['x']?.calculationSpec,
    ).toMatchObject({ ...calculationSpec, ...added });
  });

  it.each<[string, Json | undefined]>([
    ['', undefined],
    ['/calculationBy', { calculationBy: 'surprise', func: 'count' }],
    ['/func', entities({ func: 'sum' })],
    ['/func', property({ func: 'count' })],
    ['/averageOf', entities({ func: 'average' })],
    ['/averageOf', entities({ func: 'average', averageOf: 'total' })],
    ['/averageOf', property({ func: 'average', averageOf: 'year' })],
    ['/measureTimeBy', entities({ func: 'average', averageOf: 'day', measureTimeBy: 7 })],
    ['/property', { calculationBy: 'property', func: 'sum' }],
    ['', { ...COUNT, surprise: true }],
  ])('refuses at calculationSpec%s: %j', (path, calculationSpec) => {
    expectInvalid(
      parsing(oneAggregation({ calculationSpec })),
      `${AGGREGATION}/calculationSpec${path}`,
    );
  });

  it('says why it refuses countDistinct', () => {
    const withFunc = (func: string) => oneAggregation({ calculationSpec: property({ func }) });
    expectInvalid(parsing(withFunc('countDistinct')), `${AGGREGATION}/calculationSpec/func`);
    expect(messageOf(withFunc('countDistinct'))).not.toBe(messageOf(withFunc('surprise')));
  });

  it.each([undefined, 7, ''])('refuses the target %j', (target) => {
    expectInvalid(parsing(oneAggregation({ target })), `${AGGREGATION}/target`);
  });

  it('keeps a query with conditions on properties and relations', () => {
    const query = {
      combinator: 'or',
      rules: [OPEN, { relation: 'service', operator: 'isNotEmpty' }],
    };
    expect(parse(oneAggregation({ query }))?.aggregationProperties['x']?.query).toEqual(query);
  });

  it.each<[string, unknown]>([
    ['a group', { combinator: 'and', rules: [OPEN] }],
    ['a path', { property: { path: ['service'] }, operator: 'matchAny', value: ['a'] }],
    ['relatedTo', { operator: 'relatedTo', blueprint: 'service', value: 'a' }],
    ['a scorecard', { scorecard: 'readiness', operator: '=', value: 'Gold' }],
    ['no condition', 'text'],
  ])('refuses a query with %s', (_, rule) => {
    expectInvalidWithin(parsing(withQuery(OPEN, rule)), `${AGGREGATION}/query/rules/1`);
  });

  it.each<[string, unknown]>([
    ['/combinator', { combinator: 'xor', rules: [OPEN] }],
    ['/rules', { combinator: 'and', rules: 'text' }],
    ['', 'text'],
  ])('refuses a wrong query at query%s', (path, query) => {
    expectInvalid(parsing(oneAggregation({ query })), `${AGGREGATION}/query${path}`);
  });

  it.each([[{ path: ['system', 'domain'] }], [{ path: ['service'], fromBlueprint: 'incident' }]])(
    'accepts the path %j',
    (step) => {
      const pathFilter = [step];
      expect(parse(oneAggregation({ pathFilter }))?.aggregationProperties['x']?.pathFilter).toEqual(
        pathFilter,
      );
    },
  );

  it.each<[string, unknown]>([
    ['two paths', [{ path: ['a'] }, { path: ['b'] }]],
    ['no path', []],
    ['an object', { path: ['a'] }],
    ['no step', [{ path: [] }]],
    ['a step that is no text', [{ path: [7] }]],
    ['another start', [{ path: ['a'], fromBlueprint: 'service' }]],
    ['an unknown key', [{ path: ['a'], surprise: true }]],
  ])('refuses a pathFilter with %s', (_, pathFilter) => {
    expectInvalidWithin(parsing(oneAggregation({ pathFilter })), `${AGGREGATION}/pathFilter`);
  });
});

describe('what an expression uses (011 design D4, D5)', () => {
  it.each<[string, string[]]>([
    ['.identifier', []],
    ['.properties.a + .properties.b_2 + .properties.a', ['a', 'b_2']],
    ['.properties["a-b"]', ['a-b']],
    ['.properties.["a-b"]', ['a-b']],
    ['"see \\(.properties.a)"', ['a']],
    ['.properties.a # .properties.b', ['a']],
    ['.title # .properties["b"]\n | . + .properties.c', ['c']],
    ['.relations.a', []],
  ])('namedInputs of %j', (expression, names) => {
    expect([...namedInputs(expression)].sort()).toEqual(names);
  });

  it.each<[string, boolean]>([
    ['now', true],
    ['(now - 60) | todate', true],
    ['"at \\(now)"', true],
    ['.now', false],
    ['.properties.now', false],
    ['.identifier # now', false],
    ['"now"', false],
    ['.nowhere', false],
    ['.a | nowish', false],
  ])('usesTime of %j is %j', (expression, expected) => {
    expect(usesTime(expression)).toBe(expected);
  });
});
