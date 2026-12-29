/**
 * Unit tests for tasks 3.1 and 3.4 of openspec/changes/archive/2026-12-26-006-workflow-engine-core (design D2, D5, D8, D9):
 * what a definition may have, its limits, and the names in it. The graph is in `graph.test.ts`.
 *
 * Assumed API: `parseDefinition(input: unknown): WorkflowDefinition`, `namesOf` and `expressionsOf` of
 * `./parse.js`, and `WORKFLOW_LIMITS` of `./limits.js`. A refusal is a `CatalogError` with one issue.
 */
import { describe, expect, it } from 'vitest';

import {
  CHECK,
  DEPLOY,
  EVENT,
  FORM,
  FULL_EXPRESSIONS,
  MARKER,
  RECORD,
  SCHEDULE,
  changed,
  condition,
  expectInvalid,
  expectOverLimit,
  fullDefinition,
  graph,
  link,
  oneWebhook,
  trigger,
  webhook,
  type Json,
} from './__fixtures__/definition.js';
import { WORKFLOW_LIMITS } from './limits.js';
import { definitionsOf, expressionsOf, namesOf, parseDefinition, summaryOf } from './parse.js';

const HOOK = '/nodes/1/config';
const INPUTS = `${FORM}/userInputs`;
const SECRET = '{{ .secrets.KEY }}';

/** The full definition with `value` at `pointer`. */
function having(pointer: string, value: unknown): Json {
  return changed(fullDefinition(), pointer, value);
}

function expectAccepted(input: unknown): void {
  expect(() => parseDefinition(input)).not.toThrow();
}

/** `value` at `pointer` is refused there, or at `path`. */
function expectRefused(pointer: string, value: unknown, path: string | RegExp = pointer): void {
  expectInvalid(() => parseDefinition(having(pointer, value)), path);
}

it('puts in order the inputs that `order` does not name', () => {
  // PostgreSQL does not keep the order in which they were written.
  const text = { type: 'string' };
  const userInputs = { properties: { zone: text, app: text, name: text }, order: ['name'] };
  const [form] = parseDefinition(having(INPUTS, userInputs)).nodes;
  expect(form?.config).toMatchObject({ userInputs: { order: ['name', 'app', 'zone'] } });
});

function range<T>(count: number, make: (index: number) => T): T[] {
  return Array.from({ length: count }, (_, index) => make(index));
}

describe('a definition (3.1)', () => {
  it('accepts one node of each type, with every option', () => {
    const definition = parseDefinition(fullDefinition());
    expect(definition).toMatchObject({
      identifier: 'deploy-service',
      title: 'Deploy a service',
      ownerTeam: 'platform',
    });
    expect(definition.nodes.map((node) => node.config.type)).toEqual([
      'SELF_SERVE_TRIGGER',
      'EVENT_TRIGGER',
      'SCHEDULE_TRIGGER',
      'CONDITION',
      'WEBHOOK',
      'UPSERT_ENTITY',
      'WEBHOOK',
    ]);
    expect(definition.connections).toHaveLength(6);
  });

  it('fills the defaults, and keeps what is written', () => {
    const { nodes } = parseDefinition(having(`${EVENT}/condition/combinator`, undefined));
    expect(nodes[0]).toMatchObject({ config: { published: false } });
    expect(nodes[1]).toMatchObject({
      config: { published: true, condition: { combinator: 'and' } },
    });
    expect(nodes[2]).toMatchObject({ config: { published: true } });
    expect(nodes[4]).toMatchObject({
      config: { method: 'PUT', synchronized: false, timeoutMinutes: 60 },
    });
    expect(nodes[6]).toMatchObject({ config: { method: 'POST', synchronized: true } });
    const waiting = parseDefinition(oneWebhook({ synchronized: false }));
    expect(waiting.nodes[1]).toMatchObject({ config: { timeoutMinutes: 1440 } });
  });

  it('keeps the names that a user chose in objects without a prototype', () => {
    const config = parseDefinition(fullDefinition()).nodes[0]?.config;
    if (config?.type !== 'SELF_SERVE_TRIGGER') throw new Error('Not the form');
    const properties: unknown = config.userInputs?.properties;
    expect(properties).toHaveProperty('replicas');
    expect(Object.getPrototypeOf(properties)).toBeNull();
  });

  it.each<[string, unknown]>([
    ['nothing', undefined],
    ['null', null],
    ['a list', []],
    ['a text', 'nodes: []'],
  ])('refuses %s', (_name, input) => {
    expectInvalid(() => parseDefinition(input), '');
  });

  it.each([
    '/identifier',
    '/title',
    '/nodes',
    '/connections',
    '/nodes/3/identifier',
    '/nodes/3/config',
    `${EVENT}/event`,
    `${EVENT}/event/type`,
    `${EVENT}/event/blueprintIdentifier`,
    `${SCHEDULE}/cron`,
    `${CHECK}/outlets`,
    `${CHECK}/outlets/0/identifier`,
    `${CHECK}/outlets/0/expression`,
    `${DEPLOY}/type`,
    `${DEPLOY}/url`,
    `${RECORD}/blueprintIdentifier`,
    `${RECORD}/mapping`,
    `${INPUTS}/properties/service/blueprint`,
    '/connections/0/sourceIdentifier',
    '/connections/0/targetIdentifier',
  ])('refuses one without %s', (pointer) => {
    expectRefused(pointer, undefined);
  });

  it.each<[string, unknown]>([
    ['/identifier', '1-deploy'],
    ['/identifier', '_deploy'],
    ['/identifier', 'deploy service'],
    ['/title', 1],
    ['/description', 1],
    ['/ownerTeam', []],
    ['/nodes', {}],
    ['/connections', {}],
    ['/nodes/3', 'check'],
    ['/nodes/3/identifier', '1check'],
    ['/nodes/3/title', 1],
    ['/connections/0', 'form'],
    [`${FORM}/published`, 'yes'],
    [`${EVENT}/condition/type`, 'SEARCH'],
    [`${EVENT}/condition/combinator`, 'xor'],
    [`${EVENT}/condition/expressions/0`, 1],
    [`${CHECK}/outlets`, []],
    [`${CHECK}/outlets/0/expression`, true],
    [`${DEPLOY}/method`, 'TRACE'],
    [`${DEPLOY}/headers/Authorization`, 1],
    [`${DEPLOY}/synchronized`, 'no'],
    [`${DEPLOY}/onFailure`, 'fail'],
    [`${DEPLOY}/onTimeout`, 'terminate'],
    [`${DEPLOY}/timeoutMinutes`, 0],
    [`${DEPLOY}/timeoutMinutes`, 1.5],
    [`${DEPLOY}/timeoutMinutes`, 43_201],
    [`${RECORD}/onFailure`, 'retry'],
    [`${RECORD}/mapping/properties`, []],
  ])('refuses %s with %j', (pointer, value) => {
    expectRefused(pointer, value);
  });

  it('refuses a time to wait for a webhook that does not wait', () => {
    expectInvalid(
      () => parseDefinition(oneWebhook({ timeoutMinutes: 60 })),
      `${HOOK}/timeoutMinutes`,
    );
  });

  it.each<[string, unknown]>([
    ...['ENTITY_CREATED', 'ENTITY_DELETED', 'ANY_ENTITY_CHANGE'].map((type): [string, unknown] => [
      `${EVENT}/event/type`,
      type,
    ]),
    ...['POST', 'PATCH', 'DELETE'].map((method): [string, unknown] => [`${DEPLOY}/method`, method]),
    [`${DEPLOY}/onTimeout`, 'fail'],
    [`${DEPLOY}/timeoutMinutes`, 1],
    [`${DEPLOY}/timeoutMinutes`, 43_200],
    [`${DEPLOY}/body`, 'text'],
    [`${DEPLOY}/body`, [1, null]],
    [`${EVENT}/condition`, undefined],
    [INPUTS, undefined],
  ])('accepts %s with %j', (pointer, value) => {
    expectAccepted(having(pointer, value));
  });

  it('accepts GET', () => {
    expectAccepted(oneWebhook({ method: 'GET' }));
  });

  it('refuses two outlets with one identifier', () => {
    const nodes = [trigger('form'), condition('check', 'yes', 'yes')];
    expectInvalid(
      () => parseDefinition(graph(nodes, [link('form', 'check')])),
      `${HOOK}/outlets/1/identifier`,
    );
  });

  it('does not repeat a value of the definition in the error', () => {
    for (const [pointer, value] of [
      ['/identifier', `${MARKER} x`],
      [`${CHECK}/type`, MARKER],
      [`${DEPLOY}/method`, MARKER],
      [`${DEPLOY}/url`, `http://${MARKER}.example.com/`],
      [`${SCHEDULE}/cron`, MARKER],
      [`${CHECK}/outlets/0/expression`, `"${MARKER}" | env`],
      [`${DEPLOY}/body/count`, `{{ "${MARKER}" | env }}`],
      ['/connections/0/sourceIdentifier', MARKER],
    ] as const) {
      expectRefused(pointer, value);
    }
  });
});

describe('A node that is not supported (3.1)', () => {
  it.each(['INTEGRATION_ACTION', 'AI', 'toString', 1])(
    'refuses the type %j, and says so',
    (type) => {
      const run = () => parseDefinition(having(`${CHECK}/type`, type));
      expect(expectInvalid(run, `${CHECK}/type`)).toMatch(/not supported/i);
    },
  );

  it.each([
    '/unknown',
    '/nodes/3/unknown',
    '/connections/0/description',
    `${FORM}/unknown`,
    `${INPUTS}/unknown`,
    `${EVENT}/event/unknown`,
    `${EVENT}/condition/unknown`,
    `${SCHEDULE}/timezone`,
    `${CHECK}/outlets/0/unknown`,
    `${DEPLOY}/agent`,
    `${DEPLOY}/signatureTimestampFormat`,
    `${DEPLOY}/notifications`,
    `${CHECK}/links`,
    `${RECORD}/links`,
    `${RECORD}/verbose`,
    `${RECORD}/mapping/unknown`,
  ])('refuses the option %s, and says so', (pointer) => {
    const run = () => parseDefinition(having(pointer, 'x'));
    expect(expectInvalid(run, pointer)).toMatch(/not supported/i);
  });

  it.each([0, 1, 2, 3])('refuses variables in node %i, which has no output to shape', (index) => {
    expectRefused(`/nodes/${String(index)}/variables`, { a: 'b' });
  });
});

describe('the links and the lines of a webhook (007 task 5.1, design D4)', () => {
  const LINKS = `${DEPLOY}/links`;
  const LINK = 'https://ci.example.com/runs/{{ .result.body.id }}';

  it("accepts Port's example, and its expressions are among those of the definition", () => {
    const definition = parseDefinition(changed(having(LINKS, [LINK]), `${DEPLOY}/verbose`, true));
    expect(definition.nodes[4]?.config).toMatchObject({
      verbose: true,
      links: [{ path: `${LINKS}/0` }],
    });
    expect(expressionsOf(definition)).toContainEqual({
      path: `${LINKS}/0`,
      code: '.result.body.id',
    });
  });

  it('without them has no link and says nothing', () => {
    expect(parseDefinition(oneWebhook()).nodes[1]?.config).toMatchObject({
      links: [],
      verbose: false,
    });
  });

  it('accepts three links and refuses four', () => {
    expectAccepted(having(LINKS, [LINK, LINK, LINK]));
    expectRefused(LINKS, [LINK, LINK, LINK, LINK], /\/links(\/3)?$/);
  });

  it.each([
    '{{ .workflowNodeRun.callbackToken }}',
    '{{ .workflowNodeRun["callbackToken"] }}',
    '{{ .workflowNodeRun | .callbackToken | @uri }}',
  ])('refuses the token in a link: %s', (code) => {
    const run = () => parseDefinition(having(LINKS, [LINK, `https://ci.example.com/${code}`]));
    expect(expectInvalid(run, `${LINKS}/1`)).toBe('Cannot have the token of the callback');
  });

  it.each<[string, unknown, string]>([
    ['a secret', [LINK, `https://ci.example.com/${SECRET}`], `${LINKS}/1`],
    ['a link that is not a text', [1], `${LINKS}/0`],
    ['links that are not a list', LINK, LINKS],
  ])('refuses %s', (_what, value, path) => {
    expectRefused(LINKS, value, path);
  });

  it('refuses a `verbose` that is not yes or no', () => {
    expectRefused(`${DEPLOY}/verbose`, 'true');
  });
});

describe('the inputs and permissions of a manual trigger (3.1)', () => {
  it.each<[string, unknown]>([
    ['a text', { type: 'string', title: { en: 'Name', es: 'Nombre' }, default: 'a' }],
    ['a text with a format', { type: 'string', format: 'url' }],
    ['a number', { type: 'number' }],
    ['a yes or no', { type: 'boolean', default: true }],
    ['an object', { type: 'object' }],
    ['a user', { type: 'string', format: 'user' }],
    ['entities', { type: 'array', items: { type: 'string', format: 'entity', blueprint: 'a' } }],
    ['teams', { type: 'array', items: { type: 'string', format: 'team' } }],
  ])('accepts %s', (_name, input) => {
    expectAccepted(having(`${INPUTS}/properties/extra`, input));
  });

  it.each<[string, Json, string]>([
    ['a type of its own', { type: 'date' }, '/type'],
    ['another format', { type: 'string', format: 'blueprint' }, '/format'],
    ['a blueprint with no entity', { type: 'string', blueprint: 'service' }, '/blueprint'],
    [
      'entities with no blueprint',
      { type: 'array', items: { type: 'string', format: 'entity' } },
      '/items/blueprint',
    ],
  ])('refuses %s', (_name, input, at) => {
    const pointer = `${INPUTS}/properties/extra`;
    expectRefused(pointer, input, `${pointer}${at}`);
  });

  it.each<[string, unknown]>([
    [`${INPUTS}/properties/1st`, { type: 'string' }],
    [`${INPUTS}/required/0`, 'nothing'],
    [`${INPUTS}/order/1`, 'toString'],
    [`${FORM}/permissions/roles/0`, 'owner'],
    [`${FORM}/permissions/users/0`, 1],
    [`${FORM}/permissions/teams/0`, null],
  ])('refuses %s with %j', (pointer, value) => {
    expectRefused(pointer, value);
  });
});

describe('unsafe keys (3.1)', () => {
  it.each(['__proto__', 'constructor', 'prototype'])('refuses %s at any depth', (key) => {
    for (const parent of [
      '',
      '/connections/0',
      `${INPUTS}/properties`,
      `${DEPLOY}/headers`,
      `${DEPLOY}/body`,
      `${RECORD}/mapping/relations`,
      '/nodes/4/variables',
    ]) {
      expectRefused(`${parent}/${key}`, 'x');
    }
    const body = JSON.parse(`{"a":[{"b":{${JSON.stringify(key)}:1}}]}`) as unknown;
    expectRefused(`${DEPLOY}/body`, body, `${DEPLOY}/body/a/0/b/${key}`);
  });
});

describe('Over a limit (3.1)', () => {
  const titled = (length: number) => 'x'.repeat(length);
  const manyNodes = (count: number) =>
    graph(
      [trigger('form'), ...range(count - 1, (index) => webhook(`n${String(index)}`))],
      range(count - 1, (index) => link('form', `n${String(index)}`)),
    );
  /** 16 nodes, each connected to those after it: up to 120 connections, first those of the trigger. */
  const manyConnections = (count: number) => {
    const names = range(16, (index) => `n${String(index)}`);
    const all = names.flatMap((source, index) =>
      names.slice(index + 1).map((target) => link(source, target)),
    );
    return graph(
      [trigger('n0'), ...names.slice(1).map((name) => webhook(name))],
      all.slice(0, count),
    );
  };
  const manyTriggers = (count: number) => {
    const names = range(count, (index) => `t${String(index)}`);
    return graph(
      [...names.map(trigger), webhook('hook')],
      names.map((name) => link(name, 'hook')),
    );
  };
  const manyExpressions = (count: number) =>
    oneWebhook({ body: range(count, (index) => `{{ .outputs.trigger.a${String(index)} }}`) });
  const manyInputs = (count: number) => {
    const names = range(count, (index) => [`i${String(index)}`, { type: 'string' }] as const);
    return changed(oneWebhook(), INPUTS, { properties: Object.fromEntries(names) });
  };
  /** A definition of exactly `bytes`, as JSON in UTF-8, with `letter` as what fills it. */
  const sized = (bytes: number, letter = 'x') => {
    const rest = bytes - Buffer.byteLength(JSON.stringify(oneWebhook({ body: '' })));
    const size = Buffer.byteLength(letter);
    return oneWebhook({ body: letter.repeat(Math.floor(rest / size)) + 'x'.repeat(rest % size) });
  };

  it('has the values of the design', () => {
    expect(WORKFLOW_LIMITS).toEqual({
      bytes: 256 * 1024,
      nodes: 50,
      connections: 100,
      triggers: 10,
      expressions: 300,
      inputs: 30,
      expressionLength: 4096,
      titleLength: 120,
      nodeIdentifierLength: 64,
    });
  });

  it.each<[string, number, (count: number) => Json]>([
    ['bytes', 256 * 1024, sized],
    ['bytes, not characters', 256 * 1024, (bytes) => sized(bytes, 'é')],
    ['nodes', 50, manyNodes],
    ['connections', 100, manyConnections],
    ['triggers', 10, manyTriggers],
    ['expressions', 300, manyExpressions],
    ['inputs', 30, manyInputs],
  ])('refuses more %s than %i', (_name, limit, build) => {
    expectAccepted(build(limit));
    expectOverLimit(() => parseDefinition(build(limit + 1)));
  });

  it.each<[string, number, (length: number) => string]>([
    ['/identifier', 64, titled],
    ['/title', 120, titled],
    ['/nodes/0/title', 120, titled],
    [`${CHECK}/outlets/0/expression`, 4096, (length) => `"${titled(length - 2)}"`],
  ])('refuses a longer %s than %i', (pointer, limit, build) => {
    expectAccepted(having(pointer, build(limit)));
    expectRefused(pointer, build(limit + 1));
  });

  it('refuses a longer identifier of a node than 64', () => {
    const named = (name: string) => graph([trigger('form'), webhook(name)], [link('form', name)]);
    expectAccepted(named(titled(64)));
    expectInvalid(() => parseDefinition(named(titled(65))), '/nodes/1/identifier');
  });

  it('looks at the size before anything, then at the keys, then at the counts', () => {
    const wrong = (input: Json) => changed(input, '/nodes/0/config/type', 'AI');
    const unsafe = (input: Json) => changed(input, '/nodes/0/__proto__', 'x');
    expectOverLimit(() => parseDefinition(unsafe(wrong(sized(256 * 1024 + 1)))));
    expectInvalid(() => parseDefinition(unsafe(wrong(manyNodes(51)))), '/nodes/0/__proto__');
    expectOverLimit(() => parseDefinition(wrong(manyNodes(51))));
    expectOverLimit(() => parseDefinition(wrong(manyConnections(101))));
  });
});

describe('the address and the headers of a webhook (3.4)', () => {
  it.each([
    'https://api.example.com',
    'https://api.example.com/',
    'https://api.example.com:443/run',
    'https://api.example.com?id={{ .outputs.trigger.id }}',
    'https://api.example.com/{{ .outputs.trigger.path }}/{{ .secrets.KEY }}',
  ])('accepts %s', (url) => {
    expectAccepted(oneWebhook({ url }));
  });

  it.each([
    ['A host from the data', 'https://{{ .outputs.trigger.host }}/run'],
    ['A host from the data, in a part', 'https://{{ .outputs.trigger.region }}.example.com/run'],
    ['A host that data makes longer', 'https://api.example.com{{ .outputs.trigger.path }}'],
    ['A host from a secret', 'https://{{ .secrets.HOST }}/run'],
    ['a whole address from the data', '{{ .outputs.trigger.url }}'],
    ['a port from the data', 'https://api.example.com:{{ .outputs.trigger.port }}/'],
    ['http', 'http://api.example.com/'],
    ['no scheme', 'api.example.com/run'],
    ['no host', 'https:///run'],
    ['another port', 'https://api.example.com:8443/'],
    ['a user', 'https://user@api.example.com/'],
    ['a user and a password', 'https://user:pass@api.example.com/'],
    ['a backslash after the host', String.raw`https://api.example.com\@evil.example/`],
    ['a space in the host', 'https://api.exam ple.com/'],
    ['a fragment', 'https://api.example.com/run#part'],
  ])('refuses %s', (_name, url) => {
    expectInvalid(() => parseDefinition(oneWebhook({ url })), `${HOOK}/url`);
  });

  it.each([
    'Host',
    'Content-Length',
    'transfer-encoding',
    'connection',
    'keep-alive',
    'te',
    'trailer',
    'upgrade',
    'expect',
    'Proxy-Authorization',
    'webhook-id',
    'Webhook-Signature',
    'traceparent',
    'tracestate',
    'not a token',
    '',
  ])('refuses the header %j', (name) => {
    const run = () => parseDefinition(oneWebhook({ headers: { [name]: 'x' } }));
    expectInvalid(run, `${HOOK}/headers/${name}`);
  });

  it('refuses one header twice, with other capital letters', () => {
    const run = () => parseDefinition(oneWebhook({ headers: { 'X-Key': 'a', 'x-key': 'b' } }));
    expectInvalid(run, `${HOOK}/headers/x-key`);
  });

  it('refuses more than 50 headers', () => {
    const headers = (count: number) =>
      Object.fromEntries(range(count, (index) => [`x-${String(index)}`, 'a']));
    expectAccepted(oneWebhook({ headers: headers(50) }));
    expectInvalid(() => parseDefinition(oneWebhook({ headers: headers(51) })), `${HOOK}/headers`);
  });
});

describe('what cannot be sent or stored', () => {
  it('refuses a body with GET, which has none', () => {
    const run = () => parseDefinition(oneWebhook({ method: 'GET', body: { a: 1 } }));
    expectInvalid(run, `${HOOK}/body`);
  });

  it.each(['a\0b', 'a\uD800b'])('refuses %j, which the database cannot store', (body) => {
    expectInvalid(() => parseDefinition(oneWebhook({ body })), '');
  });

  it('accepts one that is written as an escape of jq', () => {
    expectAccepted(oneWebhook({ body: String.raw`{{ "\u0000" }}` }));
  });
});

describe('the blueprints (3.4)', () => {
  it.each([
    ['Events of people', `${EVENT}/event/blueprintIdentifier`, '_user'],
    ['A reserved blueprint', `${RECORD}/blueprintIdentifier`, '_user'],
    ['a blueprint from the data', `${RECORD}/blueprintIdentifier`, '{{ .outputs.trigger.kind }}'],
  ])('refuses %s', (_name, pointer, value) => {
    expectRefused(pointer, value);
  });

  it.each([`${RECORD}/mapping/properties/locked`, `${RECORD}/mapping/relations/ownerTeam`])(
    'refuses %s, which gives access',
    (pointer) => {
      expectRefused(pointer, 'x');
    },
  );
});

describe('the results of the rules (013 task 2.2; design D1)', () => {
  const NAME = '_rule_result';
  /** The full definition, with a trigger on `blueprintIdentifier`. */
  const on = (type: string, blueprintIdentifier = NAME): Json =>
    having(`${EVENT}/event`, { type, blueprintIdentifier });

  it("A rule is broken: accepts Port's example, and keeps it as it is", () => {
    const config = {
      type: 'EVENT_TRIGGER',
      event: { type: 'ENTITY_UPDATED', blueprintIdentifier: NAME },
      condition: {
        type: 'JQ',
        expressions: [
          '.diff.before.properties.result == "Passed"',
          '.diff.after.properties.result == "Not passed"',
          '.impactedEntity.properties.tier == "critical"',
        ],
        combinator: 'and',
      },
    };
    const { condition } = config;
    expect(parseDefinition(having(EVENT, config)).nodes[1]?.config).toMatchObject({
      ...config,
      condition: {
        combinator: 'and',
        expressions: condition.expressions.map((code) => ({ code })),
      },
    });
  });

  it('accepts any change', () => {
    expectAccepted(on('ANY_ENTITY_CHANGE'));
  });

  it.each(['ENTITY_CREATED', 'ENTITY_DELETED'])('refuses %s, at its type', (type) => {
    expectInvalid(() => parseDefinition(on(type)), `${EVENT}/event/type`);
  });

  it.each(['_user', '_team', '_rule_results', '_rule', '_RULE_RESULT'])(
    'still refuses %s, with any type',
    (name) => {
      for (const type of ['ENTITY_CREATED', 'ENTITY_UPDATED', 'ANY_ENTITY_CHANGE']) {
        expectInvalid(() => parseDefinition(on(type, name)), `${EVENT}/event/blueprintIdentifier`);
      }
    },
  );

  it('is refused in a node that writes an entity', () => {
    expectRefused(`${RECORD}/blueprintIdentifier`, NAME);
  });

  it('is not a blueprint that must exist, and in an input it is one', () => {
    const named = (document: Json) =>
      namesOf(parseDefinition(document)).blueprints.filter(({ name }) => name === NAME);
    expect(named(on('ENTITY_UPDATED'))).toEqual([]);
    // So a save refuses it, because no blueprint has that name.
    const path = `${INPUTS}/properties/service/blueprint`;
    expect(named(having(path, NAME))).toEqual([{ name: NAME, path }]);
  });
});

describe('the end of a timer (060 task 3.5; design D3)', () => {
  const PROPERTY = `${EVENT}/event/propertyIdentifier`;
  const TIMER = 'TIMER_PROPERTY_EXPIRED';
  const on = (event: Json): Json =>
    having(`${EVENT}/event`, { blueprintIdentifier: 'release', ...event });

  it.each<[string, Json]>([
    ['of a blueprint', {}],
    ['of one property', { propertyIdentifier: 'expiresAt' }],
  ])('accepts the timers %s, and keeps the event as it is', (_which, property) => {
    const { config } = parseDefinition(on({ type: TIMER, ...property })).nodes[1] ?? {};
    expect(config).toHaveProperty('event', {
      type: TIMER,
      blueprintIdentifier: 'release',
      ...property,
    });
  });

  it.each(['ENTITY_CREATED', 'ENTITY_UPDATED', 'ENTITY_DELETED', 'ANY_ENTITY_CHANGE'])(
    'refuses a property with %s',
    (type) => {
      expectInvalid(() => parseDefinition(on({ type, propertyIdentifier: 'expiresAt' })), PROPERTY);
    },
  );

  it.each([3, null, '', 'expires at', '{{ .x }}', '__proto__', `a${'b'.repeat(64)}`])(
    'refuses the property %j',
    (propertyIdentifier) => {
      expectInvalid(() => parseDefinition(on({ type: TIMER, propertyIdentifier })), PROPERTY);
    },
  );
});

describe('the deadline of a rule (057 task 3.2; design D3)', () => {
  const PROPERTY = `${EVENT}/event/propertyIdentifier`;
  const on = (event: Json): Json =>
    having(`${EVENT}/event`, {
      type: 'TIMER_PROPERTY_EXPIRED',
      blueprintIdentifier: '_rule_result',
      ...event,
    });

  it.each<[string, Json]>([
    ['both notices', {}],
    ['the reminders', { propertyIdentifier: 'reminder_date' }],
    ['the end', { propertyIdentifier: 'due_date' }],
  ])('accepts %s, and keeps the event as it is', (_which, property) => {
    const { config } = parseDefinition(on(property)).nodes[1] ?? {};
    expect(config).toHaveProperty('event', {
      type: 'TIMER_PROPERTY_EXPIRED',
      blueprintIdentifier: '_rule_result',
      ...property,
    });
  });

  it.each(['result', 'expiresAt', 'reminder', 'dueDate', 'DUE_DATE', '', null, 3, '__proto__'])(
    'refuses the property %j',
    (propertyIdentifier) => {
      expectInvalid(() => parseDefinition(on({ propertyIdentifier })), PROPERTY);
    },
  );

  it.each(['ENTITY_UPDATED', 'ANY_ENTITY_CHANGE'])('refuses a property with %s', (type) => {
    expectInvalid(() => parseDefinition(on({ type, propertyIdentifier: 'due_date' })), PROPERTY);
  });

  it('the names are free in a blueprint of the organization', () => {
    for (const propertyIdentifier of ['due_date', 'other']) {
      expectAccepted(on({ blueprintIdentifier: 'release', propertyIdentifier }));
    }
  });

  it('it is not a blueprint that must exist', () => {
    const { blueprints } = namesOf(parseDefinition(on({})));
    expect(blueprints.filter(({ name }) => name === '_rule_result')).toEqual([]);
  });
});

describe('Inside an expression (3.4)', () => {
  it.each([
    [`${DEPLOY}/body/count`, '{{ .secrets.KEY | @base64 }}'],
    [`${DEPLOY}/headers/Authorization`, '{{ "Bearer " + .secrets.KEY }}'],
    [`${DEPLOY}/url`, 'https://api.example.com/{{ [.secrets] }}'],
    [`${CHECK}/outlets/0/expression`, '.secrets.KEY == "a"'],
    [`${EVENT}/condition/expressions/1`, '.secrets.KEY'],
    [`${RECORD}/mapping/identifier`, SECRET],
    [`${RECORD}/mapping/title`, SECRET],
    [`${RECORD}/mapping/team`, SECRET],
    [`${RECORD}/mapping/properties/link`, SECRET],
    [`${RECORD}/mapping/relations/service`, SECRET],
    ['/nodes/4/variables/link', SECRET],
    ['/nodes/5/variables/name', SECRET],
  ])('refuses a secret in %s: %s', (pointer, value) => {
    expectRefused(pointer, value);
  });

  it.each([
    [`${CHECK}/outlets/0/expression`, 'env'],
    [`${EVENT}/condition/expressions/0`, '$ENV.PATH'],
    [`${DEPLOY}/body/count`, '{{ env }}'],
    [`${DEPLOY}/body/count`, '{{ .outputs.trigger.a'],
    [`${RECORD}/mapping/properties/link`, '{{ input }}'],
  ])('refuses in %s the expression %s', (pointer, value) => {
    expectRefused(pointer, value);
  });

  it('gives the path of a text inside a body as a JSON Pointer', () => {
    const body = { 'a/b~c': [{ d: '{{ env }}' }] };
    expectRefused(`${DEPLOY}/body`, body, `${DEPLOY}/body/a~1b~0c/0/d`);
  });
});

describe('what a definition names (3.4)', () => {
  const sorted = (names: readonly { readonly name: string; readonly path: string }[]) =>
    names.map(({ name, path }) => `${path} ${name}`).sort();

  it('lists the blueprints, secrets and teams with their paths', () => {
    const input = changed(fullDefinition(), `${INPUTS}/properties/extra`, {
      type: 'array',
      items: { type: 'string', format: 'entity', blueprint: 'cluster' },
    });
    const names = namesOf(parseDefinition(input));
    expect(sorted(names.blueprints)).toEqual(
      [
        `${INPUTS}/properties/service/blueprint service`,
        `${INPUTS}/properties/extra/items/blueprint cluster`,
        `${EVENT}/event/blueprintIdentifier release`,
        `${RECORD}/blueprintIdentifier deployment`,
      ].sort(),
    );
    expect(sorted(names.secrets)).toEqual(
      [`${DEPLOY}/url URL_KEY`, `${DEPLOY}/headers/Authorization deploy-token`].sort(),
    );
    expect(sorted(names.teams)).toEqual(
      ['/ownerTeam platform', `${FORM}/permissions/teams/0 payments`].sort(),
    );
  });

  it('lists every expression with its path', () => {
    const found = expressionsOf(parseDefinition(fullDefinition()));
    // The spaces around an expression mean nothing to jq.
    expect(found.map(({ path, code }) => `${path} ${code.trim()}`).sort()).toEqual(
      FULL_EXPRESSIONS.map((entry) => entry.join(' ')).sort(),
    );
  });

  it('takes a key of a body as it is written', () => {
    const definition = parseDefinition(oneWebhook({ body: { [SECRET]: 1, '{{ .a }}': 2 } }));
    expect(namesOf(definition).secrets).toEqual([]);
    expect(expressionsOf(definition)).toEqual([]);
  });
});

describe('Too often, and a schedule that is not valid (3.1)', () => {
  it.each(['* * * * *', '0 0 31 2 *', '@daily', '0 3 * *'])('refuses the schedule %s', (cron) => {
    expectRefused(`${SCHEDULE}/cron`, cron);
  });
});

describe('what a list shows of a stored definition', () => {
  it('has the same as the whole definition: its texts, its types of trigger and its forms', () => {
    const { description, icon, nodes } = parseDefinition(fullDefinition());

    expect(summaryOf(fullDefinition())).toEqual({
      ...(description !== undefined && { description }),
      ...(icon !== undefined && { icon }),
      triggerTypes: ['SELF_SERVE_TRIGGER', 'EVENT_TRIGGER', 'SCHEDULE_TRIGGER'],
      writesTo: ['deployment'],
      manualTriggers: nodes.filter(({ config }) => config.type === 'SELF_SERVE_TRIGGER'),
    });
  });

  it('reads no expression, so a list of large definitions does not hold the process', () => {
    const unread = (type: string) => ({
      identifier: 'large',
      config: Object.defineProperty({ type }, 'condition', {
        enumerable: true,
        get(): never {
          throw new Error('It was read');
        },
      }),
    });
    const nodes = [trigger('form'), unread('EVENT_TRIGGER'), unread('WEBHOOK')];

    expect(summaryOf({ nodes })).toMatchObject({
      triggerTypes: ['SELF_SERVE_TRIGGER', 'EVENT_TRIGGER'],
      manualTriggers: [{ identifier: 'form' }],
    });
  });
});

describe('reading many stored definitions', () => {
  it('lets the others run between two', async () => {
    const order: string[] = [];
    const other = () => {
      order.push('other');
      if (order.length < 20) setImmediate(other);
    };
    setImmediate(other);

    const rows = ['a', 'b', 'c'].map((id) => ({ id, definition: fullDefinition() }));
    for await (const [{ id }, definition] of definitionsOf(rows)) {
      expect(definition).toEqual(parseDefinition(fullDefinition()));
      order.push(id);
    }

    const at = (name: string) => order.indexOf(name);
    expect(order.slice(at('a'), at('b'))).toContain('other');
    expect(order.slice(at('b'), at('c'))).toContain('other');
  });
});
