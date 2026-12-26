/**
 * Task 7.7 of 004-integrations-sdk-core: how the API starts with all, none and a part of its
 * four variables of the GitHub App, and that it does not start with the private key (design D2, D6,
 * D11, Q13; scenario "Without the App" of `specs/integrations/spec.md`). It is the production start, `createAppFromEnv`, over the pools of the
 * harness. The rules of each variable are in `packages/integrations/src/adapters/github/config.test.ts`.
 */
import {
  answerOf,
  clientOf,
  ORIGIN,
  requestsFor,
  WEBHOOK_PATH,
} from './__fixtures__/integrations-app.js';
import { format } from 'node:util';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { TEST_SECRET } from '../../../packages/auth/src/__fixtures__/test-secret.js';
import {
  startGithubStub,
  type GithubStub,
} from '../../../packages/integrations/src/__fixtures__/github-stub.js';
import { harnessPools } from './__fixtures__/pools.js';

const state = vi.hoisted(() => ({ pools: new Map<string, object>() }));

vi.mock('@tayzu/db', async (importActual) => ({
  ...(await importActual<typeof import('@tayzu/db')>()),
  // The pools of the harness, which the application must not end.
  createPool: (url: string) =>
    new Proxy(state.pools.get(url.includes('tayzu_auth') ? 'auth' : 'app') ?? {}, {
      get(target, property) {
        if (property === 'end') return () => Promise.resolve();
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    }),
}));

import { createAppFromEnv } from './bootstrap.js';
import type { App } from './server.js';

const ENV = {
  DATABASE_URL: 'postgres://tayzu_app:pw@127.0.0.1:1/tayzu?sslmode=verify-full',
  AUTH_DATABASE_URL: 'postgres://tayzu_auth:pw@127.0.0.1:1/tayzu?sslmode=verify-full',
  BETTER_AUTH_SECRETS: `1:${TEST_SECRET}`,
  CERBOS_ADDRESS: 'localhost:3593',
  ALLOWED_ORIGINS: ORIGIN,
};
const NAMES = [
  'GITHUB_APP_SLUG',
  'GITHUB_APP_CLIENT_ID',
  'GITHUB_APP_CLIENT_SECRET',
  'GITHUB_APP_WEBHOOK_SECRET',
] as const;

let stub: GithubStub;
let variables: Record<(typeof NAMES)[number], string>;

beforeAll(async () => {
  const pools = await harnessPools();
  state.pools.set('app', pools.appPool);
  state.pools.set('auth', pools.authPool);
  stub = await startGithubStub();
  variables = {
    GITHUB_APP_SLUG: stub.appSlug,
    GITHUB_APP_CLIENT_ID: stub.clientId,
    GITHUB_APP_CLIENT_SECRET: stub.clientSecret,
    GITHUB_APP_WEBHOOK_SECRET: stub.webhookSecret,
  };
}, 60_000);
afterAll(async () => {
  await stub.close();
});

async function withApp(env: Record<string, string>, use: (app: App) => Promise<void>) {
  const app = await createAppFromEnv({ ...ENV, ...env });
  try {
    await use(app);
  } finally {
    await app.close();
  }
}

/** A good event of the App, as GitHub sends it. */
async function deliver(app: App): Promise<number> {
  const { event, body } = stub.installationEvent('created', stub.organization);
  const response = await app.app.inject({
    method: 'POST',
    url: WEBHOOK_PATH,
    headers: stub.signWebhook(body, event),
    payload: body,
  });
  return response.statusCode;
}

describe('the start of the API and the GitHub App (task 7.7)', () => {
  it('Without the App: GitHub is not available, and everything else works', async () => {
    await withApp({}, async (app) => {
      const client = await clientOf(app);
      const admin = await client.newAdmin();
      const requests = requestsFor(await client.seedIntegration(admin.tenantId));

      const list = await client.send(admin, requests.list);
      expect(list.status, list.body).toBe(200);
      expect(list.json['sources']).toEqual([{ kind: 'github', available: false }]);
      expect(list.json['items']).toHaveLength(1);
      for (const request of [requests.startConnection, requests.finishConnection]) {
        const { status, json } = await client.send(admin, request);
        expect({ status, code: json['code'] }).toEqual({
          status: 409,
          code: 'INTEGRATION_NOT_AVAILABLE',
        });
      }
      for (const request of [requests.get, requests.sync, requests.listRuns]) {
        const answer = await client.send(admin, request);
        expect(answer.status, answer.body).toBeLessThan(300);
      }

      // The webhook does not exist, for GitHub and for anybody.
      expect(await deliver(app)).toBe(404);
      const anonymous = await app.app.inject({ method: 'POST', url: WEBHOOK_PATH });
      expect(answerOf(anonymous).status).toBe(404);
    });
  }, 60_000);

  it('With the App: GitHub is available and the webhook exists', async () => {
    await withApp(variables, async (app) => {
      const client = await clientOf(app);
      const list = await client.send(await client.newAdmin(), requestsFor('').list);
      expect(list.json['sources']).toEqual([{ kind: 'github', available: true }]);
      expect(await deliver(app)).toBe(202);
    });
  }, 60_000);

  /** The start fails naming `name`, and with no value of any variable. */
  async function expectRefusal(env: Record<string, string>, name: string): Promise<void> {
    const error: unknown = await createAppFromEnv({ ...ENV, ...env }).then(
      async (app) => {
        await app.close();
      },
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(Error);
    const { message, stack = '', cause } = error as Error;
    expect(message).toContain(name);
    expect(cause).toBeUndefined();
    for (const value of Object.values(env).filter((one) => one !== '')) {
      expect(`${message}${stack}`).not.toContain(value);
    }
  }

  it.each(NAMES)('A part of the variables stops the start: without %s', async (name) => {
    await expectRefusal({ ...variables, [name]: '' }, name);
  });

  it('The private key of the App stops the start, and nothing prints a value', async () => {
    const printed: string[] = [];
    const record = (...values: unknown[]): void => {
      printed.push(format(...values));
    };
    const spies = [
      ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
        vi.spyOn(console, method).mockImplementation(record),
      ),
      ...[process.stdout, process.stderr].map((stream) =>
        vi.spyOn(stream, 'write').mockImplementation((chunk) => {
          record(String(chunk));
          return true;
        }),
      ),
    ];
    const key = { GITHUB_APP_PRIVATE_KEY: stub.privateKeyPem };
    try {
      // With the App and without it: the API never uses the key.
      await expectRefusal({ ...variables, ...key }, 'GITHUB_APP_PRIVATE_KEY');
      await expectRefusal(key, 'GITHUB_APP_PRIVATE_KEY');
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    const keyLine = stub.privateKeyPem.split('\n')[2] ?? '';
    expect(keyLine).not.toBe('');
    for (const value of [...Object.values(variables), keyLine]) {
      expect(printed.join('\n')).not.toContain(value);
    }
  });
});
