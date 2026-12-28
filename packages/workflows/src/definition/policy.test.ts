/**
 * Unit tests for task 3.3 of openspec/changes/archive/2026-12-28-055-workflow-approvals-and-composition (design D5): the
 * rules of `permissions.policy`, as they are saved and as they are decided.
 *
 * Assumed API: `matchesPolicy(policy, values)` of `./policy.js`, where `policy` has the shape that is
 * written and each context of `values` has its values by the text of the property.
 */
import { describe, expect, it } from 'vitest';

import { changed, expectInvalid, graph, trigger, type Json } from './__fixtures__/definition.js';
import { parseDefinition } from './parse.js';
import { matchesPolicy } from './policy.js';

const PERMISSIONS = '/nodes/0/config/permissions';
const POLICY = `${PERMISSIONS}/policy`;
const RULE = `${POLICY}/rules/0`;

const form = (property: string) => ({ context: 'form', property }) as const;
const USER = { context: 'user', property: '$identifier' } as const;
const TEAMS = { context: 'userTeams', property: '$identifier' } as const;
const OWNER = { property: form('service.$team'), operator: 'in', value: TEAMS } as const;

describe('Who launches a workflow can depend on data: what is saved (3.3)', () => {
  function launching(policy: unknown, lists: Json = { roles: ['member'] }): Json {
    const properties = {
      service: { type: 'string', format: 'entity', blueprint: 'service' },
      replicas: { type: 'integer' },
      environment: { type: 'string' },
      urgent: { type: 'boolean' },
      reviewer: { type: 'string', format: 'user' },
    };
    const input = graph([trigger('form')], []);
    const config = { userInputs: { properties }, permissions: { ...lists, policy } };
    return changed(input, '/nodes/0/config', { type: 'SELF_SERVE_TRIGGER', ...config });
  }

  const ruled = (...rules: readonly unknown[]) => launching({ rules });

  function expectAccepted(input: unknown): void {
    expect(() => parseDefinition(input)).not.toThrow();
  }

  it('keeps the rules, with `and` by default', () => {
    const rules = [OWNER, { property: form('environment'), operator: 'notEmpty' }];
    const read = (policy: Json) => parseDefinition(launching(policy)).nodes[0]?.config;
    expect(read({ rules })).toMatchObject({
      permissions: { policy: { combinator: 'and', rules } },
    });
    expect(read({ combinator: 'or', rules })).toMatchObject({
      permissions: { policy: { combinator: 'or', rules } },
    });
  });

  it.each<[string, Json]>([
    ['roles', { roles: ['member'] }],
    ['users', { users: ['ana'] }],
    ['teams', { teams: ['payments'] }],
  ])('accepts it with only %s', (_name, lists) => {
    expectAccepted(launching({ rules: [OWNER] }, lists));
  });

  it.each([
    'service',
    'service.$identifier',
    'service.$title',
    'service.$team',
    'service.tier',
    'environment',
    'reviewer',
  ])('accepts the property %s of the form', (property) => {
    expectAccepted(ruled({ property: form(property), operator: '=', value: 'a' }));
  });

  it.each<[string, unknown]>([
    ['=', 'a'],
    ['!=', 'a'],
    ['>', 'a'],
    ['<', 'a'],
    ['>=', 'a'],
    ['<=', 'a'],
    ['in', ['a', 'b']],
    ['notIn', ['a', 'b']],
  ])('accepts the operator %s of a text', (operator, value) => {
    expectAccepted(ruled({ property: form('environment'), operator, value }));
  });

  it.each<[string, unknown]>([
    ['contains', 'a'],
    ['notContains', 'a'],
    ['containsAny', ['a', 'b']],
    ['contains', form('service.$team')],
  ])('accepts the operator %s of a list, with %j', (operator, value) => {
    expectAccepted(ruled({ property: TEAMS, operator, value }));
  });

  it('accepts a number, a yes or no, and the person', () => {
    expectAccepted(ruled({ property: form('replicas'), operator: '<=', value: 3 }));
    expectAccepted(ruled({ property: form('urgent'), operator: '=', value: false }));
    expectAccepted(ruled({ property: form('reviewer'), operator: '!=', value: USER }));
  });

  it.each(['empty', 'notEmpty'])('takes no value with %s', (operator) => {
    const rule = { property: form('environment'), operator };
    expectAccepted(ruled(rule));
    expectInvalid(() => parseDefinition(ruled({ ...rule, value: 'a' })), `${RULE}/value`);
  });

  it('takes from 1 to 20 rules', () => {
    const many = (count: number) => ruled(...Array.from({ length: count }, () => OWNER));
    expectAccepted(many(20));
    expectInvalid(() => parseDefinition(many(21)), `${POLICY}/rules`);
    expectInvalid(() => parseDefinition(many(0)), `${POLICY}/rules`);
  });

  it.each<[string, Json]>([
    ['nothing else', {}],
    ['empty lists', { roles: [], users: [], teams: [] }],
  ])('Rules with no list: %s', (_name, lists) => {
    const run = () => parseDefinition(launching({ rules: [OWNER] }, lists));
    const message = expectInvalid(run, new RegExp(`^${POLICY}(/rules)?$`));
    expect(message).not.toMatch(/not supported/i);
  });

  it.each([
    ['an input that does not exist', 'nobody'],
    ['a property of an input that does not exist', 'nobody.$team'],
    ['a name of every object', 'constructor'],
    ['a property of a text', 'environment.size'],
    ['the team of a person', 'reviewer.$team'],
    ['another part of an entity', 'service.$icon'],
    ['no property after the dot', 'service.'],
    ['nothing', ''],
  ])('refuses %s, on both sides', (_name, property) => {
    const left = ruled({ property: form(property), operator: '=', value: 'a' });
    expectInvalid(() => parseDefinition(left), `${RULE}/property/property`);
    const right = ruled({ property: USER, operator: '=', value: form(property) });
    expectInvalid(() => parseDefinition(right), `${RULE}/value/property`);
  });

  it.each(['user', 'userTeams'])('refuses anything of %s but its identifier', (context) => {
    for (const property of ['$title', '$team', 'email']) {
      const left = ruled({ property: { context, property }, operator: 'notEmpty' });
      expectInvalid(() => parseDefinition(left), `${RULE}/property/property`);
      const right = ruled({ property: USER, operator: '=', value: { context, property } });
      expectInvalid(() => parseDefinition(right), `${RULE}/value/property`);
    }
  });

  it('refuses an operator that the type does not have', () => {
    const wrong = [form('urgent'), TEAMS];
    for (const property of wrong) {
      const run = () => parseDefinition(ruled({ property, operator: '>', value: 1 }));
      expectInvalid(run, `${RULE}/operator`);
    }
  });

  it.each<[string, unknown, string | RegExp]>([
    [`${POLICY}/combinator`, 'xor', `${POLICY}/combinator`],
    [`${POLICY}/unknown`, 'x', `${POLICY}/unknown`],
    [`${POLICY}/rules`, {}, `${POLICY}/rules`],
    [`${RULE}/unknown`, 'x', `${RULE}/unknown`],
    [`${RULE}/property`, undefined, `${RULE}/property`],
    [`${RULE}/property`, 'service', `${RULE}/property`],
    [`${RULE}/property/context`, 'entity', `${RULE}/property/context`],
    [`${RULE}/property/property`, 1, `${RULE}/property/property`],
    [`${RULE}/operator`, 'like', `${RULE}/operator`],
    [`${RULE}/operator`, undefined, `${RULE}/operator`],
    [`${RULE}/value`, undefined, `${RULE}/value`],
    [`${RULE}/value`, { jqQuery: '.user' }, new RegExp(`^${RULE}/value(/|$)`)],
    [`${RULE}/value`, ['a', ['b']], new RegExp(`^${RULE}/value(/1)?$`)],
  ])('refuses %s with %j', (pointer, value, path) => {
    const input = changed(ruled(OWNER), pointer, value);
    expectInvalid(() => parseDefinition(input), path);
  });
});

type Policy = Parameters<typeof matchesPolicy>[0];
type Operator = Policy['rules'][number]['operator'];

const NOTHING = { form: {}, user: {}, userTeams: {} };

/** `left operator right`, with both from the form. A side that is `undefined` is not there. */
function decides(left: unknown, operator: Operator, right?: unknown): boolean {
  const values = {
    ...NOTHING,
    form: {
      ...(left !== undefined && { left }),
      ...(right !== undefined && { right }),
    },
  };
  const unary = operator === 'empty' || operator === 'notEmpty';
  const rule = { property: form('left'), operator, ...(!unary && { value: form('right') }) };
  return matchesPolicy({ combinator: 'and', rules: [rule] }, values);
}

describe('Who launches a workflow can depend on data: what is decided (3.3)', () => {
  it.each<[unknown, Operator, unknown, boolean]>([
    ['a', '=', 'a', true],
    ['a', '=', 'b', false],
    [1, '=', 1, true],
    [0, '=', 1, false],
    [true, '=', true, true],
    [false, '=', true, false],
    ['a', '!=', 'b', true],
    ['a', '!=', 'a', false],
    [1, '!=', 2, true],
    [true, '!=', false, true],
    [2, '>', 1, true],
    [1, '>', 1, false],
    [10, '>', 9, true],
    ['b', '>', 'a', true],
    ['a', '>', 'b', false],
    [1, '<', 2, true],
    [1, '<', 1, false],
    ['a', '<', 'b', true],
    [1, '>=', 1, true],
    [0, '>=', 1, false],
    ['a', '>=', 'a', true],
    [1, '<=', 1, true],
    [2, '<=', 1, false],
    ['a', '<=', 'b', true],
    ['a', 'in', ['a', 'b'], true],
    ['c', 'in', ['a', 'b'], false],
    [1, 'in', [1, 2], true],
    ['a', 'in', [], false],
    ['c', 'notIn', ['a', 'b'], true],
    ['a', 'notIn', ['a', 'b'], false],
    ['a', 'notIn', [], true],
    [['a', 'b'], 'contains', 'a', true],
    [['a', 'b'], 'contains', 'c', false],
    [['a', 'b'], 'notContains', 'c', true],
    [['a', 'b'], 'notContains', 'a', false],
    [['a', 'b'], 'containsAny', ['b', 'c'], true],
    [['a', 'b'], 'containsAny', ['c', 'd'], false],
    [['a'], 'containsAny', [], false],
  ])('%j %s %j is %s', (left, operator, right, expected) => {
    expect(decides(left, operator, right)).toBe(expected);
  });

  it.each<[unknown, boolean]>([
    [undefined, true],
    [null, true],
    ['', true],
    [[], true],
    ['a', false],
    [['a'], false],
  ])('%j is empty: %s, and the opposite with `notEmpty`', (value, expected) => {
    expect(decides(value, 'empty')).toBe(expected);
    expect(decides(value, 'notEmpty')).toBe(!expected);
  });

  /** For each operator, two sides that it takes. */
  const SIDES: readonly (readonly [Operator, unknown, unknown])[] = [
    ['=', 'a', 'a'],
    ['!=', 'a', 'b'],
    ['>', 2, 1],
    ['<', 1, 2],
    ['>=', 1, 1],
    ['<=', 1, 1],
    ['in', 'a', ['a']],
    ['notIn', 'a', ['b']],
    ['contains', ['a'], 'a'],
    ['notContains', ['a'], 'b'],
    ['containsAny', ['a'], ['a']],
  ];

  it.each(SIDES)('%s does not match when a side is missing or null', (operator, left, right) => {
    expect(decides(left, operator, right)).toBe(true);
    for (const none of [undefined, null]) {
      expect(decides(none, operator, right)).toBe(false);
      expect(decides(left, operator, none)).toBe(false);
      expect(decides(none, operator, none)).toBe(false);
    }
  });

  it.each<[unknown, Operator, unknown]>([
    [1, '=', '1'],
    [1, '!=', '1'],
    [true, '!=', 'true'],
    ['a', '!=', ['b']],
    [['a'], '!=', 'b'],
    [2, '>', '1'],
    ['2', '>', 1],
    [true, '>', false],
    [false, '<', true],
    [true, '>=', true],
    [['b'], '>', ['a']],
    [1, '<=', '1'],
    ['a', 'in', 'abc'],
    [['a'], 'in', ['a']],
    ['a', 'notIn', 'xyz'],
    [['a'], 'notIn', ['b']],
    [1, 'contains', 1],
    [1, 'notContains', 2],
    [['a'], 'notContains', ['b']],
    ['a', 'containsAny', ['a']],
    [['a'], 'containsAny', 'a'],
  ])('%j %s %j does not match, for its types', (left, operator, right) => {
    expect(decides(left, operator, right)).toBe(false);
  });

  it('does not take what every object has for a value', () => {
    const rule = (operator: Operator) => ({ property: form('constructor'), operator });
    const decide = (operator: Operator) =>
      matchesPolicy({ combinator: 'and', rules: [rule(operator)] }, NOTHING);
    expect(decide('notEmpty')).toBe(false);
    expect(decide('empty')).toBe(true);
  });

  it('compares with what is written, a list included', () => {
    const values = { ...NOTHING, form: { environment: 'test' } };
    const one = (operator: Operator, value: string | readonly string[]): Policy => ({
      combinator: 'and',
      rules: [{ property: form('environment'), operator, value }],
    });
    expect(matchesPolicy(one('=', 'test'), values)).toBe(true);
    expect(matchesPolicy(one('=', 'production'), values)).toBe(false);
    expect(matchesPolicy(one('in', ['test', 'stage']), values)).toBe(true);
  });

  it('The owner of the service', () => {
    const policy: Policy = { combinator: 'and', rules: [OWNER] };
    const values = (team: unknown, ...teams: readonly string[]) => ({
      ...NOTHING,
      form: { 'service.$team': team },
      userTeams: { $identifier: teams },
    });
    expect(matchesPolicy(policy, values('payments', 'platform', 'payments'))).toBe(true);
    expect(matchesPolicy(policy, values('payments', 'platform'))).toBe(false);
    expect(matchesPolicy(policy, values('payments'))).toBe(false);
    // A service with no team.
    expect(matchesPolicy(policy, values(null, 'platform'))).toBe(false);
  });

  it('reads the person from their own context', () => {
    const policy: Policy = {
      combinator: 'and',
      rules: [{ property: form('reviewer'), operator: '!=', value: USER }],
    };
    const values = (reviewer: string) => ({
      form: { reviewer, $identifier: 'other' },
      user: { $identifier: 'ana' },
      userTeams: { $identifier: ['other'] },
    });
    expect(matchesPolicy(policy, values('luis'))).toBe(true);
    expect(matchesPolicy(policy, values('ana'))).toBe(false);
  });

  /** `ana@example.com` launches, and each side is written in another case. */
  const EMAIL = 'Ana@Example.com';
  const OTHER = 'EVA@example.com';
  it.each<[Operator, string | readonly string[], boolean]>([
    ['=', EMAIL, true],
    ['=', OTHER, false],
    ['!=', EMAIL, false],
    ['!=', OTHER, true],
    ['in', [OTHER, EMAIL], true],
    ['in', [OTHER], false],
    ['notIn', [OTHER, EMAIL], false],
    ['notIn', [OTHER], true],
    ['contains', '@EXAMPLE.com', true],
    ['notContains', '@EXAMPLE.com', false],
  ])('an email is the same in any case: the person %s %j is %s', (operator, value, expected) => {
    for (const $identifier of ['ana@example.com', 'ANA@example.COM']) {
      const values = { ...NOTHING, user: { $identifier } };
      const rule = { property: USER, operator, value };
      expect(matchesPolicy({ combinator: 'and', rules: [rule] }, values)).toBe(expected);
    }
  });

  it('an email of the form is the same in any case too, on the other side of the person', () => {
    const decide = (operator: Operator, given: unknown, property = form('given')) =>
      matchesPolicy(
        { combinator: 'and', rules: [{ property, operator, value: USER }] },
        { ...NOTHING, form: { given }, user: { $identifier: 'ana@example.com' } },
      );
    expect(decide('=', EMAIL)).toBe(true);
    expect(decide('!=', EMAIL)).toBe(false);
    expect(decide('contains', [OTHER, EMAIL])).toBe(true);
    expect(decide('notContains', [OTHER, EMAIL])).toBe(false);
    expect(decide('contains', [OTHER])).toBe(false);
  });

  it('what is not of the person keeps its case', () => {
    expect(decides('Production', '=', 'production')).toBe(false);
    expect(decides('Production', '!=', 'production')).toBe(true);
    expect(decides('Production', 'in', ['production'])).toBe(false);
    expect(decides(['Production'], 'contains', 'production')).toBe(false);
  });

  it.each([
    [true, true, true, true],
    [true, false, false, true],
    [false, true, false, true],
    [false, false, false, false],
  ])('with rules that give %s and %s: `and` %s, `or` %s', (first, second, all, any) => {
    const values = { ...NOTHING, form: { yes: 'a' } };
    // The one that does not match has no value.
    const rules = [first, second].map((matches) => ({
      property: form(matches ? 'yes' : 'missing'),
      operator: '!=' as const,
      value: 'b',
    }));
    expect(matchesPolicy({ combinator: 'and', rules }, values)).toBe(all);
    expect(matchesPolicy({ combinator: 'or', rules }, values)).toBe(any);
  });
});
