/**
 * The API with GitHub for the tests of 004 tasks 7.7 and 8.1: the real server, sessions, Cerbos and
 * database, and the stub of GitHub. Import this file first: it registers the telemetry before
 * `@tayzu/auth` creates its instruments.
 *
 * `createApp` takes GitHub in one option, `github`. Without it GitHub is not available:
 *
 * ```ts
 * readonly github?: {
 *   readonly config: GithubConfig;
 *   // Only the tests have other hosts (design D11).
 *   readonly baseUrls?: { readonly api: string; readonly web: string };
 *   // By default 3,000 a minute for an address and 300 for an installation (design D6).
 *   readonly webhookRateLimits?: {
 *     readonly address: { readonly max: number; readonly timeWindowMs: number };
 *     readonly installation: { readonly max: number; readonly timeWindowMs: number };
 *   };
 * };
 * ```
 */
import { registration, type TelemetryTestHarness } from './link-telemetry.js';
import { randomInt, randomUUID } from 'node:crypto';

import {
  bootstrapTestTenant,
  createAdminUser,
  signInAdminUser,
  testAppPool,
} from '../../../../packages/auth/src/__fixtures__/admin-user.js';
import {
  TEST_PASSWORD,
  TEST_SECRET,
} from '../../../../packages/auth/src/__fixtures__/test-secret.js';
import {
  startGithubStub,
  type GithubStub,
  type StubInstallation,
} from '../../../../packages/integrations/src/__fixtures__/github-stub.js';
import { configOf } from '../../../../packages/integrations/src/adapters/github/__fixtures__/harness.js';
import type { GithubConfig } from '../../../../packages/integrations/src/adapters/github/config.js';
import { GITHUB_DEFAULTS } from '../../../../packages/integrations/src/adapters/github/defaults.js';
import { createApp, type App, type CreateAppOptions } from '../server.js';
import { csrfHeaders } from './csrf.js';
import {
  enrollTotp,
  freshMfaSessionCookie,
  sessionTokenOfCookie,
  signInWithTotp,
} from './fresh-mfa.js';
import { harnessPools } from './pools.js';

export const ORIGIN = 'https://app.tayzu.test';
export const WEBHOOK_PATH = '/v1/integrations/github/webhook';

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';

/** A session of a person, or the token of a machine. */
export type Credential = { readonly cookie: string } | { readonly token: string };

export interface Answer {
  readonly status: number;
  readonly headers: Readonly<Record<string, unknown>>;
  readonly body: string;
  /** Empty when the body is not an object. */
  readonly json: Readonly<Record<string, unknown>>;
}

export interface Request {
  readonly method: Method;
  readonly url: string;
  readonly body?: unknown;
}

export interface Person {
  readonly tenantId: string;
  readonly userId: string;
  readonly email: string;
  readonly cookie: string;
}
export interface Admin extends Person {
  /** Another session of the same person, also with a new verification. */
  readonly signInAgain: () => Promise<string>;
}

export interface WebhookRateLimits {
  readonly address: { readonly max: number; readonly timeWindowMs: number };
  readonly installation: { readonly max: number; readonly timeWindowMs: number };
}

export function randomIp(): string {
  const octet = (): string => randomInt(1, 255).toString(10);
  return `10.${octet()}.${octet()}.${octet()}`;
}

export function telemetry(): TelemetryTestHarness {
  if ('error' in registration) {
    throw new Error('the telemetry harness did not register', { cause: registration.error });
  }
  return registration.harness;
}

/** Everything that the spans, the metrics and the logs have since the last reset, as text. */
export async function telemetryText(): Promise<string> {
  const harness = telemetry();
  await harness.forceFlush();
  const spans = harness.spanExporter
    .getFinishedSpans()
    .map(({ name, attributes, events, status }) => ({ name, attributes, events, status }));
  const logs = harness.logExporter
    .getFinishedLogRecords()
    .map(({ eventName, body, attributes }) => ({ eventName, body, attributes }));
  const metrics = harness.metricExporter
    .getMetrics()
    .flatMap(({ scopeMetrics }) => scopeMetrics.flatMap((scope) => scope.metrics))
    .map(({ descriptor, dataPoints }) => [
      descriptor.name,
      dataPoints.map(({ attributes }) => attributes),
    ]);
  return JSON.stringify([spans, logs, metrics]);
}

/** One valid request for each operation of design D9. */
export function requestsFor(integration: string) {
  return {
    list: { method: 'GET', url: '/v1/integrations' },
    get: { method: 'GET', url: `/v1/integrations/${integration}` },
    startConnection: { method: 'POST', url: '/v1/integrations/github/connection', body: {} },
    finishConnection: {
      method: 'POST',
      url: '/v1/integrations/github/connection/finish',
      body: { state: 'no-state', code: 'no-code', installationId: '1' },
    },
    updateMapping: {
      method: 'PUT',
      url: `/v1/integrations/${integration}/mapping`,
      body: { mapping: GITHUB_DEFAULTS.mapping, expectedVersion: 1 },
    },
    sync: { method: 'POST', url: `/v1/integrations/${integration}/runs`, body: {} },
    acceptDeletions: {
      method: 'POST',
      url: `/v1/integrations/${integration}/runs/accept-deletions`,
      body: {},
    },
    listRuns: { method: 'GET', url: `/v1/integrations/${integration}/runs` },
    disconnect: { method: 'DELETE', url: `/v1/integrations/${integration}` },
  } satisfies Record<string, Request>;
}

/** People, requests and rows for an application that already runs. */
export async function clientOf(app: App) {
  const { authPool: owner } = await harnessPools();

  /** As a browser or a machine does it, from a new address. */
  async function send(credential: Credential, request: Request): Promise<Answer> {
    const { method, url, body } = request;
    const response = await app.app.inject({
      method,
      url,
      headers: {
        ...('cookie' in credential
          ? { cookie: credential.cookie, origin: ORIGIN }
          : { authorization: `Bearer ${credential.token}` }),
        'x-forwarded-for': randomIp(),
        ...csrfHeaders(method),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { payload: JSON.stringify(body) }),
    });
    return answerOf(response);
  }

  async function newAdmin(): Promise<Admin> {
    const id = randomUUID();
    const tenant = await bootstrapTestTenant(app.auth, {
      pool: testAppPool(),
      name: 'Integrations Admin',
      email: `integrations-${id}@example.test`,
      password: TEST_PASSWORD,
      organizationName: `Integrations ${id}`,
      organizationSlug: `integrations-${id}`,
      ip: randomIp(),
    });
    const secret = await enrollTotp(app, {
      password: TEST_PASSWORD,
      enrollmentCookie: tenant.cookie,
    });
    const signIn = () =>
      signInWithTotp(app, { email: tenant.email, password: TEST_PASSWORD, secret, origin: ORIGIN });
    return {
      tenantId: tenant.organizationId,
      userId: tenant.userId,
      email: tenant.email,
      cookie: await signIn(),
      signInAgain: signIn,
    };
  }

  /** A member with a new verification, so that only the role can refuse. */
  async function newMember({ tenantId }: Person): Promise<Person> {
    const { userId, email } = await createAdminUser(app.auth, {
      name: 'Integrations Member',
      email: `integrations-member-${randomUUID()}@example.test`,
      password: TEST_PASSWORD,
    });
    const api = app.auth.api as {
      addMember(args: {
        body: { userId: string; organizationId: string; role: 'member' };
      }): Promise<unknown>;
    };
    await api.addMember({ body: { userId, organizationId: tenantId, role: 'member' } });
    const { cookie } = await signInAdminUser(app.auth, {
      email,
      password: TEST_PASSWORD,
      ip: randomIp(),
    });
    const fresh = await freshMfaSessionCookie(app, {
      email,
      password: TEST_PASSWORD,
      enrollmentCookie: cookie,
      origin: ORIGIN,
    });
    return { tenantId, userId, email, cookie: fresh };
  }

  /** The last verification of the session was `minutes` earlier than it was. */
  async function ageVerification({ cookie }: Person, minutes: number): Promise<void> {
    const { rowCount } = await owner.query(
      `update auth.verification set expires_at = expires_at - $2 * interval '1 minute'
        where identifier = $1`,
      [`step-up-verified:${sessionTokenOfCookie(cookie)}`, minutes],
    );
    if (rowCount !== 1) throw new Error('the session has no verification');
  }

  async function sessionIdOf(cookie: string): Promise<string> {
    const { rows } = await owner.query<{ id: string }>(
      'select id from auth.session where token = $1',
      [sessionTokenOfCookie(cookie)],
    );
    const [session] = rows;
    if (session === undefined) throw new Error('there is no such session');
    return session.id;
  }

  /** A connected integration with no run. Returns its id. */
  async function seedIntegration(tenantId: string, externalId?: string): Promise<string> {
    const id = randomUUID();
    await owner.query(
      `insert into integration (id, tenant_id, kind, title, external_id, account_name, mapping,
         state, version, created_at, created_by_type, created_by_id, updated_at, updated_by_type,
         updated_by_id)
       values ($1, $2, 'github', 'GitHub', $3, 'seeded-account', $4, 'active', 1, now(), 'user',
         'u-seed', now(), 'user', 'u-seed')`,
      [id, tenantId, externalId ?? `installation-${id}`, JSON.stringify(GITHUB_DEFAULTS.mapping)],
    );
    return id;
  }

  async function rowsOf(table: 'integration' | 'integration_run', tenantId: string) {
    const { rows } = await owner.query<Record<string, unknown>>(
      `select * from ${table} where tenant_id = $1 order by id`,
      [tenantId],
    );
    return rows;
  }

  /** The stored events of an installation, as the owner of the database. */
  async function eventsOf(installation: StubInstallation) {
    const { rows } = await owner.query<Record<string, unknown>>(
      'select * from integration_event where external_id = $1 order by received_at, id',
      [String(installation.id)],
    );
    return rows;
  }

  async function eventsWithDelivery(deliveryId: string) {
    const { rows } = await owner.query<Record<string, unknown>>(
      'select * from integration_event where delivery_id = $1',
      [deliveryId],
    );
    return rows;
  }

  return {
    send,
    newAdmin,
    newMember,
    ageVerification,
    sessionIdOf,
    seedIntegration,
    rowsOf,
    eventsOf,
    eventsWithDelivery,
  };
}

export function answerOf(response: {
  readonly statusCode: number;
  readonly headers: Readonly<Record<string, unknown>>;
  readonly body: string;
}): Answer {
  let json: unknown;
  try {
    json = JSON.parse(response.body);
  } catch {
    json = undefined;
  }
  return {
    status: response.statusCode,
    headers: response.headers,
    body: response.body,
    json: typeof json === 'object' && json !== null ? (json as Record<string, unknown>) : {},
  };
}

/** An organization of GitHub that has the App, with an owner. */
export function addGithubOrganization(stub: GithubStub, login: string): StubInstallation {
  const added = stub.addOrganization(login);
  // The ids of the stub start again in each run, and an installation is unique in the database.
  added.id = randomInt(10 ** 12, 10 ** 14);
  const { owner } = stub.world.personas;
  owner.installationIds = [added.id];
  owner.memberships[added.account.login] = { state: 'active', role: 'admin' };
  return added;
}

export interface IntegrationsAppOptions extends Partial<CreateAppOptions> {
  readonly withGithub?: boolean;
  /** The secrets of the webhook. By default, the one of the stub. */
  readonly webhookSecrets?: readonly string[];
  readonly webhookRateLimits?: WebhookRateLimits;
}

export async function openIntegrationsApp(options: IntegrationsAppOptions = {}) {
  const { withGithub = true, webhookSecrets, webhookRateLimits, ...rest } = options;
  const stub = await startGithubStub({ callbackUrl: `${ORIGIN}/settings/integrations/callback` });
  const config: GithubConfig = {
    ...configOf(stub),
    ...(webhookSecrets === undefined ? {} : { webhookSecrets }),
  };
  const github = {
    config,
    baseUrls: { api: stub.url, web: stub.url },
    ...(webhookRateLimits === undefined ? {} : { webhookRateLimits }),
  };
  const app = await createApp({
    ...(await harnessPools()),
    authSecret: TEST_SECRET,
    cerbosAddress: 'localhost:3593',
    allowedOrigins: [ORIGIN],
    ...(withGithub ? { github } : {}),
    ...rest,
  });
  return {
    app,
    stub,
    ...(await clientOf(app)),
    organization: () => addGithubOrganization(stub, `account-${randomUUID().slice(0, 13)}`),
    async close(): Promise<void> {
      await app.close();
      await stub.close();
    },
  };
}

export type IntegrationsApp = Awaited<ReturnType<typeof openIntegrationsApp>>;
