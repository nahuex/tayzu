/**
 * Tasks 2.1 to 2.3 of openspec/changes/060-catalog-timer-and-page-properties (design D1, D4, D7, D8): timers, pages,
 * Proto and links with a text. What is stored and shown is tested elsewhere.
 */
import { describe, expect, it } from 'vitest';

import { parseBlueprintDefinition } from './blueprint-definition.js';
import { checkCompatibility } from './compatibility.js';
import { parseComputedDefinitions } from './computed-definition.js';
import { computedProblems, resolveComputed, type ComputedBlueprint } from './computed-resolve.js';
import { compileEntityValidator } from './entity-validator.js';
import { isCatalogError, type CatalogError } from './errors.js';
import { findField } from './filter-operators.js';
import { defaultCatalogLimits } from './limits.js';
import { parsePropertyDefinition } from './property-schema.js';

type Json = Record<string, unknown>;

const PATH = '/schema/properties/x';
const title = { en: 'Title' };
const text = (rest: Json = {}): Json => ({ type: 'string', title, ...rest });
const object = (rest: Json = {}): Json => ({ type: 'object', title, ...rest });
const number: Json = { type: 'number', title };
const listOf = (items: Json): Json => ({ type: 'array', title, items });

const TIMER = text({ format: 'timer' });
const LINK = object({ format: 'labeled-url' });
const PAGE = text({ format: 'url', spec: 'embedded-url' });
const DATE = '2026-12-31T10:00:00Z';

function blueprint(properties: Json, rest: Json = {}) {
  return parseBlueprintDefinition({
    identifier: 'service',
    title,
    schema: { properties },
    ...rest,
  });
}

const many = (count: number, definition: Json, prefix = 'p'): Json =>
  Object.fromEntries(
    Array.from({ length: count }, (_, index) => [`${prefix}${String(index)}`, definition]),
  );

function thrownBy(run: () => unknown): CatalogError {
  try {
    run();
  } catch (error) {
    if (isCatalogError(error)) return error;
    throw error;
  }
  throw new Error('expected it to be refused');
}

/** The places of the issues. */
function refusedAt(run: () => unknown): string[] {
  const error = thrownBy(run);
  expect(error.code).toBe('CATALOG_VALIDATION_FAILED');
  return (error.issues ?? []).map(({ path }) => path);
}

const parsing = (definition: Json) => () => parsePropertyDefinition(definition, PATH);

describe('the definition of an advanced format (2.1; D1, D4, D7)', () => {
  it.each<[string, Json]>([
    ['a timer', TIMER],
    ['proto', text({ format: 'proto' })],
    ['a link with a text', LINK],
    ['embedded-url in a url', PAGE],
    ...['open-api', 'async-api'].flatMap((spec): [string, Json][] => [
      [`${spec} in a url`, text({ format: 'url', spec })],
      [`${spec} in a yaml`, text({ format: 'yaml', spec })],
      [`${spec} in an object`, object({ spec })],
    ]),
  ])('accepts %s', (_, definition) => {
    expect(parsing(definition)()).toEqual(definition);
  });

  it.each<[string, Json]>([
    ['embedded-url in a yaml', text({ format: 'yaml', spec: 'embedded-url' })],
    ['embedded-url in an object', object({ spec: 'embedded-url' })],
    ['embedded-url in a text with no format', text({ spec: 'embedded-url' })],
    ['open-api in a text with no format', text({ spec: 'open-api' })],
    ['open-api in markdown', text({ format: 'markdown', spec: 'open-api' })],
    ['async-api in proto', text({ format: 'proto', spec: 'async-api' })],
    ['open-api in a timer', text({ format: 'timer', spec: 'open-api' })],
    ['open-api in a link with a text', object({ format: 'labeled-url', spec: 'open-api' })],
    ['open-api in a number', { ...number, spec: 'open-api' }],
    ['a spec that does not exist', text({ format: 'url', spec: 'surprise' })],
    ['a spec that is not a text', text({ format: 'url', spec: 1 })],
  ])('refuses %s', (_, definition) => {
    expect(refusedAt(parsing(definition))).toEqual([`${PATH}/spec`]);
  });

  it('refuses another format in an object', () => {
    expect(refusedAt(parsing(object({ format: 'url' })))).toEqual([`${PATH}/format`]);
  });

  it.each<[string, unknown]>([
    ['default', DATE],
    ['enum', [DATE]],
    ['enumColors', { [DATE]: 'red' }],
    ['pattern', '^2'],
    ['minLength', 1],
    ['maxLength', 100],
  ])('refuses %s in a timer', (keyword, value) => {
    expect(refusedAt(parsing({ ...TIMER, [keyword]: value }))).toEqual([`${PATH}/${keyword}`]);
  });

  it.each<[string, Json, string]>([
    ['a timer', { type: 'string', format: 'timer' }, 'format'],
    ['proto', { type: 'string', format: 'proto' }, 'format'],
    ['a page', { type: 'string', format: 'url', spec: 'embedded-url' }, 'spec'],
  ])('refuses %s inside of a list', (_, items, keyword) => {
    expect(refusedAt(parsing(listOf(items)))).toEqual([`${PATH}/items/${keyword}`]);
  });

  it('refuses a timer in the status', () => {
    const run = () => blueprint({}, { statusSchema: { properties: { ends: TIMER } } });
    expect(refusedAt(run)).toEqual(['/statusSchema/properties/ends/format']);
  });

  it('A page that asks for a sign-in of its own', () => {
    const specAuthentication = {
      clientId: 'app',
      authorizationUrl: 'https://login.example/authorize',
      tokenUrl: 'https://login.example/token',
    };
    const error = thrownBy(() => blueprint({ x: { ...PAGE, specAuthentication } }));
    expect(error.code).toBe('CATALOG_VALIDATION_FAILED');
    expect(error.issues).toEqual([
      { path: `${PATH}/specAuthentication`, message: expect.stringMatching(/sign-in/i) as string },
    ]);
  });

  it.each<[string, Json]>([
    ['a timer', TIMER],
    ['a page', PAGE],
    ['a link with a text', LINK],
  ])('refuses %s in a system blueprint', (_, definition) => {
    expect(() => blueprint({ x: definition })).not.toThrow();
    refusedAt(() => blueprint({ x: definition }, { identifier: '_service' }));
  });
});

describe('how many a blueprint has (2.1; D1, D4)', () => {
  const status = (properties: Json): Json => ({ statusSchema: { properties } });

  it.each<[string, Json, Json]>([
    ['5 timers', many(5, TIMER), {}],
    ['10 pages', many(10, PAGE), {}],
    ['10 pages with those of the status', many(5, PAGE), status(many(5, PAGE, 's'))],
    ['11 of markdown', many(11, text({ format: 'markdown' })), {}],
  ])('accepts %s', (_, properties, rest) => {
    expect(() => blueprint(properties, rest)).not.toThrow();
  });

  it.each<[string, Json, Json, string]>([
    ['6 timers', many(6, TIMER), {}, 'blueprint.maxTimers'],
    ['11 pages', many(11, PAGE), {}, 'blueprint.maxPages'],
    [
      '11 pages with those of the status',
      many(6, object({ spec: 'open-api' })),
      status(many(5, PAGE, 's')),
      'blueprint.maxPages',
    ],
  ])('refuses %s', (_, properties, rest, limit) => {
    const error = thrownBy(() => blueprint(properties, rest));
    expect(error.code).toBe('CATALOG_LIMIT_EXCEEDED');
    expect(error.details).toMatchObject({ limit });
  });
});

describe('the values (2.2; D1, D4, D7)', () => {
  const X = '/spec/properties/x';
  const writing = (definition: Json, x: unknown) => () =>
    compileEntityValidator(blueprint({ x: definition }).schema).validate({ x });
  const urlOf = (length: number) => 'https://a.example/'.padEnd(length, 'a');
  const link = (rest: Json = {}): Json => ({
    url: 'https://a.example/d/1',
    displayText: 'Dashboard',
    ...rest,
  });

  it.each([DATE, '2026-12-31T10:00:00.123Z', '2026-12-31T10:00:00+02:00', '2028-02-29T00:00:00Z'])(
    'a timer accepts %s',
    (value) => {
      expect(writing(TIMER, value)()).toEqual({ x: value });
    },
  );

  it.each([
    '2026-12-31',
    '2026-12-31T10:00:00',
    '2026-13-45T00:00:00Z',
    '2026-02-30T00:00:00Z',
    '2026-02-29T00:00:00Z',
    'tomorrow',
    '',
  ])('a timer refuses "%s"', (value) => {
    expect(new Set(refusedAt(writing(TIMER, value)))).toEqual(new Set([X]));
  });

  describe.each(['markdown', 'yaml', 'proto'])('%s', (format) => {
    it.each([{}, { maxLength: 100_000 }, { maxLength: 200_000 }])(
      'has up to 100,000 characters with %j',
      (rest) => {
        const definition = text({ format, ...rest });
        const longest = 'a'.repeat(100_000);
        expect(writing(definition, longest)()).toEqual({ x: longest });
        expect(refusedAt(writing(definition, `${longest}a`))).toEqual([X]);
      },
    );
  });

  it.each([{}, { maxLength: 100_000 }])('a url keeps its 2,048 characters with %j', (rest) => {
    const definition = text({ format: 'url', ...rest });
    expect(writing(definition, urlOf(2048))()).toEqual({ x: urlOf(2048) });
    expect(refusedAt(writing(definition, urlOf(2049)))).toEqual([X]);
  });

  it.each<[string, Json]>([
    ['an address and a text', link()],
    ['a text of 256', link({ displayText: 'a'.repeat(256) })],
    ['an address of 2,048', link({ url: urlOf(2048) })],
  ])('a link with a text accepts %s', (_, value) => {
    expect(writing(LINK, value)()).toEqual({ x: value });
  });

  it('A link with a text', () => {
    const paths = refusedAt(writing(LINK, link({ url: 'javascript:alert(1)' })));
    expect(new Set(paths)).toEqual(new Set([`${X}/url`]));
  });

  it.each<[string, unknown]>([
    ['no address', { displayText: 'Dashboard' }],
    ['no text', { url: 'https://a.example' }],
    ['another key', link({ color: 'red' })],
    ['an empty text', link({ displayText: '' })],
    ['a text of 257', link({ displayText: 'a'.repeat(257) })],
    ['an address of 2,049', link({ url: urlOf(2049) })],
    ['only a text', 'https://a.example'],
  ])('a link with a text refuses %s', (_, value) => {
    const paths = refusedAt(writing(LINK, value));
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.filter((path) => path !== X && !path.startsWith(`${X}/`))).toEqual([]);
  });
});

describe('a save of a blueprint with entities (2.3; D1, D2)', () => {
  const ENDS = '/spec/properties/ends';

  async function violations(before: Json, after: Json, values: readonly Json[]) {
    async function* entities() {
      for (const [index, properties] of values.entries()) {
        yield await Promise.resolve({
          identifier: `e${String(index)}`,
          spec: { properties, relations: {} },
          status: null,
        });
      }
    }
    const result = await checkCompatibility(blueprint(after), entities(), {
      previousDefinition: blueprint(before),
    });
    return result.violations.map(({ entityIdentifier, issues }) => [
      entityIdentifier,
      issues.map(({ path }) => path),
    ]);
  }

  it.each<[string, Json]>([
    ['a date', text({ format: 'date-time' })],
    ['a text', text()],
  ])('%s with values does not become a timer', async (_, before) => {
    const found = await violations({ ends: before }, { ends: TIMER }, [
      { ends: DATE },
      {},
      { ends: DATE },
    ]);
    expect(found).toEqual([
      ['e0', [ENDS]],
      ['e2', [ENDS]],
    ]);
  });

  it.each<[string, Json, Json, Json]>([
    ['a date with no values', { ends: text({ format: 'date-time' }) }, { ends: TIMER }, {}],
    ['a timer that stays', { ends: TIMER }, { ends: TIMER }, { ends: DATE }],
    ['a timer with no values that is taken out', { ends: TIMER }, {}, {}],
  ])('accepts %s', async (_, before, after, values) => {
    expect(await violations(before, after, [values])).toEqual([]);
  });

  it('a timer with values is taken out as any other property', async () => {
    const values = [{ ends: DATE }];
    const ofText = await violations({ ends: text() }, {}, values);
    expect(await violations({ ends: TIMER }, {}, values)).toEqual(ofText);
  });
});

describe('a filter (D1, D7)', () => {
  const fieldOf = (definition: Json) => {
    const found = findField(blueprint({ x: definition }), 'x');
    return { operators: found?.operators, valueType: found?.valueType };
  };

  it('asks about a timer as about a date', () => {
    const timer = fieldOf(TIMER);
    expect(timer.valueType).toBe('date');
    expect(timer).toEqual(fieldOf(text({ format: 'date-time' })));
  });

  it('asks about a link with a text as about an object', () => {
    expect(fieldOf(LINK)).toEqual(fieldOf(object()));
  });
});

describe('a property that Tayzu works out (2.3; D8)', () => {
  const NOW = new Date('2026-12-29T12:00:00Z');
  const computedOf = (computed: Json) =>
    parseComputedDefinitions(computed, { taken: new Set(), limits: defaultCatalogLimits });

  function mirrorOf(definition: Json, relation = 'system') {
    const system = blueprint({ end: definition }, { identifier: 'system' });
    const relations = {
      system: { title, target: 'system', many: false },
      systems: { title, target: 'system', many: true },
    };
    const service: ComputedBlueprint = {
      ...blueprint({}, { relations }),
      computed: computedOf({ mirrorProperties: { x: { title: 'M', path: `${relation}.end` } } }),
    };
    const find = (identifier: string) => (identifier === 'system' ? system : undefined);
    return {
      property: resolveComputed(service, find, NOW).get('x')?.property,
      problems: computedProblems(service, find, NOW).map(({ path }) => path),
    };
  }

  const date = { type: 'string', format: 'date-time' };

  it.each<[string, Json, string, Json]>([
    ['a timer', TIMER, 'system', date],
    ['many timers', TIMER, 'systems', { type: 'array', items: date }],
    ['markdown', text({ format: 'markdown' }), 'system', { type: 'string', format: 'markdown' }],
  ])('a mirror of %s has its type', (_, definition, relation, property) => {
    expect(mirrorOf(definition, relation)).toEqual({ property, problems: [] });
  });

  it.each<[string, Json]>([
    ['a page of another site', PAGE],
    ['an API in a yaml', text({ format: 'yaml', spec: 'open-api' })],
    ['an API in an object', object({ spec: 'async-api' })],
    ['a link with a text', LINK],
  ])('refuses a mirror of %s', (_, definition) => {
    const { property, problems } = mirrorOf(definition);
    expect(property).toBeUndefined();
    expect(problems).toEqual(['/mirrorProperties/x/path']);
  });

  it('refuses a calculation that is a timer', () => {
    const x = { title: 'C', type: 'string', format: 'timer', calculation: '"a"' };
    expect(refusedAt(() => computedOf({ calculationProperties: { x } }))).toEqual([
      '/calculationProperties/x/format',
    ]);
  });
});
