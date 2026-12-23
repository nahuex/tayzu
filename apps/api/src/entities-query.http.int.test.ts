/**
 * `POST /v1/blueprints/{blueprint}/entities/search` over HTTP (005 tasks 6.5 and 7.3, design D5, spec
 * catalog-query): the statuses, the guards that every route has, and an entity called `search`,
 * whose own address is the same path with other methods. A foreign tenant is in
 * `cross-tenant.http.int.test.ts`.
 *
 * No new production symbol is expected: `createApp` mounts the operation.
 */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  bootstrapTestTenant,
  testAppPool,
} from '../../../packages/auth/src/__fixtures__/admin-user.js';
import { TEST_PASSWORD, TEST_SECRET } from '../../../packages/auth/src/__fixtures__/test-secret.js';
import { csrfHeaders } from './__fixtures__/csrf.js';
import { enrolledAdminSession } from './__fixtures__/fresh-mfa.js';
import { harnessPools } from './__fixtures__/pools.js';
import { createApp, type App } from './server.js';

const ORIGIN = 'https://app.tayzu.test';
const ENTITIES = '/v1/blueprints/service/entities';
const SEARCH = `${ENTITIES}/search`;
const QUERY = {
  combinator: 'and',
  rules: [{ property: 'tier', operator: '=', value: 'critical' }],
};

/** Text of the caller, which no error may repeat. */
const MARKER = 'caller-marker';

interface Answer {
  readonly status: number;
  readonly headers: Record<string, unknown>;
  readonly body: string;
}

interface Page {
  readonly items: readonly { readonly identifier: string }[];
  readonly cursor?: string;
}

function randomIp(): string {
  const octet = (): string => randomInt(1, 255).toString(10);
  return `10.${octet()}.${octet()}.${octet()}`;
}

const json = (answer: Answer): unknown => JSON.parse(answer.body);
const identifiers = (answer: Answer): string[] =>
  (json(answer) as Page).items.map(({ identifier }) => identifier);

function expectError(answer: Answer, status: number, code: string): unknown {
  expect(answer.status, answer.body).toBe(status);
  const body = json(answer) as { data?: unknown };
  expect(body).toMatchObject({ code, status });
  expect(answer.body).not.toContain(MARKER);
  return body.data;
}

async function startApp(rateLimit?: { max: number; timeWindowMs: number }): Promise<App> {
  return createApp({
    ...(await harnessPools()),
    authSecret: TEST_SECRET,
    cerbosAddress: 'localhost:3593',
    allowedOrigins: [ORIGIN],
    ...(rateLimit && { rateLimit }),
  });
}

/** Sends `body` as JSON; without a cookie there is no session. `headers` wins. */
async function send(
  { app }: App,
  cookie: string | undefined,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  body?: object | string,
  headers: Record<string, string> = csrfHeaders(method),
): Promise<Answer> {
  const response = await app.inject({
    method,
    url,
    headers: {
      ...(cookie === undefined ? {} : { cookie }),
      origin: ORIGIN,
      'x-forwarded-for': randomIp(),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    ...(body === undefined
      ? {}
      : { payload: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
  return { status: response.statusCode, headers: response.headers, body: response.body };
}

/** The cookie of the administrator of a new organization. */
async function newAdmin(app: App): Promise<string> {
  const suffix = randomUUID();
  const tenant = await bootstrapTestTenant(app.auth, {
    pool: testAppPool(),
    name: 'Query Admin',
    email: `query-${suffix}@example.test`,
    password: TEST_PASSWORD,
    organizationName: `Query ${suffix}`,
    organizationSlug: `query-${suffix}`,
    ip: randomIp(),
  });
  return (await enrolledAdminSession(app, tenant, { password: TEST_PASSWORD, origin: ORIGIN }))
    .cookie;
}

describe('POST /v1/blueprints/{blueprint}/entities/search', () => {
  let app: App;
  let cookie: string;

  async function ok(
    ...request: [method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: object]
  ) {
    const answer = await send(app, cookie, ...request);
    expect(answer.status, `${request[0]} ${request[1]}: ${answer.body}`).toBe(200);
    return answer;
  }

  beforeAll(async () => {
    app = await startApp();
    cookie = await newAdmin(app);
    await ok('POST', '/v1/blueprints', {
      identifier: 'service',
      title: { en: 'Service' },
      schema: { properties: { tier: { type: 'string', title: { en: 'Tier' } } }, required: [] },
    });
    for (const [identifier, tier] of [
      ['a', 'critical'],
      ['b', 'low'],
      ['c', 'critical'],
      ['d', 'critical'],
    ] as const) {
      await ok('POST', ENTITIES, { identifier, title: identifier, spec: { properties: { tier } } });
    }
  }, 120_000);

  afterAll(async () => {
    await app.close();
  }, 60_000);

  it('answers 200 with the pages of the filter, and without one with the list', async () => {
    const first = await ok('POST', SEARCH, {
      query: QUERY,
      sort: 'title',
      order: 'desc',
      pageSize: 2,
    });
    expect(identifiers(first)).toEqual(['d', 'c']);

    const { cursor } = json(first) as Page;
    const next = { query: QUERY, sort: 'title', order: 'desc', pageSize: 2, cursor };
    expect(identifiers(await ok('POST', SEARCH, next))).toEqual(['a']);
    expect(json(await ok('POST', SEARCH, {}))).toEqual(json(await ok('GET', ENTITIES)));
  });

  it('is refused without a session, before anything else', async () => {
    for (const body of [{ query: QUERY }, { query: {} }]) {
      expectError(
        await send(app, undefined, 'POST', SEARCH, body),
        401,
        'CATALOG_CONTEXT_REQUIRED',
      );
    }
  });

  it('is refused without the CSRF header', async () => {
    const wrong: Record<string, string>[] = [{}, { 'x-csrf-token': 'other' }];
    for (const headers of wrong) {
      const answer = await send(app, cookie, 'POST', SEARCH, { query: QUERY }, headers);
      expect(answer.status, answer.body).toBe(403);
      expect(answer.body).not.toContain('"items"');
    }
  });

  it('an invalid input is 400 CATALOG_VALIDATION_FAILED, and repeats nothing', async () => {
    const rules = (...list: object[]) => ({ query: { combinator: 'and', rules: list } });
    for (const [name, body] of [
      ['an unknown field', { query: QUERY, [MARKER]: 1 }],
      ['an unknown property', rules({ property: MARKER, operator: '=', value: 'x' })],
      ['a value of another type', rules({ property: 'tier', operator: '=', value: [MARKER] })],
      ['an unsafe key', { query: { ...QUERY, constructor: { [MARKER]: 1 } } }],
      ['a filter that is text', { query: MARKER }],
      ['a zone', { query: QUERY, timeZone: MARKER }],
      ['a cursor', { query: QUERY, cursor: MARKER }],
      ['a sort', { query: QUERY, sort: MARKER }],
    ] as const) {
      const answer = await send(app, cookie, 'POST', SEARCH, body);
      expect(answer.status, `${name}: ${answer.body}`).toBe(400);
      expectError(answer, 400, 'CATALOG_VALIDATION_FAILED');
    }

    // `JSON.stringify` drops this key. The server may refuse it before the operation.
    const unsafe = await send(
      app,
      cookie,
      'POST',
      SEARCH,
      `{"query":{"__proto__":{"${MARKER}":1}}}`,
    );
    expect(unsafe.status, unsafe.body).toBe(400);
    expect(unsafe.body).not.toContain(MARKER);
  });

  it('a blueprint that does not exist is 404 CATALOG_NOT_FOUND', async () => {
    const url = '/v1/blueprints/missing/entities/search';
    expectError(await send(app, cookie, 'POST', url, { query: QUERY }), 404, 'CATALOG_NOT_FOUND');
  });

  it('a filter over a limit is 422 CATALOG_LIMIT_EXCEEDED, and a body over the limit 413', async () => {
    const query = (length: number) => ({
      query: {
        combinator: 'and',
        rules: [{ property: 'tier', operator: '=', value: 'x'.repeat(length) }],
      },
    });

    const answer = await send(app, cookie, 'POST', SEARCH, query(16 * 1024));
    expect(expectError(answer, 422, 'CATALOG_LIMIT_EXCEEDED')).toMatchObject({
      details: { limit: 'filter.maxBytes' },
    });
    expect((await send(app, cookie, 'POST', SEARCH, query(1024 * 1024))).status).toBe(413);
  });

  it('an entity called `search` is still read, changed and deleted', async () => {
    const entity = (title: string) => ({ title, spec: { properties: { tier: 'critical' } } });
    const read = async () => json(await ok('GET', SEARCH));

    await ok('POST', ENTITIES, { identifier: 'search', ...entity('One') });
    expect(await read()).toMatchObject({ identifier: 'search', title: 'One' });
    await ok('PUT', SEARCH, { ...entity('Two'), mode: 'replace' });
    expect(await read()).toMatchObject({ identifier: 'search', title: 'Two' });
    expect(identifiers(await ok('POST', SEARCH, { query: QUERY }))).toEqual([
      'a',
      'c',
      'd',
      'search',
    ]);

    await ok('DELETE', SEARCH);
    expectError(await send(app, cookie, 'GET', SEARCH), 404, 'CATALOG_NOT_FOUND');
    expect(identifiers(await ok('POST', SEARCH, { query: QUERY }))).toEqual(['a', 'c', 'd']);
  });
});

describe('the shared rate limit', () => {
  const MAX_REQUESTS = 4;
  let app: App;

  beforeAll(async () => {
    app = await startApp({ max: MAX_REQUESTS, timeWindowMs: 60_000 });
  }, 60_000);

  afterAll(async () => {
    await app.close();
  }, 60_000);

  it('a search spends the same budget as every other request of its caller', async () => {
    const limited = await newAdmin(app);
    const other = await newAdmin(app);
    const search = (cookie: string) => send(app, cookie, 'POST', SEARCH, { query: QUERY });

    // The organization has no blueprint, so each search within the budget is a 404.
    for (let count = 0; count < MAX_REQUESTS / 2; count += 1) {
      expectError(await search(limited), 404, 'CATALOG_NOT_FOUND');
      expect((await send(app, limited, 'GET', '/v1/blueprints')).status).toBe(200);
    }

    const over = await search(limited);
    expectError(over, 429, 'AUTH_RATE_LIMITED');
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
    expectError(await search(other), 404, 'CATALOG_NOT_FOUND');
  }, 120_000);
});
