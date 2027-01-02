/**
 * Task 2.4 of 015-platform-admin-audit-log (design D1, D2, D3, T1, Q13, Q14; spec `audit-log`, "Each
 * change of the configuration leaves a record"): what the operations on credentials, invitations,
 * linked accounts, the second factor and the organization add to `audit_event`.
 *
 * > **A change that fails**: WHEN a change is refused, or its transaction fails THEN there is no
 * > record
 *
 * Everything goes through the app of `createApp`, whose `appPool` and `authPool` can fail the
 * statements that a test selects. The record is a write of `tayzu_app`, so it goes through `appPool`.
 */
import { randomInt, randomUUID } from 'node:crypto';

// Import order is load-bearing: it registers the telemetry before the instruments are created.
import { registration, type TelemetryTestHarness } from './__fixtures__/link-telemetry.js';

import { createRouterClient } from '@orpc/server';
import { createRecordingEmailSender } from '@tayzu/auth';
import { createCerbosClient } from '@tayzu/authz';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  bootstrapTestTenant,
  createAdminUser,
  signInAdminUser,
  testAppPool,
} from '../../../packages/auth/src/__fixtures__/admin-user.js';
import { startOidcStub, type OidcStub } from '../../../packages/auth/src/__fixtures__/oidc-stub.js';
import { TEST_SECRET } from '../../../packages/auth/src/__fixtures__/test-secret.js';
import { getDeletionAdminTestDatabase } from '../../../packages/db/src/harness.js';
import { csrfHeaders } from './__fixtures__/csrf.js';
import { enrolledAdminSession } from './__fixtures__/fresh-mfa.js';
import { harnessPools, type HarnessPools } from './__fixtures__/pools.js';
import {
  AUTH_BASE_URL,
  ORIGIN,
  oidcRoundTrip,
  poolFailing,
  PROVIDER_ID,
  type Handler,
} from './__fixtures__/sso-shed.js';
import { createAuthRepository } from './identity/auth-repository.js';
import { createResetTokenStore } from './identity/reset-token-store.js';
import { createWithUserLock } from './identity/user-lock.js';
import { createIdentityRouter } from './identity-router.js';
import { createApp, type App } from './server.js';
import { main as cancelOrgDeletionMain } from '../scripts/cancel-org-deletion.js';
import { recoverAdminMfa } from '../scripts/recover-admin-mfa.js';

type Json = Record<string, unknown>;
type Action = 'created' | 'updated' | 'deleted';

interface AuditRow {
  readonly actor_type: string;
  readonly actor_id: string;
  readonly action: string;
  readonly resource_kind: string;
  readonly resource_id: string;
  readonly resource_name: string | null;
  readonly blueprint_identifier: string | null;
  readonly before: Json | null;
  readonly after: Json | null;
}

interface Person {
  readonly userId: string;
  readonly email: string;
}
interface Admin extends Person {
  readonly tenantId: string;
  readonly cookie: string;
}
interface Answer {
  readonly status: number;
  readonly body: Json;
}

const PASSWORD = 'correct horse battery staple';
const NEW_PASSWORD = 'Café-Mañana-Passäphrase-2026!';
const CERBOS = 'localhost:3593';
const SECRET = 'audit-015-test-only-secret-0123456789-abcdef';
const SERVICE_KEY_NAME = 'Service account key';

const TENANT = 'tayzu.tenant.id';
const KIND = 'tayzu.audit.kind';
const WRITE_FAILED = 'catalog.audit.write_failed';
const WRITE_FAILURES = 'tayzu.audit.write_failures';
const AUDIT_INSERT = /insert\s+into\s+"?audit_event\b/i;

const ACTIVE = { state: 'active' };
const PENDING = { state: 'pending' };
const LINKED = { provider: PROVIDER_ID };

type Blocks = (text: string, values: readonly unknown[]) => boolean;
let broken: Blocks | undefined;

let harness: TelemetryTestHarness;
let pools: HarnessPools;
let stub: OidcStub;
let app: App;
/** The pool that the app has as its `appPool`. */
let appPool: HarnessPools['appPool'];
const sender = createRecordingEmailSender();
const authz = createCerbosClient({ address: CERBOS, tls: false });

beforeAll(async () => {
  if ('error' in registration) throw new Error('no telemetry', { cause: registration.error });
  ({ harness } = registration);
  pools = await harnessPools();
  stub = await startOidcStub();
  const blocks: Blocks = (text, values) => broken?.(text, values) === true;
  appPool = poolFailing(pools.appPool, blocks);
  app = await createApp({
    appPool,
    authPool: poolFailing(pools.authPool, blocks),
    authSecret: TEST_SECRET,
    cerbosAddress: CERBOS,
    allowedOrigins: [ORIGIN],
    sso: {
      discoveryUrl: stub.discoveryUrl,
      clientId: stub.clientId,
      clientSecret: stub.clientSecret,
    },
    mountIdentityRoutes: true,
    identityTokenHmacSecret: SECRET,
    email: {
      sender,
      invitationLinkBaseUrl: ORIGIN,
      passwordResetLinkBaseUrl: ORIGIN,
      passwordResetMinResponseMs: 0,
      disabledTenantIds: [],
      killSwitch: false,
      recipientKeySecret: SECRET,
      tenantCap: { max: 1000, windowSeconds: 3600 },
      recipientCap: { max: 1000, windowSeconds: 86_400 },
    },
  });
}, 120_000);

afterEach(() => {
  broken = undefined;
});
afterAll(async () => {
  await app.close();
  await stub.close();
}, 60_000);

// ---- people, calls and reads ---------------------------------------------------------------------

const randomIp = (): string =>
  `10.${[1, 2, 3].map(() => randomInt(1, 255).toString(10)).join('.')}`;
const newEmail = (label: string): string => `audit-${label}-${randomUUID()}@example.test`;
const handler: Handler = (request) =>
  (app.auth as unknown as { handler: Handler }).handler(request);

interface NewTenant extends Admin {
  readonly slug: string;
}

/** The administrator of a new organization, with a second factor that was just verified. */
async function newAdmin(): Promise<NewTenant> {
  const slug = `audit-${randomUUID()}`;
  const tenant = await bootstrapTestTenant(app.auth, {
    pool: testAppPool(),
    name: 'Audit Admin',
    email: newEmail('admin'),
    password: PASSWORD,
    organizationName: slug,
    organizationSlug: slug,
    ip: randomIp(),
  });
  const { cookie } = await enrolledAdminSession(app, tenant, {
    password: PASSWORD,
    origin: ORIGIN,
  });
  const { userId, email, organizationId: tenantId } = tenant;
  return { userId, email, tenantId, cookie, slug };
}

/** Somebody with an account, in no organization. */
async function newAccount(): Promise<Person> {
  const email = newEmail('person');
  const { userId } = await createAdminUser(app.auth, {
    name: 'Audit Person',
    email,
    password: PASSWORD,
  });
  return { userId, email };
}

async function newMember({ tenantId }: Admin): Promise<Person> {
  const person = await newAccount();
  await (
    app.auth.api as {
      addMember(args: {
        body: { userId: string; role: 'member'; organizationId: string };
      }): Promise<unknown>;
    }
  ).addMember({ body: { userId: person.userId, role: 'member', organizationId: tenantId } });
  return person;
}

const sessionOf = async ({ email }: Person): Promise<string> =>
  (await signInAdminUser(app.auth, { email, password: PASSWORD, ip: randomIp() })).cookie;

async function call(
  cookie: string,
  method: 'POST' | 'PUT' | 'DELETE',
  url: string,
  payload?: Json,
): Promise<Answer> {
  const response = await app.app.inject({
    method,
    url: `/v1${url}`,
    headers: {
      origin: ORIGIN,
      'x-forwarded-for': randomIp(),
      ...csrfHeaders(method),
      ...(cookie === '' ? {} : { cookie }),
      ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }),
  });
  const body: unknown = response.body === '' ? {} : response.json();
  return { status: response.statusCode, body: (body ?? {}) as Json };
}

/** The body of a call that is answered as usual. */
async function done(answer: Promise<Answer>): Promise<Json> {
  const { status, body } = await answer;
  expect([200, 204], JSON.stringify(body)).toContain(status);
  return body;
}

async function authRows(text: string, values: readonly unknown[]): Promise<readonly Json[]> {
  return (await pools.authPool.query<Json>(text, [...values])).rows;
}

async function rowsOf({ tenantId }: { tenantId: string }): Promise<readonly AuditRow[]> {
  const rows = await authRows('select * from audit_event where tenant_id = $1 order by seq', [
    tenantId,
  ]);
  return rows as unknown as readonly AuditRow[];
}

/** What a row says of the change and of who made it, without when. */
const recordOf = (row: AuditRow) => ({
  actor: `${row.actor_type}:${row.actor_id}`,
  action: row.action,
  kind: row.resource_kind,
  id: row.resource_id,
  name: row.resource_name,
  blueprint: row.blueprint_identifier,
  before: row.before,
  after: row.after,
});
type AuditRecord = ReturnType<typeof recordOf>;

const record = (
  by: Person,
  action: Action,
  [kind, id, name]: readonly [kind: string, id: string, name: string | null],
  before: Json | null,
  after: Json | null,
): AuditRecord => ({
  actor: `user:${by.userId}`,
  action,
  kind,
  id,
  name,
  blueprint: null,
  before,
  after,
});

/** Nobody says in which order an operation with more than one record writes them. */
const inAnyOrder = (records: readonly AuditRecord[]) =>
  [...records].sort((a, b) => `${a.action}${a.id}`.localeCompare(`${b.action}${b.id}`));

const isRevoked = async (id: string): Promise<boolean> =>
  (await authRows('select 1 from machine_credential_revocation where credential_id = $1', [id]))
    .length > 0;
const invitationState = async (id: string) =>
  (await authRows('select status from auth.invitation where id = $1', [id]))[0]?.['status'];
const ssoAccountsOf = (userId: string) =>
  authRows('select id, account_id from auth.account where user_id = $1 and provider_id = $2', [
    userId,
    PROVIDER_ID,
  ]);

const newCredential = async (admin: Admin, body: Json = {}) => {
  const name = `key ${randomUUID().slice(0, 8)}`;
  const created = await done(
    call(admin.cookie, 'POST', '/credentials', { name, kind: 'integration', ...body }),
  );
  return { name, id: created['id'] as string, secret: created['secret'] as string };
};

async function newServiceAccount(admin: Admin) {
  const identifier = `svc-a${randomUUID().slice(0, 12)}`;
  const body = await done(call(admin.cookie, 'POST', '/service-accounts', { identifier }));
  return { identifier, id: body['clientId'] as string, secret: body['clientSecret'] as string };
}

async function invite(admin: Admin, email = newEmail('invited'), role = 'member') {
  const body = await done(call(admin.cookie, 'POST', '/users/invitations', { email, role }));
  const sent = sender.sent.filter(({ to }) => to === email).at(-1)?.template;
  if (sent?.kind !== 'InvitationEmail') throw new Error('the invitation was not sent');
  const token = new URLSearchParams(new URL(sent.link).hash.slice(1)).get('token') ?? '';
  expect(token).not.toBe('');
  return { id: body['invitationId'] as string, email, token, link: sent.link };
}
type Invited = Awaited<ReturnType<typeof invite>>;

const cancel = (admin: Admin, { id }: { id: string }) =>
  call(admin.cookie, 'POST', `/users/invitations/${id}/cancel`);
const accept = (
  { id, token }: Pick<Invited, 'id' | 'token'>,
  by: { cookie?: string; password?: string },
) =>
  call(by.cookie ?? '', 'POST', '/auth/invitations/accept', {
    invitationId: id,
    token,
    ...(by.password === undefined ? {} : { password: by.password }),
  });
const link = (admin: Admin, { email }: Person, subject = `sub-${randomUUID()}`) =>
  call(admin.cookie, 'POST', `/users/${email}/sso-account`, { subject });
const deleteOrganization = ({ cookie, tenantId }: Admin, confirmation = tenantId) =>
  call(cookie, 'DELETE', `/organization?confirmation=${confirmation}`);

/** An invitation that `inviter` made, without the operation. */
async function seedInvitation({ tenantId }: Admin, inviter: Person, email: string) {
  const id = `inv-${randomUUID()}`;
  await authRows(
    `insert into auth.invitation (id, organization_id, email, role, status, expires_at, created_at, inviter_id)
     values ($1, $2, $3, 'member', 'pending', now() + interval '48 hours', now(), $4)`,
    [id, tenantId, email, inviter.userId],
  );
  return id;
}

const seedSecondFactor = ({ userId }: Person) =>
  authRows(
    `insert into auth.two_factor (id, secret, backup_codes, user_id, verified, failed_verification_count)
     values ($1, 'secret', 'codes', $2, true, 0)`,
    [randomUUID(), userId],
  );
const secondFactorsOf = ({ userId }: Person) =>
  authRows('select id from auth.two_factor where user_id = $1', [userId]);

async function selfLink(cookie: string, { email }: Person, sub: string): Promise<void> {
  stub.setSubject({
    sub,
    email,
    name: 'Audit Person',
    sid: `sid-${randomUUID()}`,
    claims: { email_verified: true },
  });
  const { response } = await oidcRoundTrip(handler, '/link-social', cookie);
  expect(response.status).toBeLessThan(400);
  expect(response.headers.get('location') ?? '').not.toContain('error');
}

const writeFailures = async (where: Json) => {
  await harness.forceFlush();
  const matches = (attributes: Json) =>
    Object.entries(where).every(([key, value]) => attributes[key] === value);
  return {
    events: harness.logExporter
      .getFinishedLogRecords()
      .filter(({ eventName, attributes }) => eventName === WRITE_FAILED && matches(attributes)),
    // The counter is cumulative: the last export has the total of each set of attributes.
    points: (harness.metricExporter.getMetrics().at(-1)?.scopeMetrics ?? [])
      .flatMap(({ metrics }) => metrics)
      .filter(({ descriptor }) => descriptor.name === WRITE_FAILURES)
      .flatMap(({ dataPoints }): { attributes: Json; value: unknown }[] =>
        dataPoints.map(({ attributes, value }) => ({ attributes, value })),
      )
      .filter(({ attributes }) => matches(attributes)),
  };
};

// ---- what is written right after -----------------------------------------------------------------

/**
 * Makes what the operation needs. What it returns does the operation, sees that it is answered as
 * usual and that the change is there, and says which records it has.
 */
type Change = (admin: Admin) => Promise<() => Promise<readonly AuditRecord[]>>;

const cancelled = (by: Person, id: string, email: string, reason: string) =>
  record(by, 'updated', ['invitation', id, email], PENDING, { state: 'cancelled', reason });

const RIGHT_AFTER: readonly [what: string, kind: string, change: Change][] = [
  [
    'a credential is created',
    'credential',
    (admin) =>
      Promise.resolve(async () => {
        const { id, name, secret } = await newCredential(admin, { kind: 'agent' });
        expect(secret).not.toBe('');
        return [
          record(admin, 'created', ['credential', id, name], null, { ...ACTIVE, kind: 'agent' }),
        ];
      }),
  ],
  [
    'a credential of a service account is created',
    'credential',
    async (admin) => {
      const { identifier, id: first } = await newServiceAccount(admin);
      await done(call(admin.cookie, 'POST', `/credentials/${first}/revoke`));
      return async () => {
        const { id, name } = await newCredential(admin, { userId: identifier });
        const after = { ...ACTIVE, kind: 'integration', serviceAccount: identifier };
        return [record(admin, 'created', ['credential', id, name], null, after)];
      };
    },
  ],
  [
    'a service account is created, with its credential',
    'credential',
    (admin) =>
      Promise.resolve(async () => {
        const { id, identifier } = await newServiceAccount(admin);
        const after = { ...ACTIVE, kind: 'integration', serviceAccount: identifier };
        return [record(admin, 'created', ['credential', id, SERVICE_KEY_NAME], null, after)];
      }),
  ],
  [
    'a credential is rotated',
    'credential',
    async (admin) => {
      const { id, name } = await newCredential(admin);
      return async () => {
        const next = await done(call(admin.cookie, 'POST', `/credentials/${id}/rotate`));
        expect(next['secret']).toEqual(expect.any(String));
        expect(await isRevoked(id)).toBe(true);
        const after = { state: 'rotated', replacedBy: next['id'] };
        return [record(admin, 'updated', ['credential', id, name], ACTIVE, after)];
      };
    },
  ],
  [
    'a credential that was revoked is rotated',
    'credential',
    async (admin) => {
      const { id } = await newServiceAccount(admin);
      await done(call(admin.cookie, 'POST', `/credentials/${id}/revoke`));
      return async () => {
        const next = await done(call(admin.cookie, 'POST', `/credentials/${id}/rotate`));
        const before = { state: 'revoked' };
        const after = { state: 'rotated', replacedBy: next['id'] };
        return [record(admin, 'updated', ['credential', id, SERVICE_KEY_NAME], before, after)];
      };
    },
  ],
  [
    'somebody is invited',
    'invitation',
    (admin) =>
      Promise.resolve(async () => {
        const { id, email } = await invite(admin, undefined, 'admin');
        expect(await invitationState(id)).toBe('pending');
        const after = { ...PENDING, role: 'admin' };
        return [record(admin, 'created', ['invitation', id, email], null, after)];
      }),
  ],
  [
    'somebody is invited again, which cancels the first invitation',
    'invitation',
    async (admin) => {
      const first = await invite(admin);
      return async () => {
        const { id, email } = await invite(admin, first.email);
        expect(await invitationState(first.id)).toBe('canceled');
        const after = { ...PENDING, role: 'member' };
        return [
          cancelled(admin, first.id, email, 're_invite'),
          record(admin, 'created', ['invitation', id, email], null, after),
        ];
      };
    },
  ],
  [
    'an administrator cancels an invitation',
    'invitation',
    async (admin) => {
      const { id, email } = await invite(admin);
      return async () => {
        await done(cancel(admin, { id }));
        expect(await invitationState(id)).toBe('canceled');
        return [cancelled(admin, id, email, 'admin_cancel')];
      };
    },
  ],
  [
    'somebody who was invited is created, which cancels the invitation',
    'invitation',
    async (admin) => {
      const { id, email } = await invite(admin);
      return async () => {
        const body = { email, name: 'Audit Created', role: 'member' };
        expect(await done(call(admin.cookie, 'POST', '/users', body))).toMatchObject({ email });
        expect(await invitationState(id)).toBe('canceled');
        return [cancelled(admin, id, email, 'user_created')];
      };
    },
  ],
  [
    'somebody is disabled, which cancels their invitation and the one they made',
    'invitation',
    async (admin) => {
      const person = await newMember(admin);
      const invited = newEmail('invited');
      const own = await seedInvitation(admin, admin, person.email);
      const made = await seedInvitation(admin, person, invited);
      return async () => {
        const body = { status: 'Disabled' };
        await done(call(admin.cookie, 'PUT', `/users/${person.email}/status`, body));
        expect([await invitationState(own), await invitationState(made)]).toEqual([
          'canceled',
          'canceled',
        ]);
        return [
          cancelled(admin, own, person.email, 'user_disabled'),
          cancelled(admin, made, invited, 'inviter_disabled'),
        ];
      };
    },
  ],
  [
    'an invitation is sent again',
    'invitation',
    async (admin) => {
      const { id, email } = await invite(admin);
      return async () => {
        const answer = await done(call(admin.cookie, 'POST', `/users/invitations/${id}/resend`));
        expect(answer).toEqual({ invitationId: id });
        expect(sender.sent.filter(({ to }) => to === email)).toHaveLength(2);
        const after = { ...PENDING, sentAgain: true };
        return [record(admin, 'updated', ['invitation', id, email], PENDING, after)];
      };
    },
  ],
  [
    'somebody new accepts an invitation',
    'invitation',
    async (admin) => {
      const invited = await invite(admin);
      const { id, email } = invited;
      return async () => {
        await done(accept(invited, { password: NEW_PASSWORD }));
        expect(await invitationState(id)).toBe('accepted');
        const [user] = await authRows('select id from auth."user" where email = $1', [email]);
        const person = { userId: user?.['id'] as string, email };
        const after = { state: 'accepted', role: 'member' };
        return [record(person, 'updated', ['invitation', id, email], PENDING, after)];
      };
    },
  ],
  [
    'somebody with an account accepts an invitation',
    'invitation',
    async (admin) => {
      const person = await newAccount();
      const invited = await invite(admin, person.email);
      const cookie = await sessionOf(person);
      return async () => {
        await done(accept(invited, { cookie }));
        expect(await invitationState(invited.id)).toBe('accepted');
        const after = { state: 'accepted', role: 'member' };
        return [
          record(person, 'updated', ['invitation', invited.id, person.email], PENDING, after),
        ];
      };
    },
  ],
  [
    'an administrator links the account of somebody',
    'sso_account',
    async (admin) => {
      const person = await newMember(admin);
      return async () => {
        await done(link(admin, person));
        expect(await ssoAccountsOf(person.userId)).toHaveLength(1);
        return [
          record(admin, 'created', ['sso_account', person.userId, person.email], null, LINKED),
        ];
      };
    },
  ],
  [
    'an administrator unlinks the account of somebody',
    'sso_account',
    async (admin) => {
      const person = await newMember(admin);
      await done(link(admin, person));
      return async () => {
        await done(call(admin.cookie, 'DELETE', `/users/${person.email}/sso-account`));
        expect(await ssoAccountsOf(person.userId)).toEqual([]);
        return [
          record(admin, 'deleted', ['sso_account', person.userId, person.email], LINKED, null),
        ];
      };
    },
  ],
  [
    'somebody links their own account',
    'sso_account',
    async (admin) => {
      const person = await newMember(admin);
      const cookie = await sessionOf(person);
      return async () => {
        await selfLink(cookie, person, `sub-${randomUUID()}`);
        expect(await ssoAccountsOf(person.userId)).toHaveLength(1);
        return [
          record(person, 'created', ['sso_account', person.userId, person.email], null, LINKED),
        ];
      };
    },
  ],
  [
    'somebody unlinks their own account',
    'sso_account',
    async (admin) => {
      const person = await newMember(admin);
      const cookie = await sessionOf(person);
      await done(link(admin, person));
      const [account] = await ssoAccountsOf(person.userId);
      return async () => {
        const response = await handler(
          new Request(`${AUTH_BASE_URL}/unlink-account`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              'x-forwarded-for': randomIp(),
              origin: ORIGIN,
              cookie,
            },
            body: JSON.stringify({ providerId: PROVIDER_ID, accountId: account?.['id'] }),
          }),
        );
        expect(response.status).toBe(200);
        expect(await ssoAccountsOf(person.userId)).toEqual([]);
        return [
          record(person, 'deleted', ['sso_account', person.userId, person.email], LINKED, null),
        ];
      };
    },
  ],
  [
    'an administrator resets the second factor of somebody',
    'second_factor',
    async (admin) => {
      const person = await newMember(admin);
      await seedSecondFactor(person);
      return async () => {
        const reason = 'device_replaced';
        const path = `/users/${person.email}/mfa/reset`;
        expect(await done(call(admin.cookie, 'POST', path, { reason }))).toEqual({ reset: true });
        expect(await secondFactorsOf(person)).toEqual([]);
        const after = { state: 'reset', reason };
        return [
          record(admin, 'updated', ['second_factor', person.userId, person.email], null, after),
        ];
      };
    },
  ],
];

describe('What has its record right after (015 task 2.4; design D2, D3, T1, Q13)', () => {
  it.each(RIGHT_AFTER)(
    '%s',
    async (_what, _kind, prepare) => {
      const admin = await newAdmin();
      const change = await prepare(admin);
      const before = await rowsOf(admin);

      const records = await change();

      const added = (await rowsOf(admin)).slice(before.length).map(recordOf);
      expect(inAnyOrder(added)).toEqual(inAnyOrder(records));
    },
    60_000,
  );

  it.each(RIGHT_AFTER)(
    '%s, and its record cannot be written',
    async (_what, kind, prepare) => {
      const admin = await newAdmin();
      const change = await prepare(admin);
      const before = await rowsOf(admin);
      broken = (text) => AUDIT_INSERT.test(text);

      const { length } = await change();

      broken = undefined;
      expect(await rowsOf(admin)).toEqual(before);
      const attributes = { [TENANT]: admin.tenantId, [KIND]: kind };
      const { events, points } = await writeFailures({ [TENANT]: admin.tenantId });
      expect(points).toEqual([{ attributes, value: length }]);
      expect(events).toHaveLength(length);
      for (const event of events) {
        expect(event.severityText).toBe('ERROR');
        // Nothing else: no email, no name and nothing of the error.
        expect(event.attributes).toEqual(attributes);
        expect(JSON.stringify(event.body ?? '')).not.toMatch(/@|injected/);
      }
    },
    60_000,
  );
});

// ---- what is in the transaction of the change ----------------------------------------------------

interface Transactional {
  /** The operation, as usual or not. */
  readonly change: () => Promise<Answer>;
  readonly isChanged: () => Promise<boolean>;
  readonly expected: (body: Json) => AuditRecord;
}

const markersOf = ({ tenantId }: Admin) =>
  authRows('select state from tenant_deletion_marker where tenant_id = $1', [tenantId]);

const IN_TRANSACTION: readonly [string, (admin: Admin) => Promise<Transactional>][] = [
  [
    'a credential is revoked',
    async (admin) => {
      const { id, name } = await newCredential(admin);
      return {
        change: () => call(admin.cookie, 'POST', `/credentials/${id}/revoke`),
        isChanged: () => isRevoked(id),
        expected: () =>
          record(admin, 'updated', ['credential', id, name], ACTIVE, { state: 'revoked' }),
      };
    },
  ],
  [
    'a service account is deleted, and its credential revoked',
    async (admin) => {
      const first = await newServiceAccount(admin);
      // One that was revoked already, and one of nobody.
      await done(call(admin.cookie, 'POST', `/credentials/${first.id}/revoke`));
      const { id, name } = await newCredential(admin, { userId: first.identifier });
      await newCredential(admin);
      return {
        change: () => call(admin.cookie, 'DELETE', `/service-accounts/${first.identifier}`),
        isChanged: () => isRevoked(id),
        expected: () =>
          record(admin, 'updated', ['credential', id, name], ACTIVE, { state: 'revoked' }),
      };
    },
  ],
  [
    'the deletion of the organization is requested, with its credentials and invitations',
    async (admin) => {
      const credential = await newCredential(admin);
      const invitation = await invite(admin);
      return {
        change: () => deleteOrganization(admin),
        isChanged: async () => (await markersOf(admin)).length > 0,
        expected: ({ purgeAfter }) => {
          expect(purgeAfter).toEqual(expect.any(String));
          expect([credential.id, invitation.id]).not.toContain(admin.tenantId);
          const after = { state: 'deletion_requested', purgeAfter };
          return record(admin, 'updated', ['organization', admin.tenantId, null], null, after);
        },
      };
    },
  ],
];

describe('What has its record in its transaction (015 task 2.4; design D2, D3, Q13, Q14)', () => {
  it.each(IN_TRANSACTION)(
    '%s',
    async (_what, prepare) => {
      const admin = await newAdmin();
      const { change, isChanged, expected } = await prepare(admin);
      const before = await rowsOf(admin);

      const body = await done(change());

      expect(await isChanged()).toBe(true);
      const added = (await rowsOf(admin)).slice(before.length).map(recordOf);
      expect(added).toEqual([expected(body)]);
    },
    60_000,
  );

  const failures: readonly [string, () => Blocks][] = [
    ['its record', () => (text) => AUDIT_INSERT.test(text)],
    [
      'the end of its transaction',
      () => {
        let isWritten = false;
        return (text) => {
          isWritten ||= AUDIT_INSERT.test(text);
          return isWritten && /^\s*commit\b/i.test(text);
        };
      },
    ],
  ];
  it.each(
    IN_TRANSACTION.flatMap(([what, prepare]) =>
      failures.map(([failure, blocks]) => [what, failure, prepare, blocks] as const),
    ),
  )(
    '%s, and %s fails: nothing is there',
    async (_what, _failure, prepare, blocks) => {
      const admin = await newAdmin();
      const { change, isChanged, expected } = await prepare(admin);
      const before = await rowsOf(admin);
      broken = blocks();

      expect((await change()).status).toBe(500);

      broken = undefined;
      expect(await isChanged()).toBe(false);
      expect(await rowsOf(admin)).toEqual(before);

      // It is done again, and it has its only record.
      const body = await done(change());
      const added = (await rowsOf(admin)).slice(before.length).map(recordOf);
      expect(added).toEqual([expected(body)]);
    },
    60_000,
  );

  it('a credential is revoked twice at once, and again: one record', async () => {
    const admin = await newAdmin();
    const { id } = await newCredential(admin);
    const revoke = () => done(call(admin.cookie, 'POST', `/credentials/${id}/revoke`));

    await Promise.all([revoke(), revoke()]);
    await revoke();

    const updates = (await rowsOf(admin)).filter(({ action }) => action === 'updated');
    expect(updates.map(recordOf)).toMatchObject([{ id, after: { state: 'revoked' } }]);
  }, 60_000);

  it('the deletion of the organization is requested again: one record', async () => {
    const admin = await newAdmin();
    const { userId, tenantId } = admin;
    await done(deleteOrganization(admin));
    const rows = await rowsOf(admin);
    expect(rows).toHaveLength(1);

    // Its sessions ended with the first one, so this is in the process.
    const router = createIdentityRouter({
      auth: app.auth,
      authz,
      authRepository: createAuthRepository(pools.authPool),
      withUserLock: createWithUserLock(pools.authPool),
      appPool,
    });
    const client = createRouterClient(router, { context: (raw: Json) => raw });
    const repeated = await client.identity.organization.delete(
      { query: { confirmation: tenantId } },
      {
        context: {
          tenantId,
          actor: { type: 'user', id: userId },
          principal: { roles: ['admin'] },
        },
      },
    );

    expect(repeated.purgeAfter).toBe(rows[0]?.after?.['purgeAfter']);
    expect(await rowsOf(admin)).toEqual(rows);
  }, 60_000);
});

// ---- what stays although the operation fails later ------------------------------------------------

/** A change that a later failure of its operation does not undo has its record. */
describe('What stays when the rest of its operation fails (015 task 5.3; design D2, T1)', () => {
  it('the account that an administrator unlinked, when its sessions cannot be ended', async () => {
    const admin = await newAdmin();
    const person = await newMember(admin);
    await done(link(admin, person));
    const rows = await rowsOf(admin);
    broken = (text, values) =>
      /from\s+"auth"\."session"/i.test(text) &&
      !/^insert/i.test(text) &&
      values.includes(person.userId);

    const { status } = await call(admin.cookie, 'DELETE', `/users/${person.email}/sso-account`);

    expect([status, await ssoAccountsOf(person.userId)]).toEqual([500, []]);
    expect((await rowsOf(admin)).slice(rows.length).map(recordOf)).toEqual([
      record(admin, 'deleted', ['sso_account', person.userId, person.email], LINKED, null),
    ]);
  }, 60_000);

  it('an invitation whose message cannot be prepared', async () => {
    const admin = await newAdmin();
    const email = newEmail('invited');
    broken = (text, values) =>
      /^insert\s+into\s+"auth"\."verification"/i.test(text) &&
      values.some((value) => String(value).startsWith('invitation-accept:'));

    const { status } = await call(admin.cookie, 'POST', '/users/invitations', {
      email,
      role: 'member',
    });

    expect(status).toBe(500);
    const [row] = await rowsOf(admin);
    const id = row?.resource_id ?? '';
    expect((await rowsOf(admin)).map(recordOf)).toEqual([
      record(admin, 'created', ['invitation', id, email], null, { ...PENDING, role: 'member' }),
    ]);
    expect(await invitationState(id)).toBe('pending');
  }, 60_000);

  it('the old credential, which a rotation revoked and could not turn off', async () => {
    const admin = await newAdmin();
    const { id, name } = await newCredential(admin);
    const rows = await rowsOf(admin);
    broken = (text, values) => /^update\s+"auth"\."api_?key"/i.test(text) && values.includes(id);

    const { status } = await call(admin.cookie, 'POST', `/credentials/${id}/rotate`);

    expect([status, await isRevoked(id)]).toEqual([500, true]);
    expect((await rowsOf(admin)).slice(rows.length).map(recordOf)).toEqual([
      record(admin, 'updated', ['credential', id, name], ACTIVE, { state: 'revoked' }),
    ]);
  }, 60_000);
});

// ---- what leaves none ----------------------------------------------------------------------------

describe('What leaves no record (015 task 2.4; design D2, D3)', () => {
  it('what is refused: nobody allows it, it is not valid, or it is in conflict', async () => {
    const admin = await newAdmin();
    const { cookie } = admin;
    const account = await newServiceAccount(admin);
    const revoked = await newCredential(admin);
    await done(call(cookie, 'POST', `/credentials/${revoked.id}/revoke`));
    const over = await invite(admin);
    await done(cancel(admin, over));
    const waiting = await invite(admin);
    const person = await newMember(admin);
    const other = await newMember(admin);
    const subject = `sub-${randomUUID()}`;
    await done(link(admin, other, subject));
    const member = await sessionOf(person);
    const foreign = await newAdmin();
    const rows = await rowsOf(admin);
    expect(rows.length).toBeGreaterThan(0);

    const calls: readonly [string, () => Promise<Answer>][] = [
      ['AUTH_', () => call(member, 'POST', '/credentials', { name: 'mine', kind: 'agent' })],
      ['AUTH_', () => call(member, 'POST', `/credentials/${account.id}/revoke`)],
      ['AUTH_', () => cancel({ ...admin, cookie: member }, waiting)],
      ['AUTH_', () => deleteOrganization({ ...admin, cookie: member })],
      ['CATALOG_', () => call(cookie, 'POST', '/credentials', { name: 'x', kind: 'person' })],
      ['CATALOG_', () => deleteOrganization(admin, 'another')],
      [
        'CATALOG_',
        () =>
          call(cookie, 'POST', '/credentials', {
            name: 'second',
            kind: 'agent',
            userId: account.identifier,
          }),
      ],
      [
        'CATALOG_',
        () => call(cookie, 'POST', '/service-accounts', { identifier: account.identifier }),
      ],
      ['CATALOG_', () => call(cookie, 'POST', `/credentials/${revoked.id}/rotate`)],
      ['CATALOG_', () => call(foreign.cookie, 'POST', `/credentials/${account.id}/revoke`)],
      [
        'CATALOG_',
        () => call(cookie, 'POST', '/users/invitations', { email: person.email, role: 'member' }),
      ],
      ['CATALOG_', () => cancel(admin, over)],
      ['CATALOG_', () => call(cookie, 'POST', `/users/invitations/${over.id}/resend`)],
      ['CATALOG_', () => accept({ ...waiting, token: 'A'.repeat(43) }, { password: NEW_PASSWORD })],
      ['CATALOG_', () => link(admin, person, subject)],
      [
        'CATALOG_',
        () =>
          call(cookie, 'POST', `/users/${person.email}/mfa/reset`, { reason: 'device_replaced' }),
      ],
    ];
    for (const [index, [code, attempt]] of calls.entries()) {
      const { status, body } = await attempt();
      expect(status, `the call ${String(index)}`).toBeGreaterThanOrEqual(400);
      expect(status, `the call ${String(index)}`).toBeLessThan(500);
      expect(body['code'], `the call ${String(index)}`).toMatch(new RegExp(`^${code}`));
    }
    // And one that changes nothing.
    await done(call(cookie, 'DELETE', `/users/${person.email}/sso-account`));

    expect(await rowsOf(admin)).toEqual(rows);
    expect(await rowsOf(foreign)).toEqual([]);
  }, 120_000);

  it('a service account whose credential cannot be created', async () => {
    const admin = await newAdmin();
    await newCredential(admin);
    const rows = await rowsOf(admin);
    expect(rows).toHaveLength(1);
    let isHit = false;
    broken = (text) => {
      const blocks = /insert\s+into\s+"auth"\."api_?key"/i.test(text);
      isHit ||= blocks;
      return blocks;
    };

    const identifier = `svc-a${randomUUID().slice(0, 12)}`;
    const { status } = await call(admin.cookie, 'POST', '/service-accounts', { identifier });

    expect([status, isHit]).toEqual([500, true]);
    expect(await rowsOf(admin)).toEqual(rows);
  }, 60_000);

  it('a rotation whose old credential cannot be revoked', async () => {
    const admin = await newAdmin();
    const { id } = await newCredential(admin);
    const rows = await rowsOf(admin);
    expect(rows).toHaveLength(1);
    broken = (text, values) =>
      /insert\s+into\s+"?machine_credential_revocation\b/i.test(text) && values.includes(id);

    const { status } = await call(admin.cookie, 'POST', `/credentials/${id}/rotate`);

    expect([status, await isRevoked(id)]).toEqual([500, false]);
    expect(await rowsOf(admin)).toEqual(rows);
  }, 60_000);

  it('an acceptance that is undone', async () => {
    const admin = await newAdmin();
    const invited = await invite(admin);
    const rows = await rowsOf(admin);
    expect(rows).toHaveLength(1);
    broken = (text, values) =>
      /^delete from auth\.verification\b/i.test(text) &&
      values.includes(`invitation-accept:${invited.id}`);

    const { status } = await accept(invited, { password: NEW_PASSWORD });

    expect([status, await invitationState(invited.id)]).toEqual([500, 'pending']);
    expect(await rowsOf(admin)).toEqual(rows);
  }, 60_000);

  it('people and service accounts, which have their change event, have none of their own', async () => {
    const admin = await newAdmin();
    const { cookie, tenantId } = admin;
    const changes = async () =>
      (await authRows('select seq from catalog_change_event where tenant_id = $1', [tenantId]))
        .length;
    const email = newEmail('created');
    const identifier = `svc-a${randomUUID().slice(0, 12)}`;
    const steps: readonly (() => Promise<Answer>)[] = [
      () => call(cookie, 'POST', '/users', { email, name: 'Audit Created', role: 'member' }),
      () => call(cookie, 'PUT', `/users/${email}/status`, { status: 'Disabled' }),
      () => call(cookie, 'PUT', `/users/${email}/status`, { status: 'Active' }),
      () => call(cookie, 'POST', '/service-accounts', { identifier }),
      () => call(cookie, 'PUT', `/users/${identifier}/status`, { status: 'Disabled' }),
      () => call(cookie, 'DELETE', `/service-accounts/${identifier}`),
    ];
    for (const step of steps) {
      const before = await changes();
      await done(step());
      expect(await changes()).toBeGreaterThan(before);
    }

    // The two are of the credential of the service account.
    const rows = (await rowsOf(admin)).map(recordOf);
    expect(rows).toMatchObject([
      { kind: 'credential', action: 'created' },
      { kind: 'credential', action: 'updated', after: { state: 'revoked' } },
    ]);
  }, 60_000);

  it('the operator, and a password that is reset', async () => {
    const admin = await newAdmin();
    const { tenantId, userId, email, slug } = admin;
    await done(deleteOrganization(admin));
    const rows = await rowsOf(admin);
    expect(rows).toHaveLength(1);
    const env = {
      REVERSAL_DATABASE_URL:
        'postgres://tayzu_deletion_admin@reversal.invalid:5432/tayzu?sslmode=verify-full',
      TAYZU_OPERATOR_ID: 'gh:151515',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:4318',
    };

    expect(
      await cancelOrgDeletionMain({
        tenantId,
        env,
        pool: (await getDeletionAdminTestDatabase()).pool,
        telemetry: { shutdown: () => harness.forceFlush() },
      }),
    ).toEqual({ outcome: 'cancelled' });

    expect(await secondFactorsOf(admin)).toHaveLength(1);
    await recoverAdminMfa({
      env: { ...env, AUTH_DATABASE_URL: process.env['DATABASE_URL'], EMAIL_PROVIDER: 'none' },
      args: ['--organization-slug', slug, '--email', email, '--approver', 'appr-1'],
      authPool: pools.authPool,
      sender,
    });
    expect(await secondFactorsOf(admin)).toEqual([]);

    const authPool = pools.authPool;
    const store = createResetTokenStore({ authPool, withUserLock: createWithUserLock(authPool) });
    const { id, token } = await store.issue(userId);
    const body = { id, token, newPassword: NEW_PASSWORD };
    expect(await done(call('', 'POST', '/auth/password-reset/confirm', body))).toEqual({
      completed: true,
    });

    expect(await rowsOf(admin)).toEqual(rows);
  }, 60_000);

  it('somebody in no organization links their own account', async () => {
    const person = await newAccount();
    const sub = `sub-${randomUUID()}`;
    const failed = await writeFailures({});

    await selfLink(await sessionOf(person), person, sub);

    expect(await ssoAccountsOf(person.userId)).toMatchObject([{ account_id: sub }]);
    expect(
      await authRows('select seq from audit_event where resource_id = $1', [person.userId]),
    ).toEqual([]);
    expect((await writeFailures({})).events).toHaveLength(failed.events.length);
  }, 60_000);
});

it('no secret is in any record (015 task 2.4; design D3, Q13)', async () => {
  const admin = await newAdmin();
  const { id, secret } = await newCredential(admin);
  const rotated = await done(call(admin.cookie, 'POST', `/credentials/${id}/rotate`));
  const account = await newServiceAccount(admin);
  const invited = await invite(admin);
  await done(accept(invited, { password: NEW_PASSWORD }));
  const [linked, own] = [await newMember(admin), await newMember(admin)];
  const subjects = [`sub-${randomUUID()}`, `sub-${randomUUID()}`] as const;
  await done(link(admin, linked, subjects[0]));
  await selfLink(await sessionOf(own), own, subjects[1]);
  await done(call(admin.cookie, 'DELETE', `/users/${linked.email}/sso-account`));

  const rows = await rowsOf(admin);

  expect(rows).toHaveLength(8);
  const text = JSON.stringify(rows);
  for (const hidden of [
    secret,
    rotated['secret'] as string,
    account.secret,
    invited.token,
    invited.link,
    NEW_PASSWORD,
    PASSWORD,
    ...subjects,
  ]) {
    expect(hidden).toEqual(expect.any(String));
    expect(text).not.toContain(hidden);
  }
}, 60_000);
