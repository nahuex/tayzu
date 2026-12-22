/**
 * The ten operations of 047-catalog-ui-customization over HTTP (task 9.1; design D4 to D7;
 * spec catalog-ui-customization): the status and the body of each success and of each error,
 * through the real app, PostgreSQL and Cerbos. A foreign tenant is in
 * `cross-tenant.http.int.test.ts`.
 *
 * No new production symbol is expected: `createApp` mounts the operations.
 */
import { randomInt, randomUUID } from 'node:crypto';

import { withTenantTransaction } from '@tayzu/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  bootstrapTestTenant,
  createAdminUser,
  signInAdminUser,
  testAppPool,
  type BootstrappedTenant,
} from '../../../packages/auth/src/__fixtures__/admin-user.js';
import { TEST_PASSWORD, TEST_SECRET } from '../../../packages/auth/src/__fixtures__/test-secret.js';
import { csrfHeaders } from './__fixtures__/csrf.js';
import { enrolledAdminSession } from './__fixtures__/fresh-mfa.js';
import { harnessPools, type HarnessPools } from './__fixtures__/pools.js';
import { createApp, type App } from './server.js';

const ORIGIN = 'https://app.tayzu.test';
const LAYOUT_URL = '/v1/blueprints/service/layout';
const VIEWS_URL = '/v1/blueprints/service/views';
const APPEARANCE_URL = '/v1/appearance';

/** Text of the caller, which no error may repeat. */
const MARKER = 'caller-marker';

const LAYOUT = {
  table: {
    columns: [
      { id: 'identifier', hidden: false },
      { id: 'title', hidden: true },
    ],
    sort: { field: 'title', order: 'desc' },
  },
  details: { hideEmpty: true },
};
const RESOLVED_LAYOUT = {
  table: {
    columns: [
      ...LAYOUT.table.columns,
      { id: 'property:tier', hidden: false },
      { id: 'updatedAt', hidden: false },
    ],
    sort: LAYOUT.table.sort,
  },
  details: { properties: [{ id: 'property:tier', hidden: false }], hideEmpty: true },
};
const CONFIG = { formatVersion: 1, sort: { field: 'updatedAt', order: 'asc' }, pageSize: 25 };
const APPEARANCE = {
  displayName: 'Acme',
  icon: 'rocket',
  banner: { text: { en: 'Read https://example.com' }, level: 'warning' },
};

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
type Body = Record<string, unknown>;

interface Answer {
  readonly status: number;
  readonly contentType: unknown;
  readonly body: string;
}

interface ErrorBody {
  readonly code: string;
  readonly status: number;
  readonly data?: { readonly details?: unknown };
}

/** `cookie` is the session of an administrator; `memberCookie` of a member of the same tenant. */
interface Tenant extends BootstrappedTenant {
  readonly memberCookie: string;
}

function view(name: string, overrides: Body = {}): Body {
  return { visibility: 'personal', name, config: CONFIG, ...overrides };
}

function change(overrides: Body = {}): Body {
  return { name: 'Renamed', config: CONFIG, expectedVersion: 1, ...overrides };
}

function randomIp(): string {
  const octet = (): string => randomInt(1, 255).toString(10);
  return `10.${octet()}.${octet()}.${octet()}`;
}

function json(answer: Answer): Record<string, unknown> {
  return JSON.parse(answer.body) as Record<string, unknown>;
}

function expectError(answer: Answer, status: number, code: string): ErrorBody {
  expect(answer.status, answer.body).toBe(status);
  const body = json(answer) as unknown as ErrorBody;
  expect(body).toMatchObject({ code, status });
  expect(answer.body).not.toContain(MARKER);
  return body;
}

describe('the customization operations over HTTP (047 task 9.1)', () => {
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

  /** Sends `body` as JSON; a string is sent as it is. Without a cookie there is no session. */
  async function send(
    cookie: string | undefined,
    method: Method,
    url: string,
    body?: Body | string,
  ): Promise<Answer> {
    const response = await app.app.inject({
      method,
      url,
      headers: {
        ...(cookie === undefined ? {} : { cookie }),
        origin: ORIGIN,
        'x-forwarded-for': randomIp(),
        ...csrfHeaders(method),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined
        ? {}
        : { payload: typeof body === 'string' ? body : JSON.stringify(body) }),
    });
    return {
      status: response.statusCode,
      contentType: response.headers['content-type'],
      body: response.body,
    };
  }

  async function ok(...request: Parameters<typeof send>): Promise<Answer> {
    const answer = await send(...request);
    expect(answer.status, `${request[1]} ${request[2]}: ${answer.body}`).toBe(200);
    return answer;
  }

  /** An administrator and a member of a new organization that has the blueprint `service`. */
  async function newTenant(): Promise<Tenant> {
    const suffix = randomUUID();
    const tenant = await bootstrapTestTenant(app.auth, {
      pool: testAppPool(),
      name: 'Customization Admin',
      email: `customization-${suffix}@example.test`,
      password: TEST_PASSWORD,
      organizationName: `Customization ${suffix}`,
      organizationSlug: `customization-${suffix}`,
      ip: randomIp(),
    });
    const admin = await enrolledAdminSession(app, tenant, {
      password: TEST_PASSWORD,
      origin: ORIGIN,
    });
    const created = await createAdminUser(app.auth, {
      name: 'Customization Member',
      email: `customization-member-${suffix}@example.test`,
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
    const member = await signInAdminUser(app.auth, {
      email: created.email,
      password: TEST_PASSWORD,
      ip: randomIp(),
    });
    await ok(admin.cookie, 'POST', '/v1/blueprints', {
      identifier: 'service',
      title: { en: 'Service' },
      schema: { properties: { tier: { type: 'string', title: { en: 'Tier' } } }, required: [] },
    });
    return { ...admin, memberCookie: member.cookie };
  }

  async function createView(cookie: string, body: Body): Promise<{ id: string; url: string }> {
    const id = String(json(await ok(cookie, 'POST', VIEWS_URL, body))['id']);
    return { id, url: `/v1/views/${id}` };
  }

  it('each operation answers 200 with its body, and 401 without a session', async () => {
    const { cookie, memberCookie } = await newTenant();
    /** The answer with the session, after the same request without one is refused. */
    async function step(method: Method, url: string, body?: Body): Promise<Answer> {
      expectError(await send(undefined, method, url, body), 401, 'CATALOG_CONTEXT_REQUIRED');
      return ok(cookie, method, url, body);
    }
    /** A deletion answers with no body, like the deletion of an entity. */
    async function deletion(url: string): Promise<void> {
      expect((await step('DELETE', url)).body).toBe('');
    }

    const noLayout = { layout: null, version: null, canUpdate: true };
    expect(json(await step('GET', LAYOUT_URL))).toEqual(noLayout);
    const layout = { layout: RESOLVED_LAYOUT, version: 1, canUpdate: true };
    expect(json(await step('PUT', LAYOUT_URL, { layout: LAYOUT }))).toEqual(layout);
    // Every user of the tenant sees it.
    expect(json(await ok(memberCookie, 'GET', LAYOUT_URL))).toEqual({
      ...layout,
      canUpdate: false,
    });
    await deletion(LAYOUT_URL);
    expect(json(await ok(cookie, 'GET', LAYOUT_URL))).toEqual(noLayout);

    const created = json(await step('POST', VIEWS_URL, view('Everyone', { visibility: 'shared' })));
    expect(created).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
      blueprint: 'service',
      visibility: 'shared',
      name: 'Everyone',
      config: CONFIG,
      version: 1,
      createdAt: expect.stringMatching(/Z$/) as string,
      updatedAt: expect.stringMatching(/Z$/) as string,
      canUpdate: true,
    });
    const url = `/v1/views/${String(created['id'])}`;
    expect(json(await step('GET', url))).toEqual(created);
    expect(json(await step('GET', VIEWS_URL))).toEqual({ items: [created] });
    expect(json(await ok(memberCookie, 'GET', VIEWS_URL))).toEqual({
      items: [{ ...created, canUpdate: false }],
    });
    expect(json(await step('PUT', url, change()))).toEqual({
      ...created,
      name: 'Renamed',
      version: 2,
      updatedAt: expect.stringMatching(/Z$/) as string,
    });
    await deletion(url);
    expect(json(await ok(cookie, 'GET', VIEWS_URL))).toEqual({ items: [] });

    expect(json(await step('GET', APPEARANCE_URL))).toEqual({ version: null, canUpdate: true });
    const appearance = { ...APPEARANCE, version: 1, canUpdate: true };
    expect(json(await step('PUT', APPEARANCE_URL, APPEARANCE))).toEqual(appearance);
    expect(json(await ok(memberCookie, 'GET', APPEARANCE_URL))).toEqual({
      ...appearance,
      canUpdate: false,
    });
  }, 120_000);

  it('an invalid input is 400 CATALOG_VALIDATION_FAILED and changes nothing', async () => {
    const { cookie } = await newTenant();
    await ok(cookie, 'PUT', LAYOUT_URL, { layout: LAYOUT });
    await ok(cookie, 'PUT', APPEARANCE_URL, APPEARANCE);
    const { url } = await createView(cookie, view('Mine'));
    const state = async () => [
      await ok(cookie, 'GET', LAYOUT_URL),
      await ok(cookie, 'GET', VIEWS_URL),
      await ok(cookie, 'GET', APPEARANCE_URL),
    ];
    const before = await state();

    const layout = (value: unknown): Body => ({ layout: value, expectedVersion: 1 });
    const appearance = (value: Body): Body => ({ ...APPEARANCE, expectedVersion: 1, ...value });
    const banner = (value: Body): Body =>
      appearance({ banner: { ...APPEARANCE.banner, ...value } });
    const cases: [string, Method, string, Body?][] = [
      ['layout: an unknown field', 'PUT', LAYOUT_URL, layout({ [MARKER]: 1 })],
      ['layout: an unknown nested field', 'PUT', LAYOUT_URL, layout({ table: { [MARKER]: 1 } })],
      ['layout: an unsafe key', 'PUT', LAYOUT_URL, layout({ constructor: { [MARKER]: 1 } })],
      ['layout: not an object', 'PUT', LAYOUT_URL, layout(MARKER)],
      ['layout: missing', 'PUT', LAYOUT_URL, { expectedVersion: 1 }],
      ['layout: a version that is text', 'PUT', LAYOUT_URL, { layout: {}, expectedVersion: '1' }],
      [
        'layout: a column the blueprint does not have',
        'PUT',
        LAYOUT_URL,
        layout({ table: { columns: [{ id: `property:${MARKER}`, hidden: false }] } }),
      ],
      ['view: an empty name', 'POST', VIEWS_URL, view(' ')],
      ['view: an unknown visibility', 'POST', VIEWS_URL, view('New', { visibility: MARKER })],
      [
        'view: an unknown field of the config',
        'POST',
        VIEWS_URL,
        view('New', { config: { ...CONFIG, [MARKER]: 1 } }),
      ],
      [
        'view: an unsafe key',
        'POST',
        VIEWS_URL,
        view('New', { config: { ...CONFIG, prototype: { [MARKER]: 1 } } }),
      ],
      ['view: no config', 'POST', VIEWS_URL, view('New', { config: undefined })],
      ['view update: no version', 'PUT', url, change({ expectedVersion: undefined })],
      [
        'view update: an unknown field of the config',
        'PUT',
        url,
        change({ config: { ...CONFIG, [MARKER]: 1 } }),
      ],
      [
        'view update: an unsafe key',
        'PUT',
        url,
        change({ config: { ...CONFIG, constructor: { [MARKER]: 1 } } }),
      ],
      ['view: an id that is not a UUID, read', 'GET', `/v1/views/${MARKER}`],
      ['view: an id that is not a UUID, changed', 'PUT', `/v1/views/${MARKER}`, change()],
      ['view: an id that is not a UUID, deleted', 'DELETE', `/v1/views/${MARKER}`],
      ['appearance: an unknown field', 'PUT', APPEARANCE_URL, appearance({ [MARKER]: 1 })],
      ['appearance: an unsafe key', 'PUT', APPEARANCE_URL, appearance({ constructor: MARKER })],
      ['appearance: an empty name', 'PUT', APPEARANCE_URL, appearance({ displayName: '' })],
      ['appearance: a banner field', 'PUT', APPEARANCE_URL, banner({ [MARKER]: 1 })],
      ['appearance: a banner level', 'PUT', APPEARANCE_URL, banner({ level: MARKER })],
      ['appearance: a banner end', 'PUT', APPEARANCE_URL, banner({ endsAt: '2099-01-01' })],
    ];
    for (const [label, method, target, body] of cases) {
      const answer = await send(cookie, method, target, body);
      expect(answer.status, `${label}: ${answer.body}`).toBe(400);
      expectError(answer, 400, 'CATALOG_VALIDATION_FAILED');
    }

    // `JSON.stringify` drops this key, so it is written by hand. The server may refuse it
    // before the operation, so only the status is known.
    const unsafe = `{"__proto__":{"${MARKER}":1}}`;
    for (const [method, target, text] of [
      ['PUT', LAYOUT_URL, `{"layout":${unsafe},"expectedVersion":1}`],
      ['POST', VIEWS_URL, `{"visibility":"personal","name":"New","config":${unsafe}}`],
      ['PUT', url, `{"name":"New","config":${unsafe},"expectedVersion":1}`],
      ['PUT', APPEARANCE_URL, `{"expectedVersion":1,"banner":${unsafe}}`],
    ] as const) {
      const answer = await send(cookie, method, target, text);
      expect(answer.status, `${method} ${target}: ${answer.body}`).toBe(400);
      expect(answer.body).not.toContain(MARKER);
    }

    expect(await state()).toEqual(before);
  }, 120_000);

  it('an input over a limit is 422 CATALOG_LIMIT_EXCEEDED, and over the body size 413', async () => {
    const { cookie } = await newTenant();
    const column = (id: string) => ({ id, hidden: false });
    const long = { columns: [column(`property:${'x'.repeat(65 * 1024)}`)] };
    const many = {
      columns: Array.from({ length: 257 }, (_, index) => column(`property:p${String(index)}`)),
    };
    const longBanner = { text: { en: 'x'.repeat(9 * 1024) }, level: 'info' };
    for (const [method, url, body, limit] of [
      ['PUT', LAYOUT_URL, { layout: { table: long } }, 'layout.maxBytes'],
      ['PUT', LAYOUT_URL, { layout: { table: many } }, 'layout.maxItems'],
      ['POST', VIEWS_URL, view('New', { config: { ...CONFIG, ...long } }), 'layout.maxBytes'],
      [
        'POST',
        VIEWS_URL,
        view('New', { config: { ...CONFIG, pageSize: 501 } }),
        'pagination.maxPageSize',
      ],
      [
        'PUT',
        `/v1/views/${randomUUID()}`,
        change({ config: { ...CONFIG, ...long } }),
        'layout.maxBytes',
      ],
      ['PUT', APPEARANCE_URL, { banner: longBanner }, 'appearance.maxBytes'],
    ] as const) {
      const error = expectError(
        await send(cookie, method, url, body),
        422,
        'CATALOG_LIMIT_EXCEEDED',
      );
      expect(error.data?.details, `${method} ${url}`).toEqual({ limit });
    }

    const huge = 'x'.repeat(1024 * 1024);
    for (const [method, url, body] of [
      ['PUT', LAYOUT_URL, { layout: { [huge]: 1 } }],
      ['POST', VIEWS_URL, view(huge)],
      ['PUT', APPEARANCE_URL, { displayName: huge }],
    ] as const) {
      expect((await send(cookie, method, url, body)).status, `${method} ${url}`).toBe(413);
    }
    expect(json(await ok(cookie, 'GET', VIEWS_URL))).toEqual({ items: [] });
  }, 120_000);

  it('The limit of views is 422 CATALOG_LIMIT_EXCEEDED', async () => {
    const { cookie, organizationId: tenantId, userId } = await newTenant();
    await withTenantTransaction(pools.appPool, { tenantId }, (client) =>
      client.query(
        `insert into catalog_saved_view
           (id, tenant_id, blueprint_id, owner_type, owner_id, name, config, version,
            created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
         select gen_random_uuid(), b.tenant_id, b.id, 'user', $2, 'seed-' || n,
                '{"formatVersion":1}'::jsonb, 1, now(), 'user', $2, now(), 'user', $2
           from catalog_blueprint b, generate_series(1, 50) as n
          where b.tenant_id = $1 and b.identifier = 'service'`,
        [tenantId, userId],
      ),
    );

    const error = expectError(
      await send(cookie, 'POST', VIEWS_URL, view('One more')),
      422,
      'CATALOG_LIMIT_EXCEEDED',
    );

    expect(error.data?.details).toEqual({ limit: 'savedViews.maxPersonalPerBlueprint' });
    expect(json(await ok(cookie, 'GET', VIEWS_URL))['items']).toHaveLength(50);
  }, 120_000);

  it('a member is refused each shared change with 403 AUTH_FORBIDDEN, and nothing changes', async () => {
    const { cookie, memberCookie } = await newTenant();
    await ok(cookie, 'PUT', LAYOUT_URL, { layout: LAYOUT });
    await ok(cookie, 'PUT', APPEARANCE_URL, APPEARANCE);
    const { url } = await createView(cookie, view('Everyone', { visibility: 'shared' }));
    const urls = [LAYOUT_URL, VIEWS_URL, APPEARANCE_URL];
    const state = () => Promise.all(urls.map((target) => ok(cookie, 'GET', target)));
    const before = await state();

    for (const [method, target, body] of [
      ['PUT', LAYOUT_URL, { layout: {}, expectedVersion: 1 }],
      ['DELETE', LAYOUT_URL, undefined],
      ['POST', VIEWS_URL, view('Shared', { visibility: 'shared' })],
      ['PUT', url, change()],
      ['DELETE', url, undefined],
      ['PUT', APPEARANCE_URL, { displayName: 'Other', expectedVersion: 1 }],
    ] as const) {
      expectError(await send(memberCookie, method, target, body), 403, 'AUTH_FORBIDDEN');
    }

    expect(await state()).toEqual(before);
  }, 120_000);

  it('a blueprint that does not exist is 404 CATALOG_NOT_FOUND', async () => {
    const { cookie } = await newTenant();
    for (const [method, url, body] of [
      ['GET', '/v1/blueprints/missing/layout', undefined],
      ['PUT', '/v1/blueprints/missing/layout', { layout: {} }],
      ['DELETE', '/v1/blueprints/missing/layout', undefined],
      ['GET', '/v1/blueprints/missing/views', undefined],
      ['POST', '/v1/blueprints/missing/views', view('New')],
    ] as const) {
      expectError(await send(cookie, method, url, body), 404, 'CATALOG_NOT_FOUND');
    }
  }, 120_000);

  it('A personal view of another user is not found, byte for byte like a missing one', async () => {
    const { cookie, memberCookie } = await newTenant();
    const mine = await createView(memberCookie, view('Mine'));

    // The other user is an administrator.
    for (const [method, body] of [
      ['GET', undefined],
      ['PUT', change()],
      ['PUT', change({ expectedVersion: 9 })],
      ['DELETE', undefined],
    ] as const) {
      const missing = await send(cookie, method, `/v1/views/${randomUUID()}`, body);
      expectError(missing, 404, 'CATALOG_NOT_FOUND');
      expect(await send(cookie, method, mine.url, body), method).toEqual(missing);
    }
    expect(json(await ok(cookie, 'GET', VIEWS_URL))).toEqual({ items: [] });

    expect(json(await ok(memberCookie, 'GET', mine.url))).toMatchObject({
      id: mine.id,
      name: 'Mine',
      version: 1,
    });
  }, 120_000);

  it('a change from another version is 409 CATALOG_VERSION_CONFLICT, and the first one stays', async () => {
    const { cookie } = await newTenant();
    const { url } = await createView(cookie, view('Mine'));
    await ok(cookie, 'PUT', LAYOUT_URL, { layout: LAYOUT });
    await ok(cookie, 'PUT', APPEARANCE_URL, APPEARANCE);
    await ok(cookie, 'PUT', url, change());
    const before = await Promise.all(
      [LAYOUT_URL, url, APPEARANCE_URL].map((target) => ok(cookie, 'GET', target)),
    );

    for (const [target, body] of [
      // With no version, a first write; there is one already.
      [LAYOUT_URL, { layout: {} }],
      [LAYOUT_URL, { layout: {}, expectedVersion: 9 }],
      [url, change({ name: 'Second' })],
      [APPEARANCE_URL, { displayName: 'Other' }],
      [APPEARANCE_URL, { displayName: 'Other', expectedVersion: 9 }],
    ] as const) {
      expectError(await send(cookie, 'PUT', target, body), 409, 'CATALOG_VERSION_CONFLICT');
    }

    expect(
      await Promise.all(
        [LAYOUT_URL, url, APPEARANCE_URL].map((target) => ok(cookie, 'GET', target)),
      ),
    ).toEqual(before);
  }, 120_000);

  it('a duplicate name is 409 CATALOG_ALREADY_EXISTS, for a new view and for a rename', async () => {
    const { cookie } = await newTenant();
    await createView(cookie, view(MARKER));
    const other = await createView(cookie, view('Other'));

    expectError(await send(cookie, 'POST', VIEWS_URL, view(MARKER)), 409, 'CATALOG_ALREADY_EXISTS');
    expectError(
      await send(cookie, 'PUT', other.url, change({ name: MARKER })),
      409,
      'CATALOG_ALREADY_EXISTS',
    );
  }, 120_000);
});
