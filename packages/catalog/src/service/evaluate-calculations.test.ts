/**
 * Task 4.1 of 011-catalog-advanced-properties (design D2, D4, D5 and Limits; spec catalog-core, "An
 * expression that fails"): the calculations of a group of entities, with the real jq.
 */
import { createJqRunner } from '@tayzu/expressions';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { parseBlueprintDefinition } from '../domain/blueprint-definition.js';
import { parseComputedDefinitions } from '../domain/computed-definition.js';
import {
  resolveComputed,
  type ComputedBlueprint,
  type ComputedCalculation,
} from '../domain/computed-resolve.js';
import { defaultCatalogLimits } from '../domain/limits.js';
import { evaluateCalculations } from './evaluate-calculations.js';

type Json = Record<string, unknown>;

const jq = createJqRunner();
afterAll(() => jq.close());

const title = { en: 'Title' };
const FAILED = { problem: 'failed' };
const TOO_LARGE = { problem: 'too_large' };
/** It never gives anything, and takes no memory. */
const ENDLESS = 'last(repeat(1))';

function blueprint(identifier: string, relations: Json, lists: Json): ComputedBlueprint {
  const computed = parseComputedDefinitions(lists, {
    taken: new Set(),
    limits: defaultCatalogLimits,
  });
  const properties = { tier: { type: 'string', title } };
  return {
    ...parseBlueprintDefinition({ identifier, title, schema: { properties }, relations }),
    ...(computed && { computed }),
  };
}

/** The calculations of a service, each one an expression of a text or a whole definition. */
function calculationsOf(definitions: Record<string, string | Json>): ComputedCalculation[] {
  const calculationProperties = Object.fromEntries(
    Object.entries(definitions).map(([name, own]) => [
      name,
      { title: 'C', type: 'string', ...(typeof own === 'string' ? { calculation: own } : own) },
    ]),
  );
  const system = blueprint('system', {}, {});
  const service = blueprint(
    'service',
    { system: { title, target: 'system', many: false } },
    {
      mirrorProperties: {
        systemTitle: { title: 'M', path: 'system.$title' },
        systemTier: { title: 'M', path: 'system.tier' },
      },
      calculationProperties,
    },
  );
  const find = (name: string) => [system, service].find(({ identifier }) => identifier === name);
  const all = [...resolveComputed(service, find, new Date()).values()];
  const calculations = all.filter((each) => each.kind === 'calculation');
  expect(calculations, 'precondition: all of them can be worked out').toHaveLength(
    Object.keys(definitions).length,
  );
  return calculations;
}

const ENTITY = {
  identifier: 'shop',
  title: 'Shop',
  properties: { tier: 'gold' } as Json,
  relations: { system: 'pay' } as Json,
  team: 'web',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-02T10:00:00.000Z',
};
const entityOf = (change: Partial<typeof ENTITY> = {}, computed: Json = {}) => ({
  entity: { ...ENTITY, ...change },
  computed,
});
const named = (...identifiers: string[]) =>
  identifiers.map((identifier) => entityOf({ identifier }));

const evaluate = (
  definitions: Record<string, string | Json>,
  entities = [entityOf()],
  options: Partial<Parameters<typeof evaluateCalculations>[0]> = {},
) => evaluateCalculations({ jq, calculations: calculationsOf(definitions), entities, ...options });

describe('each type and format', () => {
  const list = (type: string): Json => ({ type: 'array', items: { type } });

  it.each<[string, Json, string, unknown]>([
    ['a text', {}, '.title', 'Shop'],
    ['an empty text', {}, '""', ''],
    ['a number', { type: 'number' }, '1.5', 1.5],
    ['zero', { type: 'number' }, '0', 0],
    ['true', { type: 'boolean' }, 'true', true],
    ['false', { type: 'boolean' }, 'false', false],
    ['a list, of texts when it does not say', { type: 'array' }, '["a","b"]', ['a', 'b']],
    ['a list of numbers', list('number'), '[1,2.5]', [1, 2.5]],
    ['a list of booleans', list('boolean'), '[true,false]', [true, false]],
    ['an empty list', list('number'), '[]', []],
    ['an object', { type: 'object' }, '{a:{b:[1,null]}}', { a: { b: [1, null] } }],
    ['an empty object', { type: 'object' }, '{}', {}],
    ['a url', { format: 'url' }, '"https://a.example/" + .identifier', 'https://a.example/shop'],
    ['an email', { format: 'email' }, '"a@example.test"', 'a@example.test'],
    ['a date', { format: 'date-time' }, '.createdAt', ENTITY.createdAt],
    ['markdown', { format: 'markdown' }, '"# " + .title', '# Shop'],
    ['yaml', { format: 'yaml' }, '"tier: " + .properties.tier', 'tier: gold'],
    ['a comment at the end', {}, '.title # the title', 'Shop'],
    ['a function of its own', {}, 'def twice: . + .; .title | twice', 'ShopShop'],
  ])('%s', async (_what, definition, calculation, value) => {
    expect(await evaluate({ result: { ...definition, calculation } })).toEqual([
      { result: { value } },
    ]);
  });

  it.each<[string, Json, string]>([
    ['a number for a text', {}, '1'],
    ['a text for a number', { type: 'number' }, '"1"'],
    ['a text for a boolean', { type: 'boolean' }, '"true"'],
    ['a text for a list', { type: 'array' }, '"a"'],
    ['a number in a list of texts', { type: 'array' }, '["a",1]'],
    ['an object in a list', { type: 'array' }, '[{a:1}]'],
    ['a list for an object', { type: 'object' }, '[]'],
    ['a text for an object', { type: 'object' }, '"{}"'],
    ['javascript: for a url', { format: 'url' }, '"javascript:alert(1)"'],
    ['JavaScript: for a url', { format: 'url' }, '"JavaScript:alert(1)"'],
    ['another scheme for a url', { format: 'url' }, '"ftp://a.example/x"'],
    ['a path for a url', { format: 'url' }, '"/docs"'],
    ['no email', { format: 'email' }, '"nobody"'],
    ['no date', { format: 'date-time' }, '"yesterday"'],
    ['two results', {}, '"a", "b"'],
    ['a result and then an error', {}, '"a", error("no")'],
  ])(
    'gives another type: %s has failed, and the other ones are there',
    async (_what, own, calculation) => {
      expect(await evaluate({ wrong: { ...own, calculation }, good: '.title' })).toEqual([
        { wrong: FAILED, good: { value: 'Shop' } },
      ]);
    },
  );

  it('a null and no result are not there', async () => {
    expect(
      await evaluate({ none: 'null', nothing: 'empty', missing: '.properties.no', good: '"x"' }),
    ).toEqual([{ good: { value: 'x' } }]);
  });

  it.each(['__proto__', 'constructor', 'prototype'])('%s deep in an object', async (key) => {
    const calculation = `{a:[{b:{"${key}":{x:1}}}]}`;
    const results = await evaluate({ unsafe: { type: 'object', calculation }, good: '.title' });
    expect(results).toEqual([{ unsafe: FAILED, good: { value: 'Shop' } }]);
  });

  it('text with unicode', async () => {
    const text = 'Señal 日本語 🚀 e\u0301 "\\" \u2028 \t';
    const entity = entityOf({ title: text, properties: { tier: '👩‍💻' } });
    expect(await evaluate({ same: '.title', both: '.properties.tier + "é"' }, [entity])).toEqual([
      { same: { value: text }, both: { value: '👩‍💻é' } },
    ]);
  });
});

describe('An expression that fails', () => {
  it('gives an error in one entity: only that value is empty', async () => {
    const calculation = 'if .identifier == "b" then error("no") else .identifier end';
    expect(await evaluate({ picky: calculation, good: '.title' }, named('a', 'b', 'c'))).toEqual([
      { picky: { value: 'a' }, good: { value: 'Shop' } },
      { picky: FAILED, good: { value: 'Shop' } },
      { picky: { value: 'c' }, good: { value: 'Shop' } },
    ]);
  });

  it('does not end: it has failed for all, and the other ones are there', async () => {
    const onSlow = vi.fn<(calculation: ComputedCalculation) => void>();
    const calculation = `if .identifier == "b" then ${ENDLESS} else "x" end`;
    const start = performance.now();
    const results = await evaluate(
      { before: '.identifier', endless: calculation, after: '.title' },
      named('a', 'b'),
      { onSlow },
    );
    expect(performance.now() - start).toBeLessThan(6_000);
    expect(results).toEqual(
      ['a', 'b'].map((value) => ({
        before: { value },
        endless: FAILED,
        after: { value: 'Shop' },
      })),
    );
    expect(onSlow.mock.calls.map(([{ name }]) => name)).toEqual(['endless']);
  }, 15_000);

  it('one that is known to be slow has failed, and does not run', async () => {
    const onSlow = vi.fn<(calculation: ComputedCalculation) => void>();
    const start = performance.now();
    const results = await evaluate({ endless: ENDLESS, good: '.title' }, named('a', 'b'), {
      isSlow: ({ name }: ComputedCalculation) => name === 'endless',
      onSlow,
    });
    expect(performance.now() - start).toBeLessThan(1_900);
    const each = { endless: FAILED, good: { value: 'Shop' } };
    expect(results).toEqual([each, each]);
    expect(onSlow).not.toHaveBeenCalled();
  });
});

describe('the time of the turn', () => {
  it('is over before it starts', async () => {
    expect(
      await evaluate({ good: '.title' }, undefined, { endBy: performance.now() - 1 }),
    ).toBeUndefined();
  });

  it('is over before everything ran', async () => {
    const start = performance.now();
    const results = await evaluate({ endless: ENDLESS, good: '.title' }, undefined, {
      endBy: start + 300,
    });
    expect(results).toBeUndefined();
    expect(performance.now() - start).toBeLessThan(1_900);
  });

  it('is enough', async () => {
    expect(
      await evaluate({ good: '.title' }, undefined, { endBy: performance.now() + 10_000 }),
    ).toEqual([{ good: { value: 'Shop' } }]);
  });
});

describe('4 KiB', () => {
  const sized = (tier: string) => entityOf({ properties: { tier } });

  it('a value over it is too large, and the others stay', async () => {
    const entities = [sized('x'.repeat(5_000)), sized('x'.repeat(4_000)), sized('é'.repeat(3_000))];
    const good = { value: 'Shop' };
    expect(await evaluate({ long: '.properties.tier', good: '.title' }, entities)).toEqual([
      { long: TOO_LARGE, good },
      { long: { value: 'x'.repeat(4_000) }, good },
      { long: TOO_LARGE, good },
    ]);
  });

  it('an object of 2 MB is too large only where it is', async () => {
    const calculation = 'if .identifier == "b" then {a:[range(300000)]} else {a:1} end';
    expect(await evaluate({ big: { type: 'object', calculation } }, named('a', 'b', 'c'))).toEqual([
      { big: { value: { a: 1 } } },
      { big: TOO_LARGE },
      { big: { value: { a: 1 } } },
    ]);
  });

  it('50 entities can each have a value of almost 4 KiB', async () => {
    const value = 'x'.repeat(4_000);
    const entities = Array.from({ length: 50 }, () => sized(value));
    expect(await evaluate({ long: '.properties.tier' }, entities)).toEqual(
      entities.map(() => ({ long: { value } })),
    );
  });

  it('an entity has 16 KiB for all of them, and the next one has its own', async () => {
    const names = ['one', 'two', 'three', 'four', 'five'];
    const entities = [sized('x'.repeat(3_900)), sized('x')];
    const results = await evaluate(
      Object.fromEntries(names.map((name) => [name, '.properties.tier'])),
      entities,
    );
    const problems = Object.values(results?.[0] ?? {}).filter((result) => 'problem' in result);
    expect(problems).toEqual([TOO_LARGE]);
    expect(Object.keys(results?.[0] ?? {}).sort()).toEqual([...names].sort());
    expect(results?.[1]).toEqual(Object.fromEntries(names.map((name) => [name, { value: 'x' }])));
  });
});

describe('what the expression sees', () => {
  const computed = { systemTitle: 'Payments', systemTier: 'high' };

  it('the entity, and none of the mirrors that it does not name', async () => {
    const results = await evaluate(
      {
        whole: { type: 'object', calculation: '.' },
        names: { type: 'array', calculation: '.properties | keys' },
        // It is what makes `systemTitle` be read.
        other: '.properties.systemTitle',
      },
      [entityOf({}, computed)],
    );
    expect(results).toEqual([
      {
        whole: { value: ENTITY },
        names: { value: ['tier'] },
        other: { value: 'Payments' },
      },
    ]);
  });

  it('a mirror that it names is in its properties, and only that one', async () => {
    const results = await evaluate(
      {
        dot: '.properties.systemTitle',
        brackets: '.properties["systemTier"]',
        names: { type: 'array', calculation: '.properties.systemTitle as $t | .properties | keys' },
      },
      [entityOf({}, computed)],
    );
    expect(results).toEqual([
      {
        dot: { value: 'Payments' },
        brackets: { value: 'high' },
        names: { value: ['systemTitle', 'tier'] },
      },
    ]);
  });

  it('each entity has its own, and one with no value is null', async () => {
    const entities = [
      entityOf({}, { systemTitle: 'Payments' }),
      entityOf(),
      entityOf({}, { systemTitle: 'Portal' }),
    ];
    expect(await evaluate({ shown: '.properties.systemTitle // "none"' }, entities)).toEqual([
      { shown: { value: 'Payments' } },
      { shown: { value: 'none' } },
      { shown: { value: 'Portal' } },
    ]);
  });

  it('no variable of ours', async () => {
    const guesses = [
      ...['entity', 'entities', 'computed', 'calculations', 'calculation', 'values', 'mirrors'],
      ...['reads', 'names', 'inputs', 'input', 'item', 'object', 'x', 'e', 'p'],
    ];
    const definitions = Object.fromEntries(
      guesses.map((name) => [`v_${name}`, `$${name} | tojson`]),
    );
    const [result] = (await evaluate({ ...definitions, good: '.title' }, [
      entityOf({}, computed),
    ])) ?? [{}];
    expect(result).toEqual({
      ...Object.fromEntries(guesses.map((name) => [`v_${name}`, FAILED])),
      good: { value: 'Shop' },
    });
  });
});

it('50 entities with 20 calculations, in order', async () => {
  const names = Array.from({ length: 20 }, (_, index) => `c${String(index)}`);
  const identifiers = Array.from({ length: 50 }, (_, index) => `e${String(index)}`);
  const results = await evaluate(
    Object.fromEntries(names.map((name) => [name, `.identifier + "-${name}"`])),
    named(...identifiers),
    { endBy: performance.now() + 10_000 },
  );
  expect(results).toEqual(
    identifiers.map((identifier) =>
      Object.fromEntries(names.map((name) => [name, { value: `${identifier}-${name}` }])),
    ),
  );
});
