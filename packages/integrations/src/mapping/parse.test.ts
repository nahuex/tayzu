/**
 * Unit tests for tasks 3.1 and 3.2 of openspec/changes/archive/2026-12-26-004-integrations-sdk-core (design D3, D4):
 * what a mapping may have, its limits, and the functions of jq that are not allowed.
 *
 * Assumed API: `parseMapping(input: unknown, { kinds }): Mapping` of `./parse.js`, which throws a
 * `CatalogError` with one issue, and `MAPPING_LIMITS` of `./limits.js`. An unknown key is reported
 * at its own path, because the spec asks to name it.
 */
import { describe, expect, it } from 'vitest';

import {
  ENTITY,
  KINDS,
  MARKER,
  RESOURCE,
  expectRefusal,
  manyProperties,
  mappingInput,
  resourceInput,
  type ResourceParts,
} from './__fixtures__/mapping.js';
import { MAPPING_LIMITS } from './limits.js';
import { parseMapping } from './parse.js';

function parse(input: unknown) {
  return parseMapping(input, { kinds: KINDS });
}

function expectRefused(input: unknown, path: string | RegExp): void {
  let thrown: unknown;
  try {
    parse(input);
  } catch (error: unknown) {
    thrown = error;
  }
  expectRefusal(thrown, path);
}

/** A valid mapping with `key` added to the object at `at`, a list of keys. */
function withKey(at: readonly (string | number)[], key: string, value: unknown): unknown {
  const input = structuredClone(mappingInput({}));
  let target = input;
  for (const step of at) target = target[step] as Record<string, unknown>;
  target[key] = value;
  return input;
}

describe('a mapping with the structure of Port (3.1)', () => {
  it('accepts every part that this version supports', () => {
    const mapping = parse(
      mappingInput(
        {
          query: '.archived == false',
          itemsToParse: '.modules',
          itemsToParseName: 'module',
          title: '.module.title',
          properties: { language: '.language' },
          relations: { system: '.system', dependsOn: '[.needs[].name]' },
        },
        { kind: 'pull-request' },
      ),
    );
    expect(mapping.resources.map((resource) => resource.kind)).toEqual([
      'repository',
      'pull-request',
    ]);
  });

  it('accepts a resource with only an identifier and a blueprint', () => {
    expect(parse(mappingInput()).resources).toHaveLength(1);
  });

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['a list', []],
    ['a text', 'resources: []'],
  ])('refuses %s', (_name, input) => {
    expectRefused(input, '');
  });

  it.each([
    ['is missing', {}],
    ['is empty', { resources: [] }],
    ['is not a list', { resources: {} }],
  ])('refuses a mapping whose list of resources %s', (_name, input) => {
    expectRefused(input, '/resources');
  });

  it('refuses a kind that the source does not have', () => {
    expectRefused(mappingInput({}, { kind: 'issue' }), '/resources/1/kind');
  });

  it.each(['identifier', 'blueprint'])('refuses an entity without %s', (field) => {
    const input = withKey(['resources', 0, 'port', 'entity', 'mappings'], field, undefined);
    expectRefused(JSON.parse(JSON.stringify(input)), `${ENTITY}/${field}`);
  });

  it.each<[string, ResourceParts, string]>([
    ['selector', { query: 1 }, `${RESOURCE}/selector/query`],
    ['itemsToParse', { itemsToParse: ['.a'] }, `${RESOURCE}/port/itemsToParse`],
    ['itemsToParseName', { itemsToParseName: 1 }, `${RESOURCE}/port/itemsToParseName`],
    ['title', { title: true }, `${ENTITY}/title`],
    ['property', { properties: { language: 1 } }, `${ENTITY}/properties/language`],
    ['relation', { relations: { system: ['.a'] } }, `${ENTITY}/relations/system`],
  ])('refuses a %s that is not a text', (_name, parts, path) => {
    expectRefused(mappingInput(parts), path);
  });
});

describe('Something not supported (3.1)', () => {
  const mappings = ['resources', 0, 'port', 'entity', 'mappings'];

  it.each<[string, readonly (string | number)[], string]>([
    ['createMissingRelatedEntities', [], '/createMissingRelatedEntities'],
    ['deleteDependentEntities', [], '/deleteDependentEntities'],
    ['unknown', ['resources', 0], `${RESOURCE}/unknown`],
    ['unknown', ['resources', 0, 'selector'], `${RESOURCE}/selector/unknown`],
    ['unknown', ['resources', 0, 'port'], `${RESOURCE}/port/unknown`],
    ['unknown', ['resources', 0, 'port', 'entity'], `${RESOURCE}/port/entity/unknown`],
    ['icon', mappings, `${ENTITY}/icon`],
    ['team', mappings, `${ENTITY}/team`],
  ])('refuses %s in %j, naming that key', (key, at, path) => {
    expectRefused(withKey(at, key, '.a'), path);
  });

  it('refuses a relation by search, naming that key', () => {
    const search = { combinator: '"and"', rules: [{ property: '"$title"', value: '.a' }] };
    expectRefused(
      mappingInput({ relations: { system: search } }),
      new RegExp(`^${ENTITY}/relations/system(/|$)`),
    );
  });

  it('refuses an identifier by search, naming that key', () => {
    const search = { combinator: '"and"', rules: [] };
    expectRefused(mappingInput({ identifier: search }), new RegExp(`^${ENTITY}/identifier(/|$)`));
  });
});

describe('A mapping that gives access (3.1)', () => {
  it('refuses the relation ownerTeam', () => {
    const parts = { relations: { ownerTeam: '.team' } };
    expectRefused(mappingInput(parts), `${ENTITY}/relations/ownerTeam`);
  });

  it('refuses the property locked', () => {
    const parts = { properties: { locked: 'false' } };
    expectRefused(mappingInput(parts), `${ENTITY}/properties/locked`);
  });

  it.each([
    ['starts with _', '"_user"'],
    ['starts with an escaped _', String.raw`"\u005fuser"`],
    ['is read from the object', '.type'],
    ['is a calculation', '"_" + "user"'],
    ['has a part that is calculated', String.raw`"service\(.type)"`],
    ['is another expression after a text', '"service" | "_user"'],
    ['is not between quotes', 'service'],
  ])('refuses a blueprint that %s', (_name, blueprint) => {
    expectRefused(mappingInput({ blueprint }), `${ENTITY}/blueprint`);
  });
});

describe('unsafe keys (3.1)', () => {
  it.each(['__proto__', 'constructor', 'prototype'])('refuses %s at any depth', (key) => {
    // `JSON.parse` makes `__proto__` a key of the object, as the API receives it.
    const pair = `{ ${JSON.stringify(key)}: ".a" }`;
    expectRefused(JSON.parse(pair), `/${key}`);
    const unsafe = JSON.parse(pair) as Record<string, unknown>;
    // The spread of a builder would lose the key, so these are put in after it.
    const at = ['resources', 0, 'port', 'entity', 'mappings'];
    expectRefused(withKey(at, 'properties', unsafe), `${ENTITY}/properties/${key}`);
    expectRefused(withKey(at, 'relations', unsafe), `${ENTITY}/relations/${key}`);
  });
});

describe('each limit (3.1)', () => {
  /** With the selector, the identifier and the blueprint, 48 expressions. */
  const FULL = { properties: manyProperties(45) };

  it('has the values of the design', () => {
    expect(MAPPING_LIMITS).toEqual({
      bytes: 128 * 1024,
      resources: 20,
      expressionsPerResource: 50,
      expressions: 300,
      expressionLength: 4096,
      objectOutputBytes: 1024 * 1024,
      pageOutputBytes: 8 * 1024 * 1024,
      pageTimeoutMs: 5000,
      compileTimeoutMs: 2000,
      compileQueueMs: 5000,
    });
  });

  it('refuses more than 128 KiB, before it looks at anything else', () => {
    const text = (count: number) => ({
      properties: manyProperties(count, `"${'x'.repeat(3500)}"`),
    });
    expect(parse(mappingInput(text(34))).resources).toHaveLength(1);
    expectRefused(mappingInput(text(40)), '');
    expectRefused({ ...mappingInput(text(40)), unknown: true }, '');
  });

  it('refuses more than 20 resources', () => {
    const resources = (count: number) => ({
      resources: Array.from({ length: count }, () => resourceInput()),
    });
    expect(parse(resources(20)).resources).toHaveLength(20);
    expectRefused(resources(21), '/resources');
  });

  it('refuses more than 50 expressions in a resource', () => {
    expect(parse(mappingInput(FULL)).resources).toHaveLength(1);
    const over = { properties: manyProperties(30), relations: manyProperties(21) };
    expectRefused(mappingInput({}, over), /^\/resources\/1(\/|$)/);
  });

  it('refuses more than 300 expressions in all', () => {
    const resources = (count: number) => mappingInput(...Array.from({ length: count }, () => FULL));
    expect(parse(resources(6)).resources).toHaveLength(6);
    expectRefused(resources(7), /^\/resources(\/|$)/);
  });

  it('refuses an expression of more than 4 KiB', () => {
    const language = (length: number) => ({
      properties: { language: `"${'x'.repeat(length - 2)}"` },
    });
    expect(parse(mappingInput(language(4096))).resources).toHaveLength(1);
    expectRefused(mappingInput(language(4097)), `${ENTITY}/properties/language`);
  });
});

describe('Reading outside the input (3.2)', () => {
  it.each([
    'env',
    'env.PATH',
    '$ENV',
    '$ENV.PATH',
    'input',
    '[inputs]',
    'input_filename',
    'debug',
    'debug("a")',
    'stderr',
    'halt',
    'halt_error',
    'halt_error(1)',
    'import "a" as a; .name',
    'include "a"; .name',
    '"a" | modulemeta',
    'get_search_list',
  ])('refuses %s', (expression) => {
    const parts = { properties: { language: expression } };
    expectRefused(mappingInput(parts), `${ENTITY}/properties/language`);
  });

  it.each([
    ['inside a text', String.raw`"\(env)"`],
    ['inside a text that is inside another', String.raw`"a\("b\($ENV.PATH)")"`],
    ['inside a text with a format', String.raw`@base64 "\(env)"`],
    ['inside the name of a field', String.raw`."a\(env)"`],
    ['after a text with an escaped quote', String.raw`"\"" | env`],
    ['after a text with an escaped backslash', String.raw`"\\" | env`],
    ['after a text with a #', '"#" | env'],
    ['after a comment', '. # a\n| env'],
    // An even number of backslashes does not continue the comment, and jq runs the next line.
    ['after a comment that ends in two backslashes', '. # a \\\\\n| env'],
    ['with no spaces', '.name|env'],
    ['as an index', '.[env.PATH]'],
    ['as the value of a field', '{a:env}'],
    ['as the value of a field with its name', '{env: env}'],
    ['as the calculated name of a field', '{(env.PATH): 1}'],
    ['as a variable that names a field', '{$ENV}'],
    ['in a function', 'def f: env; f'],
    ['in a condition', 'if .a then env else . end'],
    ['before a field', 'env .PATH'],
  ])('refuses env %s', (_name, expression) => {
    const parts = { properties: { language: expression } };
    expectRefused(mappingInput(parts), `${ENTITY}/properties/language`);
  });

  it.each<[string, ResourceParts, string]>([
    ['selector', { query: 'env' }, `${RESOURCE}/selector/query`],
    ['itemsToParse', { itemsToParse: '[env]' }, `${RESOURCE}/port/itemsToParse`],
    ['identifier', { identifier: 'env.PATH' }, `${ENTITY}/identifier`],
    ['title', { title: 'env.PATH' }, `${ENTITY}/title`],
    ['relation', { relations: { system: 'env.PATH' } }, `${ENTITY}/relations/system`],
  ])('refuses env in the %s', (_name, parts, path) => {
    expectRefused(mappingInput(parts), path);
  });

  it('does not repeat the expression in the error', () => {
    const parts = { properties: { language: `"${MARKER}" | env` } };
    expectRefused(mappingInput(parts), `${ENTITY}/properties/language`);
  });

  it.each([
    'now',
    'now | todate',
    '.input',
    '.env',
    '.a.env.debug',
    '.a?.input',
    '."env"',
    '.["env"]',
    '"env"',
    String.raw`"env \(.input) input"`,
    '{input: 1}',
    '{ input : .a }',
    '{a: 1, env: 2, "debug": 3}',
    'getpath(["env"])',
    '.environment',
    '.inputs_total',
    '.a | test("input|env")',
    '@sh "echo \\(.name)"',
  ])('accepts %s', (expression) => {
    const mapping = parse(mappingInput({ properties: { language: expression } }));
    expect(mapping.resources).toHaveLength(1);
  });
});
