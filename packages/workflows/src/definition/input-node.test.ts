/**
 * Unit tests for task 3.1 of openspec/changes/archive/2026-12-28-055-workflow-approvals-and-composition (design D1): the
 * node `INPUT`, that waits for people, and its connections. All through `parseDefinition`.
 *
 * Where the design does not say which of two parts is wrong, the test accepts the place of both.
 */
import { describe, expect, it } from 'vitest';

import {
  changed,
  expectInvalid,
  graph,
  link,
  trigger,
  webhook,
  type Json,
} from './__fixtures__/definition.js';
import { expressionsOf, namesOf, parseDefinition } from './parse.js';

const ASK = '/nodes/1/config';
const BUTTONS = `${ASK}/userInputs/buttons`;
const APPROVE = { sourceOutletIdentifier: 'approve' };
const REJECT = { sourceOutletIdentifier: 'reject' };
const FALLBACK = { fallback: true };

const button = (identifier: string): Json => ({ identifier, label: `Label of ${identifier}` });
const outlet = (identifier: string): Json => ({
  evaluationMethod: 'button',
  identifier,
  numOfResponders: 1,
});

/** With only what is required. */
function ask(config: Json = {}): Json {
  return {
    identifier: 'ask',
    config: {
      type: 'INPUT',
      description: 'Deploy {{ .outputs.trigger.service }}?',
      userInputs: { properties: {}, buttons: [button('approve'), button('reject')] },
      outlets: [outlet('approve'), outlet('reject')],
      responders: { teams: ['platform'] },
      ...config,
    },
  };
}

/** `form` -> `ask` -> the webhooks `a` (approve) and `b` (reject), or `connections` after the first. */
function asking(
  config: Json = {},
  connections: readonly Json[] = [link('ask', 'a', APPROVE), link('ask', 'b', REJECT)],
): Json {
  return graph(
    [trigger('form'), ask(config), webhook('a'), webhook('b')],
    [link('form', 'ask'), ...connections],
  );
}

/** One with these buttons and outlets, that nothing follows. */
function choosing(buttons: readonly string[], outlets: readonly string[]): Json {
  const config = {
    userInputs: { properties: {}, buttons: buttons.map(button) },
    outlets: outlets.map(outlet),
  };
  return graph([trigger('form'), ask(config)], [link('form', 'ask')]);
}

function names(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `b${String(index)}`);
}

function expectAccepted(input: unknown): void {
  expect(() => parseDefinition(input)).not.toThrow();
}

function expectRefused(pointer: string, value: unknown, path: string | RegExp = pointer): void {
  expectInvalid(() => parseDefinition(changed(asking(), pointer, value)), path);
}

describe('A step waits for people (3.1)', () => {
  it('fills the defaults', () => {
    expect(parseDefinition(asking()).nodes[1]?.config).toMatchObject({
      type: 'INPUT',
      userInputs: {
        buttons: [
          { identifier: 'approve', label: 'Label of approve', variant: 'secondary' },
          { identifier: 'reject', label: 'Label of reject', variant: 'secondary' },
        ],
      },
      timeoutMinutes: 10_080,
      onTimeout: 'fail',
      allowLauncher: false,
    });
  });

  it('keeps every option that is written', () => {
    const config = {
      userInputs: {
        properties: { reason: { type: 'string' }, app: { type: 'string' } },
        required: ['reason'],
        order: ['reason'],
        buttons: [
          { ...button('approve'), variant: 'primary' },
          { ...button('reject'), variant: 'danger' },
        ],
      },
      outlets: [{ ...outlet('approve'), title: 'Approved', numOfResponders: 2 }, outlet('reject')],
      responders: { roles: ['admin', 'member'], users: ['ana'], teams: ['platform'] },
      timeoutMinutes: 60,
      onTimeout: 'continue',
      allowLauncher: true,
    };
    expect(parseDefinition(asking(config)).nodes[1]?.config).toMatchObject({
      ...config,
      userInputs: {
        properties: { reason: { definition: { type: 'string' } } },
        required: ['reason'],
        order: ['reason', 'app'],
        buttons: config.userInputs.buttons,
      },
    });
  });

  it.each<[string, unknown]>([
    [`${ASK}/timeoutMinutes`, 1],
    [`${ASK}/timeoutMinutes`, 43_200],
    [`${ASK}/outlets/0/numOfResponders`, 1],
    [`${ASK}/outlets/0/numOfResponders`, 20],
    [`${ASK}/responders`, { roles: ['member'] }],
    [`${ASK}/responders`, { users: ['ana'] }],
    [`${BUTTONS}/0/variant`, 'secondary'],
  ])('accepts %s with %j', (pointer, value) => {
    expectAccepted(changed(asking(), pointer, value));
  });

  it.each([
    `${ASK}/description`,
    BUTTONS,
    `${BUTTONS}/0/identifier`,
    `${BUTTONS}/0/label`,
    `${ASK}/outlets`,
    `${ASK}/outlets/0/identifier`,
    `${ASK}/responders`,
  ])('refuses one without %s', (pointer) => {
    expectRefused(pointer, undefined);
  });

  it.each<[string, unknown]>([
    [`${ASK}/description`, 1],
    [`${ASK}/description`, '{{ .outputs.trigger.a'],
    [`${ASK}/timeoutMinutes`, 0],
    [`${ASK}/timeoutMinutes`, 43_201],
    [`${ASK}/timeoutMinutes`, 1.5],
    [`${ASK}/onTimeout`, 'terminate'],
    [`${ASK}/allowLauncher`, 'yes'],
    [`${BUTTONS}/0/identifier`, '1st'],
    [`${BUTTONS}/0/label`, 1],
    [`${BUTTONS}/0/variant`, 'success'],
    [`${ASK}/outlets/0/evaluationMethod`, 'ANY'],
    [`${ASK}/outlets/0/title`, 1],
    [`${ASK}/outlets/0/numOfResponders`, 0],
    [`${ASK}/outlets/0/numOfResponders`, 21],
    [`${ASK}/outlets/0/numOfResponders`, 1.5],
  ])('refuses %s with %j', (pointer, value) => {
    expectRefused(pointer, value);
  });

  it('refuses a role and a required input that do not exist', () => {
    expectRefused(`${ASK}/responders/roles`, ['owner'], `${ASK}/responders/roles/0`);
    expectRefused(`${ASK}/userInputs/required`, ['nobody'], `${ASK}/userInputs/required/0`);
  });

  it.each([
    `${ASK}/unknown`,
    `${ASK}/notifications`,
    `${ASK}/responders/usersQuery`,
    `${ASK}/userInputs/unknown`,
    `${BUTTONS}/0/unknown`,
    `${ASK}/outlets/0/expression`,
  ])('refuses the option %s, and says so', (pointer) => {
    const run = () => parseDefinition(changed(asking(), pointer, 'x'));
    expect(expectInvalid(run, pointer)).toMatch(/not supported/i);
  });

  it('refuses variables', () => {
    expectRefused('/nodes/1/variables', { a: 'b' });
  });

  it('has buttons only here, and not in the form of a manual trigger', () => {
    const form = { properties: {}, buttons: [button('approve')] };
    expectAccepted(asking());
    expectRefused('/nodes/0/config/userInputs', form, '/nodes/0/config/userInputs/buttons');
  });
});

describe('the buttons and their outlets (3.1)', () => {
  it('accepts from 1 to 5', () => {
    expectAccepted(choosing(names(1), names(1)));
    expectAccepted(choosing(names(5), names(5)));
    expectInvalid(() => parseDefinition(choosing([], [])), BUTTONS);
    expectInvalid(() => parseDefinition(choosing(names(6), names(6))), BUTTONS);
  });

  it('accepts the outlets in another order', () => {
    expectAccepted(choosing(['approve', 'reject'], ['reject', 'approve']));
  });

  it.each<[string, string[], string[], string | RegExp]>([
    [
      'a button with no outlet',
      ['approve', 'reject'],
      ['approve'],
      new RegExp(`^${ASK}/(userInputs/buttons/1(/identifier)?|outlets)$`),
    ],
    [
      'an outlet with no button',
      ['approve'],
      ['approve', 'reject'],
      new RegExp(`^${ASK}/outlets/1(/identifier)?$`),
    ],
    [
      'two buttons with one identifier',
      ['approve', 'approve'],
      ['approve'],
      `${BUTTONS}/1/identifier`,
    ],
    [
      'two outlets with one identifier',
      ['approve'],
      ['approve', 'approve'],
      `${ASK}/outlets/1/identifier`,
    ],
  ])('refuses %s', (_name, buttons, outlets, path) => {
    expectInvalid(() => parseDefinition(choosing(buttons, outlets)), path);
  });
});

describe('who can answer (3.1)', () => {
  it.each([{}, { roles: [], users: [], teams: [] }])('refuses nobody: %j', (responders) => {
    expectRefused(`${ASK}/responders`, responders);
  });
});

describe('the connections of a node that waits (3.1)', () => {
  const at = (index: number) => new RegExp(`^/connections/${String(index)}(/|$)`);

  it('accepts one of each outlet and of the fallback', () => {
    const connections = [
      link('ask', 'a', APPROVE),
      link('ask', 'b', REJECT),
      link('ask', 'b', FALLBACK),
    ];
    const { connections: read } = parseDefinition(asking({ onTimeout: 'continue' }, connections));
    expect(read.slice(1)).toEqual([
      { source: 'ask', target: 'a', outlet: 'approve', fallback: false },
      { source: 'ask', target: 'b', outlet: 'reject', fallback: false },
      { source: 'ask', target: 'b', fallback: true },
    ]);
  });

  it.each<[string, Json, Json[], RegExp]>([
    ['with no outlet', {}, [link('ask', 'a')], at(1)],
    [
      'with an outlet and a fallback',
      { onTimeout: 'continue' },
      [link('ask', 'a', { ...APPROVE, ...FALLBACK })],
      at(1),
    ],
    [
      'of an outlet that does not exist',
      {},
      [link('ask', 'a', { sourceOutletIdentifier: 'maybe' })],
      /^\/connections\/1\/sourceOutletIdentifier$/,
    ],
    ['of the fallback, when the run fails by default', {}, [link('ask', 'a', FALLBACK)], at(1)],
    [
      'of the fallback, when the run fails',
      { onTimeout: 'fail' },
      [link('ask', 'a', APPROVE), link('ask', 'b', FALLBACK)],
      at(2),
    ],
    [
      'of a second fallback',
      { onTimeout: 'continue' },
      [link('ask', 'a', FALLBACK), link('ask', 'b', FALLBACK)],
      at(2),
    ],
  ])('refuses one %s', (_name, config, connections, path) => {
    expectInvalid(() => parseDefinition(asking(config, connections)), path);
  });
});

describe('the text of a node that waits (3.1)', () => {
  it('is a template, with its expressions among those of the workflow', () => {
    const found = expressionsOf(parseDefinition(asking()));
    expect(found.map(({ path, code }) => [path, code.trim()])).toEqual([
      [`${ASK}/description`, '.outputs.trigger.service'],
    ]);
  });

  it.each([
    ['a secret', '{{ .secrets.KEY }}'],
    ['the output of a node that comes after', '{{ .outputs.a.x }}'],
    ['the environment', '{{ env }}'],
  ])('refuses %s', (_name, text) => {
    expectRefused(`${ASK}/description`, text);
  });
});

describe('what a node that waits names (3.1)', () => {
  it('gives its teams and the blueprints of its form', () => {
    const config = {
      userInputs: {
        properties: {
          cluster: { type: 'string', format: 'entity', blueprint: 'cluster' },
          others: { type: 'array', items: { type: 'string', format: 'entity', blueprint: 'host' } },
        },
        buttons: [button('approve'), button('reject')],
      },
      responders: { teams: ['platform', 'security'] },
    };
    const { blueprints, teams } = namesOf(parseDefinition(asking(config)));
    expect(blueprints).toEqual([
      { name: 'cluster', path: `${ASK}/userInputs/properties/cluster/blueprint` },
      { name: 'host', path: `${ASK}/userInputs/properties/others/items/blueprint` },
    ]);
    expect(teams).toEqual([
      { name: 'platform', path: `${ASK}/responders/teams/0` },
      { name: 'security', path: `${ASK}/responders/teams/1` },
    ]);
  });
});
