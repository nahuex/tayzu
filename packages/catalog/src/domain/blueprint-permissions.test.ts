/**
 * Task 2.1 of 014-governance-and-policy-simulation (design D1, D2): who can act on the entities of
 * a blueprint, and who can change each property and each relation.
 *
 * A limit is `CATALOG_LIMIT_EXCEEDED` with `details.limit`. Anything else is
 * `CATALOG_VALIDATION_FAILED` with one issue, whose path names known fields only: what is wrong in
 * the list of a property is reported at `/entities/updateProperties`, without its name.
 */
import { describe, expect, it } from 'vitest';

import {
  catchError,
  expectInvalid,
  expectInvalidWithin,
  expectLimit,
  MARKER,
} from './__fixtures__/filter-test-helpers.js';
import { parseBlueprintDefinition } from './blueprint-definition.js';
import {
  assertPermissionFields,
  parseBlueprintPermissions,
  takesPermissions,
} from './blueprint-permissions.js';
import { mergeCatalogLimits } from './limits.js';

type Json = Record<string, unknown>;

const ACTIONS = ['register', 'update', 'unregister'] as const;
const FIELDS = ['updateProperties', 'updateRelations'] as const;
const EMPTY = { roles: [], teams: [], users: [], ownedByTeam: false };

const times = <Item>(count: number, item: (index: number) => Item): Item[] =>
  Array.from({ length: count }, (_, index) => item(index));
const teams = (count: number) => times(count, (index) => `team-${String(index)}`);
const users = (count: number) => times(count, (index) => `person-${String(index)}@example.com`);
const fields = (count: number): Json =>
  Object.fromEntries(times(count, (index) => [`field${String(index)}`, {}]));

const parse = (entities: unknown) => parseBlueprintPermissions({ entities });
const parsing = (entities: unknown) => () => parse(entities);

/** Every place that takes a list, with the path of what is wrong inside it. */
const PLACES: [string, (list: unknown) => Json, string][] = [
  ...ACTIONS.map((action): [string, (list: unknown) => Json, string] => [
    action,
    (list) => ({ [action]: list }),
    `/entities/${action}`,
  ]),
  ...FIELDS.map((field): [string, (list: unknown) => Json, string] => [
    field,
    (list) => ({ [field]: { [MARKER]: list } }),
    `/entities/${field}`,
  ]),
];

describe('parseBlueprintPermissions (014 task 2.1; design D1)', () => {
  it('reads the example of D1, with every part of each list', () => {
    expect(
      parse({
        register: { teams: ['platform'] },
        update: { roles: ['member'], ownedByTeam: true },
        unregister: { users: ['ana@example.com'] },
        updateProperties: { tier: { teams: ['security'] } },
        updateRelations: { environment: { ownedByTeam: true } },
      }),
    ).toEqual({
      register: { ...EMPTY, teams: ['platform'] },
      update: { ...EMPTY, roles: ['member'], ownedByTeam: true },
      unregister: { ...EMPTY, users: ['ana@example.com'] },
      updateProperties: { tier: { ...EMPTY, teams: ['security'] } },
      updateRelations: { environment: { ...EMPTY, ownedByTeam: true } },
    });
  });

  it('gives no list to an action without one, so that it keeps the general rule', () => {
    const permissions = parse({});

    for (const action of ACTIONS) expect(permissions[action]).toBeUndefined();
    expect(permissions.updateProperties).toEqual({});
    expect(permissions.updateRelations).toEqual({});
  });

  it.each(PLACES)('%s: {} is an empty list, which is not the same as none', (_, at) => {
    const permissions = parse(at({}));
    const lists = [
      ...ACTIONS.map((action) => permissions[action]),
      ...Object.values(permissions.updateProperties),
      ...Object.values(permissions.updateRelations),
    ].filter((list) => list !== undefined);

    expect(lists).toEqual([EMPTY]);
  });

  it('gives the properties and the relations as null-prototype records', () => {
    for (const entities of [{}, { updateProperties: { tier: {} }, updateRelations: { env: {} } }]) {
      const { updateProperties, updateRelations } = parse(entities);

      expect(Object.getPrototypeOf(updateProperties)).toBeNull();
      expect(Object.getPrototypeOf(updateRelations)).toBeNull();
    }
  });

  it.each([
    ['the document', undefined, ''],
    ['the document', [], ''],
    ['entities, that is not there', {}, '/entities'],
    ['entities', { entities: null }, '/entities'],
    ['entities', { entities: [] }, '/entities'],
    ...FIELDS.map((field): [string, unknown, string] => [
      field,
      { entities: { [field]: ['tier'] } },
      `/entities/${field}`,
    ]),
    ...FIELDS.map((field): [string, unknown, string] => [
      `${field}, that is null,`,
      { entities: { [field]: null } },
      `/entities/${field}`,
    ]),
  ])('refuses %s when it is not an object', (_, input, path) => {
    expectInvalid(() => parseBlueprintPermissions(input), path);
  });

  it('refuses an unknown key of the document and of entities', () => {
    expectInvalid(() => parseBlueprintPermissions({ entities: {}, [MARKER]: {} }), '');
    expectInvalid(parsing({ [MARKER]: {} }), '/entities');
  });
});

describe.each(PLACES)('a list in %s', (_, at, path) => {
  const refused = (list: unknown) => {
    expectInvalidWithin(parsing(at(list)), path);
  };

  it.each([[null], [['member']], ['member'], [true]])('is an object, not %j', (list) => {
    refused(list);
  });

  it('refuses an unknown key', () => {
    expectInvalid(parsing(at({ [MARKER]: [] })), path);
  });

  it.each([
    ['admin', ['admin']],
    ['another text', [MARKER]],
    ['a repeated one', ['member', 'member']],
    ['one that is not text', [7]],
    ['no list', 'member'],
  ])('roles: refuses %s', (_case, roles) => {
    refused({ roles });
  });

  it.each([
    ['a repeated one', ['platform', 'platform']],
    ['a space', [`${MARKER} team`]],
    ['an empty one', ['']],
    ['a path out of its place', ['../platform']],
    ['one that is not text', [7]],
    ['no list', 'platform'],
  ])('teams: refuses %s', (_case, list) => {
    refused({ teams: list });
  });

  it.each([
    ['a repeated one', ['ana@example.com', 'ana@example.com']],
    ['one with no @, as the id of a service account', [MARKER]],
    ['one with a space', [`${MARKER} ana@example.com`]],
    ['an empty one', ['']],
    ['one that is not text', [7]],
    ['no list', 'ana@example.com'],
  ])('users: refuses %s', (_case, list) => {
    refused({ users: list });
  });

  it.each([['true'], [1], [null]])('ownedByTeam: refuses %j', (ownedByTeam) => {
    refused({ ownedByTeam });
  });

  it('takes 20 teams and 50 people, and not one more', () => {
    expect(() => parse(at({ teams: teams(20), users: users(50) }))).not.toThrow();
    expectLimit(parsing(at({ teams: teams(21) })), 'permissions.maxTeams');
    expectLimit(parsing(at({ users: users(51) })), 'permissions.maxUsers');
  });
});

describe('the lists of the properties and of the relations', () => {
  it.each(FIELDS)('%s: refuses a bad name, without repeating it', (field) => {
    for (const name of [`${MARKER} x`, `7${MARKER}`, `_${MARKER}`, '', 'a'.repeat(65)]) {
      expectInvalid(parsing({ [field]: { [name]: {} } }), `/entities/${field}`);
    }
  });

  it('takes 50 together, and not one more', () => {
    const both = (properties: number, relations: number) => ({
      updateProperties: fields(properties),
      updateRelations: fields(relations),
    });

    for (const [properties, relations] of [
      [50, 0],
      [0, 50],
      [25, 25],
    ] as const) {
      expect(() => parse(both(properties, relations))).not.toThrow();
      expectLimit(parsing(both(properties + 1, relations)), 'permissions.maxFields');
      expectLimit(parsing(both(properties, relations + 1)), 'permissions.maxFields');
    }
  });

  it('uses the limits that it receives', () => {
    const limits = mergeCatalogLimits({ permissions: { maxTeams: 1, maxUsers: 2, maxFields: 3 } });
    const parsingWith = (entities: Json) => () => parseBlueprintPermissions({ entities }, limits);

    expect(
      parsingWith({ update: { teams: teams(1), users: users(2) }, updateProperties: fields(3) }),
    ).not.toThrow();
    expectLimit(parsingWith({ update: { teams: teams(2) } }), 'permissions.maxTeams');
    expectLimit(parsingWith({ update: { users: users(3) } }), 'permissions.maxUsers');
    expectLimit(parsingWith({ updateRelations: fields(4) }), 'permissions.maxFields');
  });
});

describe.each(['__proto__', 'constructor', 'prototype'])('the unsafe key %s', (key) => {
  /** An own key, as `JSON.parse` gives it: in a literal, `__proto__` would set the prototype. */
  const unsafe = (): unknown => JSON.parse(`{ "${key}": {} }`);

  it.each<[string, () => unknown]>([
    ['the document', () => Object.assign(unsafe() as Json, { entities: {} })],
    ['entities', () => ({ entities: unsafe() })],
    ...PLACES.map(([name, at]): [string, () => unknown] => [
      `a list in ${name}`,
      () => ({ entities: at(unsafe()) }),
    ]),
    ...FIELDS.map((field): [string, () => unknown] => [
      field,
      () => ({ entities: { [field]: unsafe() } }),
    ]),
  ])('is refused in %s', (_, input) => {
    expect(catchError(() => parseBlueprintPermissions(input())).code).toBe(
      'CATALOG_VALIDATION_FAILED',
    );
  });
});

describe('assertPermissionFields (014 task 2.1; design D1, D2)', () => {
  const title = { en: 'Title' };
  const definition = parseBlueprintDefinition({
    identifier: 'service',
    title,
    schema: { properties: { tier: { type: 'string', title } } },
    statusSchema: { properties: { health: { type: 'string', title } } },
    relations: { system: { title, target: 'system' } },
    mirrorProperties: { domain: { title, path: 'system.$title' } },
    calculationProperties: { docs: { title, type: 'string', calculation: '.identifier' } },
    aggregationProperties: {
      incidents: {
        title,
        target: 'incident',
        calculationSpec: { calculationBy: 'entities', func: 'count' },
      },
    },
  });
  const checking = (entities: Json) => {
    const permissions = parse(entities);
    return () => {
      assertPermissionFields(permissions, definition);
    };
  };

  it('takes what the blueprint has, and no list at all', () => {
    expect(checking({})).not.toThrow();
    expect(
      checking({ updateProperties: { tier: {} }, updateRelations: { system: {} } }),
    ).not.toThrow();
  });

  it.each([
    ['that does not exist', MARKER],
    ['with the name of what every object has', 'toString'],
    ['that is a relation', 'system'],
    ['that a tool observes, in the status', 'health'],
    ['that is a mirror', 'domain'],
    ['that is a calculation', 'docs'],
    ['that is an aggregation', 'incidents'],
  ])('refuses a property %s', (_, name) => {
    expectInvalid(
      checking({ updateProperties: { tier: {}, [name]: {} } }),
      '/entities/updateProperties',
    );
  });

  it.each([
    ['that does not exist', MARKER],
    ['with the name of what every object has', 'toString'],
    ['that is a property', 'tier'],
    ['that is a mirror', 'domain'],
    ['that is a calculation', 'docs'],
    ['that is an aggregation', 'incidents'],
  ])('refuses a relation %s', (_, name) => {
    expectInvalid(
      checking({ updateRelations: { system: {}, [name]: {} } }),
      '/entities/updateRelations',
    );
  });
});

describe('takesPermissions (014 task 2.1; design D1)', () => {
  it.each(['_user', '_team', '_workflow'])('is false for the system blueprint %s', (blueprint) => {
    expect(takesPermissions(blueprint)).toBe(false);
  });

  it.each(['service', 'user', 'my_team'])('is true for %s', (blueprint) => {
    expect(takesPermissions(blueprint)).toBe(true);
  });
});
