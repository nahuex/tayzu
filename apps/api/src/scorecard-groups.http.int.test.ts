/**
 * Task 6.1 of 013-scorecards-integrations-and-groups: the five operations of the groups of scorecards
 * over HTTP (design D4, D5), with real sessions, the token of an agent, the real Cerbos and the real
 * database. A foreign tenant is in `cross-tenant.http.int.test.ts`, and each operation in
 * `packages/catalog/src/service`.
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

const GROUPS = '/v1/scorecard-groups';
const GROUP = `${GROUPS}/readiness`;
const cardOf = (blueprint: string, group = 'readiness') =>
  `/v1/blueprints/${blueprint}/scorecards/${blueprint}_${group}`;

/** Text of the caller, which no error may repeat. */
const MARKER = 'caller-marker';

const query = (property: string) => ({
  combinator: 'and',
  conditions: [{ property, operator: 'isNotEmpty' }],
});
const ruleOn = (property: string) => ({
  identifier: 'has-it',
  title: 'Has it',
  level: 'Gold',
  query: query(property),
});
const LEVELS = [
  { title: 'Basic', color: 'paleBlue' },
  { title: 'Gold', color: 'gold' },
];
const TEXTS = { title: 'Readiness', levels: LEVELS };
const SHARED = { ...TEXTS, blueprints: ['service', 'library'], rules: [ruleOn('owner')] };
const NEW_GROUP = { ...SHARED, identifier: 'readiness' };

const REQUESTS = {
  list: { method: 'GET', url: GROUPS },
  get: { method: 'GET', url: GROUP },
  create: { method: 'POST', url: GROUPS, body: { ...NEW_GROUP, identifier: 'another' } },
  update: { method: 'PUT', url: GROUP, body: { ...SHARED, title: 'Changed', expectedVersion: 1 } },
  delete: { method: 'DELETE', url: GROUP },
} satisfies Record<string, Request>;
const READS = ['list', 'get'] as const;
const WRITES = ['create', 'update', 'delete'] as const;

const outcome = ({ status, json }: Answer) => ({ status, code: json['code'] });
const NOT_FOUND = { status: 404, code: 'CATALOG_NOT_FOUND' };
const time = expect.stringMatching(/Z$/) as string;

function expectOk(answer: Answer): Answer {
  expect(answer.status, answer.body).toBe(200);
  return answer;
}

describe('the groups of scorecards over HTTP (013 task 6.1)', () => {
  let api: IntegrationsApp;
  /** Its group does not change. */
  let admin: Admin;
  let member: Person;
  let agent: Credential;

  const read = async (caller: Credential, url: string) =>
    expectOk(await api.send(caller, { method: 'GET', url })).json;

  /** An administrator with two blueprints that have an owner, an entity of each one, and a group. */
  async function newOrganization(): Promise<Admin> {
    const person = await api.newAdmin();
    const post = async (url: string, body: object) =>
      expectOk(await api.send(person, { method: 'POST', url, body }));
    const text = { type: 'string', title: { en: 'Text' } };
    for (const [identifier, properties] of [
      ['service', { owner: text, tier: text }],
      ['library', { owner: text }],
    ] as const) {
      const schema = { properties, required: [] };
      await post('/v1/blueprints', { identifier, title: { en: identifier }, schema });
      await post(`/v1/blueprints/${identifier}/entities`, {
        identifier: 'one',
        title: 'One',
        spec: { properties: identifier === 'service' ? { owner: 'ana' } : {} },
      });
    }
    await post(GROUPS, NEW_GROUP);
    return person;
  }

  /** An agent with the rights of a member. */
  async function newAgent({ userId, tenantId }: Person): Promise<Credential> {
    const { id, secret } = await createMachineCredential(api.app.auth, {
      userId,
      organizationId: tenantId,
      name: 'Groups',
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
      identityTokenHmacSecret: 'groups-test-only-secret-0123456789-abcdef',
      email: testEmailOptions(),
    });
    admin = await newOrganization();
    member = await api.newMember(admin);
    agent = await newAgent(admin);
  }, 120_000);

  afterAll(async () => {
    await api.close();
  }, 60_000);

  it('One standard for two blueprints, and a blueprint less', async () => {
    const own = await newOrganization();
    const by = { type: 'user', id: own.userId };
    const stored = {
      ...NEW_GROUP,
      blueprints: ['library', 'service'],
      filters: {},
      members: [
        { blueprint: 'library', scorecard: 'library_readiness' },
        { blueprint: 'service', scorecard: 'service_readiness' },
      ],
      version: 1,
      createdAt: time,
      createdBy: by,
      updatedAt: time,
      updatedBy: by,
      canUpdate: true,
    };
    expect(await read(own, GROUP)).toEqual(stored);
    for (const [blueprint, level] of [
      ['service', 'Gold'],
      ['library', 'Basic'],
    ] as const) {
      expect(await read(own, `/v1/blueprints/${blueprint}/entities/one/scorecards`)).toMatchObject({
        items: [{ scorecard: `${blueprint}_readiness`, level }],
      });
    }
    expect(expectOk(await api.send(own, REQUESTS.create)).json).toEqual({
      ...stored,
      identifier: 'another',
      members: stored.members.map(({ blueprint }) => ({
        blueprint,
        scorecard: `${blueprint}_another`,
      })),
    });
    expect(outcome(await api.send(own, REQUESTS.create))).toEqual({
      status: 409,
      code: 'CATALOG_ALREADY_EXISTS',
    });

    const less = { ...REQUESTS.update, body: { ...REQUESTS.update.body, blueprints: ['service'] } };
    expect(expectOk(await api.send(own, less)).json).toEqual({
      ...stored,
      title: 'Changed',
      blueprints: ['service'],
      members: [stored.members[1]],
      version: 2,
    });
    expect(outcome(await api.send(own, { method: 'GET', url: cardOf('library') }))).toEqual(
      NOT_FOUND,
    );
    expect(await read(own, cardOf('service'))).toMatchObject({ title: 'Changed' });
    expect(outcome(await api.send(own, less))).toEqual({
      status: 409,
      code: 'CATALOG_VERSION_CONFLICT',
    });

    expect(expectOk(await api.send(own, REQUESTS.delete)).body).toBe('');
    for (const name of ['get', 'update', 'delete'] as const) {
      expect(outcome(await api.send(own, REQUESTS[name])), name).toEqual(NOT_FOUND);
    }
    expect(outcome(await api.send(own, { method: 'GET', url: cardOf('service') }))).toEqual(
      NOT_FOUND,
    );
  }, 60_000);

  it('a group with the rules of each blueprint, and one with a filter, answer as they were written', async () => {
    const own = await newOrganization();
    const scorecards = {
      library: { rules: [ruleOn('owner')] },
      service: { rules: [ruleOn('tier')], filter: query('owner') },
    };
    const each = { ...TEXTS, identifier: 'each', scorecards };
    const filtered = { ...NEW_GROUP, identifier: 'filtered', filters: { library: query('owner') } };
    for (const body of [each, filtered]) {
      expectOk(await api.send(own, { method: 'POST', url: GROUPS, body }));
    }

    const answer = await read(own, `${GROUPS}/each`);
    expect(answer).toMatchObject(each);
    for (const key of ['blueprints', 'rules', 'filters']) expect(answer).not.toHaveProperty(key);
    expect(await read(own, `${GROUPS}/filtered`)).toMatchObject({
      filters: { library: query('owner') },
    });
  }, 60_000);

  it('A member and an agent read the same, and neither writes', async () => {
    expect(await read(member, GROUPS)).toEqual({
      items: [
        {
          identifier: 'readiness',
          ...TEXTS,
          blueprints: ['library', 'service'],
          version: 1,
          updatedAt: time,
        },
      ],
      canCreate: false,
    });
    expect(await read(member, GROUP)).toMatchObject({ canUpdate: false });
    for (const name of READS) {
      const { body } = expectOk(await api.send(member, REQUESTS[name]));
      expect(expectOk(await api.send(agent, REQUESTS[name])).body, name).toBe(body);
    }

    const before = [await read(admin, GROUPS), await read(admin, GROUP)];
    for (const name of WRITES) {
      for (const caller of [member, agent]) {
        expect(outcome(await api.send(caller, REQUESTS[name])), name).toEqual({
          status: 403,
          code: 'AUTH_FORBIDDEN',
        });
      }
    }
    expect([await read(admin, GROUPS), await read(admin, GROUP)]).toEqual(before);
  });

  it('nobody without a credential reaches them', async () => {
    for (const [name, request] of Object.entries(REQUESTS)) {
      expect(outcome(await api.send({ cookie: '' }, request)), name).toEqual({
        status: 401,
        code: 'CATALOG_CONTEXT_REQUIRED',
      });
    }
  });

  it('A scorecard of a group on its own', async () => {
    const url = cardOf('service');
    const before = await read(admin, url);
    expect(before).toMatchObject({ group: 'readiness', canUpdate: false });
    expect(await read(admin, '/v1/scorecards?blueprint=service')).toMatchObject({
      items: [{ identifier: 'service_readiness', group: 'readiness' }],
    });

    const body = { ...TEXTS, rules: SHARED.rules, title: 'Mine', expectedVersion: 1 };
    for (const request of [
      { method: 'PUT', url, body } as const,
      { method: 'DELETE', url } as const,
    ]) {
      const answer = await api.send(admin, request);
      expect(outcome(answer), request.method).toEqual({
        status: 422,
        code: 'CATALOG_REFERENCE_VIOLATION',
      });
      expect(answer.json).toMatchObject({
        data: { details: { reason: 'scorecard_group', group: 'readiness' } },
      });
    }
    expect(await read(admin, url)).toEqual(before);
  });

  it.each<[string, object, string[]]>([
    ['an unknown key', { [MARKER]: 1 }, ['']],
    [
      'a color that does not exist',
      { levels: [LEVELS[0], { title: 'Gold', color: MARKER }] },
      ['/levels/1/color'],
    ],
    ['a blueprint that does not exist', { blueprints: ['service', MARKER] }, ['/blueprints/1']],
    [
      'a property that no blueprint has',
      { blueprints: ['service'], rules: [ruleOn(MARKER)] },
      ['/rules/0/query/conditions/0/property', '/blueprints/0'],
    ],
  ])('%s is a 400 with its place in the group', async (_name, overrides, paths) => {
    for (const { method, url, body } of [REQUESTS.create, REQUESTS.update]) {
      const answer = await api.send(admin, { method, url, body: { ...body, ...overrides } });
      expect(outcome(answer), method).toEqual({ status: 400, code: 'CATALOG_VALIDATION_FAILED' });
      const { issues } = answer.json['data'] as { issues: { path: string }[] };
      expect(
        issues.map(({ path }) => path),
        method,
      ).toEqual(paths);
      expect(answer.body).not.toContain(MARKER);
    }
  });

  it('A rule that does not fit: the answer names the blueprint and the rule, and nothing is saved', async () => {
    const before = await read(admin, GROUPS);
    const body = {
      ...REQUESTS.create.body,
      rules: [ruleOn('owner'), { ...ruleOn('tier'), identifier: 'two' }],
    };
    const answer = await api.send(admin, { ...REQUESTS.create, body });

    expect(outcome(answer)).toEqual({ status: 400, code: 'CATALOG_VALIDATION_FAILED' });
    expect(answer.json).toMatchObject({
      data: {
        issues: [{ path: '/rules/1/query/conditions/0/property' }, { path: '/blueprints/1' }],
        details: { blueprint: 'library' },
      },
    });
    expect(await read(admin, GROUPS)).toEqual(before);
    expect(
      outcome(await api.send(admin, { method: 'GET', url: cardOf('service', 'another') })),
    ).toEqual(NOT_FOUND);
  });

  it('The name is taken: a 409 with the scorecard', async () => {
    const own = await newOrganization();
    const card = { ...TEXTS, identifier: 'service_another', rules: SHARED.rules };
    const url = '/v1/blueprints/service/scorecards';
    expectOk(await api.send(own, { method: 'POST', url, body: card }));

    const answer = await api.send(own, REQUESTS.create);

    expect(outcome(answer)).toEqual({ status: 409, code: 'CATALOG_ALREADY_EXISTS' });
    expect(answer.json).toMatchObject({
      data: { details: { blueprint: 'service', scorecard: 'service_another' } },
    });
    expect(outcome(await api.send(own, { method: 'GET', url: `${GROUPS}/another` }))).toEqual(
      NOT_FOUND,
    );
  }, 60_000);

  it('a limit is a 422 with its name', async () => {
    const blueprints = Array.from({ length: 21 }, (_, index) => `b${String(index)}`);
    const body = { ...REQUESTS.create.body, blueprints };
    const answer = await api.send(admin, { ...REQUESTS.create, body });

    expect(outcome(answer)).toEqual({ status: 422, code: 'CATALOG_LIMIT_EXCEEDED' });
    expect(answer.json).toMatchObject({
      data: { details: { limit: 'scorecardGroup.maxBlueprints' } },
    });
  });
});
