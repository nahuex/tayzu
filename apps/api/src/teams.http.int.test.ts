/**
 * Teams and their members over HTTP (053 tasks 5.4, 7.1, 7.2 and 7.4; design D2, D3, D8; specs
 * teams-and-membership and auth-and-rbac), through the real app, PostgreSQL and Cerbos, with real
 * sessions. The rules of each operation are in `packages/catalog/src/service/team*.int.test.ts`,
 * the contract in `packages/catalog/src/api/routes.test.ts`, and another tenant in
 * `./cross-tenant.http.int.test.ts`.
 *
 * No new production symbol is expected: `createApp` mounts the operations.
 */
import { randomInt, randomUUID } from 'node:crypto';

import { createCerbosClient } from '@tayzu/authz';
import { createEntityService } from '@tayzu/catalog';
import { withTenantTransaction } from '@tayzu/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  bootstrapTestTenant,
  createAdminUser,
  signInAdminUser,
  testAppPool,
} from '../../../packages/auth/src/__fixtures__/admin-user.js';
import { TEST_PASSWORD, TEST_SECRET } from '../../../packages/auth/src/__fixtures__/test-secret.js';
import { csrfHeaders } from './__fixtures__/csrf.js';
import { enrolledAdminSession, sessionTokenOfCookie } from './__fixtures__/fresh-mfa.js';
import { harnessPools, type HarnessPools } from './__fixtures__/pools.js';
import { createApp, type App } from './server.js';

const ORIGIN = 'https://app.tayzu.test';
const TEAMS = '/v1/teams';
const PAYMENTS = `${TEAMS}/payments`;
const MEMBERS = `${PAYMENTS}/members`;
const REMOVE = `${MEMBERS}/remove`;
const SERVICES = '/v1/blueprints/service/entities';

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
type Body = Record<string, unknown>;
type Request = readonly [method: Method, url: string, body?: Body];

interface Answer {
  readonly status: number;
  readonly body: string;
  readonly headers: Record<string, unknown>;
  readonly json: Record<string, unknown>;
}

interface Person {
  readonly email: string;
  readonly cookie: string;
}

interface Tenant {
  readonly tenantId: string;
  readonly admin: Person;
  /** With a recent verification too, so that only the role refuses them. */
  readonly member: Person;
}

function randomIp(): string {
  const octet = (): string => randomInt(1, 255).toString(10);
  return `10.${octet()}.${octet()}.${octet()}`;
}

describe('teams and their members over HTTP (053)', () => {
  const authz = createCerbosClient({ address: 'localhost:3593', tls: false });
  let app: App;
  let pools: HarnessPools;

  beforeAll(async () => {
    pools = await harnessPools();
    app = await createApp({
      ...pools,
      authSecret: TEST_SECRET,
      cerbosAddress: 'localhost:3593',
      allowedOrigins: [ORIGIN],
    });
  }, 60_000);

  afterAll(async () => {
    await app.close();
  }, 60_000);

  async function send(
    cookie: string | undefined,
    [method, url, body]: Request,
    csrf: Record<string, string> = csrfHeaders(method),
  ): Promise<Answer> {
    const response = await app.app.inject({
      method,
      url,
      headers: {
        ...(cookie === undefined ? {} : { cookie }),
        origin: ORIGIN,
        'x-forwarded-for': randomIp(),
        ...csrf,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    const text = response.body;
    return {
      status: response.statusCode,
      body: text,
      headers: response.headers,
      json: text.startsWith('{') ? (JSON.parse(text) as Record<string, unknown>) : {},
    };
  }

  async function ok(cookie: string, ...request: Request): Promise<Answer> {
    const answer = await send(cookie, request);
    expect(answer.status, `${request[0]} ${request[1]}: ${answer.body}`).toBe(200);
    return answer;
  }

  function expectError(answer: Answer, status: number, code: string, label = ''): void {
    expect(answer.status, `${label} ${answer.body}`).toBe(status);
    expect(answer.json['code'], label).toBe(code);
  }

  /** An administrator, a member in no team, and the team `payments`. */
  async function newTenant(): Promise<Tenant> {
    const suffix = randomUUID();
    const password = { password: TEST_PASSWORD, origin: ORIGIN };
    const tenant = await bootstrapTestTenant(app.auth, {
      pool: testAppPool(),
      name: 'Teams Admin',
      email: `teams-${suffix}@example.test`,
      password: TEST_PASSWORD,
      organizationName: `Teams ${suffix}`,
      organizationSlug: `teams-${suffix}`,
      ip: randomIp(),
    });
    const admin = await enrolledAdminSession(app, tenant, password);
    const created = await createAdminUser(app.auth, {
      name: 'Teams Member',
      email: `teams-member-${suffix}@example.test`,
      password: TEST_PASSWORD,
    });
    await (
      app.auth.api as {
        addMember(args: {
          body: { userId: string; organizationId: string; role: string };
        }): Promise<unknown>;
      }
    ).addMember({
      body: { userId: created.userId, organizationId: tenant.organizationId, role: 'member' },
    });
    const signedIn = await signInAdminUser(app.auth, {
      email: created.email,
      password: TEST_PASSWORD,
      ip: randomIp(),
    });
    const member = await enrolledAdminSession(
      app,
      { email: created.email, cookie: signedIn.cookie },
      password,
    );
    // As the system, so that a test fails on the operation it is about.
    await systemWrite(tenant.organizationId, '_team', 'payments', {});
    return { tenantId: tenant.organizationId, admin, member };
  }

  async function systemWrite(
    tenantId: string,
    blueprint: string,
    identifier: string,
    properties: Body,
  ): Promise<void> {
    await createEntityService({ pool: pools.appPool, authz }).upsert(
      { tenantId, actor: { type: 'system', id: 'seed' }, principal: { roles: ['admin'] } },
      { blueprint, identifier, title: 'Seeded', mode: 'merge', spec: { properties } },
    );
  }

  /** The teams and the people of the tenant, as an administrator reads them. */
  async function stateOf({ admin }: Tenant): Promise<unknown> {
    return [
      (await ok(admin.cookie, 'GET', '/v1/blueprints/_team/entities')).json,
      (await ok(admin.cookie, 'GET', '/v1/blueprints/_user/entities')).json,
    ];
  }

  async function teamsOf({ admin }: Tenant, { email }: Person): Promise<unknown> {
    const { json } = await ok(admin.cookie, 'GET', `/v1/blueprints/_user/entities/${email}`);
    return (json as { spec: { relations: Body } }).spec.relations['teams'] ?? [];
  }

  /** Each operation, with an input that would change something. */
  const everyOperation = (user: string): readonly Request[] => [
    ['POST', TEAMS, { identifier: 'platform', title: 'Platform' }],
    ['PUT', PAYMENTS, { title: 'New title', expectedVersion: 1 }],
    ['POST', MEMBERS, { user }],
    ['POST', REMOVE, { user }],
    ['DELETE', PAYMENTS],
  ];

  describe('the five routes (7.1)', () => {
    it('each one answers an administrator', async () => {
      const tenant = await newTenant();
      const { admin, member } = tenant;
      const user = member.email;

      const team = { identifier: 'platform', title: 'Platform', description: 'Runs it' };
      const created = await ok(admin.cookie, 'POST', TEAMS, team);
      expect(created.json).toMatchObject({
        blueprint: '_team',
        identifier: 'platform',
        title: 'Platform',
        spec: { properties: { description: 'Runs it' } },
        version: 1,
      });

      const change = { title: 'The Platform', expectedVersion: 1 };
      const updated = await ok(admin.cookie, 'PUT', `${TEAMS}/platform`, change);
      expect(updated.json).toMatchObject({
        identifier: 'platform',
        title: 'The Platform',
        spec: { properties: {} },
        version: 2,
      });
      expect(updated.body, 'it replaces the description').not.toContain('Runs it');

      expect((await ok(admin.cookie, 'POST', MEMBERS, { user })).json).toEqual({ changed: true });
      expect((await ok(admin.cookie, 'POST', MEMBERS, { user })).json).toEqual({ changed: false });
      expect(await teamsOf(tenant, member)).toEqual(['payments']);
      expect((await ok(admin.cookie, 'POST', REMOVE, { user })).json).toEqual({ changed: true });
      expect((await ok(admin.cookie, 'POST', REMOVE, { user })).json).toEqual({ changed: false });
      expect(await teamsOf(tenant, member)).toEqual([]);

      await ok(admin.cookie, 'DELETE', PAYMENTS);
      const gone = await send(admin.cookie, ['GET', '/v1/blueprints/_team/entities/payments']);
      expectError(gone, 404, 'CATALOG_NOT_FOUND');
    }, 120_000);

    it('each one is refused without a session, without the CSRF header, and to a member', async () => {
      const tenant = await newTenant();
      const { admin, member } = tenant;
      const before = await stateOf(tenant);

      for (const request of everyOperation(member.email)) {
        const label = `${request[0]} ${request[1]}`;
        expectError(await send(undefined, request), 401, 'CATALOG_CONTEXT_REQUIRED', label);
        const noCsrf = await send(admin.cookie, request, {});
        expect(noCsrf.status, `${label}, no CSRF header`).toBe(403);
        expect(noCsrf.json['code'], 'not another refusal').not.toMatch(/^AUTH_/);
        // "A member tries to create a team" and "A member adds themselves", among them.
        expectError(await send(member.cookie, request), 403, 'AUTH_FORBIDDEN', label);
      }

      expect(await stateOf(tenant)).toEqual(before);
    }, 120_000);

    it('No recent verification', async () => {
      const tenant = await newTenant();
      const { admin, member } = tenant;
      // GIVEN an administrator whose verification is no longer recent.
      const { rowCount } = await pools.authPool.query(
        'delete from auth.verification where identifier = $1',
        [`step-up-verified:${sessionTokenOfCookie(admin.cookie)}`],
      );
      expect(rowCount, 'not vacuous: there was one').toBe(1);
      const before = await stateOf(tenant);

      for (const request of [
        ['POST', MEMBERS, { user: member.email }],
        ['POST', REMOVE, { user: member.email }],
        ['DELETE', PAYMENTS],
      ] as const) {
        const label = `${request[0]} ${request[1]}`;
        expectError(await send(admin.cookie, request), 403, 'AUTH_STEP_UP_REQUIRED', label);
      }
      expect(await stateOf(tenant), 'nothing changes').toEqual(before);

      // The other two need none.
      await ok(admin.cookie, 'POST', TEAMS, { identifier: 'platform', title: 'Platform' });
      await ok(admin.cookie, 'PUT', PAYMENTS, { title: 'New title', expectedVersion: 1 });
    }, 120_000);

    it('an input with an unknown, a missing or a malformed field is 400, and changes nothing', async () => {
      const tenant = await newTenant();
      const { admin, member } = tenant;
      const before = await stateOf(tenant);
      const user = member.email;
      const update = { title: 'New', expectedVersion: 1 };

      for (const request of [
        ['POST', TEAMS, { identifier: 'platform', title: 'Platform', extra: 1 }],
        ['POST', TEAMS, { identifier: 'platform', title: 'Platform', tenantId: 'other' }],
        ['POST', TEAMS, { identifier: 'platform' }],
        ['POST', TEAMS, { title: 'Platform' }],
        ['POST', TEAMS, { identifier: '_', title: 'Platform' }],
        ['PUT', PAYMENTS, { ...update, identifier: 'renamed' }],
        ['PUT', PAYMENTS, { title: 'New' }],
        ['PUT', PAYMENTS, { ...update, expectedVersion: '1' }],
        ['PUT', PAYMENTS, { expectedVersion: 1 }],
        ['POST', MEMBERS, { user, actor: { type: 'system', id: 'x' } }],
        ['POST', MEMBERS, { user: [user] }],
        ['POST', MEMBERS, {}],
        ['POST', REMOVE, { user, extra: 1 }],
        ['POST', REMOVE, {}],
      ] as const) {
        const label = `${request[0]} ${request[1]} ${Object.keys(request[2]).join()}`;
        expectError(await send(admin.cookie, request), 400, 'CATALOG_VALIDATION_FAILED', label);
      }

      expect(await stateOf(tenant)).toEqual(before);
    }, 120_000);
  });

  it('a `team` in the body is refused with CATALOG_VALIDATION_FAILED and changes nothing (7.1)', async () => {
    const tenant = await newTenant();
    const { tenantId, admin, member } = tenant;
    await systemWrite(tenantId, '_team', 'platform', {});
    await systemWrite(tenantId, '_team', 'security', {});
    // In one of the two teams, so that a removal from it would change something.
    await ok(admin.cookie, 'POST', `${TEAMS}/security/members`, { user: member.email });
    const user = member.email;

    const wrong: unknown[] = [];
    for (const [method, url, body] of [
      ['POST', MEMBERS, { user, team: 'platform' }],
      ['POST', REMOVE, { user, team: 'security' }],
      ['PUT', PAYMENTS, { title: 'New title', expectedVersion: 1, team: 'platform' }],
      ['POST', MEMBERS, { user, team: 'payments' }],
      ['DELETE', PAYMENTS, { team: 'platform' }],
    ] as const) {
      const before = await stateOf(tenant);
      const { status, json } = await send(admin.cookie, [method, url, body]);
      const changed = JSON.stringify(await stateOf(tenant)) !== JSON.stringify(before);
      if (status !== 400 || json['code'] !== 'CATALOG_VALIDATION_FAILED' || changed) {
        const teams = await teamsOf(tenant, member);
        wrong.push({
          method,
          url,
          team: body.team,
          status,
          changed,
          answered: json['identifier'],
          teams,
        });
      }
    }
    expect(wrong).toEqual([]);
  }, 120_000);

  it('Writing the membership through the entity routes (7.2)', async () => {
    const tenant = await newTenant();
    const { tenantId, admin, member } = tenant;
    const before = await stateOf(tenant);
    const person = `/v1/blueprints/_user/entities/${member.email}`;
    const team = '/v1/blueprints/_team/entities/payments';
    const teams = { relations: { teams: ['payments'] } };
    const observed = { properties: {}, observedGeneration: 1, source: 'monitor' };
    const writes: readonly Request[] = [
      ['PUT', person, { title: 'Taken', mode: 'merge', spec: teams }],
      ['PUT', person, { title: 'Taken', mode: 'replace', spec: teams }],
      ['PUT', `${person}/status`, observed],
      ['DELETE', person],
      [
        'POST',
        '/v1/blueprints/_user/entities',
        { identifier: `new-${member.email}`, title: 'New', spec: teams },
      ],
      ['POST', '/v1/blueprints/_team/entities', { identifier: 'platform', title: 'Platform' }],
      ['PUT', team, { title: 'Taken', mode: 'merge' }],
      ['PUT', `${team}/status`, observed],
      ['DELETE', team],
      ['DELETE', `${team}?detachReferences=true`],
    ];

    for (const write of writes) {
      const label = `${write[0]} ${write[1].replace(member.email, '{user}')}`;
      const asAdmin = await send(admin.cookie, write);
      expectError(asAdmin, 403, 'CATALOG_RESERVED_IDENTIFIER', label);
      expect((await send(member.cookie, write)).status, `${label}, a member`).toBe(403);
    }
    expect(await stateOf(tenant)).toEqual(before);

    // A moderator of both blueprints may write the entities of any other one.
    await systemWrite(tenantId, '_user', member.email, {
      moderatedBlueprints: ['_user', '_team'],
    });
    const asModerated = await stateOf(tenant);
    for (const write of writes) {
      const label = `${write[0]} ${write[1].replace(member.email, '{user}')}`;
      expect((await send(member.cookie, write)).status, `${label}, a moderator`).toBe(403);
    }
    expect(await stateOf(tenant)).toEqual(asModerated);

    // The only way.
    await ok(admin.cookie, 'POST', MEMBERS, { user: member.email });
    expect(await teamsOf(tenant, member)).toEqual(['payments']);
  }, 120_000);

  it('Access follows the membership, and My teams (5.4)', async () => {
    const tenant = await newTenant();
    const { tenantId, admin, member } = tenant;
    await systemWrite(tenantId, '_team', 'platform', {});
    await ok(admin.cookie, 'POST', '/v1/blueprints', {
      identifier: 'service',
      title: { en: 'Service' },
      schema: { properties: {}, required: [] },
      relations: { ownerTeam: { title: { en: 'Owner' }, target: '_team', many: false } },
    });
    for (const [identifier, relations] of [
      ['checkout', { ownerTeam: 'payments' }],
      ['cluster', { ownerTeam: 'platform' }],
      ['nobodys', {}],
    ] as const) {
      const entity = { identifier, title: identifier, spec: { relations } };
      await ok(admin.cookie, 'POST', SERVICES, entity);
    }

    // The same session from start to end: no new sign-in.
    const edit = (identifier: string) =>
      send(member.cookie, [
        'PUT',
        `${SERVICES}/${identifier}`,
        { title: `Edited ${randomUUID()}`, mode: 'merge' },
      ]);
    const myTeams = { context: 'userTeams', property: '$identifier' };
    const mine = async () => {
      const { json } = await ok(member.cookie, 'POST', `${SERVICES}/search`, {
        query: {
          combinator: 'and',
          rules: [{ property: '$team', operator: 'in', value: myTeams }],
        },
      });
      return (json['items'] as { identifier: string }[]).map(({ identifier }) => identifier);
    };

    expectError(await edit('checkout'), 403, 'AUTH_FORBIDDEN');
    expect(await mine()).toEqual([]);

    await ok(admin.cookie, 'POST', MEMBERS, { user: member.email });
    expect((await edit('checkout')).status).toBe(200);
    expect(await mine()).toEqual(['checkout']);
    expectError(await edit('cluster'), 403, 'AUTH_FORBIDDEN', 'of another team');

    await ok(admin.cookie, 'POST', REMOVE, { user: member.email });
    expectError(await edit('checkout'), 403, 'AUTH_FORBIDDEN', 'after they are removed');
    expect(await mine()).toEqual([]);
  }, 120_000);

  it('No error repeats a name, an email, a title, a description or a malformed identifier (7.4)', async () => {
    const { tenantId, admin, member } = await newTenant();
    const marker = `marker-${randomUUID()}`;
    const user = `${marker}@example.test`;
    const texts = { title: `Title ${marker}`, description: `Description ${marker}` };
    const malformed = `not one ${marker}`;
    // With nothing to encode: a path with `%` is a 404 before the router (002 Q74).
    const hostile = `${TEAMS}/not~one~${marker}`;
    const update = { ...texts, expectedVersion: 1 };
    await systemWrite(tenantId, '_user', user, { status: 'Disabled' });
    await ok(admin.cookie, 'POST', TEAMS, { identifier: 'platform', ...texts });

    const invalid = 'CATALOG_VALIDATION_FAILED';
    for (const [cookie, code, ...request] of [
      [admin.cookie, 'CATALOG_ALREADY_EXISTS', 'POST', TEAMS, { identifier: 'payments', ...texts }],
      [member.cookie, 'AUTH_FORBIDDEN', 'POST', TEAMS, { identifier: 'new', ...texts }],
      [admin.cookie, invalid, 'POST', TEAMS, { identifier: malformed, ...texts }],
      [admin.cookie, invalid, 'POST', TEAMS, { identifier: 'new', title: marker.repeat(10) }],
      [admin.cookie, invalid, 'POST', TEAMS, { identifier: 'new', ...texts, [marker]: 1 }],
      [
        admin.cookie,
        'CATALOG_VERSION_CONFLICT',
        'PUT',
        PAYMENTS,
        { ...update, expectedVersion: 9 },
      ],
      [admin.cookie, 'CATALOG_NOT_FOUND', 'PUT', `${TEAMS}/missing`, update],
      [admin.cookie, invalid, 'PUT', PAYMENTS, { ...update, description: marker.repeat(20) }],
      [admin.cookie, invalid, 'PUT', hostile, update],
      [admin.cookie, invalid, 'POST', MEMBERS, { user }],
      [admin.cookie, invalid, 'POST', MEMBERS, { user: malformed }],
      [admin.cookie, invalid, 'POST', `${hostile}/members`, { user }],
      [admin.cookie, 'CATALOG_NOT_FOUND', 'POST', MEMBERS, { user: `nobody-${user}` }],
      [admin.cookie, 'CATALOG_NOT_FOUND', 'POST', REMOVE, { user: `nobody-${user}` }],
      [admin.cookie, invalid, 'POST', `${hostile}/members/remove`, { user }],
      [admin.cookie, invalid, 'DELETE', hostile],
    ] as const) {
      const answer = await send(cookie, request);
      expect(answer.json['code'], `${request[0]} ${request[1]}: ${answer.body}`).toBe(code);
      expect(answer.body).not.toContain(marker);
      expect(JSON.stringify(answer.headers), 'no address').not.toContain(marker);
    }

    // And the database: at the largest version the next one is out of range.
    const maxVersion = 2_147_483_647;
    await withTenantTransaction(pools.appPool, { tenantId }, (client) =>
      client.query('update catalog_entity set version = $1 where tenant_id = $2', [
        maxVersion,
        tenantId,
      ]),
    );
    const failed = await send(admin.cookie, [
      'PUT',
      PAYMENTS,
      { ...update, expectedVersion: maxVersion },
    ]);
    expect(failed.status, failed.body).toBe(500);
    expect(failed.body).not.toContain(marker);
  }, 120_000);
});
