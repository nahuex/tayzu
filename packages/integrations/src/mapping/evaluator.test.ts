/**
 * Unit tests for tasks 3.2, 3.3 and 3.4 of openspec/changes/archive/2026-12-26-004-integrations-sdk-core (design D3,
 * D4): jq in a thread, with its limits.
 *
 * Assumed API of `./evaluator.js`: `createEvaluator({ limits?: Partial<MappingLimits> })`, with
 * - `check(mapping, signal?)`: rejects with a `CatalogError` on the path of the broken expression.
 * - `evaluate(resource, objects)`: one `{ entities, problems }` for each object, in order. It
 *   rejects with a stable `code` when the whole page fails.
 * - `close()`: ends the thread.
 *
 * The limits are small where a test waits for one, and very large where another must come first.
 */
import { afterEach, describe, expect, it } from 'vitest';

import {
  ENTITY,
  KINDS,
  MARKER,
  RESOURCE,
  expectRefusal,
  manyProperties,
  mappingInput,
  type ResourceParts,
} from './__fixtures__/mapping.js';
import { createEvaluator, type Evaluator } from './evaluator.js';
import { MAPPING_LIMITS, type MappingLimits } from './limits.js';
import { parseMapping } from './parse.js';

const LONG_MS = 60_000;

/** It never ends and uses no memory. */
const ENDLESS = 'last(repeat(1))';

/** It needs far more than the 128 MiB of the module. */
const ALL_THE_MEMORY = '[range(1e9)]';

const open: Evaluator[] = [];

function evaluator(limits: Partial<MappingLimits> = {}): Evaluator {
  const created = createEvaluator({ limits });
  open.push(created);
  return created;
}

afterEach(async () => {
  await Promise.all(open.splice(0).map((each) => each.close()));
});

function mappingOf(...resources: readonly ResourceParts[]) {
  return parseMapping(mappingInput(...resources), { kinds: KINDS });
}

function resourceOf(parts: ResourceParts) {
  const [resource] = mappingOf(parts).resources;
  if (resource === undefined) throw new Error('the mapping has no resource');
  return resource;
}

/** The results of one page, in a new evaluator with the limits of the design. */
async function run(parts: ResourceParts, ...objects: readonly unknown[]) {
  return await evaluator().evaluate(resourceOf(parts), [...objects]);
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return await promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: unknown) => error,
  );
}

/** An object that is a problem: nothing to write, and the field with a stable code. */
function problemAt(field: unknown) {
  return {
    entities: [],
    problems: [{ field, code: expect.stringMatching(/^[a-z][a-z_]*$/) as unknown }],
  };
}

const REPOSITORY = { name: 'api', language: 'Go', topics: ['web', 'core'], archived: false };

describe('from an object to an entity (3.4)', () => {
  it('gives the identifier, title, blueprint, properties and relations', async () => {
    const [result] = await run(
      {
        title: '.name | ascii_upcase',
        properties: { language: '.language', topics: '.topics', archived: '.archived' },
        relations: { system: '.topics[0]', dependsOn: '[.topics[] | "lib-" + .]' },
      },
      REPOSITORY,
    );
    expect(result).toEqual({
      entities: [
        {
          identifier: 'api',
          title: 'API',
          blueprint: 'service',
          properties: { language: 'Go', topics: ['web', 'core'], archived: false },
          relations: { system: 'web', dependsOn: ['lib-web', 'lib-core'] },
        },
      ],
      problems: [],
    });
  });

  it('gives objects with no prototype where the keys come from the mapping', async () => {
    const [result] = await run(
      { properties: { language: '.language' }, relations: { system: '.name' } },
      REPOSITORY,
    );
    const entity = result?.entities[0];
    expect(entity).toBeDefined();
    expect(Object.getPrototypeOf(entity?.properties)).toBeNull();
    expect(Object.getPrototypeOf(entity?.relations)).toBeNull();
  });

  it('gives null for a property that is null or empty, and keeps false, 0 and ""', async () => {
    const [result] = await run(
      {
        properties: { missing: '.missing', none: 'empty', no: 'false', zero: '0', blank: '""' },
      },
      REPOSITORY,
    );
    expect(result?.problems).toEqual([]);
    expect(result?.entities[0]?.properties).toEqual({
      missing: null,
      none: null,
      no: false,
      zero: 0,
      blank: '',
    });
  });

  it('accepts now', async () => {
    const [result] = await run({ properties: { seenAt: 'now | type' } }, REPOSITORY);
    expect(result?.entities[0]?.properties).toEqual({ seenAt: 'number' });
  });

  it('gives a number as the text of an identifier', async () => {
    const [result] = await run({ identifier: '.id' }, { id: 42 });
    expect(result?.entities.map((entity) => entity.identifier)).toEqual(['42']);
  });

  it.each(['null', 'empty', '""', 'false', 'true', '[.name]', '{a: .name}'])(
    'makes a problem of an identifier that is %s',
    async (identifier) => {
      expect(await run({ identifier }, REPOSITORY)).toEqual([problemAt('identifier')]);
    },
  );

  it('never makes many entities of an expression with many results', async () => {
    const parts = { properties: { language: '.topics[]' } };
    const [many, one] = await run(parts, REPOSITORY, { name: 'web', topics: ['a'] });
    // The spec does not say whether the first result counts or the object is a problem.
    if (many?.problems.length === 0) {
      expect(many.entities.map((entity) => entity.properties)).toEqual([{ language: 'web' }]);
    } else {
      expect(many).toEqual(problemAt('properties.language'));
    }
    expect(one?.entities.map((entity) => entity.properties)).toEqual([{ language: 'a' }]);
  });
});

describe('Objects that the selector leaves out (3.4)', () => {
  it('gives no entity and no problem, and keeps the order', async () => {
    const results = await run(
      { query: '.archived == false' },
      { name: 'a', archived: false },
      { name: 'b', archived: true },
      { name: 'c', archived: false },
    );
    expect(results.map((result) => result.entities.map((entity) => entity.identifier))).toEqual([
      ['a'],
      [],
      ['c'],
    ]);
    expect(results.flatMap((result) => result.problems)).toEqual([]);
  });

  it.each(['false', 'null', 'empty', '.missing'])(
    'leaves out an object when it gives %s',
    async (query) => {
      expect(await run({ query }, REPOSITORY)).toEqual([{ entities: [], problems: [] }]);
    },
  );

  it('does not run the other expressions on an object that it leaves out', async () => {
    const parts = { query: 'false', properties: { language: 'error("no")' } };
    expect(await run(parts, REPOSITORY)).toEqual([{ entities: [], problems: [] }]);
  });

  it('gives an empty page for an empty page', async () => {
    expect(await run({})).toEqual([]);
  });
});

describe('One object, many entities (3.4)', () => {
  const OBJECT = {
    name: 'mono',
    modules: [
      { name: 'a', size: 1 },
      { name: 'b', size: 2 },
      { name: 'c', size: 3 },
    ],
  };

  it.each([
    ['item, the name of Port when there is none', undefined, 'item'],
    ['the name in itemsToParseName', 'module', 'module'],
  ])('gives one entity for each element, under %s', async (_name, itemsToParseName, name) => {
    const [result] = await run(
      {
        itemsToParse: '.modules',
        itemsToParseName,
        identifier: `.name + "-" + .${name}.name`,
        properties: { size: `.${name}.size` },
      },
      OBJECT,
    );
    expect(result?.problems).toEqual([]);
    expect(result?.entities).toMatchObject([
      { identifier: 'mono-a', properties: { size: 1 } },
      { identifier: 'mono-b', properties: { size: 2 } },
      { identifier: 'mono-c', properties: { size: 3 } },
    ]);
    expect(result?.entities).toHaveLength(3);
  });

  it('gives no entity for an empty list', async () => {
    const [result] = await run({ itemsToParse: '.modules' }, { name: 'mono', modules: [] });
    expect(result).toEqual({ entities: [], problems: [] });
  });
});

describe('an expression that fails for one object of a page (3.4)', () => {
  it.each<[string, ResourceParts, unknown]>([
    ['selector', { query: '.bad | tonumber > 0' }, expect.stringMatching(/^selector/)],
    ['itemsToParse', { itemsToParse: '[.bad | tonumber]' }, expect.stringMatching(/^itemsToParse/)],
    ['identifier', { identifier: '.bad | tonumber' }, 'identifier'],
    ['title', { title: '.bad | tonumber | tostring' }, 'title'],
    ['property', { properties: { language: '.bad | tonumber' } }, 'properties.language'],
    ['relation', { relations: { system: '.bad | tonumber | tostring' } }, 'relations.system'],
  ])('names the %s with no value, and the others work', async (_name, parts, field) => {
    const results = await run(
      parts,
      { name: 'a', bad: '1' },
      { name: 'b', bad: MARKER },
      { name: 'c', bad: '3' },
    );
    expect(results).toHaveLength(3);
    expect(results[1]).toEqual(problemAt(field));
    expect(JSON.stringify(results)).not.toContain(MARKER);
    for (const index of [0, 2]) {
      expect(results[index]?.entities).toHaveLength(1);
      expect(results[index]?.problems).toEqual([]);
    }
  });
});

describe('a page in groups (056, 2.1)', () => {
  it('A bad object in a group: a page gives the same as its objects one by one', async () => {
    const jq = evaluator({ objectOutputBytes: 2000 });
    const resource = resourceOf({
      query: '.skip != true',
      itemsToParse: '.items',
      identifier: '"\\(.name)-\\(.item)"',
      title: '.title',
      properties: { text: '"x" * (.size // 1)', number: '.bad // "1" | tonumber' },
    });
    const kinds = [
      { name: 'good', title: 'One', items: [1, 2] },
      { name: 'bad', bad: MARKER, items: [1] },
      { name: 'skipped', skip: true, items: [1] },
      { name: 'large', size: 5000, items: [1] },
      { name: 'no items', items: [] },
      { name: 'not a list', items: 'one' },
      { name: 'no title', items: [null] },
    ];
    const alone: Awaited<ReturnType<Evaluator['evaluate']>> = [];
    for (const kind of kinds) alone.push(...(await jq.evaluate(resource, [kind])));
    expect(alone.map(({ entities }) => entities.length)).toEqual([2, 0, 0, 0, 0, 0, 1]);
    expect(alone.map(({ problems }) => problems.length)).toEqual([0, 1, 0, 1, 0, 1, 0]);

    const times = Array.from({ length: 17 });
    const page = await jq.evaluate(
      resource,
      times.flatMap(() => kinds),
    );

    expect(page).toEqual(times.flatMap(() => alone));
  });
});

describe('Expressions of a tenant are contained (3.2)', () => {
  it('An expression that does not end: the page fails and the next one works', async () => {
    const jq = evaluator({ pageTimeoutMs: 1000 });
    const endless = jq.evaluate(resourceOf({ properties: { a: ENDLESS } }), [REPOSITORY]);
    expect(await rejection(endless)).toMatchObject({ code: 'mapping_timeout' });
    const [next] = await jq.evaluate(resourceOf({}), [REPOSITORY]);
    expect(next?.entities).toHaveLength(1);
  });

  it('An expression that does not end: this thread and another evaluator go on', async () => {
    let ticks = 0;
    const timer = setInterval(() => (ticks += 1), 20);
    let ended = false;
    const endless = rejection(
      evaluator({ pageTimeoutMs: 3000 }).evaluate(resourceOf({ query: ENDLESS }), [REPOSITORY]),
    ).finally(() => (ended = true));
    const [other] = await run({}, REPOSITORY);
    expect(other?.entities).toHaveLength(1);
    expect(ended).toBe(false);
    await endless;
    clearInterval(timer);
    // 150 when nothing blocks; a page in this thread would leave none.
    expect(ticks).toBeGreaterThan(20);
  });

  it('An expression that uses all the memory: the page fails and the next one works', async () => {
    const jq = evaluator({ pageTimeoutMs: LONG_MS });
    const huge = jq.evaluate(resourceOf({ properties: { a: ALL_THE_MEMORY } }), [REPOSITORY]);
    expect(await rejection(huge)).toMatchObject({ code: 'mapping_out_of_memory' });
    const [next] = await jq.evaluate(resourceOf({}), [REPOSITORY]);
    expect(next?.entities).toHaveLength(1);
  });

  it('A result that is too large: that object is a problem with nothing to write', async () => {
    const jq = evaluator({ objectOutputBytes: 2000 });
    const resource = resourceOf({ properties: { text: '"x" * .size' } });
    const results = await jq.evaluate(resource, [
      { name: 'a', size: 10 },
      { name: 'b', size: 5000 },
      { name: 'c', size: 10 },
    ]);
    expect(results.map((result) => result.entities.length)).toEqual([1, 0, 1]);
    expect(results.map((result) => result.problems.length)).toEqual([0, 1, 0]);
  });

  it('A result that is too large: the entities of an object count together', async () => {
    const jq = evaluator({ objectOutputBytes: 2000 });
    const resource = resourceOf({
      itemsToParse: '[range(.count)]',
      identifier: '"item-\\(.item)"',
      properties: { text: '"x" * 100' },
    });
    const [few, many] = await jq.evaluate(resource, [{ count: 2 }, { count: 50 }]);
    expect(few?.entities).toHaveLength(2);
    expect(many?.entities).toEqual([]);
    expect(many?.problems).toHaveLength(1);
  });

  it('Results that are too large together: those that do not fit are a problem, and the others stay', async () => {
    const jq = evaluator({ objectOutputBytes: 2000, pageOutputBytes: 3000 });
    const resource = resourceOf({ properties: { text: '"x" * .size' } });
    const page = [1200, 1200, 1200, 10, 1200].map((size, index) => ({
      name: `repo-${String(index)}`,
      size,
    }));

    const results = await jq.evaluate(resource, page);

    expect(results.map(({ entities }) => entities[0]?.identifier)).toEqual([
      'repo-0',
      'repo-1',
      undefined,
      'repo-3',
      undefined,
    ]);
    const tooLarge = { entities: [], problems: [{ field: 'object', code: 'output_too_large' }] };
    expect([results[2], results[4]]).toEqual([tooLarge, tooLarge]);
    // Each page has the whole limit.
    expect((await jq.evaluate(resource, page.slice(2, 4))).map((one) => one.problems)).toEqual([
      [],
      [],
    ]);
  });

  it('A result that is too large: 8 MiB for a page when nobody says another limit', () => {
    expect(MAPPING_LIMITS).toMatchObject({ pageOutputBytes: 8 * 1024 * 1024 });
  });

  it('runs a page of 100 objects of 5 KB in half of its time', async () => {
    const jq = evaluator({ pageTimeoutMs: 2500 });
    const page = Array.from({ length: 100 }, (_, index) => ({
      ...REPOSITORY,
      name: `repo-${String(index)}`,
      description: 'x'.repeat(5000),
    }));
    const resource = resourceOf({
      query: '.archived == false',
      properties: { language: '.language', size: '.description | length' },
      relations: { dependsOn: '.topics' },
    });
    const results = await jq.evaluate(resource, page);
    expect(results.map((result) => result.entities[0]?.identifier)).toEqual(
      page.map((object) => object.name),
    );
    expect(results[99]?.entities[0]?.properties).toEqual({ language: 'Go', size: 5000 });
  });
});

describe('An expression that does not compile (3.3)', () => {
  const BROKEN = `.a | (${MARKER.replaceAll('-', '_')}`;

  it('accepts a mapping where everything compiles', async () => {
    const parts = { title: '.name', relations: { system: '[.a[]?]' } };
    await expect(evaluator().check(mappingOf(parts, {}))).resolves.toBeUndefined();
  });

  it.each<[string, ResourceParts, string]>([
    ['selector', { query: BROKEN }, `${RESOURCE}/selector/query`],
    ['itemsToParse', { itemsToParse: BROKEN }, `${RESOURCE}/port/itemsToParse`],
    ['identifier', { identifier: BROKEN }, `${ENTITY}/identifier`],
    ['title', { title: BROKEN }, `${ENTITY}/title`],
    ['property', { properties: { a: '.a', b: BROKEN } }, `${ENTITY}/properties/b`],
    ['relation', { relations: { a: '.a', b: BROKEN } }, `${ENTITY}/relations/b`],
  ])('fails on the path of the %s, with no text of it', async (_name, parts, path) => {
    const error = await rejection(evaluator().check(mappingOf(parts)));
    expectRefusal(error, path);
    expect(String(error)).not.toContain(MARKER.replaceAll('-', '_'));
  });

  it('fails on the resource that has it', async () => {
    const mapping = mappingOf({}, { identifier: '.name |' });
    expectRefusal(
      await rejection(evaluator().check(mapping)),
      '/resources/1/port/entity/mappings/identifier',
    );
  });

  it('fails for a function that jq does not have', async () => {
    const mapping = mappingOf({ properties: { a: '.name | no_such_function' } });
    expectRefusal(await rejection(evaluator().check(mapping)), `${ENTITY}/properties/a`);
  });

  it('checks no data: an expression that would fail or never end is accepted', async () => {
    const mapping = mappingOf({ properties: { a: 'error("no")', b: ENDLESS } });
    await expect(evaluator().check(mapping)).resolves.toBeUndefined();
  });

  it.each([
    ['closes the one around it', '.a) , (.b'],
    ['closes it and pipes', '.a) | (.b'],
    ['closes it and opens a comment', '.a) # '],
    ['closes an object around it', '.a}, {b: .b'],
    ['ends in a backslash', '.a \\'],
    ['ends in an open text', '"a\\"'],
  ])('refuses an expression that %s', async (_name, expression) => {
    const mapping = mappingOf({ properties: { first: expression, second: '.b' } });
    expectRefusal(await rejection(evaluator().check(mapping)), `${ENTITY}/properties/first`);
  });
});

describe('an expression cannot change what is around it (3.3)', () => {
  const OBJECT = { name: 'api', a: 1, b: 2 };

  /** The design leaves open whether these are refused or work. Nothing else is allowed. */
  it.each([
    ['ends in a comment', '.a # c'],
    ['ends in a comment that closes the one around it', '.a # ) , (.b'],
    ['ends in a comment with a backslash', '.a # c \\'],
    ['ends in a comment with two backslashes', '.a # c \\\\'],
    ['ends in a comment and a new line', '.a # c\n'],
  ])('is refused or works alone when it %s', async (_name, expression) => {
    const jq = evaluator();
    const mapping = mappingOf({ properties: { first: expression, second: '.b' } });
    const error: unknown = await jq.check(mapping).catch((caught: unknown) => caught);
    if (error !== undefined) {
      expectRefusal(error, `${ENTITY}/properties/first`);
      return;
    }
    const [result] = await jq.evaluate(
      resourceOf({ properties: { first: expression, second: '.b' } }),
      [OBJECT],
    );
    expect(result?.problems).toEqual([]);
    expect(result?.entities.map((entity) => entity.properties)).toEqual([{ first: 1, second: 2 }]);
  });

  /** A name is not an expression: it is refused, or it is only a name. */
  it.each<[string, () => ResourceParts]>([
    ['property', () => ({ properties: { 'x": 1, "injected': '.a' } })],
    ['property with a calculation', () => ({ properties: { 'x\\(error("injected"))': '.a' } })],
    [
      'list of items',
      () => ({
        itemsToParse: '[1]',
        itemsToParseName: 'x": 1, "injected',
        properties: { a: '.injected' },
      }),
    ],
  ])('does not run the name of a %s', async (_name, parts) => {
    let resource;
    try {
      resource = resourceOf(parts());
    } catch (error: unknown) {
      expectRefusal(error, new RegExp(`^${RESOURCE}/port/`));
      return;
    }
    const [result] = await evaluator().evaluate(resource, [OBJECT]);
    expect(result?.problems).toEqual([]);
    const properties = result?.entities[0]?.properties;
    expect(Object.keys(properties ?? {})).toEqual(Object.keys(parts().properties ?? {}));
    expect(properties?.['a'] ?? null).toBeNull();
  });
});

describe('the turn of the API (3.3)', () => {
  /** Hundreds of milliseconds of compiling. */
  function slowMapping() {
    const slow = '.a as $x|'.repeat(440) + '.a';
    return mappingOf({ properties: manyProperties(30, slow) }, { properties: manyProperties(40) });
  }

  it('compiles one mapping at a time, in order', async () => {
    const jq = evaluator({ compileTimeoutMs: LONG_MS, compileQueueMs: LONG_MS });
    const order: string[] = [];
    await Promise.all([
      jq.check(slowMapping()).then(() => order.push('first')),
      jq.check(mappingOf({})).then(() => order.push('second')),
    ]);
    expect(order).toEqual(['first', 'second']);
  });

  it('does not mix the results of two at once', async () => {
    const jq = evaluator();
    const [broken, valid] = await Promise.allSettled([
      jq.check(mappingOf({ title: '.name |' })),
      jq.check(mappingOf({})),
    ]);
    expect(valid.status).toBe('fulfilled');
    expectRefusal(broken.status === 'rejected' ? broken.reason : undefined, `${ENTITY}/title`);
  });

  it('fails when its turn does not come in time, and the one before it goes on', async () => {
    const jq = evaluator({ compileTimeoutMs: LONG_MS, compileQueueMs: 1 });
    let firstEnded = false;
    const first = jq.check(slowMapping()).finally(() => (firstEnded = true));
    const error = await rejection(jq.check(mappingOf({})));
    expect(firstEnded).toBe(false);
    expect(error).toMatchObject({ code: expect.stringMatching(/^mapping_/) as unknown });
    await expect(first).resolves.toBeUndefined();
  });

  it('fails past the time to compile, and gives the turn to the next', async () => {
    const jq = evaluator({ compileTimeoutMs: 1, compileQueueMs: LONG_MS });
    const errors = await Promise.all([
      rejection(jq.check(slowMapping())),
      rejection(jq.check(slowMapping())),
    ]);
    expect(errors).toMatchObject([{ code: 'mapping_timeout' }, { code: 'mapping_timeout' }]);
  });

  it('gives up its turn when its signal is aborted', async () => {
    const jq = evaluator({ compileTimeoutMs: LONG_MS, compileQueueMs: LONG_MS });
    const controller = new AbortController();
    const first = jq.check(slowMapping());
    const second = rejection(jq.check(mappingOf({}), controller.signal));
    const third = jq.check(mappingOf({}));
    controller.abort();
    expect(await second).toBeInstanceOf(Error);
    await expect(Promise.all([first, third])).resolves.toHaveLength(2);
  });

  it('works after an expression that breaks the compiler', async () => {
    // Measured: 2,000 levels end the stack of the module, which then gives wrong answers.
    const deep = '['.repeat(2000) + '1' + ']'.repeat(2000);
    const jq = evaluator();
    await Promise.allSettled([jq.check(mappingOf({ properties: { a: deep } }))]);
    await expect(jq.check(mappingOf({}))).resolves.toBeUndefined();
    expectRefusal(await rejection(jq.check(mappingOf({ title: '.name |' }))), `${ENTITY}/title`);
  });
});
