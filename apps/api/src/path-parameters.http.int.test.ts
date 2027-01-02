/**
 * "A request names its target once" (053 task 7.6; design D2; spec catalog-core): a field that the
 * address of a request names is refused in its body and in its query, in every catalog route, with
 * another value and with the same one.
 *
 * The routes come from the contract, so a new one is covered by itself. One that takes a body needs
 * an entry in `BODIES`: with an invalid body, the refusal would be of something else. For the same
 * reason, each operation is first sent without the repeated field, and that is not a 400.
 *
 * The caller is a member with a recent verification, who may not do most of it. So a 400 instead of
 * the 403 says that the request is refused before it is authorized.
 */
import { randomInt, randomUUID } from 'node:crypto';

import { catalogContract } from '@tayzu/catalog/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  bootstrapTestTenant,
  createAdminUser,
  signInAdminUser,
  testAppPool,
} from '../../../packages/auth/src/__fixtures__/admin-user.js';
import { TEST_PASSWORD, TEST_SECRET } from '../../../packages/auth/src/__fixtures__/test-secret.js';
import { csrfHeaders } from './__fixtures__/csrf.js';
import { enrolledAdminSession } from './__fixtures__/fresh-mfa.js';
import { harnessPools } from './__fixtures__/pools.js';
import { createApp, type App } from './server.js';

const ORIGIN = 'https://app.tayzu.test';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Fields = Record<string, unknown>;

interface Operation {
  readonly id: string;
  readonly method: Method;
  readonly path: string;
  readonly parameters: readonly string[];
}

/** Every operation of a contract router whose address has a parameter. */
function operationsOf(router: object, keys: readonly string[] = []): Operation[] {
  return Object.entries(router).flatMap(([key, value]: [string, object]) => {
    const id = [...keys, key];
    const route = (value as { '~orpc'?: { route: { method: Method; path: string } } })['~orpc']
      ?.route;
    if (route === undefined) return operationsOf(value, id);
    const parameters = [...route.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1] ?? '');
    if (parameters.length === 0) return [];
    return [{ id: id.join('.'), method: route.method, path: route.path, parameters }];
  });
}

const OPERATIONS = operationsOf(catalogContract);

const VIEW = { name: 'View', config: { formatVersion: 1 } };
const TEXTS = { title: { en: 'Title' }, schema: { properties: {}, required: [] } };

const CARD = {
  title: 'Card',
  rules: [
    {
      identifier: 'titled',
      title: 'Titled',
      level: 'Gold',
      query: { combinator: 'and', conditions: [{ property: '$title', operator: '=', value: 'x' }] },
    },
  ],
};

/** A valid body for each operation that takes one. */
const BODIES: Readonly<Record<string, Fields>> = {
  'blueprints.update': TEXTS,
  'blueprintPermissions.set': { permissions: { entities: {} } },
  'blueprintPermissions.explain': { person: 'nobody@example.test' },
  'entities.computed': { identifiers: ['nobody'], properties: ['docs'] },
  'entities.create': { identifier: 'created', title: 'Created' },
  'entities.query': {},
  'entities.upsert': { title: 'Changed', mode: 'merge' },
  'entities.writeStatus': { properties: {}, observedGeneration: 1, source: 'monitor' },
  'layouts.set': { layout: {} },
  'views.create': { ...VIEW, visibility: 'personal' },
  'views.update': { ...VIEW, expectedVersion: 1 },
  'teams.update': { title: 'Changed', expectedVersion: 1 },
  'teams.addMember': { user: 'nobody@example.test' },
  'teams.removeMember': { user: 'nobody@example.test' },
  'scorecards.create': { ...CARD, identifier: 'created' },
  'scorecards.update': { ...CARD, expectedVersion: 1 },
  'scorecards.levels': { entities: ['nobody'] },
  // No scorecard has this name: with a date there is an exception, and a member can ask for one.
  'ruleExceptions.ask': {
    scorecard: 'missing',
    rule: 'titled',
    reason: 'More time',
    until: '2099-01-01T00:00:00Z',
  },
  'ruleExceptions.withdraw': {},
  'ruleExceptions.approve': {},
  'ruleExceptions.reject': {},
  'ruleExceptions.revoke': {},
  'scorecardGroups.update': { ...CARD, blueprints: ['service'], expectedVersion: 1 },
};

/** The query of each operation that needs one. */
const QUERIES: Readonly<Record<string, string>> = { 'entities.listRelated': 'direction=forward' };

/** The fields as oRPC reads them from a form or a query: `a[b]=c`. */
function flat(value: unknown, name = ''): [string, string][] {
  if (typeof value !== 'object' || value === null) return [[name, String(value)]];
  return Object.entries(value).flatMap(([key, child]) =>
    flat(child, name === '' ? key : `${name}[${key}]`),
  );
}

interface Payload {
  readonly type: string | undefined;
  readonly text: string;
}

const json = (fields: Fields): Payload => ({
  type: 'application/json',
  text: JSON.stringify(fields),
});

const form = (fields: Fields): Payload => ({
  type: 'application/x-www-form-urlencoded',
  text: new URLSearchParams(flat(fields)).toString(),
});

const multipart = (fields: Fields): Payload => ({
  type: 'multipart/form-data; boundary=limit',
  text: [
    ...flat(fields).map(
      ([name, value]) =>
        `--limit\r\ncontent-disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
    ),
    '--limit--\r\n',
  ].join(''),
});

interface Answer {
  readonly status: number;
  readonly code: unknown;
  readonly body: string;
}

function randomIp(): string {
  const octet = (): string => randomInt(1, 255).toString(10);
  return `10.${octet()}.${octet()}.${octet()}`;
}

describe('A request names its target once (053 task 7.6)', () => {
  const suffix = randomUUID();
  /** What the address names, and another one that exists too. The views are set below. */
  const address: Record<string, string> = {
    blueprint: `service-${suffix.slice(0, 8)}`,
    entity: `checkout-${suffix}`,
    team: `payments-${suffix}`,
    scorecard: `readiness-${suffix}`,
    group: `standard-${suffix.slice(0, 8)}`,
    // Of nothing: an exception needs a date, and only the worker writes one.
    exception: randomUUID(),
  };
  const another: Record<string, string> = {
    blueprint: `database-${suffix.slice(0, 8)}`,
    entity: `orders-${suffix}`,
    team: `ledger-${suffix}`,
    scorecard: `security-${suffix}`,
    group: `baseline-${suffix.slice(0, 8)}`,
    exception: randomUUID(),
  };
  let app: App;
  let admin = '';
  let member = '';

  async function send(
    cookie: string,
    method: Method,
    url: string,
    payload?: Payload,
  ): Promise<Answer> {
    const response = await app.app.inject({
      method,
      url,
      headers: {
        cookie,
        origin: ORIGIN,
        'x-forwarded-for': randomIp(),
        ...csrfHeaders(method),
        ...(payload?.type === undefined ? {} : { 'content-type': payload.type }),
      },
      ...(payload === undefined ? {} : { payload: payload.text }),
    });
    const text = response.body;
    const code = text.startsWith('{') ? (JSON.parse(text) as Fields)['code'] : undefined;
    return { status: response.statusCode, code, body: text };
  }

  async function ok(method: Method, url: string, fields?: Fields): Promise<string> {
    const answer = await send(admin, method, url, fields && json(fields));
    expect(answer.status, `${method} ${url}: ${answer.body}`).toBe(200);
    return answer.body;
  }

  const target = (name: string, values: Record<string, string>): string => {
    const value = values[name];
    if (value === undefined) throw new Error(`the test has no value for the parameter ${name}`);
    return value;
  };

  const urlOf = ({ path }: Operation): string =>
    path.replaceAll(/\{([^}]+)\}/g, (_match, name: string) => target(name, address));

  beforeAll(async () => {
    app = await createApp({
      ...(await harnessPools()),
      authSecret: TEST_SECRET,
      cerbosAddress: 'localhost:3593',
      allowedOrigins: [ORIGIN],
    });
    const password = { password: TEST_PASSWORD, origin: ORIGIN };
    const tenant = await bootstrapTestTenant(app.auth, {
      pool: testAppPool(),
      name: 'Parameters Admin',
      email: `parameters-${suffix}@example.test`,
      password: TEST_PASSWORD,
      organizationName: `Parameters ${suffix}`,
      organizationSlug: `parameters-${suffix}`,
      ip: randomIp(),
    });
    admin = (await enrolledAdminSession(app, tenant, password)).cookie;
    const { email, userId } = await createAdminUser(app.auth, {
      name: 'Parameters Member',
      email: `parameters-member-${suffix}@example.test`,
      password: TEST_PASSWORD,
    });
    await (
      app.auth.api as {
        addMember(args: {
          body: { userId: string; organizationId: string; role: string };
        }): Promise<unknown>;
      }
    ).addMember({ body: { userId, organizationId: tenant.organizationId, role: 'member' } });
    const signedIn = await signInAdminUser(app.auth, {
      email,
      password: TEST_PASSWORD,
      ip: randomIp(),
    });
    member = (await enrolledAdminSession(app, { email, cookie: signedIn.cookie }, password)).cookie;

    for (const values of [address, another]) {
      const blueprint = `/v1/blueprints/${target('blueprint', values)}`;
      await ok('POST', '/v1/blueprints', { identifier: values['blueprint'], ...TEXTS });
      for (const entity of [address['entity'], another['entity']]) {
        await ok('POST', `${blueprint}/entities`, { identifier: entity, title: 'Entity' });
      }
      for (const identifier of [address['scorecard'], another['scorecard']]) {
        await ok('POST', `${blueprint}/scorecards`, { ...CARD, identifier });
      }
      await ok('POST', '/v1/scorecard-groups', {
        ...CARD,
        identifier: values['group'],
        blueprints: [values['blueprint']],
      });
      const view = await ok('POST', `${blueprint}/views`, { ...VIEW, visibility: 'shared' });
      values['view'] = String((JSON.parse(view) as Fields)['id']);
      await ok('POST', '/v1/teams', { identifier: values['team'], title: 'Team' });
    }
  }, 120_000);

  afterAll(async () => {
    await app.close();
  }, 60_000);

  it('covers the routes of the contract', () => {
    expect(OPERATIONS.map(({ id }) => id)).toEqual(
      expect.arrayContaining([
        'blueprints.get',
        'blueprints.update',
        'blueprints.delete',
        'entities.create',
        'entities.list',
        'entities.query',
        'entities.get',
        'entities.upsert',
        'entities.delete',
        'entities.writeStatus',
        'entities.listRelated',
        'layouts.get',
        'layouts.set',
        'layouts.reset',
        'views.list',
        'views.create',
        'views.get',
        'views.update',
        'views.delete',
        'teams.update',
        'teams.delete',
        'teams.addMember',
        'teams.removeMember',
        'scorecards.create',
        'scorecards.get',
        'scorecards.update',
        'scorecards.delete',
        'scorecards.summary',
        'scorecards.ofEntity',
        'scorecards.levels',
        'auditLog.ofEntity',
        'ruleDeadlines.ofEntity',
        'ruleDeadlines.list',
        'ruleExceptions.ask',
        'ruleExceptions.list',
        'ruleExceptions.withdraw',
        'ruleExceptions.approve',
        'ruleExceptions.reject',
        'ruleExceptions.revoke',
        'scorecardGroups.get',
        'scorecardGroups.update',
        'scorecardGroups.delete',
      ]),
    );
  });

  it.each(OPERATIONS)('$id: $method $path', async (operation) => {
    const { id, method, parameters } = operation;
    const query = QUERIES[id];
    const url = `${urlOf(operation)}${query === undefined ? '' : `?${query}`}`;
    const body = BODIES[id];
    const takesBody = method !== 'GET';
    expect(body !== undefined || method === 'GET' || method === 'DELETE', 'add it to BODIES').toBe(
      true,
    );

    const unrepeated = await send(member, method, url, body && json(body));
    expect(unrepeated.status, `without the field: ${unrepeated.body}`).not.toBe(400);
    expect(unrepeated.status, `without the field: ${unrepeated.body}`).toBeLessThan(500);

    const accepted: string[] = [];
    for (const name of parameters) {
      const same = target(name, address);
      const other = target(name, another);
      const withQuery = (key: string, value: string) =>
        `${url}${query === undefined ? '?' : '&'}${new URLSearchParams([[key, value]]).toString()}`;
      const requests: [string, string, string, Payload?][] = [
        ['query, another', other, withQuery(name, other)],
        ['query, the same', same, withQuery(name, same)],
        ['query, brackets', other, withQuery(`${name}[]`, other)],
        // oRPC drops the backslash, only in a key with brackets.
        ['query, brackets and a backslash', other, withQuery(`\\${name}[]`, other)],
      ].map(([label = '', value = '', to = '']) => [label, value, to, body && json(body)]);
      if (takesBody) {
        requests.push(
          ['JSON, another', other, url, json({ ...body, [name]: other })],
          ['JSON, the same', same, url, json({ ...body, [name]: same })],
        );
      }
      for (const [label, value, to, payload] of requests) {
        const answer = await send(member, method, to, payload);
        const isRefused = answer.status === 400 && answer.code === 'CATALOG_VALIDATION_FAILED';
        if (!isRefused || answer.body.includes(value)) {
          accepted.push(`${name} in ${label}: ${String(answer.status)} ${String(answer.code)}`);
        }
      }
    }
    expect(accepted).toEqual([]);
  });

  it('The body names another target', async () => {
    const teams = '/v1/blueprints/_team/entities';
    const before = await ok('GET', teams);
    expect(before, 'not vacuous').toContain(target('team', address));
    expect(before, 'not vacuous').toContain(target('team', another));

    const url = `/v1/teams/${target('team', address)}`;
    const fields = { team: another['team'] };
    // oRPC would read these too, the last one as JSON. The server takes none of them.
    for (const payload of [form(fields), multipart(fields), { ...json(fields), type: undefined }]) {
      expect((await send(admin, 'DELETE', url, payload)).status, payload.type).toBe(415);
    }
    expect(await ok('GET', teams)).toBe(before);

    const answer = await send(admin, 'DELETE', url, json(fields));
    expect(await ok('GET', teams), 'both teams are still there').toBe(before);
    expect(answer).toMatchObject({ status: 400, code: 'CATALOG_VALIDATION_FAILED' });
  });

  // This route keeps the address, the query and the body apart, and still has the same rule.
  it.each(['body', 'query'])('The %s names another entity to delete', async (place) => {
    const entities = `/v1/blueprints/${target('blueprint', another)}/entities`;
    const seeded = { address: `kept-${randomUUID()}`, other: `other-${randomUUID()}` };
    for (const identifier of Object.values(seeded)) {
      await ok('POST', entities, { identifier, title: 'Entity' });
    }

    const url = `${entities}/${seeded.address}`;
    const answer = await (place === 'body'
      ? send(admin, 'DELETE', url, json({ entity: seeded.other }))
      : send(admin, 'DELETE', `${url}?entity=${seeded.other}`));

    const after = await ok('GET', entities);
    expect({
      status: answer.status,
      code: answer.code,
      address: after.includes(seeded.address),
      other: after.includes(seeded.other),
    }).toEqual({ status: 400, code: 'CATALOG_VALIDATION_FAILED', address: true, other: true });
  });

  it('The query names another target', async () => {
    const [read, named] = [target('blueprint', address), target('blueprint', another)];
    const answer = await send(admin, 'GET', `/v1/blueprints/${read}?blueprint=${named}`);

    expect(answer).toMatchObject({ status: 400, code: 'CATALOG_VALIDATION_FAILED' });
    expect(answer.body).not.toContain(named);
  });
});
