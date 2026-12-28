/**
 * Task 5.1 of 012-scorecards-core: the eight operations of the scorecards over HTTP (design D4), with
 * real sessions, the token of an agent, the real Cerbos and the real database. A foreign tenant is in
 * `cross-tenant.http.int.test.ts`, and each operation in `packages/catalog/src/service`.
 *
 * No new production symbol is expected: `createApp` mounts the operations.
 */
// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  openIntegrationsApp,
  ORIGIN,
  randomIp,
  type Admin,
  type Answer,
  type Credential,
  type IntegrationsApp,
  type Person,
  type Request,
} from './__fixtures__/integrations-app.js';

import { createMachineCredential } from '@tayzu/auth/machine-credentials';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { csrfHeaders } from './__fixtures__/csrf.js';
import { testEmailOptions } from './__fixtures__/email-options.js';

const SERVICE = '/v1/blueprints/service';
const CARDS = `${SERVICE}/scorecards`;
const CARD = `${CARDS}/readiness`;

/** Text of the caller, which no error may repeat. */
const MARKER = 'caller-marker';

const rule = (identifier: string, level: string, condition: object) => ({
  identifier,
  title: `Rule ${identifier}`,
  level,
  query: { combinator: 'and', conditions: [condition] },
});
const LEVELS = [
  { title: 'Basic', color: 'paleBlue' },
  { title: 'Silver', color: 'silver' },
  { title: 'Gold', color: 'gold' },
];
const DEFINITION = {
  title: 'Readiness',
  filter: {
    combinator: 'and',
    conditions: [{ property: '$identifier', operator: '!=', value: 'outside' }],
  },
  levels: LEVELS,
  rules: [
    rule('has-tier', 'Silver', { property: 'tier', operator: 'isNotEmpty' }),
    rule('critical', 'Gold', { property: 'tier', operator: '=', value: 'critical' }),
  ],
};
const NEW_CARD = { ...DEFINITION, identifier: 'readiness' };
const CHANGE = { ...DEFINITION, title: 'Changed', expectedVersion: 1 };

const REQUESTS = {
  list: { method: 'GET', url: '/v1/scorecards?blueprint=service&pageSize=10' },
  create: { method: 'POST', url: CARDS, body: { ...NEW_CARD, identifier: 'another' } },
  get: { method: 'GET', url: CARD },
  update: { method: 'PUT', url: CARD, body: CHANGE },
  delete: { method: 'DELETE', url: CARD },
  summary: { method: 'GET', url: `${CARD}/summary` },
  ofEntity: { method: 'GET', url: `${SERVICE}/entities/low/scorecards` },
  levels: {
    method: 'POST',
    url: `${SERVICE}/entities/scorecards`,
    body: { entities: ['outside', 'low', 'missing', 'best'] },
  },
} satisfies Record<string, Request>;
const READS = ['list', 'get', 'summary', 'ofEntity', 'levels'] as const;
const WRITES = ['create', 'update', 'delete'] as const;

const outcome = ({ status, json }: Answer) => ({ status, code: json['code'] });

function expectOk(answer: Answer): Answer {
  expect(answer.status, answer.body).toBe(200);
  return answer;
}

describe('the scorecards over HTTP (012 task 5.1)', () => {
  let api: IntegrationsApp;
  /** They only read what the administrator has. */
  let admin: Admin;
  let member: Person;
  let agent: Credential;

  /** An administrator whose organization has three services and one scorecard. */
  async function newOrganization(): Promise<Admin> {
    const person = await api.newAdmin();
    const post = async (url: string, body: object) =>
      expectOk(await api.send(person, { method: 'POST', url, body }));
    await post('/v1/blueprints', {
      identifier: 'service',
      title: { en: 'Service' },
      schema: { properties: { tier: { type: 'string', title: { en: 'Tier' } } }, required: [] },
    });
    for (const [identifier, tier] of [
      ['best', 'critical'],
      ['low', 'low'],
      ['outside', 'critical'],
    ]) {
      await post(`${SERVICE}/entities`, {
        identifier,
        title: identifier,
        spec: { properties: { tier } },
      });
    }
    await post(CARDS, NEW_CARD);
    return person;
  }

  /** An agent with the rights of a member. */
  async function newAgent({ userId, tenantId }: Person): Promise<Credential> {
    const { id, secret } = await createMachineCredential(api.app.auth, {
      userId,
      organizationId: tenantId,
      name: 'Scorecards',
      actorKind: 'agent',
    });
    const response = await api.app.app.inject({
      method: 'POST',
      url: '/v1/auth/token',
      headers: {
        'content-type': 'application/json',
        origin: ORIGIN,
        'x-forwarded-for': randomIp(),
        ...csrfHeaders('POST'),
      },
      payload: JSON.stringify({ clientId: id, clientSecret: secret }),
    });
    expect(response.statusCode, response.body).toBe(200);
    return { token: response.json<{ accessToken: string }>().accessToken };
  }

  beforeAll(async () => {
    api = await openIntegrationsApp({
      withGithub: false,
      mountIdentityRoutes: true,
      identityTokenHmacSecret: 'scorecards-test-only-secret-0123456789-abcdef',
      email: testEmailOptions(),
    });
    admin = await newOrganization();
    member = await api.newMember(admin);
    agent = await newAgent(admin);
  }, 120_000);

  afterAll(async () => {
    await api.close();
  }, 60_000);

  it('an administrator writes one, and the last deletion answers with no body', async () => {
    const own = await newOrganization();
    const by = { type: 'user', id: own.userId };
    const time = expect.stringMatching(/Z$/) as string;
    const stored = {
      blueprint: 'service',
      ...NEW_CARD,
      version: 1,
      createdAt: time,
      createdBy: by,
      updatedAt: time,
      updatedBy: by,
      canUpdate: true,
    };

    expect(expectOk(await api.send(own, REQUESTS.get)).json).toEqual(stored);
    const { json: created } = expectOk(await api.send(own, REQUESTS.create));
    expect(created).toEqual({ ...stored, identifier: 'another' });
    const { json: updated } = expectOk(await api.send(own, REQUESTS.update));
    expect(updated).toEqual({ ...stored, title: 'Changed', version: 2 });

    expect(outcome(await api.send(own, REQUESTS.update))).toEqual({
      status: 409,
      code: 'CATALOG_VERSION_CONFLICT',
    });
    expect(outcome(await api.send(own, REQUESTS.create))).toEqual({
      status: 409,
      code: 'CATALOG_ALREADY_EXISTS',
    });
    expect(expectOk(await api.send(own, REQUESTS.delete)).body).toBe('');
    for (const name of ['get', 'summary', 'update', 'delete'] as const) {
      expect(outcome(await api.send(own, REQUESTS[name])), name).toEqual({
        status: 404,
        code: 'CATALOG_NOT_FOUND',
      });
    }
  }, 60_000);

  it('the numbers, the levels and the list', async () => {
    const read = async (name: (typeof READS)[number]) =>
      expectOk(await api.send(member, REQUESTS[name])).json;

    expect(await read('list')).toEqual({
      items: [
        {
          blueprint: 'service',
          identifier: 'readiness',
          title: 'Readiness',
          levels: LEVELS,
          ruleCount: 2,
          version: 1,
          updatedAt: expect.stringMatching(/Z$/) as string,
        },
      ],
      canCreate: false,
    });
    expect(await read('summary')).toEqual({
      blueprint: 'service',
      identifier: 'readiness',
      title: 'Readiness',
      filterCanBeChecked: true,
      total: 2,
      levels: [0, 1, 1].map((count, index) => ({ ...LEVELS[index], count })),
      rules: [2, 1].map((passed, index) => {
        const { identifier, title, level } = DEFINITION.rules[index] ?? rule('', '', {});
        return { identifier, title, level, canBeChecked: true, passed };
      }),
    });
    expect(await read('ofEntity')).toMatchObject({
      items: [
        {
          scorecard: 'readiness',
          level: 'Silver',
          rules: [
            { identifier: 'has-tier', result: 'passed' },
            { identifier: 'critical', result: 'notPassed' },
          ],
        },
      ],
    });
    expect(await read('levels')).toEqual({
      items: [
        ['outside', null],
        ['low', 'Silver'],
        ['best', 'Gold'],
      ].map(([entity, level]) => ({ entity, levels: [{ scorecard: 'readiness', level }] })),
    });
  });

  it('A member and an agent read the same, and neither writes', async () => {
    for (const name of READS) {
      const { body } = expectOk(await api.send(member, REQUESTS[name]));
      expect(expectOk(await api.send(agent, REQUESTS[name])).body, name).toBe(body);
    }
    const before = expectOk(await api.send(admin, REQUESTS.get)).body;
    for (const name of WRITES) {
      for (const caller of [member, agent]) {
        expect(outcome(await api.send(caller, REQUESTS[name])), name).toEqual({
          status: 403,
          code: 'AUTH_FORBIDDEN',
        });
      }
    }
    expect((await api.send(admin, REQUESTS.get)).body).toBe(before);
  });

  it('nobody without a credential reaches them', async () => {
    for (const [name, request] of Object.entries(REQUESTS)) {
      expect(outcome(await api.send({ cookie: '' }, request)), name).toEqual({
        status: 401,
        code: 'CATALOG_CONTEXT_REQUIRED',
      });
    }
  });

  it.each<[string, object, string]>([
    ['an unknown key', { [MARKER]: 1 }, ''],
    ['an unknown key of a rule', { rules: [{ ...DEFINITION.rules[0], [MARKER]: 1 }] }, '/rules/0'],
    [
      'an unknown key of a condition',
      { rules: [rule('one', 'Gold', { property: 'tier', operator: 'isEmpty', [MARKER]: 1 })] },
      '/rules/0/query/conditions/0',
    ],
    [
      'a color that does not exist',
      { levels: [LEVELS[0], { title: 'Top', color: MARKER }] },
      '/levels/1/color',
    ],
    [
      'a property that does not exist',
      { rules: [rule('one', 'Gold', { property: MARKER, operator: 'isEmpty' })] },
      '/rules/0/query/conditions/0/property',
    ],
  ])('%s is a 400 with the place of the parser', async (_name, overrides, path) => {
    for (const { method, url, body } of [REQUESTS.create, REQUESTS.update]) {
      const answer = await api.send(admin, { method, url, body: { ...body, ...overrides } });
      expect(outcome(answer), method).toEqual({ status: 400, code: 'CATALOG_VALIDATION_FAILED' });
      expect(answer.json, method).toMatchObject({ data: { issues: [{ path }] } });
      expect(answer.body).not.toContain(MARKER);
    }
  });

  it('a limit is a 422 with its name', async () => {
    const entities = Array.from({ length: 101 }, (_, index) => `e${String(index)}`);
    const rules = Array.from({ length: 31 }, (_, index) => ({
      ...DEFINITION.rules[0],
      identifier: `r${String(index)}`,
    }));
    for (const [request, limit] of [
      [{ ...REQUESTS.levels, body: { entities } }, 'scorecard.maxEntities'],
      [{ ...REQUESTS.create, body: { ...NEW_CARD, rules } }, 'scorecard.maxRules'],
      [{ method: 'GET', url: '/v1/scorecards?pageSize=101' }, 'scorecard.maxPageSize'],
    ] as const) {
      const answer = await api.send(admin, request);
      expect(outcome(answer), limit).toEqual({ status: 422, code: 'CATALOG_LIMIT_EXCEEDED' });
      expect(answer.json).toMatchObject({ data: { details: { limit } } });
    }
  });
});
