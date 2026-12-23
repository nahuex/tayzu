/**
 * Relation rules of `./filter.js` (005 tasks 2.7 and 2.8; design D3 and D4).
 * The API is in the header of `filter.test.ts`. `fromBlueprint` is a key of
 * `property`, next to `path`, as in Port.
 */
import { describe, expect, it } from 'vitest';

import {
  and,
  deployment,
  expectInvalid,
  expectInvalidWithin,
  expectLimit,
  MARKER,
  or,
  resolve,
  resolveRule,
  service,
  system,
  team,
} from './__fixtures__/filter-test-helpers.js';
import { parseFilter, resolveFilter } from './filter.js';

const user = { context: 'user', property: '$identifier' };
const userTeams = { context: 'userTeams', property: '$identifier' };

const relation = (name: string, operator: string, value?: unknown) => ({
  relation: name,
  operator,
  ...(value === undefined ? {} : { value }),
});
const property = (name: string, operator: string, value?: unknown) => ({
  property: name,
  operator,
  ...(value === undefined ? {} : { value }),
});
const relatedTo = (rest: object = {}) => ({
  operator: 'relatedTo',
  blueprint: 'system',
  value: 'payments',
  ...rest,
});
const path = (steps: unknown, value: unknown = 'retail', rest: object = {}) => ({
  property: { path: steps, ...rest },
  operator: 'matchAny',
  value,
});
const hops = (name: string, maxHops: unknown) => ({ relation: name, maxHops });

describe('relation (2.7)', () => {
  it.each([
    ['=', 'payments'],
    ['!=', 'payments'],
    ['in', ['payments', 'orders']],
    ['notIn', ['payments']],
    ['isEmpty', undefined],
    ['isNotEmpty', undefined],
  ])('accepts %s', (operator, value) => {
    expect(resolveRule(relation('system', operator, value))).toEqual({
      kind: 'relation',
      relation: 'system',
      operator,
      ...(value === undefined ? {} : { value }),
    });
  });

  it.each([
    ['contains', 'a'],
    ['>', 'a'],
    ['containsAny', ['a']],
    ['between', { preset: 'today' }],
  ])('refuses %s', (operator, value) => {
    expectInvalid(() => resolve(and(relation('system', operator, value))), '/rules/0/operator');
  });

  it.each([MARKER, 'tier', 'toString', 'constructor', '__proto__', `system"' OR 1=1 --`])(
    'refuses the unknown relation %j',
    (name) => {
      expectInvalid(() => resolve(and(relation(name, '=', 'a'))), '/rules/0/relation');
    },
  );

  it.each([
    ['=', undefined],
    ['=', 3],
    ['=', ['a']],
    ['in', 'a'],
    ['in', []],
    ['in', ['a', 3]],
    ['isEmpty', 'a'],
  ])('refuses the value of %s %j', (operator, value) => {
    expectInvalidWithin(() => resolve(and(relation('system', operator, value))), '/rules/0/value');
  });
});

describe('relatedTo (2.7)', () => {
  it.each([
    ['no direction', {}, {}],
    ['upstream', { direction: 'upstream' }, { direction: 'upstream' }],
    ['downstream', { direction: 'downstream' }, { direction: 'downstream' }],
    ['required', { required: true }, { required: true }],
    ['optional', { required: false }, { required: false }],
  ])('accepts %s', (_name, written, resolved) => {
    expect(resolveRule(relatedTo(written))).toEqual({
      kind: 'relatedTo',
      blueprint: 'system',
      values: ['payments'],
      ...resolved,
    });
  });

  it('accepts a list of values', () => {
    expect(resolveRule(relatedTo({ value: ['a', 'b'] }))).toMatchObject({ values: ['a', 'b'] });
  });

  it.each([
    ['an unknown direction', { direction: MARKER }, '/rules/0/direction'],
    ['a required that is no boolean', { required: 'true' }, '/rules/0/required'],
    ['an unknown blueprint', { blueprint: MARKER }, '/rules/0/blueprint'],
    ['no blueprint', { blueprint: undefined }, '/rules/0/blueprint'],
    ['a number', { value: 3 }, '/rules/0/value'],
    ['no value', { value: undefined }, '/rules/0/value'],
    ['an empty list', { value: [] }, '/rules/0/value'],
    ['an unknown key', { [MARKER]: 1 }, '/rules/0'],
  ])('refuses %s', (_name, written, at) => {
    // Through JSON, so that an undefined field is a missing one.
    const input: unknown = JSON.parse(JSON.stringify(and(relatedTo(written))));
    expectInvalid(() => resolve(input), at);
  });
});

describe('matchAny (2.7)', () => {
  it('Along a path: each step starts where the one before ends', () => {
    expect(resolveRule(path(['service', 'system'], 'payments'), { blueprint: deployment })).toEqual(
      {
        kind: 'path',
        steps: [
          { relation: 'service', maxHops: 1 },
          { relation: 'system', maxHops: 1 },
        ],
        values: ['payments'],
      },
    );
  });

  it('accepts a list of values and a step written as an object', () => {
    expect(resolveRule(path([{ relation: 'system' }, 'domain'], ['a', 'b']))).toEqual({
      kind: 'path',
      steps: [
        { relation: 'system', maxHops: 1 },
        { relation: 'domain', maxHops: 1 },
      ],
      values: ['a', 'b'],
    });
  });

  it('starts at fromBlueprint and leads to the results', () => {
    const rule = path(['service', 'system'], 'checkout-1', { fromBlueprint: 'deployment' });
    expect(resolveRule(rule, { blueprint: system })).toEqual({
      kind: 'path',
      from: 'deployment',
      steps: [
        { relation: 'service', maxHops: 1 },
        { relation: 'system', maxHops: 1 },
      ],
      values: ['checkout-1'],
    });
    expectInvalidWithin(() => resolve(and(rule), { blueprint: service }), '/rules/0/property');
  });

  it('Descendants with a limit: maxHops from 1 to 15 on a relation to the same blueprint', () => {
    for (const maxHops of [1, 2, 15]) {
      expect(resolveRule(path([hops('parent', maxHops)], 'a'), { blueprint: team })).toEqual({
        kind: 'path',
        steps: [{ relation: 'parent', maxHops }],
        values: ['a'],
      });
    }
  });

  it.each([
    ['no hop', path([hops('dependsOn', 0)]), '/rules/0/property/path/0'],
    ['a negative number of hops', path([hops('dependsOn', -1)]), '/rules/0/property/path/0'],
    ['half a hop', path([hops('dependsOn', 1.5)]), '/rules/0/property/path/0'],
    ['hops as a text', path([hops('dependsOn', '3')]), '/rules/0/property/path/0'],
    ['maxHops to another blueprint', path([hops('system', 2)]), '/rules/0/property/path/0'],
    ['maxHops twice', path([hops('dependsOn', 2), hops('dependsOn', 2)]), '/rules/0/property/path'],
    ['an unknown first relation', path([MARKER]), '/rules/0/property/path/0'],
    ['an inherited name', path(['toString']), '/rules/0/property/path/0'],
    ['a step of another blueprint', path(['system', 'lead']), '/rules/0/property/path/1'],
    ['a step that is a number', path([3]), '/rules/0/property/path/0'],
    ['a step without a relation', path([{ maxHops: 2 }]), '/rules/0/property/path/0'],
    ['an empty path', path([]), '/rules/0/property/path'],
    ['a path that is a text', path('system'), '/rules/0/property/path'],
    ['a value that is a number', path(['system'], 3), '/rules/0/value'],
    ['an empty list of values', path(['system'], []), '/rules/0/value'],
    [
      'an unknown fromBlueprint',
      path(['service'], 'a', { fromBlueprint: MARKER }),
      '/rules/0/property/fromBlueprint',
    ],
    ['another operator', { ...path(['system']), operator: '=' }, '/rules/0/operator'],
    ['matchAny on a property', { property: 'tier', operator: 'matchAny', value: 'a' }, '/rules/0'],
  ])('refuses %s', (_name, rule, at) => {
    expectInvalidWithin(() => resolve(and(rule)), at);
  });

  it('reports an unknown key at the object that holds it', () => {
    expectInvalid(() => resolve(and(path(['system'], 'a', { [MARKER]: 1 }))), '/rules/0/property');
    expectInvalid(
      () => resolve(and(path([{ relation: 'system', [MARKER]: 1 }]))),
      '/rules/0/property/path/0',
    );
  });

  it('refuses a step after a blueprint that cannot be found', () => {
    expectInvalidWithin(
      () =>
        resolveFilter(parseFilter(and(path(['system', 'domain']))), {
          blueprint: service,
          blueprints: () => undefined,
          now: new Date(),
        }),
      '/rules/0/property/path',
    );
  });
});

describe('the limits of relation rules (2.7)', () => {
  const direct = relation('system', '=', 'a');

  it('accepts five relation rules of any kind and refuses six', () => {
    const five = [direct, relatedTo(), path(['system']), or(direct, relatedTo())];
    expect(() => parseFilter(and(...five))).not.toThrow();
    for (const sixth of [direct, relatedTo(), path(['system'])]) {
      expectLimit(() => parseFilter(and(...five, or(sixth))), 'filter.maxRelationRules');
    }
  });

  it.each([
    ['=', 'platform'],
    ['!=', 'platform'],
    ['in', ['platform']],
    ['in', userTeams],
    ['notIn', ['platform']],
    ['notIn', userTeams],
    ['isEmpty', undefined],
    ['isNotEmpty', undefined],
  ])('counts $team %s %j: accepts five and refuses six', (operator, value) => {
    const rule = property('$team', operator, value);
    const four = [rule, rule, or(rule, rule)];
    expect(() => parseFilter(and(...four, rule))).not.toThrow();
    expectLimit(() => parseFilter(and(...four, rule, rule)), 'filter.maxRelationRules');
    expectLimit(() => parseFilter(and(...four, or(rule, and(rule)))), 'filter.maxRelationRules');
  });

  it('counts $team together with the other kinds, inside groups too', () => {
    const onTeam = property('$team', '=', 'platform');
    const five = [direct, onTeam, or(relatedTo(), and(path(['system']), onTeam))];
    expect(() => parseFilter(and(...five))).not.toThrow();
    for (const sixth of [onTeam, direct, relatedTo(), path(['system'])]) {
      expectLimit(() => parseFilter(and(...five, sixth)), 'filter.maxRelationRules');
      expectLimit(() => parseFilter(and(...five, or(sixth))), 'filter.maxRelationRules');
    }
  });

  it.each(['tier', '$createdBy', '$updatedBy'])('does not count %s', (name) => {
    const others = Array.from({ length: 6 }, () => property(name, '=', 'a'));
    const five = Array.from({ length: 5 }, () => direct);
    expect(() => parseFilter(and(...others, ...five, or(...others)))).not.toThrow();
  });

  it('accepts five steps and refuses six', () => {
    const steps = (count: number) => path(Array<string>(count).fill('dependsOn'));
    expect(() => parseFilter(and(steps(5)))).not.toThrow();
    expectLimit(() => parseFilter(and(steps(6))), 'filter.maxPathSteps');
  });

  it('adds up the hops of every rule: a plain step is one, a direct rule none', () => {
    const plain = path(Array<string>(5).fill('dependsOn'));
    const fifteen = [path([hops('dependsOn', 10)]), or(plain)];
    expect(() => parseFilter(and(...fifteen, direct, relatedTo()))).not.toThrow();
    expectLimit(() => parseFilter(and(...fifteen, path(['system']))), 'filter.maxHops');
    expectLimit(() => parseFilter(and(path([hops('dependsOn', 16)]))), 'filter.maxHops');
    expectLimit(() => parseFilter(and(path([hops('dependsOn', 15), 'system']))), 'filter.maxHops');
  });
});

describe('the caller, on relations (2.8)', () => {
  it.each([
    ['a relation to _user', relation('lead', '=', user), 'user'],
    ['its negative', relation('lead', '!=', user), 'user'],
    ['a relation to _team', relation('teams', 'in', userTeams), 'userTeams'],
    ['its negative', relation('teams', 'notIn', userTeams), 'userTeams'],
  ])('accepts %s', (_name, rule, context) => {
    expect(resolveRule(rule)).toEqual({ kind: 'relation', ...rule, value: { context } });
  });

  it.each([
    ['a path that ends in _user', path(['dependsOn', 'lead'], user), 'user'],
    ['a path that ends in _team', path(['lead', 'memberOf'], userTeams), 'userTeams'],
    ['relatedTo _user', relatedTo({ blueprint: '_user', value: user }), 'user'],
    ['relatedTo _team', relatedTo({ blueprint: '_team', value: userTeams }), 'userTeams'],
  ])('accepts %s', (_name, rule, context) => {
    expect(resolveRule(rule)).toMatchObject({ values: { context } });
  });

  it.each([
    ['the caller on a relation to another blueprint', relation('system', '=', user)],
    ['the teams on a relation to another blueprint', relation('system', 'in', userTeams)],
    ['the teams on a relation to _user', relation('lead', 'in', userTeams)],
    ['the caller on a relation to _team', relation('teams', '=', user)],
    ['the caller on a path that only passes by _user', path(['lead', 'memberOf'], user)],
    ['the teams on a path that ends elsewhere', path(['system', 'domain'], userTeams)],
    ['the caller on relatedTo another blueprint', relatedTo({ value: user })],
    ['another property of the user', relation('lead', '=', { ...user, property: MARKER })],
    ['an unknown context', path(['lead'], { ...user, context: MARKER })],
    ['the caller in a list', path(['lead'], [user])],
  ])('refuses %s', (_name, rule) => {
    expectInvalidWithin(() => resolve(and(rule)), '/rules/0/value');
  });
});
