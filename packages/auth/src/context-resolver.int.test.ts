/**
 * Integration test for task 3.1 (design D3, D19;
 * `specs/auth-and-rbac/spec.md`, "Session and tenant resolution").
 *
 * "`resolveContext(headers)` in `packages/auth`: the session-cookie branch
 * resolves `{ tenantId: session.activeOrganizationId, actor: { type: 'user',
 * id: user.id } }`." This file covers exactly the three scenarios task 3.1's
 * own Verify clause names, quoted from `specs/auth-and-rbac/spec.md`:
 *
 * #### Scenario: Session cookie resolves a human context
 * - GIVEN a signed-in user with an active organization
 * - WHEN they call a catalog operation over HTTP
 * - THEN it runs with `actor.type` `user` and `tenantId` equal to their
 *   active organization
 *
 * #### Scenario: Missing credential is rejected like a missing context
 * - WHEN a catalog operation is called over HTTP with no session cookie and
 *   no `Authorization` header
 * - THEN it fails exactly as `CATALOG_CONTEXT_REQUIRED`
 *
 * #### Scenario: Session without an active organization is rejected
 * - WHEN a signed-in user with no active organization calls a catalog
 *   operation
 * - THEN it fails exactly as `CATALOG_CONTEXT_REQUIRED`
 *
 * The surrounding requirement text (same spec section) is the source for the
 * exact resolved shape asserted by the first scenario: "A valid session
 * cookie MUST resolve to `{ tenantId: session.activeOrganizationId, actor: {
 * type: 'user', id: user.id } }`." The requirement's other two clauses
 * ("This resolution MUST run before the catalog operation pipeline" and "It
 * MUST NOT read `tenantId` or `actor` from the request body, path, or query
 * string") are not exercised here: `apps/api` (group 11) does not exist yet,
 * so there is no pipeline or request body/path/query to observe
 * `resolveContext` ignoring; the "onBehalfOf" clause is task 3.4's own
 * Verify-named scenario, not this one's.
 *
 * ## Assumed API of `./context-resolver.ts` (task 3.1; does not exist yet)
 *
 * ```ts
 * export interface ContextResolverOptions {
 *   // The Better Auth instance whose session cookie `resolveContext`
 *   // resolves against (`./auth.js`'s `createAuth`, task 2.1).
 *   readonly auth: AuthInstance;
 * }
 *
 * export interface ResolvedActor {
 *   readonly type: 'user';
 *   readonly id: string;
 * }
 *
 * export interface ResolvedContext {
 *   readonly tenantId: string;
 *   readonly actor: ResolvedActor;
 * }
 *
 * export type ContextResolver = (headers: Headers) => Promise<ResolvedContext>;
 *
 * export function createContextResolver(options: ContextResolverOptions): ContextResolver;
 * ```
 *
 * `createContextResolver(options)` is this file's own assumption, not
 * something the design or `tasks.md` spells out verbatim: `tasks.md`
 * consistently writes the call site as `resolveContext(headers)` (task 3.1
 * and 3.4 alike), a one-argument call, while `resolveContext` still needs
 * access to the `AuthInstance` built by `createAuth` (task 2.1) to look up a
 * session at all. A factory returning the bound one-argument function is the
 * same "options object in, function/instance out" shape this package already
 * uses for `createAuth(options): AuthInstance` and
 * `preAuthRateLimitPlugin(options)` (`./rate-limit/pre-auth-rate-limit.ts`),
 * so `const resolveContext = createContextResolver({ auth });` then
 * `resolveContext(headers)` matches every call site `tasks.md` writes,
 * literally. Flagged explicitly here and in this file's own report to the
 * orchestrator, per this assignment's own instructions, in case task 3.1's
 * green phase settles on a different shape (for example a bare two-argument
 * `resolveContext(auth, headers)`) -- the scenario coverage below does not
 * depend on which shape wins, only the constructor call at the top of each
 * `describe` block would need to change.
 *
 * This file deliberately does **not** import `CatalogContext`/`CatalogError`
 * from `@tayzu/catalog`: `packages/auth/package.json` does not declare
 * `@tayzu/catalog` as a dependency (only `@tayzu/db` and
 * `@tayzu/observability`), and `@tayzu/catalog`'s own package entry
 * (`src/index.ts`) currently exports nothing anyway. The design's own
 * "`CatalogContext.actor.onBehalfOf` (001 D3) is reused, not redefined" note
 * is read as reusing the *shape* the requirement's prose already spells out
 * in full (`{ tenantId, actor: { type, id } }`), not as evidence that
 * `@tayzu/auth` imports the type or the `CatalogError` class from
 * `@tayzu/catalog` -- doing so would need a new declared dependency, an
 * implementation decision that belongs to the green phase, not to this test.
 * The "fails exactly as `CATALOG_CONTEXT_REQUIRED`" clause is asserted the
 * same way throughout: whatever `resolveContext` rejects with must carry a
 * `code` property equal to the string `'CATALOG_CONTEXT_REQUIRED'`, checked
 * structurally (`expect(...).rejects.toMatchObject({ code: ... })`), which
 * passes equally whether the green phase throws a real, imported
 * `CatalogError` or a package-local error object shaped the same way.
 *
 * ## Why this is expected to fail for the right reason right now
 *
 * `./context-resolver.ts` does not exist: `packages/auth/src/` has no file
 * by that name (confirmed by listing the directory before writing this
 * file). Every test below therefore fails on the same root cause, a
 * `Cannot find module './context-resolver.js'` (or equivalent
 * `ERR_MODULE_NOT_FOUND`) raised while this file's own module graph loads --
 * not a typo, a wrong import path elsewhere, or a broken fixture: every
 * other import in this file (`./auth.js`, `./persistence/schema.js`,
 * `@tayzu/db`, `./__fixtures__/registered-harness.js`) already exists and is
 * exercised, unchanged, by `auth-flow.int.test.ts` and
 * `pre-auth-rate-limit.int.test.ts` in this same package.
 *
 * ## Why this test connects, seeds and asserts the way it does
 *
 * Same shared-`DATABASE_URL` / `runMigrations`-then-`randomUUID()`-per-test
 * isolation pattern every other int test file in `@tayzu/auth` already
 * establishes (`auth-flow.int.test.ts`, `pre-auth-rate-limit.int.test.ts`,
 * `enumeration-resistance.int.test.ts`), and the same
 * `drizzle(url, { schema: authSchema })` handle those files use
 * (`@better-auth/drizzle-adapter`'s model resolution needs the Drizzle
 * instance to have been constructed with that schema).
 *
 * Real session cookies are obtained by signing up/in through
 * `auth.handler(new Request(...))`, not `auth.api.signUpEmail`/
 * `signInEmail`: the latter never produces an HTTP `Response` at all (no
 * `Set-Cookie` header to read back), and `resolveContext(headers)`'s own
 * contract is to resolve a `Headers` object carrying a real `cookie` header,
 * the same shape a browser would send. Every request below carries its own
 * fresh, random `x-forwarded-for` IP (`randomIp()`, same helper shape as
 * `pre-auth-rate-limit.int.test.ts`'s own), per this task's own instructions
 * -- `./auth.ts` (task 2.5, already green) disables Better Auth's built-in
 * IP+path rate limiter unconditionally and only enables the custom
 * IP+email-keyed limiter when `createAuth` is given a `rateLimit` option
 * (which this file never passes), so no request below is at risk of being
 * throttled either way; the fresh IP is included anyway for hygiene and
 * consistency with every other int test file in this package that drives
 * `auth.handler` directly.
 *
 * "A user with exactly one membership gets an active organization
 * automatically" is task 2.4's own, already-green
 * `databaseHooks.session.create.before` behavior (`./auth.ts`, verified
 * directly by `auth-flow.int.test.ts`'s own sign-in-telemetry describe
 * block): a session created for a user who belongs to exactly one
 * organization gets that organization as `activeOrganizationId`; a session
 * created for a user with zero memberships gets `null`. So the first
 * scenario below signs a user up (zero memberships at that point), creates
 * one organization for them (`auth.api.createOrganization`, the same
 * in-process, no-headers call `auth-flow.int.test.ts` already uses), and
 * then signs in again -- the *second* session, created after the membership
 * row exists, is the one whose cookie is read back -- while the third
 * scenario signs a user up and stops there, reading the sign-up response's
 * own session cookie directly, with no organization ever created for that
 * user.
 */
import { generateKeyPairSync, randomInt, randomUUID, sign } from 'node:crypto';

import type { Attributes } from '@opentelemetry/api';
import { SeverityNumber } from '@opentelemetry/api-logs';
import { runMigrations, withTenantTransaction } from '@tayzu/db';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Import order is load-bearing (task 2.4; design D1; `packages/observability/
// CLAUDE.md`, "Import order"): the harness must register before `./auth.js`,
// which imports a telemetry/instruments module that creates its tracer,
// meter and logger at import time. Same rationale as
// `enumeration-resistance.int.test.ts`'s identical import-order comment,
// even though this file asserts no telemetry itself: an unregistered harness
// would make `./auth.js`'s own instruments permanent no-ops for every other
// test file sharing the module graph within the same worker.
import {
  bootstrapTestTenant,
  createAdminUser,
  signInAdminUser,
  seedUserRow,
  testAppPool,
} from './__fixtures__/admin-user.js';
import { registration, type TelemetryTestHarness } from './__fixtures__/registered-harness.js';
import { createAuth, type AuthInstance } from './auth.js';
// The module under test (task 3.1). Does not exist yet -- see this file's
// own module doc comment, "Why this is expected to fail for the right
// reason right now".
import { createContextResolver, readMemberPrincipal } from './context-resolver.js';
import * as packageIndex from './index.js';
// Task 5.4's own two new scenarios (below, at the end of this file's one
// `describe` block) reuse task 5.1's and 5.3's already-green production
// code, unchanged, to provision a real machine credential and exchange it
// for a real access token -- neither import below is "the module under
// test" for task 5.4 (that is still `./context-resolver.js`'s still-missing
// access-token branch, see each new test's own doc comment).
import { createMachineCredential, revokeMachineCredential } from './machine-credentials.js';
import type { CreatedMachineCredential } from './machine-credentials.js';
import * as authSchema from './persistence/schema.js';
import { exchangeMachineToken } from './token-exchange.js';
import { TEST_SECRET } from './__fixtures__/test-secret.js';

/** Same fail-fast pattern as every other int test file in this repo. */
function databaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (url === undefined || url.trim() === '') {
    throw new Error(
      'DATABASE_URL is not set: the int project global setup should have stopped this run.',
    );
  }
  return url;
}

function connect(url: string): ReturnType<typeof drizzle<typeof authSchema>> {
  return drizzle(url, { schema: authSchema });
}

type TestDb = ReturnType<typeof connect>;

async function endQuietly(closeable: {
  on(event: 'error', listener: (error: unknown) => void): unknown;
  end(): Promise<void>;
}): Promise<void> {
  closeable.on('error', () => {
    // Expected only during teardown; nothing left to report it to.
  });
  await closeable.end();
}

function randomIp(): string {
  const octet = (): string => randomInt(1, 255).toString(10);
  return `10.${octet()}.${octet()}.${octet()}`;
}

function randomEmail(): string {
  return `resolver-${randomUUID()}@example.test`;
}

function randomSlug(): string {
  return `resolver-org-${randomUUID()}`;
}

/** A password long enough for Better Auth's default 8-character minimum. */
const TEST_PASSWORD = 'correct horse battery staple';
const TEST_USER_NAME = 'Context Resolver Test User';

// Task 18.1 (design D22): this file no longer drives `auth.handler`/
// `auth.api` directly for user provisioning -- every fixture below goes
// through `./__fixtures__/admin-user.js`'s `createAdminUser`/
// `signInAdminUser`/`bootstrapTestTenant` instead (no self-service
// `/sign-up/email` route left to call), so the local `handlerOf`/`apiOf`/
// `postJson`/`cookieHeaderFrom`/response-body-shape helpers every earlier
// revision of this file defined are no longer needed here.

type SessionRow = {
  readonly active_organization_id: string | null;
};

async function findSessionByToken(db: TestDb, token: string): Promise<SessionRow | undefined> {
  const result = await db.execute<SessionRow>(sql`
    select active_organization_id from auth.session where token = ${token}
  `);
  return result.rows[0];
}

/**
 * Task 3.6 (design D19): removes the `auth.member` row naming `userId` as a
 * member of `organizationId`, direct SQL against the same schema
 * `context-resolver.int.test.ts`'s other queries already read (`auth.member`,
 * `packages/auth/src/persistence/schema.ts`'s `member` table) -- standing in
 * for "a membership row removed after the session was established", the
 * fixture task 3.6's own Verify clause names explicitly, independent of
 * whatever `resolveContext` itself does with the resulting stale session.
 */
async function deleteMembership(db: TestDb, organizationId: string, userId: string): Promise<void> {
  await db.execute(sql`
    delete from auth.member where organization_id = ${organizationId} and user_id = ${userId}
  `);
}

/**
 * "fails exactly as `CATALOG_CONTEXT_REQUIRED`" (spec, both rejection
 * scenarios below): whatever `resolveContext` rejects with must carry a
 * `code` property equal to this string, checked structurally so this file
 * does not need to import `CatalogError` from `@tayzu/catalog` (see this
 * file's own module doc comment for why).
 */
async function expectContextRequiredRejection(promise: Promise<unknown>): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code: 'CATALOG_CONTEXT_REQUIRED' });
}

/**
 * `./context-resolver.js` does not exist yet (see this file's own module
 * doc comment), so the `createContextResolver` binding this file imports
 * from it resolves to `any` at the type level. This local factory type
 * (the same "Assumed API" shape documented at the top of this file) is cast
 * onto that binding once, here, so every call site below is a type-checked,
 * non-`any` function call instead of an unsafe one -- the same
 * "introspect/extend the narrower production type locally" pattern
 * `auth-flow.int.test.ts`'s own `AuthApiSurface` already establishes for
 * `auth.api`.
 */
type ContextResolverFactory = (options: {
  readonly auth: AuthInstance;
  readonly revocationPool: TestDb['$client'];
}) => (headers: Headers) => Promise<unknown>;

/**
 * The narrow slice of `auth.api.signJWT`'s installed, `serverOnly` endpoint
 * (`better-auth@1.7.6`, `dist/plugins/jwt/index.mjs`) task 5.4's own
 * "Expired machine access token is rejected" scenario needs: the same
 * primitive `./token-exchange.ts`'s own, already-green `exchangeMachineToken`
 * (task 5.3) calls internally to mint a real access token, exposed here
 * because that scenario needs one whose `iat`/`exp` are already an hour in
 * the past -- not something `exchangeMachineToken`'s own, fixed "+1 hour from
 * now" call can ever produce (see `signExpiredMachineToken`'s own doc
 * comment below for why this is built this way instead of waiting or faking
 * the system clock).
 */
interface SignJwtApiSurface {
  signJWT(args: {
    body: { payload: Record<string, unknown> };
  }): Promise<{ readonly token: string }>;
}

function signJwtOf(auth: AuthInstance): SignJwtApiSurface {
  return auth.api as SignJwtApiSurface;
}

/** design D5: "a 1-hour access token." Mirrors `./token-exchange.ts`'s own identically-named constant. */
const ONE_HOUR_SECONDS = 60 * 60;
const TWO_HOURS_SECONDS = 2 * ONE_HOUR_SECONDS;

/**
 * Builds an access token carrying the exact `{ tenantId, actor: { type, id }
 * }` claim shape design D5 names for `POST /v1/auth/token`'s own minted
 * token (`./token-exchange.ts`'s `exchangeMachineToken`, task 5.3) -- but
 * with an explicit `iat`/`exp` pair already an hour in the past, standing in
 * for "an access token issued more than 1 hour ago" (task 5.4's own
 * Verify-named scenario), the same "manipulate the persisted/signed
 * timestamp directly rather than waiting a real hour or faking the system
 * clock" practice `session-policy.int.test.ts`'s own idle-timeout fixtures
 * already establish for this package, adapted here to a signed JWT claim
 * instead of a database row -- a machine access token carries its own expiry
 * inside the token itself, not in a queryable column, so there is no row to
 * backdate.
 */
async function signExpiredMachineToken(
  auth: AuthInstance,
  credential: CreatedMachineCredential,
): Promise<string> {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const signed = await signJwtOf(auth).signJWT({
    body: {
      payload: {
        tenantId: credential.organizationId,
        actor: { type: credential.actorKind, id: credential.id },
        iat: nowSeconds - TWO_HOURS_SECONDS,
        exp: nowSeconds - ONE_HOUR_SECONDS,
      },
    },
  });
  return signed.token;
}

describe('resolveContext: session-cookie branch (task 3.1, design D3, D19)', () => {
  let db: TestDb;
  let auth: AuthInstance;
  let resolveContext: (headers: Headers) => Promise<unknown>;
  let appPool: TestDb['$client'];

  beforeAll(async () => {
    db = connect(databaseUrl());
    await runMigrations(db.$client);
    auth = createAuth({ db, secret: TEST_SECRET });
    appPool = connect(databaseUrl()).$client;
    appPool.on('connect', (client) => {
      void client.query('SET ROLE tayzu_app');
    });
    resolveContext = (createContextResolver as ContextResolverFactory)({
      auth,
      revocationPool: appPool,
    });
  }, 60_000);

  afterAll(async () => {
    await endQuietly(appPool);
    await endQuietly(db.$client);
  });

  it('Session cookie resolves a human context', async () => {
    // GIVEN "a signed-in user with an active organization": task 18.1
    // (design D22) provisions this through the admin-creation path
    // (`./__fixtures__/admin-user.js`'s `bootstrapTestTenant`) instead of
    // Better Auth's own `/sign-up/email` route -- the created user's one
    // organization membership already exists before `bootstrapTestTenant`'s
    // own, single sign-in call, so that session already carries it as its
    // `activeOrganizationId` (task 2.4's own, already-green
    // exactly-one-membership rule).
    const email = randomEmail();
    const tenant = await bootstrapTestTenant(auth, {
      pool: testAppPool(),
      name: TEST_USER_NAME,
      email,
      password: TEST_PASSWORD,
      organizationName: 'Context Resolver Test Org',
      organizationSlug: randomSlug(),
      ip: randomIp(),
    });

    // GIVEN sanity check: the session row this cookie names really does
    // carry the created organization as its active one, independent of
    // whatever `resolveContext` itself does with it.
    const sessionRow = await findSessionByToken(db, tenant.token);
    expect(
      sessionRow?.active_organization_id,
      "the signed-in session's active_organization_id is the created organization",
    ).toBe(tenant.organizationId);

    const resolved = await resolveContext(new Headers({ cookie: tenant.cookie }));

    // Requirement text: "A valid session cookie MUST resolve to
    // `{ tenantId: session.activeOrganizationId, actor: { type: 'user', id:
    // user.id } }`." Scenario THEN: "it runs with `actor.type` `user` and
    // `tenantId` equal to their active organization."
    // Task 9.5, Q26: the organization creator is the Better Auth `owner`,
    // which resolves the Cerbos role `admin`; teams and moderated blueprints
    // stay empty until group 12.
    expect(resolved).toEqual({
      tenantId: tenant.organizationId,
      actor: { type: 'user', id: tenant.userId },
      principal: {
        roles: ['admin'],
        teams: [],
        moderatedBlueprints: [],
        // 005 D4: the identifier of the caller's `_user` entity, their email.
        userIdentifier: email,
      },
    });
  });

  it('Missing credential is rejected like a missing context', async () => {
    // WHEN: no session cookie and no Authorization header at all.
    await expectContextRequiredRejection(resolveContext(new Headers()));
  });

  it('Session without an active organization is rejected', async () => {
    const email = randomEmail();

    // Task 18.1 (design D22): an admin-created user with zero memberships
    // (`./__fixtures__/admin-user.js`, no self-service `/sign-up/email` left
    // to call) -- task 2.4's own exactly-one-membership rule leaves
    // `activeOrganizationId` `null` on the resulting session (no
    // organization is ever created for this user).
    const adminUser = await createAdminUser(auth, {
      name: TEST_USER_NAME,
      email,
      password: TEST_PASSWORD,
    });
    const signedIn = await signInAdminUser(auth, {
      email,
      password: TEST_PASSWORD,
      ip: randomIp(),
    });
    expect(signedIn.userId).toBe(adminUser.userId);

    // GIVEN sanity check: this session really has no active organization,
    // independent of whatever `resolveContext` itself does with it.
    const sessionRow = await findSessionByToken(db, signedIn.token);
    expect(
      sessionRow?.active_organization_id,
      "a zero-membership user's session has no active organization",
    ).toBeNull();

    // WHEN: a signed-in user with no active organization calls a catalog
    // operation (here, `resolveContext` itself, standing in for the
    // pipeline stage that would call it -- `apps/api` does not exist yet).
    await expectContextRequiredRejection(resolveContext(new Headers({ cookie: signedIn.cookie })));
  });

  /**
   * Task 3.4 (design D3; `specs/auth-and-rbac/spec.md`, "HTTP requests
   * resolve to a catalog context or fail exactly like a missing context"),
   * quoted in full:
   *
   * #### Scenario: A client-supplied onBehalfOf value is ignored
   * - GIVEN a valid session cookie or machine access token
   * - WHEN the caller additionally supplies an `onBehalfOf` value in the
   *   request body, path, query string, or a header
   * - THEN the resolved context's `actor.onBehalfOf` is not set from that
   *   value, and the operation is attributed to the resolved actor alone
   *
   * This exercises only the session-cookie half of the scenario's GIVEN
   * clause (a valid session cookie): the machine-access-token half is task
   * 5.4's own branch of `resolveContext`, which does not exist yet (see this
   * file's own module doc comment on scope).
   *
   * `resolveContext`'s own signature is `(headers: Headers) =>
   * Promise<ResolvedContext>` (`./context-resolver.ts`): it has no parameter
   * through which a request body, path, or query string could ever reach it
   * at all, so those three of the WHEN clause's four vectors are unreachable
   * by construction at this call boundary, exactly as `./context-resolver.ts`'s
   * own doc comment already argues ("this module never reads request body,
   * path, or query string at all"). The one vector `resolveContext` could
   * conceivably read is a header, so this test supplies the client-side
   * `onBehalfOf` value the same way `x-tayzu-risk` (design D4) is supplied --
   * as a plain request header, here named `x-tayzu-on-behalf-of` (no
   * canonical header name for this appears anywhere in the spec or design,
   * because D3 states plainly that this field is "not reachable over HTTP in
   * 002's scope" at all; any header name choice with the value ignored
   * satisfies the requirement).
   *
   * The THEN clause ("the resolved context's `actor.onBehalfOf` is not set
   * from that value, and the operation is attributed to the resolved actor
   * alone") is checked with `toEqual`, the same exact-shape check the first
   * scenario in this file uses: `ResolvedContext.actor` has no `onBehalfOf`
   * property in its resolved value at all, matching design D3's "is reused,
   * not redefined, but is not reachable over HTTP in 002's scope" -- there is
   * no `onBehalfOf`-shaped field to have been set from the header, and the
   * resolved `actor` is exactly `{ type: 'user', id: signUp.user.id }`, the
   * real signed-in user, never the header's attempted override.
   */
  it('A client-supplied onBehalfOf value is ignored', async () => {
    // GIVEN "a valid session cookie": task 18.1 (design D22) provisions this
    // through the admin-creation path (`./__fixtures__/admin-user.js`'s
    // `bootstrapTestTenant`), the same replacement the first scenario in
    // this file uses, so the session under test has an active organization.
    const email = randomEmail();
    const tenant = await bootstrapTestTenant(auth, {
      pool: testAppPool(),
      name: TEST_USER_NAME,
      email,
      password: TEST_PASSWORD,
      organizationName: 'OnBehalfOf Test Org',
      organizationSlug: randomSlug(),
      ip: randomIp(),
    });

    // WHEN: the caller additionally supplies an onBehalfOf value in a
    // header, alongside the otherwise-valid session cookie. A different,
    // unrelated user id (a random UUID, not any real user this suite has
    // created) stands in for the "different principal" a forged attribution
    // would name.
    const forgedOnBehalfOfUserId = randomUUID();
    const resolved = await resolveContext(
      new Headers({
        cookie: tenant.cookie,
        'x-tayzu-on-behalf-of': forgedOnBehalfOfUserId,
      }),
    );

    // THEN: the resolved context's actor carries no onBehalfOf value taken
    // from that header, and the operation is attributed to the resolved
    // actor (the real signed-in user) alone -- the identical shape the first
    // scenario in this file asserts for the same session, `onBehalfOf`
    // header or not.
    // Task 9.5, Q26: the owner resolves `admin`; the forged header changes
    // nothing.
    expect(resolved).toEqual({
      tenantId: tenant.organizationId,
      actor: { type: 'user', id: tenant.userId },
      principal: {
        roles: ['admin'],
        teams: [],
        moderatedBlueprints: [],
        // 005 D4: the identifier of the caller's `_user` entity, their email.
        userIdentifier: email,
      },
    });
    expect(tenant.token.length, 'sanity: sign-in produced a real session').toBeGreaterThan(0);
  });

  /**
   * Task 3.6 (design D19; `specs/auth-and-rbac/spec.md`, "Tenant-switch
   * membership is independently re-verified"), quoted in full:
   *
   * #### Scenario: Context resolution independently rejects a stale non-membership
   * - GIVEN a session whose `activeOrganizationId` names an organization the
   *   user is no longer a member of
   * - WHEN a catalog operation is called with that session
   * - THEN it fails exactly as `CATALOG_CONTEXT_REQUIRED`
   *
   * The requirement text above the scenario is explicit that this is a
   * *second*, independent check, not a re-derivation of Better Auth's own
   * `setActiveOrganization` membership check (task 3.5's own scenario,
   * `active-org.int.test.ts`): "`resolveContext()`'s session-cookie branch
   * MUST independently re-verify, via a membership-row lookup, that
   * `session.activeOrganizationId` names an organization the session's user
   * currently belongs to, using a cache no older than a few seconds. A
   * failed or unavailable re-verification MUST fail closed, with the same
   * status and body as `CATALOG_CONTEXT_REQUIRED`." This test's GIVEN clause
   * ("a membership row removed after the session was established", task
   * 3.6's own Verify clause) is exactly the case that check exists for: the
   * session row itself still carries the organization as its
   * `activeOrganizationId` (nothing here touches the session row, unlike
   * task 3.5's `setActiveOrganization` scenario), so only an independent
   * membership-row lookup -- not merely trusting the session's own column --
   * can catch it.
   *
   * ## Why this is expected to fail for the right reason right now
   *
   * `./context-resolver.ts`'s own module doc comment (task 3.1) says so
   * directly: "the independent membership re-check (task 3.6, design D19)
   * are later tasks' own red/green cycles, not implemented here." Its
   * `createContextResolver` resolves a session's `activeOrganizationId`
   * straight from the session row, with no membership-table lookup at all
   * (`./context-resolver.ts`, current source, confirmed by reading it before
   * writing this test) -- so this test is expected to fail as a plain
   * **assertion failure**: the promise below resolves successfully (the
   * stale organization id, the real signed-up user) instead of rejecting
   * with `CATALOG_CONTEXT_REQUIRED`. Not a missing export or a typo: every
   * import this file uses already exists and is exercised, unchanged, by the
   * three scenarios above in this same file.
   *
   * ## Why this test seeds and asserts the way it does
   *
   * Same "sign up, create org, sign in again" sequence this file's first
   * scenario ("Session cookie resolves a human context") already
   * establishes, so the session under test starts with a real active
   * organization the user is genuinely a member of -- the GIVEN sanity check
   * below confirms that, independent of whatever `resolveContext` itself
   * does with it, the same pattern every other scenario in this file
   * follows. `deleteMembership` (above) then removes the `auth.member` row
   * *after* that session already exists, leaving the session row's own
   * `active_organization_id` column untouched (unlike task 3.5's scenario,
   * which is about `setActiveOrganization` itself mutating that column) --
   * the precise "stale non-membership" this scenario names: a session that
   * still says it belongs to an organization its user no longer does.
   */
  it('Context resolution independently rejects a stale non-membership', async () => {
    // GIVEN, step 1: task 18.1 (design D22) provisions a user who is a
    // member of a real organization through the admin-creation path
    // (`./__fixtures__/admin-user.js`'s `bootstrapTestTenant`), the same
    // replacement this file's first scenario uses -- the membership row
    // already exists before `bootstrapTestTenant`'s own, single sign-in
    // call, so that session already carries it as its `activeOrganizationId`
    // (task 2.4's exactly-one-membership rule).
    const tenant = await bootstrapTestTenant(auth, {
      pool: testAppPool(),
      name: TEST_USER_NAME,
      email: randomEmail(),
      password: TEST_PASSWORD,
      organizationName: 'Stale Membership Test Org',
      organizationSlug: randomSlug(),
      ip: randomIp(),
    });

    // GIVEN sanity check: the session really is active on the created
    // organization before the membership row is removed, independent of
    // whatever `resolveContext` itself does with it.
    const sessionRow = await findSessionByToken(db, tenant.token);
    expect(
      sessionRow?.active_organization_id,
      "the signed-in session's active_organization_id is the created organization",
    ).toBe(tenant.organizationId);

    // GIVEN, step 2: "a session whose `activeOrganizationId` names an
    // organization the user is no longer a member of" -- the membership row
    // is removed *after* the session above was already established, leaving
    // the session row's own `active_organization_id` column unchanged.
    await deleteMembership(db, tenant.organizationId, tenant.userId);

    // WHEN "a catalog operation is called with that session" (here,
    // `resolveContext` itself, standing in for the pipeline stage that would
    // call it -- `apps/api` does not exist yet, the same substitution this
    // file's other scenarios already make).
    // THEN "it fails exactly as `CATALOG_CONTEXT_REQUIRED`".
    await expectContextRequiredRejection(resolveContext(new Headers({ cookie: tenant.cookie })));
  });

  /**
   * Task 5.4 (design D5, D21; `specs/auth-and-rbac/spec.md`, "HTTP requests
   * resolve to a catalog context or fail exactly like a missing context"),
   * quoted in full:
   *
   * #### Scenario: Expired machine access token is rejected
   * - WHEN a catalog operation is called with an access token issued more
   *   than 1 hour ago
   * - THEN it fails exactly as `CATALOG_CONTEXT_REQUIRED`
   *
   * The requirement text above the scenario is the source for "a valid
   * machine access token MUST resolve to `{ tenantId, actor: { type:
   * 'integration'|'agent', id } }` per the token's own claims" and "an
   * invalid or expired token MUST be rejected with the same status and body
   * as `CATALOG_CONTEXT_REQUIRED`" -- the same structural rejection shape
   * `expectContextRequiredRejection` (above) already asserts throughout this
   * file for the session-cookie branch's own rejection cases.
   *
   * ## Why this is expected to fail for the right reason right now
   *
   * `./context-resolver.ts`'s own module doc comment (task 3.1) says
   * "Machine access tokens (task 5.4) ... are later tasks' own red/green
   * cycles, not implemented here" -- confirmed by reading the current
   * source: `createContextResolver`'s returned function never reads an
   * `authorization` header at all, so a request carrying only one (no
   * `cookie` header) falls straight through to `api.getSession`, which
   * resolves `null` for a request with no session cookie -- the same
   * "Missing credential is rejected like a missing context" path this file's
   * second scenario already exercises. This scenario is therefore expected
   * to **pass already, but for the wrong reason**: `resolveContext` rejects
   * with `CATALOG_CONTEXT_REQUIRED` today regardless of whether the bearer
   * token is expired, fresh, malformed, or entirely absent, because it never
   * looks at the `authorization` header's contents at all yet -- there is no
   * expiry-specific behavior here yet to have failed. This scenario is
   * included anyway, per task 5.4's own Verify clause naming it explicitly,
   * and is meaningful only together with the next scenario below (a fresh,
   * valid access token, which genuinely fails today): together, the two
   * demonstrate that only an expired token should be rejected, once the
   * access-token branch exists, rather than every bearer token
   * indiscriminately as today's placeholder behavior happens to do. Flagged
   * explicitly here, and in this file's own report to the orchestrator, per
   * this assignment's own instructions ("If they already pass because a
   * library already behaves this way, say so clearly instead of forcing a
   * failure").
   */
  it('Expired machine access token is rejected', async () => {
    const admin = await bootstrapTestTenant(auth, {
      pool: testAppPool(),
      name: TEST_USER_NAME,
      email: randomEmail(),
      password: TEST_PASSWORD,
      organizationName: 'Expired Token Test Org',
      organizationSlug: randomSlug(),
      ip: randomIp(),
    });

    // GIVEN: "an access token issued more than 1 hour ago" -- built with the
    // exact claim shape `POST /v1/auth/token` (task 5.3, `./token-exchange.ts`)
    // mints for a real credential, but an `iat`/`exp` pair already an hour in
    // the past instead of an hour in the future (see `signExpiredMachineToken`'s
    // own doc comment for why this is built this way rather than waiting a
    // real hour or faking the system clock).
    const credential = await createMachineCredential(auth, {
      userId: admin.userId,
      organizationId: admin.organizationId,
      name: 'Expired token test credential',
      actorKind: 'integration',
    });
    const expiredToken = await signExpiredMachineToken(auth, credential);

    // WHEN "a catalog operation is called with an access token issued more
    // than 1 hour ago" (here, `resolveContext` itself, standing in for the
    // pipeline stage that would call it -- `apps/api` does not exist yet,
    // the same substitution this file's other scenarios already make).
    // THEN "it fails exactly as `CATALOG_CONTEXT_REQUIRED`".
    await expectContextRequiredRejection(
      resolveContext(new Headers({ authorization: `Bearer ${expiredToken}` })),
    );
  });

  /**
   * Task 5.4's own second Verify-named scenario: "a fresh-token success case
   * resolving `actor.type` from the credential's fixed kind." Not a scenario
   * `specs/auth-and-rbac/spec.md` names verbatim by its own title (unlike
   * every other scenario in this file); the requirement text it exercises is
   * the same one the scenario above quotes: "A valid machine access token
   * MUST resolve to `{ tenantId, actor: { type: 'integration'|'agent', id }
   * }` per the token's own claims."
   *
   * The credential here is created with `actorKind: 'agent'`, not
   * `'integration'` (the kind every other machine-credential test in this
   * package uses) -- specifically so this scenario's own "resolving
   * `actor.type` from the credential's fixed kind" clause is checked against
   * a kind `resolveContext` could not satisfy by having simply hardcoded
   * `'integration'` somewhere.
   *
   * ## Why this is expected to fail for the right reason right now
   *
   * The same reason the scenario above's own doc comment gives for why
   * `resolveContext` does not yet read an `authorization` header at all --
   * except this scenario's assertion runs the other way: it expects the
   * returned promise to **resolve** to `{ tenantId, actor: { type: 'agent',
   * id: credential.id } }`, and today it instead **rejects** with
   * `CATALOG_CONTEXT_REQUIRED` (the same "no session cookie" fallback path),
   * exactly as `resolveContext`'s own current source predicts -- a genuine
   * assertion failure demonstrating the missing behavior, not a typo or a
   * broken fixture: `createMachineCredential` and `exchangeMachineToken` are
   * both already-green production code (tasks 5.1 and 5.3), imported and
   * exercised unchanged by `machine-credentials.int.test.ts` and
   * `token-exchange.int.test.ts` respectively.
   *
   * ## A pre-existing gap this scenario's own success path may also surface
   *
   * `./token-exchange.ts`'s `exchangeMachineToken` signs its payload with no
   * `sub` claim and an empty-string `aud` claim (`ctx.context.options.
   * baseURL` is never configured anywhere in this package, so `signJWT`'s own
   * `defaultAud` falls back to `""`) -- the installed `better-auth@1.7.6`
   * `jwt` plugin's own `verifyJWT` (`dist/plugins/jwt/verify.mjs`) rejects
   * any payload lacking a truthy `sub` or `aud` unconditionally
   * (`if (!payload.sub || !payload.aud) return null;`), independent of
   * signature validity or expiry. If the green phase's access-token branch
   * calls that same `verifyJWT` (the natural "verify a `jwt`-plugin-signed
   * token" primitive, and the same one this file's sibling scenario above
   * relies on transitively rejecting an expired token), this scenario's own
   * fresh, real `exchangeMachineToken` output may still fail to verify for
   * this unrelated reason -- in which case `./token-exchange.ts` (task 5.3,
   * already committed) itself needs a small production fix (adding an
   * explicit `sub` claim, and a non-empty `aud`/`iss`) alongside task 5.4's
   * own new code, not a change to this test. Flagged explicitly here, and in
   * this file's own report to the orchestrator, per this assignment's own
   * instructions to report anything needing a non-test change.
   */
  it("A fresh machine access token resolves actor.type from the credential's fixed kind", async () => {
    const admin = await bootstrapTestTenant(auth, {
      pool: testAppPool(),
      name: TEST_USER_NAME,
      email: randomEmail(),
      password: TEST_PASSWORD,
      organizationName: 'Fresh Token Test Org',
      organizationSlug: randomSlug(),
      ip: randomIp(),
    });

    // GIVEN "an active `agent`-kind machine credential" (see this test's own
    // doc comment for why `agent`, not `integration`).
    const credential = await createMachineCredential(auth, {
      userId: admin.userId,
      organizationId: admin.organizationId,
      name: 'Fresh token test credential',
      actorKind: 'agent',
    });

    // WHEN "its client id and secret are posted to `POST /v1/auth/token`"
    // (task 5.3's own, already-green `exchangeMachineToken` -- the real
    // production exchange, not a hand-built token, unlike the expiry
    // scenario above, which needs an already-past `exp` no real exchange
    // call can produce without waiting a full hour).
    const exchanged = await exchangeMachineToken(auth, {
      clientId: credential.id,
      clientSecret: credential.secret,
    });

    // WHEN "a catalog operation is called" with that fresh access token
    // (here, `resolveContext` itself, the same substitution this file's
    // other scenarios already make).
    const resolved = await resolveContext(
      new Headers({ authorization: `Bearer ${exchanged.accessToken}` }),
    );

    // THEN: "A valid machine access token MUST resolve to `{ tenantId,
    // actor: { type: 'integration'|'agent', id } }` per the token's own
    // claims" -- `actor.type` is `'agent'`, the credential's own fixed kind
    // (task 5.4's own Verify-clause wording), `actor.id` is the credential's
    // own client id, and `tenantId` is the organization the credential
    // belongs to.
    expect(resolved).toEqual({
      tenantId: admin.organizationId,
      actor: { type: 'agent', id: credential.id },
      // Q28: a machine credential is always `member`, carried in the token.
      principal: { roles: ['member'], teams: [], moderatedBlueprints: [] },
    });
  });
});

/**
 * Task 5.7 (design D21; `specs/auth-and-rbac/spec.md`, "Machine credentials"
 * requirement and its revocation scenario), quoted:
 *
 * #### Scenario: A token issued before revocation is rejected within the revocation TTL
 * - GIVEN an access token issued from an active machine credential, still
 *   within its 1-hour lifetime
 * - WHEN an admin revokes the credential, and the token is used again after
 *   the revocation-check TTL has elapsed
 * - THEN it fails exactly as `CATALOG_CONTEXT_REQUIRED`
 *
 * Requirement text: "a revocation-lookup failure (the revocation list is
 * unreachable) MUST fail closed, rejecting the token, never treating an
 * unreachable check as 'not revoked.'" (task 5.7's second Verify-named test,
 * "Revocation-lookup failure fails closed", simulated lookup error).
 *
 * ## Production symbols expected (flagged for the green phase)
 *
 * `createContextResolver` gains one option, `revocationPool`: a `pg` `Pool`
 * running as `tayzu_app` (the same pool type `revokeMachineCredential`'s
 * `pool` param takes, task 5.6). The machine-token branch reads
 * `machine_credential_revocation` through `withTenantTransaction(revocationPool,
 * { tenantId: <token's own tenantId claim> }, ...)`, keyed by the token's
 * `actor.id` (the credential id), through an in-process cache of at most 5
 * seconds, measured with `Date.now()` (this test advances only the fake
 * `Date`, via `vi.useFakeTimers({ toFake: ['Date'] })`). Any lookup error
 * rejects with `CATALOG_CONTEXT_REQUIRED`.
 *
 * ## Why these are expected to fail right now
 *
 * The machine-token branch never consults any revocation list (its own doc
 * comment: "a later task's own red/green cycle"), so the revoked token still
 * resolves (assertion failure) and an unreachable pool is never touched, so
 * the token still resolves instead of being rejected (assertion failure).
 */
describe('resolveContext: machine-token revocation list (task 5.7, design D21)', () => {
  let db: TestDb;
  let auth: AuthInstance;
  let appPool: TestDb['$client'];

  type PoolResolverFactory = (options: {
    readonly auth: AuthInstance;
    readonly revocationPool: TestDb['$client'];
  }) => (headers: Headers) => Promise<unknown>;

  function resolverWith(pool: TestDb['$client']): (headers: Headers) => Promise<unknown> {
    return (createContextResolver as unknown as PoolResolverFactory)({
      auth,
      revocationPool: pool,
    });
  }

  function newAppPool(): TestDb['$client'] {
    const pool = connect(databaseUrl()).$client;
    pool.on('connect', (client) => {
      void client.query('SET ROLE tayzu_app');
    });
    return pool;
  }

  beforeAll(async () => {
    db = connect(databaseUrl());
    await runMigrations(db.$client);
    auth = createAuth({ db, secret: TEST_SECRET });
    appPool = newAppPool();
  }, 60_000);

  afterAll(async () => {
    vi.useRealTimers();
    await endQuietly(appPool);
    await endQuietly(db.$client);
  });

  async function issueToken(): Promise<{
    adminUserId: string;
    tenantId: string;
    credential: CreatedMachineCredential;
    accessToken: string;
  }> {
    const admin = await bootstrapTestTenant(auth, {
      pool: testAppPool(),
      name: TEST_USER_NAME,
      email: randomEmail(),
      password: TEST_PASSWORD,
      organizationName: 'Revocation Cache Test Org',
      organizationSlug: randomSlug(),
      ip: randomIp(),
    });
    const credential = await createMachineCredential(auth, {
      userId: admin.userId,
      organizationId: admin.organizationId,
      name: 'Revocation test credential',
      actorKind: 'integration',
    });
    const exchanged = await exchangeMachineToken(auth, {
      clientId: credential.id,
      clientSecret: credential.secret,
    });
    return {
      adminUserId: admin.userId,
      tenantId: admin.organizationId,
      credential,
      accessToken: exchanged.accessToken,
    };
  }

  it('A token issued before revocation is rejected within the revocation TTL', async () => {
    const { adminUserId, tenantId, credential, accessToken } = await issueToken();
    const resolveContext = resolverWith(appPool);
    const bearer = new Headers({ authorization: `Bearer ${accessToken}` });

    // GIVEN an active credential's token, within its 1-hour lifetime: it
    // resolves (this also warms any revocation cache with "not revoked").
    expect(await resolveContext(bearer)).toEqual({
      tenantId,
      actor: { type: 'integration', id: credential.id },
      principal: { roles: ['member'], teams: [], moderatedBlueprints: [] },
    });

    // WHEN an admin revokes the credential ...
    await revokeMachineCredential(auth, {
      userId: adminUserId,
      id: credential.id,
      pool: appPool,
      tenantId,
    });

    // ... and the token is used again after the revocation-check TTL (at most
    // 5 seconds) has elapsed. Only `Date` is faked; 10 s is far inside the
    // token's own 1-hour lifetime, so only revocation can reject it.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 10_000 });
    try {
      // THEN it fails exactly as `CATALOG_CONTEXT_REQUIRED`.
      await expectContextRequiredRejection(resolveContext(bearer));
    } finally {
      vi.useRealTimers();
    }
  });

  it('Revocation-lookup failure fails closed', async () => {
    const { tenantId, credential, accessToken } = await issueToken();
    const bearer = new Headers({ authorization: `Bearer ${accessToken}` });

    // Control: the same token resolves with a reachable revocation list, so
    // the rejection below can only come from the lookup failure.
    expect(await resolverWith(appPool)(bearer)).toEqual({
      tenantId,
      actor: { type: 'integration', id: credential.id },
      principal: { roles: ['member'], teams: [], moderatedBlueprints: [] },
    });

    // GIVEN a simulated lookup error: a pool that has already been ended, so
    // every query against it throws.
    const brokenPool = newAppPool();
    await endQuietly(brokenPool);

    // WHEN the token is used, THEN the unreachable check is never treated as
    // "not revoked": it fails exactly as `CATALOG_CONTEXT_REQUIRED`.
    await expectContextRequiredRejection(resolverWith(brokenPool)(bearer));
  });

  /**
   * Security fix-up (review finding 3), design.md "Observability contract":
   *
   * | `tayzu.auth.token.revocation_checks` | Counter, `{check}` |
   * `tayzu.auth.credential.kind`, `tayzu.auth.revocation.result`
   * (`allowed`|`rejected`|`lookup_failed`) |
   * | `auth.security.revoked_token_rejected` | WARN | `tayzu.tenant.id`,
   * `tayzu.auth.credential.kind` |
   *
   * Every path of the revocation check increments the counter once with its
   * result; a revoked-token rejection also emits the WARN log. Each case
   * uses a fresh resolver (empty cache) so exactly one lookup happens. No
   * token, client id or client secret reaches any signal.
   */
  function registeredHarness(): TelemetryTestHarness {
    if ('error' in registration) {
      throw new Error(
        `createTelemetryTestHarness() failed while the test module graph loaded: ${String(registration.error)}`,
        { cause: registration.error },
      );
    }
    return registration.harness;
  }

  // `@opentelemetry/sdk-metrics`'s `DataPointType.SUM`, inlined like every
  // other int test file in this package.
  const METRIC_DATA_POINT_TYPE_SUM = 3;

  function checkPoints(harness: TelemetryTestHarness): { attributes: Attributes; value: number }[] {
    const points: { attributes: Attributes; value: number }[] = [];
    for (const resourceMetrics of harness.metricExporter.getMetrics()) {
      for (const scopeMetrics of resourceMetrics.scopeMetrics) {
        for (const metric of scopeMetrics.metrics) {
          if (
            metric.descriptor.name === 'tayzu.auth.token.revocation_checks' &&
            // eslint-disable-next-line @typescript-eslint/no-unsafe-enum-comparison
            metric.dataPointType === METRIC_DATA_POINT_TYPE_SUM
          ) {
            for (const dataPoint of metric.dataPoints) {
              points.push({ attributes: dataPoint.attributes, value: dataPoint.value });
            }
          }
        }
      }
    }
    return points;
  }

  function rejectedLogs(
    harness: TelemetryTestHarness,
  ): ReturnType<TelemetryTestHarness['logExporter']['getFinishedLogRecords']>[number][] {
    return [...harness.logExporter.getFinishedLogRecords()].filter(
      (record) => record.eventName === 'auth.security.revoked_token_rejected',
    );
  }

  function expectNoSecrets(harness: TelemetryTestHarness, secrets: readonly string[]): void {
    const logs = [...harness.logExporter.getFinishedLogRecords()].map((record) => ({
      attributes: record.attributes,
      body: record.body,
    }));
    const spans = [...harness.spanExporter.getFinishedSpans()].map((span) => span.attributes);
    const metrics: Attributes[] = [];
    for (const resourceMetrics of harness.metricExporter.getMetrics()) {
      for (const scopeMetrics of resourceMetrics.scopeMetrics) {
        for (const metric of scopeMetrics.metrics) {
          for (const dataPoint of metric.dataPoints) {
            metrics.push(dataPoint.attributes);
          }
        }
      }
    }
    const snapshot = JSON.stringify({ logs, spans, metrics });
    for (const secret of secrets) {
      expect(snapshot, `telemetry must never contain ${JSON.stringify(secret)}`).not.toContain(
        secret,
      );
    }
  }

  it('A revoked token rejection increments the revocation-check counter and logs revoked_token_rejected', async () => {
    const harness = registeredHarness();
    const { adminUserId, tenantId, credential, accessToken } = await issueToken();
    await revokeMachineCredential(auth, {
      userId: adminUserId,
      id: credential.id,
      pool: appPool,
      tenantId,
    });
    await harness.reset();

    await expectContextRequiredRejection(
      resolverWith(appPool)(new Headers({ authorization: `Bearer ${accessToken}` })),
    );
    await harness.forceFlush();

    const points = checkPoints(harness);
    expect(points, 'exactly one revocation check was counted').toHaveLength(1);
    expect(points[0]?.value).toBe(1);
    expect(points[0]?.attributes).toEqual({
      'tayzu.auth.credential.kind': 'integration',
      'tayzu.auth.revocation.result': 'rejected',
    });

    const logs = rejectedLogs(harness);
    expect(logs, 'exactly one revoked_token_rejected log record').toHaveLength(1);
    expect(logs[0]?.severityNumber).toBe(SeverityNumber.WARN);
    expect(logs[0]?.attributes).toEqual({
      'tayzu.tenant.id': tenantId,
      'tayzu.auth.credential.kind': 'integration',
    });

    expectNoSecrets(harness, [accessToken, credential.id, credential.secret]);
  });

  it('An active credential token counts an allowed revocation check and logs no rejection', async () => {
    const harness = registeredHarness();
    const { credential, accessToken } = await issueToken();
    await harness.reset();

    await resolverWith(appPool)(new Headers({ authorization: `Bearer ${accessToken}` }));
    await harness.forceFlush();

    const points = checkPoints(harness);
    expect(points, 'exactly one revocation check was counted').toHaveLength(1);
    expect(points[0]?.value).toBe(1);
    expect(points[0]?.attributes).toEqual({
      'tayzu.auth.credential.kind': 'integration',
      'tayzu.auth.revocation.result': 'allowed',
    });
    expect(rejectedLogs(harness), 'no revoked_token_rejected log for an active token').toHaveLength(
      0,
    );

    expectNoSecrets(harness, [accessToken, credential.id, credential.secret]);
  });

  it('A revocation lookup failure counts lookup_failed and leaks nothing', async () => {
    const harness = registeredHarness();
    const { credential, accessToken } = await issueToken();
    const brokenPool = newAppPool();
    await endQuietly(brokenPool);
    await harness.reset();

    await expectContextRequiredRejection(
      resolverWith(brokenPool)(new Headers({ authorization: `Bearer ${accessToken}` })),
    );
    await harness.forceFlush();

    const points = checkPoints(harness);
    expect(points, 'exactly one revocation check was counted').toHaveLength(1);
    expect(points[0]?.value).toBe(1);
    expect(points[0]?.attributes).toEqual({
      'tayzu.auth.credential.kind': 'integration',
      'tayzu.auth.revocation.result': 'lookup_failed',
    });

    expectNoSecrets(harness, [accessToken, credential.id, credential.secret]);
  });

  /**
   * Review finding 1, compile-time: `revocationPool` is required, so a
   * resolver without it cannot silently skip the revocation list.
   * `@ts-expect-error` fails typecheck while the option is still optional.
   */
  it('The revocation pool is required by the type signature', () => {
    const never = (): unknown =>
      // @ts-expect-error `revocationPool` is required
      createContextResolver({ auth });
    expect(typeof never).toBe('function');
  });
});

/**
 * Task 9.5 (design D11 "Principal and client wiring", resolved decisions Q2,
 * Q26; `specs/auth-and-rbac/spec.md`, requirement "Three-tier role baseline":
 * "The system MUST recognize two Cerbos roles derived from Better Auth
 * organization membership: `admin` (organization `owner` or `admin`) and
 * `member` (organization `member`)").
 *
 * NOTE: no scenario in the spec carries these three titles verbatim; they are
 * the names task 9.5's Verify clause fixes. Their GIVEN/WHEN/THEN are derived
 * from that requirement plus Q26: "a host-supplied `principal: { roles,
 * teams?, moderatedBlueprints? }` field on `CatalogContext`, filled only by
 * `resolveContext` ..., never from input."
 *
 * ## Production symbols expected
 *
 * The resolved value of the session-cookie branch gains
 * `principal: { roles: ('admin' | 'member')[]; teams?: string[];
 * moderatedBlueprints?: string[] }`. `roles` is derived from the user's
 * `auth.member.role` in the active organization (`owner`/`admin` -> `admin`,
 * otherwise `member`). `teams`/`moderatedBlueprints` come from the `_user`
 * entity, empty (or absent) until group 12, so they are asserted only as
 * "empty or absent".
 *
 * ## Expected failure
 *
 * Assertion failure: `resolved.principal` is `undefined` today.
 *
 * ## Existing tests
 *
 * The earlier tests in this file assert the resolved value with an exact
 * `toEqual({ tenantId, actor })`. Once `principal` is added they will fail
 * and must be updated by a human/orchestrator (this task may not change
 * existing tests).
 */
describe('resolveContext: principal roles (task 9.5, Q26)', () => {
  let db: TestDb;
  let auth: AuthInstance;
  let appPool: TestDb['$client'];
  let resolveContext: (headers: Headers) => Promise<unknown>;

  interface ResolvedPrincipal {
    readonly roles?: readonly string[];
    readonly teams?: readonly string[];
    readonly moderatedBlueprints?: readonly string[];
  }
  interface ResolvedWithPrincipal {
    readonly tenantId: string;
    readonly principal?: ResolvedPrincipal;
  }

  interface AddMemberApiSurface {
    addMember(args: {
      body: { userId: string; organizationId: string; role: string };
    }): Promise<unknown>;
  }

  beforeAll(async () => {
    db = connect(databaseUrl());
    await runMigrations(db.$client);
    auth = createAuth({ db, secret: TEST_SECRET });
    appPool = connect(databaseUrl()).$client;
    appPool.on('connect', (client) => {
      void client.query('SET ROLE tayzu_app');
    });
    resolveContext = (createContextResolver as ContextResolverFactory)({
      auth,
      revocationPool: appPool,
    });
  }, 60_000);

  afterAll(async () => {
    await endQuietly(appPool);
    await endQuietly(db.$client);
  });

  /** A signed-in user whose only membership is `organizationId`, with `role`. */
  async function signedInMember(organizationId: string, role: string): Promise<SignedInCookie> {
    const email = randomEmail();
    const created = await createAdminUser(auth, {
      name: TEST_USER_NAME,
      email,
      password: TEST_PASSWORD,
    });
    await (auth.api as AddMemberApiSurface).addMember({
      body: { userId: created.userId, organizationId, role },
    });
    await seedUserRow(testAppPool(), { tenantId: organizationId, email, name: TEST_USER_NAME });
    const signedIn = await signInAdminUser(auth, {
      email,
      password: TEST_PASSWORD,
      ip: randomIp(),
    });
    return { cookie: signedIn.cookie, userId: signedIn.userId };
  }

  interface SignedInCookie {
    readonly cookie: string;
    readonly userId: string;
  }

  async function newTenant(): Promise<{ cookie: string; organizationId: string }> {
    const tenant = await bootstrapTestTenant(auth, {
      pool: testAppPool(),
      name: TEST_USER_NAME,
      email: randomEmail(),
      password: TEST_PASSWORD,
      organizationName: 'Principal Test Org',
      organizationSlug: randomSlug(),
      ip: randomIp(),
    });
    return { cookie: tenant.cookie, organizationId: tenant.organizationId };
  }

  function expectEmptyOrAbsent(value: readonly string[] | undefined, label: string): void {
    expect(value ?? [], `${label} is empty until group 12 syncs it`).toEqual([]);
  }

  it('An admin session resolves the admin role', async () => {
    // GIVEN the organization owner (Better Auth role `owner`) ...
    const owner = await newTenant();
    // ... and a second user holding the Better Auth role `admin`.
    const adminMember = await signedInMember(owner.organizationId, 'admin');

    // WHEN each session is resolved
    const ownerResolved = (await resolveContext(
      new Headers({ cookie: owner.cookie }),
    )) as ResolvedWithPrincipal;
    const adminResolved = (await resolveContext(
      new Headers({ cookie: adminMember.cookie }),
    )) as ResolvedWithPrincipal;

    // THEN both resolve the Cerbos role `admin` (owner and admin -> admin)
    expect(ownerResolved.principal?.roles).toEqual(['admin']);
    expect(adminResolved.principal?.roles).toEqual(['admin']);
    expectEmptyOrAbsent(ownerResolved.principal?.teams, 'teams');
    expectEmptyOrAbsent(ownerResolved.principal?.moderatedBlueprints, 'moderatedBlueprints');
  });

  it('A member session resolves the member role', async () => {
    // GIVEN a user whose Better Auth role in the active organization is `member`
    const owner = await newTenant();
    const member = await signedInMember(owner.organizationId, 'member');

    // WHEN their session is resolved
    const resolved = (await resolveContext(
      new Headers({ cookie: member.cookie }),
    )) as ResolvedWithPrincipal;

    // THEN the principal carries exactly the `member` role, never `admin`
    expect(resolved.tenantId).toBe(owner.organizationId);
    expect(resolved.principal?.roles).toEqual(['member']);
    expectEmptyOrAbsent(resolved.principal?.teams, 'teams');
    expectEmptyOrAbsent(resolved.principal?.moderatedBlueprints, 'moderatedBlueprints');
  });

  it('A client cannot supply its own roles', async () => {
    // GIVEN a valid `member` session
    const owner = await newTenant();
    const member = await signedInMember(owner.organizationId, 'member');

    // WHEN the caller also supplies role/principal claims in headers (the only
    // input `resolveContext` can see), under several plausible names
    const resolved = (await resolveContext(
      new Headers({
        cookie: member.cookie,
        'x-tayzu-roles': 'admin',
        'x-tayzu-role': 'admin',
        'x-tayzu-principal': JSON.stringify({
          roles: ['admin'],
          teams: ['forged-team'],
          moderatedBlueprints: ['forged-blueprint'],
        }),
      }),
    )) as ResolvedWithPrincipal;

    // THEN the roles come from the membership alone, and nothing forged leaks
    expect(resolved.principal?.roles).toEqual(['member']);
    expect(resolved.principal?.teams ?? []).not.toContain('forged-team');
    expect(resolved.principal?.moderatedBlueprints ?? []).not.toContain('forged-blueprint');
  });
});

/**
 * Task 9.5, machine-token half (resolved decision Q28, design D5, D11;
 * `specs/auth-and-rbac/spec.md`, requirements "Machine credentials" and
 * "Three-tier role baseline").
 *
 * NOTE: no spec scenario carries these titles; they are the three behaviors
 * the orchestrator fixed from Q28: "Every machine credential (integration or
 * agent) is always `member`: the role is fixed at creation, stored on the
 * credential, carried in the minted token, and never `admin` ...
 * `resolveContext` builds the principal from the token's role, never from
 * input." A token without a valid role claim fails closed.
 *
 * ## Production symbols expected
 *
 * - `createMachineCredential` stores `role: 'member'` in the apikey
 *   `metadata` next to `actorKind`. Its params gain an optional `role`; any
 *   value other than `'member'` (here `'admin'`) rejects and creates no row.
 * - `exchangeMachineToken` mints a `role` claim (the string stored on the
 *   credential) beside `tenantId` and `actor`.
 * - `createContextResolver`'s bearer branch requires `role === 'member'` in
 *   the verified payload (anything else, or a missing claim, rejects with
 *   `CATALOG_CONTEXT_REQUIRED`) and returns `principal: { roles: ['member'],
 *   teams: [], moderatedBlueprints: [] }`.
 *
 * ## Expected failures
 *
 * Assertion failures: the resolved value has no `principal`; a validly
 * signed token with `role: 'admin'` or with no role claim still resolves;
 * the credential with `role: 'admin'` is created. The token signed with a
 * foreign key is rejected by `verifyJWT` already, so that one is expected to
 * pass today (the library already behaves this way); it is kept as a
 * regression guard.
 *
 * Existing machine-token tests above assert `toEqual({ tenantId, actor })`
 * and will need the orchestrator to add `principal` once this is green.
 */
describe('resolveContext: machine-token principal (task 9.5, Q28)', () => {
  let db: TestDb;
  let auth: AuthInstance;
  let appPool: TestDb['$client'];
  let resolveContext: (headers: Headers) => Promise<unknown>;

  const MEMBER_PRINCIPAL = { roles: ['member'], teams: [], moderatedBlueprints: [] };

  beforeAll(async () => {
    db = connect(databaseUrl());
    await runMigrations(db.$client);
    auth = createAuth({ db, secret: TEST_SECRET });
    appPool = connect(databaseUrl()).$client;
    appPool.on('connect', (client) => {
      void client.query('SET ROLE tayzu_app');
    });
    resolveContext = (createContextResolver as ContextResolverFactory)({
      auth,
      revocationPool: appPool,
    });
  }, 60_000);

  afterAll(async () => {
    await endQuietly(appPool);
    await endQuietly(db.$client);
  });

  async function newAdmin(): Promise<{ cookie: string; organizationId: string; userId: string }> {
    const tenant = await bootstrapTestTenant(auth, {
      pool: testAppPool(),
      name: TEST_USER_NAME,
      email: randomEmail(),
      password: TEST_PASSWORD,
      organizationName: 'Machine Principal Test Org',
      organizationSlug: randomSlug(),
      ip: randomIp(),
    });
    return {
      cookie: tenant.cookie,
      organizationId: tenant.organizationId,
      userId: tenant.userId,
    };
  }

  /** A validly signed token (the instance's own jwt key) with caller-chosen claims. */
  async function signWithInstanceKey(claims: Record<string, unknown>): Promise<string> {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const signed = await signJwtOf(auth).signJWT({
      body: { payload: { exp: nowSeconds + ONE_HOUR_SECONDS, ...claims } },
    });
    return signed.token;
  }

  function base64url(value: string | Buffer): string {
    return Buffer.from(value).toString('base64url');
  }

  /** A well-formed EdDSA JWT signed with a key this instance has never seen. */
  function signWithForeignKey(claims: Record<string, unknown>): string {
    const { privateKey } = generateKeyPairSync('ed25519');
    const nowSeconds = Math.floor(Date.now() / 1000);
    const header = base64url(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' }));
    const payload = base64url(
      JSON.stringify({
        iss: 'tayzu-auth',
        aud: 'tayzu-auth',
        iat: nowSeconds,
        exp: nowSeconds + ONE_HOUR_SECONDS,
        ...claims,
      }),
    );
    const signature = sign(null, Buffer.from(`${header}.${payload}`), privateKey);
    return `${header}.${payload}.${base64url(signature)}`;
  }

  it('An integration token resolves the member role', async () => {
    const admin = await newAdmin();
    for (const actorKind of ['integration', 'agent'] as const) {
      // GIVEN an active machine credential of each kind, created without any
      // role choice, and its exchanged access token
      const credential = await createMachineCredential(auth, {
        userId: admin.userId,
        organizationId: admin.organizationId,
        name: `Principal ${actorKind} credential`,
        actorKind,
      });
      const exchanged = await exchangeMachineToken(auth, {
        clientId: credential.id,
        clientSecret: credential.secret,
      });

      // WHEN the token is resolved
      const resolved = await resolveContext(
        new Headers({ authorization: `Bearer ${exchanged.accessToken}` }),
      );

      // THEN the principal is exactly `member`, with empty teams and blueprints
      expect(resolved).toEqual({
        tenantId: admin.organizationId,
        actor: { type: actorKind, id: credential.id },
        principal: MEMBER_PRINCIPAL,
      });
    }
  });

  it('MACHINE_PRINCIPAL is the principal of a machine, and the package exports it (014 task 4.1)', () => {
    expect(packageIndex.MACHINE_PRINCIPAL).toEqual(MEMBER_PRINCIPAL);
    expect(packageIndex.readMemberPrincipal).toBe(readMemberPrincipal);
  });

  it('The role is stored on the credential metadata next to actorKind', async () => {
    const admin = await newAdmin();
    const credential = await createMachineCredential(auth, {
      userId: admin.userId,
      organizationId: admin.organizationId,
      name: 'Metadata role credential',
      actorKind: 'integration',
    });
    const result = await db.execute<{ metadata: string | null }>(sql`
      select metadata from auth.apikey where id = ${credential.id}
    `);
    let metadata: unknown = JSON.parse(result.rows[0]?.metadata ?? 'null');
    if (typeof metadata === 'string') {
      metadata = JSON.parse(metadata);
    }
    expect(metadata).toMatchObject({ actorKind: 'integration', role: 'member' });
  });

  it('A token claim cannot be escalated to admin', async () => {
    const admin = await newAdmin();
    const credential = await createMachineCredential(auth, {
      userId: admin.userId,
      organizationId: admin.organizationId,
      name: 'Escalation credential',
      actorKind: 'integration',
    });
    const claims = {
      sub: credential.id,
      tenantId: admin.organizationId,
      actor: { type: 'integration', id: credential.id },
    };
    const bearer = (token: string): Headers => new Headers({ authorization: `Bearer ${token}` });

    // Control: the same claims with the member role resolve, so each rejection
    // below can only come from its role claim or signature.
    const control = (await resolveContext(
      bearer(await signWithInstanceKey({ ...claims, role: 'member' })),
    )) as { principal?: unknown };
    expect(control.principal).toEqual(MEMBER_PRINCIPAL);

    // A token signed with another key, forged with role admin, is rejected.
    await expectContextRequiredRejection(
      resolveContext(bearer(signWithForeignKey({ ...claims, role: 'admin' }))),
    );
    // A forged role claim (admin, an unknown role, a non-string) is rejected
    // even under a valid signature: never resolved as admin.
    for (const role of ['admin', 'owner', ['admin'], null]) {
      await expectContextRequiredRejection(
        resolveContext(bearer(await signWithInstanceKey({ ...claims, role }))),
      );
    }
    // A token without any role claim fails closed.
    await expectContextRequiredRejection(resolveContext(bearer(await signWithInstanceKey(claims))));
    // Header-borne role input never changes the outcome.
    const valid = await signWithInstanceKey({ ...claims, role: 'member' });
    const withForgedHeaders = (await resolveContext(
      new Headers({
        authorization: `Bearer ${valid}`,
        'x-tayzu-roles': 'admin',
        'x-tayzu-principal': JSON.stringify({ roles: ['admin'] }),
      }),
    )) as { principal?: unknown };
    expect(withForgedHeaders.principal).toEqual(MEMBER_PRINCIPAL);
  });

  /** 006 task 2.5 (spec catalog-core): "used with the type `workflow`". */
  it('A credential that asks for it: a signed token of the type `workflow` is refused', async () => {
    const admin = await newAdmin();
    const id = `deploy-service:${randomUUID()}`;
    const resolveAs = async (type: string): Promise<unknown> => {
      const token = await signWithInstanceKey({
        sub: id,
        tenantId: admin.organizationId,
        actor: { type, id },
        role: 'member',
      });
      return resolveContext(new Headers({ authorization: `Bearer ${token}` }));
    };

    // Control: only the type makes the difference.
    expect(await resolveAs('agent')).toMatchObject({ actor: { type: 'agent', id } });
    await expectContextRequiredRejection(resolveAs('workflow'));
  });

  it('A credential cannot be created with an admin role', async () => {
    const admin = await newAdmin();
    type CreateWithRole = (
      auth: AuthInstance,
      params: {
        readonly userId: string;
        readonly organizationId: string;
        readonly name: string;
        readonly actorKind: 'integration' | 'agent';
        readonly role: string;
      },
    ) => Promise<unknown>;

    // WHEN an org admin asks for a credential with the admin role
    await expect(
      (createMachineCredential as unknown as CreateWithRole)(auth, {
        userId: admin.userId,
        organizationId: admin.organizationId,
        name: 'Admin role credential',
        actorKind: 'integration',
        role: 'admin',
      }),
    ).rejects.toBeDefined();

    // THEN no credential exists for the organization
    const rows = await db.execute<{ id: string }>(sql`
      select id from auth.apikey where reference_id = ${admin.organizationId}
    `);
    expect(rows.rows).toHaveLength(0);
  });
});

/**
 * Task 11.1b (design D13 / Revocation, "keyed by `(tenantId, credentialId)`"):
 * the revocation cache must not let a revocation in one tenant poison the
 * same credential id in another.
 *
 * ## Production symbols expected
 *
 * No new symbols: `createContextResolver` in `./context-resolver.js` keeps its
 * signature; only its internal revocation cache key changes.
 *
 * ## Expected failure
 *
 * Assertion failure: today the cache is keyed by `credentialId` alone, so the
 * `t1` token is rejected with `CATALOG_CONTEXT_REQUIRED` after `t2`'s
 * revocation of the same id was cached.
 */
describe('resolveContext: revocation cache is keyed per tenant (task 11.1b)', () => {
  let db: TestDb;
  let auth: AuthInstance;
  let appPool: TestDb['$client'];

  beforeAll(async () => {
    db = connect(databaseUrl());
    await runMigrations(db.$client);
    auth = createAuth({ db, secret: TEST_SECRET });
    appPool = connect(databaseUrl()).$client;
    appPool.on('connect', (client) => {
      void client.query('SET ROLE tayzu_app');
    });
  }, 60_000);

  afterAll(async () => {
    await endQuietly(appPool);
    await endQuietly(db.$client);
  });

  async function tokenFor(tenantId: string, credentialId: string): Promise<Headers> {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const signed = await signJwtOf(auth).signJWT({
      body: {
        payload: {
          exp: nowSeconds + ONE_HOUR_SECONDS,
          sub: credentialId,
          tenantId,
          role: 'member',
          actor: { type: 'integration', id: credentialId },
        },
      },
    });
    return new Headers({ authorization: `Bearer ${signed.token}` });
  }

  async function revokeRow(tenantId: string, credentialId: string): Promise<void> {
    await withTenantTransaction(appPool, { tenantId }, async (client) => {
      await client.query(
        'insert into machine_credential_revocation (tenant_id, credential_id, revoked_at) values ($1, $2, now())',
        [tenantId, credentialId],
      );
    });
  }

  function resolverOver(): (headers: Headers) => Promise<unknown> {
    return (createContextResolver as ContextResolverFactory)({ auth, revocationPool: appPool });
  }

  it('A revocation in one tenant does not poison the cache of another', async () => {
    const t1 = `t1-${randomUUID()}`;
    const t2 = `t2-${randomUUID()}`;
    const c1 = `c1-${randomUUID()}`;
    const resolveContext = resolverOver();

    // GIVEN credential id c1 revoked in t2
    await revokeRow(t2, c1);

    // AND that revocation cached by a resolve of the t2 principal (rejected)
    await expectContextRequiredRejection(resolveContext(await tokenFor(t2, c1)));

    // WHEN a t1 principal with the same id is resolved by the same resolver
    // THEN it is still accepted
    expect(await resolveContext(await tokenFor(t1, c1))).toMatchObject({
      tenantId: t1,
      actor: { type: 'integration', id: c1 },
    });

    // AND t2's principal is still rejected (the cached "allowed" of t1 does not shadow it)
    await expectContextRequiredRejection(resolveContext(await tokenFor(t2, c1)));
  });

  it('A cached allowance in one tenant does not shadow a revocation in another', async () => {
    const t1 = `t1-${randomUUID()}`;
    const t2 = `t2-${randomUUID()}`;
    const c1 = `c1-${randomUUID()}`;
    const resolveContext = resolverOver();

    await revokeRow(t2, c1);

    // t1 is resolved first, caching "not revoked" for c1
    expect(await resolveContext(await tokenFor(t1, c1))).toMatchObject({ tenantId: t1 });

    // t2's principal with the same id is still rejected
    await expectContextRequiredRejection(resolveContext(await tokenFor(t2, c1)));
  });
});

/**
 * Task 11.6 (design D13 "Principal checks", Resolved decisions Q40, Q90;
 * `specs/identity-lifecycle-and-org-admin/spec.md`, "Service accounts"):
 *
 * #### Scenario: Disabling a service account takes effect within seconds
 * - GIVEN service account `svc-ci-github` is `Active`, with an access token already issued
 * - WHEN an admin disables it
 * - THEN its status becomes `Disabled`, the issued token is rejected within the cache window, and a new exchange is refused
 *
 * #### Scenario: Re-enabling restores access without a new credential
 * - GIVEN a `Disabled` service account
 * - WHEN an admin re-enables it
 * - THEN its status becomes `Active` and the same credential exchanges a token again
 *
 * #### Scenario: A token for a deleted service account is rejected
 * - GIVEN a service account that was deleted while a credential and an issued token survive
 * - WHEN the token is used, or the credential is exchanged
 * - THEN the call is rejected and no token is issued
 *
 * Also named by the task: a non-revoked key bound to an identifier that has no
 * `_user` (seeded as in 10.3) does not resolve; a lookup failure rejects; a
 * token without the `userId` claim is unaffected; each rejection logs
 * `catalog.security.principal_rejected` (reason `service_account_disabled` or
 * `service_account_missing`) and increments `tayzu.identity.principal_rejections`.
 * (The exchange half of each scenario is task 11.7's, in `token-exchange.int.test.ts`.)
 *
 * ## Production symbols expected
 *
 * No new exports: `createContextResolver` in `./context-resolver.js` keeps its
 * signature. Its bearer branch reads the token's `userId` claim, looks up the
 * `_user` entity with that identifier in the token's tenant through
 * `revocationPool` (cached at most 5 s on `Date.now()`), and rejects with
 * `CATALOG_CONTEXT_REQUIRED` unless `spec_properties.status` is `Active`.
 * Telemetry in `./telemetry/instruments.js`: log event
 * `catalog.security.principal_rejected` (WARN; attributes
 * `tayzu.identity.rejection.reason`, `tayzu.actor.type`) and counter
 * `tayzu.identity.principal_rejections` (same two attributes).
 *
 * ## Expected failure
 *
 * Assertion failures: today the bearer branch never reads the claim, so a
 * token of a disabled, deleted or never-created service account still resolves.
 */
describe('resolveContext: service-account principal check (task 11.6, D13, Q40)', () => {
  let db: TestDb;
  let auth: AuthInstance;
  let appPool: TestDb['$client'];

  beforeAll(async () => {
    db = connect(databaseUrl());
    await runMigrations(db.$client);
    auth = createAuth({ db, secret: TEST_SECRET });
    appPool = connect(databaseUrl()).$client;
    appPool.on('connect', (client) => {
      void client.query('SET ROLE tayzu_app');
    });
  }, 60_000);

  afterAll(async () => {
    vi.useRealTimers();
    await endQuietly(appPool);
    await endQuietly(db.$client);
  });

  function resolverOver(pool: TestDb['$client']): (headers: Headers) => Promise<unknown> {
    return (createContextResolver as ContextResolverFactory)({ auth, revocationPool: pool });
  }

  /** Cache window (5 s) plus margin; only `Date` is faked. */
  const PAST_CACHE_WINDOW_MS = 10_000;

  function advanceClock(offsetMs: number): void {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + offsetMs });
  }

  interface ServiceAccountFixture {
    readonly tenantId: string;
    readonly serviceAccountId: string;
    readonly credential: CreatedMachineCredential;
    readonly bearer: Headers;
  }

  async function newTenantAdmin(): Promise<{ organizationId: string; userId: string }> {
    const tenant = await bootstrapTestTenant(auth, {
      pool: testAppPool(),
      name: TEST_USER_NAME,
      email: randomEmail(),
      password: TEST_PASSWORD,
      organizationName: 'Service Account Principal Test Org',
      organizationSlug: randomSlug(),
      ip: randomIp(),
    });
    return { organizationId: tenant.organizationId, userId: tenant.userId };
  }

  /** A credential bound (metadata `userId`) to `serviceAccountId`, and an already-issued token for it. */
  async function issueBoundToken(
    admin: { organizationId: string; userId: string },
    serviceAccountId: string,
  ): Promise<ServiceAccountFixture> {
    const credential = await createMachineCredential(auth, {
      userId: admin.userId,
      organizationId: admin.organizationId,
      name: 'SA principal credential',
      actorKind: 'integration',
      metadata: { userId: serviceAccountId, createdBy: admin.userId },
    });
    const exchanged = await exchangeMachineToken(
      auth,
      { clientId: credential.id, clientSecret: credential.secret },
      // The exchange's own `_user` gate (11.7) is not under test here: the port reports the
      // seeded `Active` state so every resolver check below stays what this suite exercises.
      { serviceAccountLookup: () => Promise.resolve({ status: 'Active', properties: {} }) },
    );
    return {
      tenantId: admin.organizationId,
      serviceAccountId,
      credential,
      bearer: new Headers({ authorization: `Bearer ${exchanged.accessToken}` }),
    };
  }

  function newServiceAccountId(): string {
    return `svc-${randomUUID()}`;
  }

  /** An `Active` service account `_user` plus a bound credential and an issued token. */
  async function activeServiceAccount(): Promise<ServiceAccountFixture> {
    const admin = await newTenantAdmin();
    const serviceAccountId = newServiceAccountId();
    await seedUserRow(testAppPool(), {
      tenantId: admin.organizationId,
      email: serviceAccountId,
      name: serviceAccountId,
      status: 'Active',
    });
    return issueBoundToken(admin, serviceAccountId);
  }

  /** Writes the `_user` status directly, standing in for the admin operation. */
  async function setStatus(
    fixture: ServiceAccountFixture,
    status: 'Active' | 'Disabled',
  ): Promise<void> {
    await withTenantTransaction(appPool, { tenantId: fixture.tenantId }, async (client) => {
      const result = await client.query(
        `update catalog_entity
            set spec_properties = jsonb_set(spec_properties, '{status}', to_jsonb($3::text))
          where tenant_id = $1 and identifier = $2`,
        [fixture.tenantId, fixture.serviceAccountId, status],
      );
      expect(result.rowCount, 'sanity: the service account _user row exists').toBe(1);
    });
  }

  /** Removes the `_user` entity, standing in for a delete or a tamper. */
  async function removeUser(fixture: ServiceAccountFixture): Promise<void> {
    await withTenantTransaction(appPool, { tenantId: fixture.tenantId }, async (client) => {
      const result = await client.query(
        'delete from catalog_entity where tenant_id = $1 and identifier = $2',
        [fixture.tenantId, fixture.serviceAccountId],
      );
      expect(result.rowCount, 'sanity: the service account _user row existed').toBe(1);
    });
  }

  function expectResolved(resolved: unknown, fixture: ServiceAccountFixture): void {
    expect(resolved).toMatchObject({
      tenantId: fixture.tenantId,
      actor: { type: 'integration', id: fixture.credential.id },
      principal: { roles: ['member'] },
    });
  }

  it('Disabling a service account takes effect within seconds', async () => {
    // GIVEN `Active` with an access token already issued: it resolves, which
    // also warms the cache with "Active".
    const fixture = await activeServiceAccount();
    const resolveContext = resolverOver(appPool);
    expectResolved(await resolveContext(fixture.bearer), fixture);

    // WHEN an admin disables it ...
    await setStatus(fixture, 'Disabled');

    // THEN the already-issued token is rejected once the cache window passed.
    advanceClock(PAST_CACHE_WINDOW_MS);
    try {
      await expectContextRequiredRejection(resolveContext(fixture.bearer));
    } finally {
      vi.useRealTimers();
    }
  });

  it('Re-enabling restores access without a new credential', async () => {
    const fixture = await activeServiceAccount();
    const resolveContext = resolverOver(appPool);
    await setStatus(fixture, 'Disabled');

    // GIVEN a `Disabled` service account: the token is rejected.
    advanceClock(PAST_CACHE_WINDOW_MS);
    try {
      await expectContextRequiredRejection(resolveContext(fixture.bearer));
    } finally {
      vi.useRealTimers();
    }

    // WHEN an admin re-enables it ...
    await setStatus(fixture, 'Active');

    // THEN the very same token (same credential, nothing new issued) resolves
    // again after the cache window.
    advanceClock(2 * PAST_CACHE_WINDOW_MS);
    try {
      expectResolved(await resolveContext(fixture.bearer), fixture);
    } finally {
      vi.useRealTimers();
    }
  });

  it('A token for a deleted service account is rejected', async () => {
    // GIVEN an `Active` service account whose credential (never revoked) and
    // issued token survive the removal of its `_user`.
    const fixture = await activeServiceAccount();
    const resolveContext = resolverOver(appPool);
    expectResolved(await resolveContext(fixture.bearer), fixture);
    await removeUser(fixture);

    // WHEN the token is used after the cache window THEN it is rejected.
    advanceClock(PAST_CACHE_WINDOW_MS);
    try {
      await expectContextRequiredRejection(resolveContext(fixture.bearer));
    } finally {
      vi.useRealTimers();
    }
  });

  it('A non-revoked key bound to an identifier with no _user does not resolve', async () => {
    // GIVEN a non-revoked credential bound to `svc-…` with no `_user` at all
    // (seeded directly, as in 10.3), and a token minted from it.
    const admin = await newTenantAdmin();
    const fixture = await issueBoundToken(admin, newServiceAccountId());

    // WHEN the token is used THEN it does not resolve (fresh resolver: no cache).
    await expectContextRequiredRejection(resolverOver(appPool)(fixture.bearer));
  });

  it('A lookup failure of the service account _user rejects', async () => {
    const fixture = await activeServiceAccount();

    // Control: with a reachable lookup the same token resolves, so the
    // rejection below can only come from the failing `_user` lookup.
    expectResolved(await resolverOver(appPool)(fixture.bearer), fixture);

    // GIVEN a pool on which only the catalog entity read fails (the revocation
    // list stays reachable, so the revocation check is not what rejects).
    const failing = poolFailingOnEntityReads(appPool);

    // THEN the unreachable check is never treated as `Active`.
    await expectContextRequiredRejection(resolverOver(failing)(fixture.bearer));
  });

  /** 005 task 5.2 (design D4; spec auth-and-rbac, "The context names the caller's user entity"). */
  it('A machine: the context names no user entity, also for a service account with a `_user`', async () => {
    // GIVEN a service account bound to an existing `_user`, and a plain machine
    // credential created by an admin who has a `_user` too
    const bound = await activeServiceAccount();
    const admin = await newTenantAdmin();
    const credential = await createMachineCredential(auth, {
      userId: admin.userId,
      organizationId: admin.organizationId,
      name: 'Unbound credential',
      actorKind: 'integration',
    });
    const exchanged = await exchangeMachineToken(auth, {
      clientId: credential.id,
      clientSecret: credential.secret,
    });
    const resolveContext = resolverOver(appPool);

    // WHEN each machine credential is resolved, also with an identifier in a header
    // THEN the context names no user entity
    const principal = { roles: ['member'], teams: [], moderatedBlueprints: [] };
    expect(await resolveContext(bound.bearer)).toEqual({
      tenantId: bound.tenantId,
      actor: { type: 'integration', id: bound.credential.id },
      principal,
    });
    expect(
      await resolveContext(
        new Headers({
          authorization: `Bearer ${exchanged.accessToken}`,
          'x-tayzu-user-identifier': 'forged@example.test',
        }),
      ),
    ).toEqual({
      tenantId: admin.organizationId,
      actor: { type: 'integration', id: credential.id },
      principal,
    });
  });

  it('A token without the userId claim is unaffected', async () => {
    // GIVEN an integration credential bound to no service account, in a
    // tenant with no service account `_user` at all.
    const admin = await newTenantAdmin();
    const credential = await createMachineCredential(auth, {
      userId: admin.userId,
      organizationId: admin.organizationId,
      name: 'Unbound credential',
      actorKind: 'integration',
    });
    const exchanged = await exchangeMachineToken(auth, {
      clientId: credential.id,
      clientSecret: credential.secret,
    });
    const harness = registeredHarness();
    await harness.reset();

    // WHEN the token is used THEN it resolves as before ...
    const resolved = await resolverOver(appPool)(
      new Headers({ authorization: `Bearer ${exchanged.accessToken}` }),
    );
    expect(resolved).toEqual({
      tenantId: admin.organizationId,
      actor: { type: 'integration', id: credential.id },
      principal: { roles: ['member'], teams: [], moderatedBlueprints: [] },
    });

    // ... and no principal rejection is logged or counted.
    await harness.forceFlush();
    expect(principalRejectedLogs(harness)).toHaveLength(0);
    expect(rejectionPoints(harness)).toHaveLength(0);
  });

  it('A disabled service account logs principal_rejected and counts the rejection', async () => {
    const fixture = await activeServiceAccount();
    await setStatus(fixture, 'Disabled');
    const harness = registeredHarness();
    await harness.reset();

    await expectContextRequiredRejection(resolverOver(appPool)(fixture.bearer));
    await harness.forceFlush();

    const logs = principalRejectedLogs(harness);
    expect(logs, 'exactly one principal_rejected log record').toHaveLength(1);
    expect(logs[0]?.severityNumber).toBe(SeverityNumber.WARN);
    expect(logs[0]?.attributes).toEqual({
      'tayzu.identity.rejection.reason': 'service_account_disabled',
      'tayzu.actor.type': 'integration',
    });
    const points = rejectionPoints(harness);
    expect(points, 'exactly one rejection counted').toHaveLength(1);
    expect(points[0]?.value).toBe(1);
    expect(points[0]?.attributes).toEqual({
      'tayzu.identity.rejection.reason': 'service_account_disabled',
      'tayzu.actor.type': 'integration',
    });
  });

  it('A deleted service account logs principal_rejected with reason service_account_missing', async () => {
    const fixture = await activeServiceAccount();
    await removeUser(fixture);
    const harness = registeredHarness();
    await harness.reset();

    await expectContextRequiredRejection(resolverOver(appPool)(fixture.bearer));
    await harness.forceFlush();

    const logs = principalRejectedLogs(harness);
    expect(logs, 'exactly one principal_rejected log record').toHaveLength(1);
    expect(logs[0]?.severityNumber).toBe(SeverityNumber.WARN);
    expect(logs[0]?.attributes).toEqual({
      'tayzu.identity.rejection.reason': 'service_account_missing',
      'tayzu.actor.type': 'integration',
    });
    const points = rejectionPoints(harness);
    expect(points, 'exactly one rejection counted').toHaveLength(1);
    expect(points[0]?.value).toBe(1);
    expect(points[0]?.attributes).toEqual({
      'tayzu.identity.rejection.reason': 'service_account_missing',
      'tayzu.actor.type': 'integration',
    });
  });

  it('A key bound to an identifier with no _user counts service_account_missing', async () => {
    const admin = await newTenantAdmin();
    const fixture = await issueBoundToken(admin, newServiceAccountId());
    const harness = registeredHarness();
    await harness.reset();

    await expectContextRequiredRejection(resolverOver(appPool)(fixture.bearer));
    await harness.forceFlush();

    const points = rejectionPoints(harness);
    expect(points, 'exactly one rejection counted').toHaveLength(1);
    expect(points[0]?.attributes).toEqual({
      'tayzu.identity.rejection.reason': 'service_account_missing',
      'tayzu.actor.type': 'integration',
    });
  });

  function registeredHarness(): TelemetryTestHarness {
    if ('error' in registration) {
      throw new Error(
        `createTelemetryTestHarness() failed while the test module graph loaded: ${String(registration.error)}`,
        { cause: registration.error },
      );
    }
    return registration.harness;
  }

  function principalRejectedLogs(
    harness: TelemetryTestHarness,
  ): ReturnType<TelemetryTestHarness['logExporter']['getFinishedLogRecords']>[number][] {
    return [...harness.logExporter.getFinishedLogRecords()].filter(
      (record) => record.eventName === 'catalog.security.principal_rejected',
    );
  }

  // `@opentelemetry/sdk-metrics`'s `DataPointType.SUM`, inlined like above.
  const SUM_DATA_POINT_TYPE = 3;

  function rejectionPoints(harness: TelemetryTestHarness): {
    attributes: Attributes;
    value: number;
  }[] {
    const points: { attributes: Attributes; value: number }[] = [];
    for (const resourceMetrics of harness.metricExporter.getMetrics()) {
      for (const scopeMetrics of resourceMetrics.scopeMetrics) {
        for (const metric of scopeMetrics.metrics) {
          if (
            metric.descriptor.name === 'tayzu.identity.principal_rejections' &&
            // eslint-disable-next-line @typescript-eslint/no-unsafe-enum-comparison
            metric.dataPointType === SUM_DATA_POINT_TYPE
          ) {
            for (const dataPoint of metric.dataPoints) {
              points.push({ attributes: dataPoint.attributes, value: dataPoint.value });
            }
          }
        }
      }
    }
    return points;
  }
});

/**
 * Task 11.8 of openspec/changes/archive/2026-10-14-043-identity-lifecycle-and-org-admin (Resolved
 * decision Q105 part 3, which amends the "`Disabled` only" rule of Q25; Q46,
 * Q50, Q77; design D13). Spec scenarios, quoted from
 * `specs/identity-lifecycle-and-org-admin/spec.md`:
 *
 * #### Scenario: An `Invited` member is rejected by the resolver
 * - GIVEN a member of `t1` whose `_user` in `t1` is `Invited`, as a failed
 *   acceptance can leave it, or `Staged`
 * - WHEN the member calls any `/v1` route in `t1`
 * - THEN the call is rejected with `CATALOG_CONTEXT_REQUIRED` (401) and no
 *   reason in the body, `catalog.security.principal_rejected` is logged, and
 *   the same user is accepted in a tenant where their `_user` is `Active`
 *
 * #### Scenario: A member of two tenants is disabled in one only
 * - GIVEN an `Active` user who belongs to `t1` and `t2`, with a session in each
 * - WHEN the admin of `t1` disables the user
 * - THEN the user's `t1` session is rejected and their `_user` status in `t1`
 *   is `Disabled`
 * - AND their `t2` session, `_user` status and global account are unchanged,
 *   and re-enabling in `t1` restores only `t1`
 *
 * Also from the requirement "Every member has a `_user` row": a human member
 * with no `_user` row in the active tenant is rejected (reason `user_missing`).
 *
 * ## Production symbols expected
 *
 * No new symbol: `createContextResolver` (`./context-resolver.ts`) gains, in its
 * session-cookie branch, a read of the member's `_user` status in the active
 * tenant through `revocationPool` (cached 5 s per `(tenantId, userId)`, status
 * only; the grants read stays uncached). Any status other than `Active` rejects
 * with the reason `user_disabled`, an absent row with `user_missing`, and a
 * failed lookup rejects too and is never cached. A rejection throws the same
 * `AuthContextError` as a missing session (no reason in the error), logs
 * `catalog.security.principal_rejected` (`tayzu.identity.rejection.reason`,
 * `tayzu.actor.type` `user`) and increments
 * `tayzu.identity.principal_rejections` with the same attributes.
 *
 * ## Why these fail right now
 *
 * The resolver reads the `_user` row only for its grants, admits any status
 * (assertion failures: the promise resolves instead of rejecting), returns a
 * principal-less context on a failed lookup, and never logs a rejection.
 */
describe('resolveContext: a human is admitted only with an Active _user (task 11.8, D13, Q105)', () => {
  let db: TestDb;
  let auth: AuthInstance;
  let appPool: TestDb['$client'];

  type UserStatus = 'Staged' | 'Invited' | 'Active' | 'Disabled';

  interface AddMemberSurface {
    addMember(args: {
      body: { userId: string; organizationId: string; role: string };
    }): Promise<unknown>;
  }

  interface Placement {
    readonly tenantId: string;
    /** The member's `_user` status in that tenant, or `null` for no row at all. */
    readonly status: UserStatus | null;
  }

  interface Member {
    readonly userId: string;
    readonly email: string;
    /** One live session cookie per placement, active on that placement's tenant. */
    readonly cookies: readonly string[];
  }

  interface PoolProbe {
    fail: boolean;
    entityQueries: number;
  }

  /** Cache window (5 s) plus margin; only `Date` is faked. */
  const PAST_CACHE_WINDOW_MS = 10_000;

  beforeAll(async () => {
    db = connect(databaseUrl());
    await runMigrations(db.$client);
    auth = createAuth({ db, secret: TEST_SECRET });
    appPool = connect(databaseUrl()).$client;
    appPool.on('connect', (client) => {
      void client.query('SET ROLE tayzu_app');
    });
  }, 60_000);

  afterAll(async () => {
    vi.useRealTimers();
    await endQuietly(appPool);
    await endQuietly(db.$client);
  });

  function resolverOver(pool: TestDb['$client']): (headers: Headers) => Promise<unknown> {
    return (createContextResolver as ContextResolverFactory)({ auth, revocationPool: pool });
  }

  function advanceClock(offsetMs: number): void {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + offsetMs });
  }

  /** A pool whose clients count (and, while `probe.fail`, fail) every `catalog_entity` query. */
  function probedPool(pool: TestDb['$client'], probe: PoolProbe): TestDb['$client'] {
    const bound = (target: object, property: string | symbol): unknown => {
      const value: unknown = Reflect.get(target, property);
      return typeof value === 'function' ? (value as QueryFunction).bind(target) : value;
    };
    return new Proxy(pool, {
      get(target, property) {
        if (property !== 'connect') {
          return bound(target, property);
        }
        return async (): Promise<unknown> => {
          const client = await target.connect();
          return new Proxy(client, {
            get(clientTarget, clientProperty) {
              if (clientProperty !== 'query') {
                return bound(clientTarget, clientProperty);
              }
              return (...args: unknown[]): Promise<unknown> => {
                const text: unknown = args[0];
                if (typeof text === 'string' && text.includes('catalog_entity')) {
                  probe.entityQueries += 1;
                  if (probe.fail) {
                    return Promise.reject(new Error('simulated _user lookup failure'));
                  }
                }
                return (clientTarget.query as unknown as QueryFunction).apply(clientTarget, args);
              };
            },
          });
        };
      },
    });
  }

  async function newTenant(): Promise<string> {
    const tenant = await bootstrapTestTenant(auth, {
      pool: testAppPool(),
      name: TEST_USER_NAME,
      email: randomEmail(),
      password: TEST_PASSWORD,
      organizationName: 'Human Status Test Org',
      organizationSlug: randomSlug(),
      ip: randomIp(),
    });
    return tenant.organizationId;
  }

  /**
   * A user who belongs to every placement's tenant, with the `_user` row each
   * placement names (seeded directly) and one session per placement made active
   * on that tenant (the session row is updated directly, as the membership
   * re-check of 3.6 does for a switched tenant).
   */
  async function newMember(placements: readonly Placement[]): Promise<Member> {
    const email = randomEmail();
    const created = await createAdminUser(auth, {
      name: TEST_USER_NAME,
      email,
      password: TEST_PASSWORD,
    });
    for (const placement of placements) {
      await (auth.api as AddMemberSurface).addMember({
        body: { userId: created.userId, organizationId: placement.tenantId, role: 'member' },
      });
      if (placement.status !== null) {
        await seedUserRow(testAppPool(), {
          tenantId: placement.tenantId,
          email,
          name: TEST_USER_NAME,
          status: placement.status,
        });
      }
    }
    const cookies: string[] = [];
    for (const placement of placements) {
      const signedIn = await signInAdminUser(auth, {
        email,
        password: TEST_PASSWORD,
        ip: randomIp(),
      });
      await db.execute(sql`
        update auth.session set active_organization_id = ${placement.tenantId}
        where token = ${signedIn.token}
      `);
      cookies.push(signedIn.cookie);
    }
    return { userId: created.userId, email, cookies };
  }

  /** Writes the `_user` status directly, standing in for the admin operation. */
  async function setStatus(tenantId: string, email: string, status: UserStatus): Promise<void> {
    await withTenantTransaction(appPool, { tenantId }, async (client) => {
      const result = await client.query(
        `update catalog_entity
            set spec_properties = jsonb_set(spec_properties, '{status}', to_jsonb($3::text))
          where tenant_id = $1 and identifier = $2`,
        [tenantId, email, status],
      );
      expect(result.rowCount, 'sanity: the _user row exists').toBe(1);
    });
  }

  async function userStatusOf(tenantId: string, email: string): Promise<unknown> {
    return withTenantTransaction(appPool, { tenantId }, async (client) => {
      const result = await client.query<{ status: unknown }>(
        `select spec_properties ->> 'status' as status
           from catalog_entity where tenant_id = $1 and identifier = $2`,
        [tenantId, email],
      );
      return result.rows[0]?.status;
    });
  }

  function cookieHeaders(cookie: string | undefined): Headers {
    if (cookie === undefined) {
      throw new Error('fixture: the member has no session for this placement');
    }
    return new Headers({ cookie });
  }

  function registeredHarness(): TelemetryTestHarness {
    if ('error' in registration) {
      throw new Error(
        `createTelemetryTestHarness() failed while the test module graph loaded: ${String(registration.error)}`,
        { cause: registration.error },
      );
    }
    return registration.harness;
  }

  function principalRejectedLogs(
    harness: TelemetryTestHarness,
  ): ReturnType<TelemetryTestHarness['logExporter']['getFinishedLogRecords']>[number][] {
    return [...harness.logExporter.getFinishedLogRecords()].filter(
      (record) => record.eventName === 'catalog.security.principal_rejected',
    );
  }

  // `@opentelemetry/sdk-metrics`'s `DataPointType.SUM`, inlined like above.
  const SUM_DATA_POINT_TYPE = 3;

  function rejectionPoints(harness: TelemetryTestHarness): {
    attributes: Attributes;
    value: number;
  }[] {
    const points: { attributes: Attributes; value: number }[] = [];
    for (const resourceMetrics of harness.metricExporter.getMetrics()) {
      for (const scopeMetrics of resourceMetrics.scopeMetrics) {
        for (const metric of scopeMetrics.metrics) {
          if (
            metric.descriptor.name === 'tayzu.identity.principal_rejections' &&
            // eslint-disable-next-line @typescript-eslint/no-unsafe-enum-comparison
            metric.dataPointType === SUM_DATA_POINT_TYPE
          ) {
            for (const dataPoint of metric.dataPoints) {
              points.push({ attributes: dataPoint.attributes, value: dataPoint.value });
            }
          }
        }
      }
    }
    return points;
  }

  /** Rejects `cookie` and checks the log record and the counter name exactly `reason`. */
  async function expectRejectedWithReason(
    resolveContext: (headers: Headers) => Promise<unknown>,
    cookie: string | undefined,
    reason: string,
  ): Promise<void> {
    const harness = registeredHarness();
    await harness.reset();

    await expectContextRequiredRejection(resolveContext(cookieHeaders(cookie)));
    await harness.forceFlush();

    const expected = { 'tayzu.identity.rejection.reason': reason, 'tayzu.actor.type': 'user' };
    const logs = principalRejectedLogs(harness);
    expect(logs, 'exactly one principal_rejected log record').toHaveLength(1);
    expect(logs[0]?.severityNumber).toBe(SeverityNumber.WARN);
    expect(logs[0]?.attributes).toEqual(expected);
    const points = rejectionPoints(harness);
    expect(points, 'exactly one rejection counted').toHaveLength(1);
    expect(points[0]?.value).toBe(1);
    expect(points[0]?.attributes).toEqual(expected);
  }

  it('A member of two tenants is disabled in one only', async () => {
    // GIVEN a user of t1 and t2 with a session in each; their `_user` is
    // `Disabled` in t1 and `Active` in t2 (seeded directly).
    const t1 = await newTenant();
    const t2 = await newTenant();
    const member = await newMember([
      { tenantId: t1, status: 'Disabled' },
      { tenantId: t2, status: 'Active' },
    ]);
    const resolveContext = resolverOver(appPool);

    // THEN the t1 session is rejected, with the reason `user_disabled` in the log.
    await expectRejectedWithReason(resolveContext, member.cookies[0], 'user_disabled');
    expect(await userStatusOf(t1, member.email)).toBe('Disabled');

    // AND the t2 session, `_user` status and global account are unchanged.
    expect(await resolveContext(cookieHeaders(member.cookies[1]))).toMatchObject({
      tenantId: t2,
      actor: { type: 'user', id: member.userId },
      principal: { roles: ['member'] },
    });
    expect(await userStatusOf(t2, member.email)).toBe('Active');
    const account = await db.execute<{ banned: boolean | null }>(sql`
      select banned from auth."user" where id = ${member.userId}
    `);
    expect(account.rows[0]?.banned ?? false, 'the global account is not banned').toBe(false);

    // AND re-enabling in t1 restores only t1: t1 resolves again after the
    // cache window, and t2 is still served.
    await setStatus(t1, member.email, 'Active');
    advanceClock(PAST_CACHE_WINDOW_MS);
    try {
      expect(await resolveContext(cookieHeaders(member.cookies[0]))).toMatchObject({
        tenantId: t1,
        actor: { type: 'user', id: member.userId },
      });
      expect(await resolveContext(cookieHeaders(member.cookies[1]))).toMatchObject({
        tenantId: t2,
      });
    } finally {
      vi.useRealTimers();
    }
    expect(await userStatusOf(t2, member.email)).toBe('Active');
  }, 60_000);

  it('An Invited member is rejected by the resolver: a member whose _user is Invited', async () => {
    const t1 = await newTenant();
    const t2 = await newTenant();
    // GIVEN a member of t1 whose `_user` in t1 is `Invited`, as a failed
    // acceptance leaves it, and an `Active` one in t2.
    const member = await newMember([
      { tenantId: t1, status: 'Invited' },
      { tenantId: t2, status: 'Active' },
    ]);
    const resolveContext = resolverOver(appPool);

    // THEN the call is rejected and logged with `user_disabled` ("present and not Active") ...
    await expectRejectedWithReason(resolveContext, member.cookies[0], 'user_disabled');

    // ... and the same user is accepted in the tenant where the row is `Active`.
    expect(await resolveContext(cookieHeaders(member.cookies[1]))).toMatchObject({
      tenantId: t2,
      actor: { type: 'user', id: member.userId },
    });
  }, 60_000);

  it('An Invited member is rejected by the resolver: a member whose _user is Staged', async () => {
    const t1 = await newTenant();
    const t2 = await newTenant();
    const member = await newMember([
      { tenantId: t1, status: 'Staged' },
      { tenantId: t2, status: 'Active' },
    ]);
    const resolveContext = resolverOver(appPool);

    await expectRejectedWithReason(resolveContext, member.cookies[0], 'user_disabled');

    expect(await resolveContext(cookieHeaders(member.cookies[1]))).toMatchObject({
      tenantId: t2,
      actor: { type: 'user', id: member.userId },
    });
  }, 60_000);

  it('A member with no _user row in the active tenant is rejected with user_missing', async () => {
    const t1 = await newTenant();
    const t2 = await newTenant();
    // GIVEN a member of t1 with no `_user` row there (a member that predates
    // 043, or whose row was removed by hand) and an `Active` row in t2.
    const member = await newMember([
      { tenantId: t1, status: null },
      { tenantId: t2, status: 'Active' },
    ]);
    const resolveContext = resolverOver(appPool);

    await expectRejectedWithReason(resolveContext, member.cookies[0], 'user_missing');

    expect(await resolveContext(cookieHeaders(member.cookies[1]))).toMatchObject({
      tenantId: t2,
    });
  }, 60_000);

  it('Every rejection answers CATALOG_CONTEXT_REQUIRED with no reason in the body', async () => {
    const tenant = await newTenant();
    const missingCredential = await resolverOver(appPool)(new Headers()).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(missingCredential, 'control: a missing credential rejects').toBeInstanceOf(Error);
    const controlMessage = (missingCredential as Error).message;

    for (const status of ['Disabled', 'Invited', 'Staged', null] as const) {
      const member = await newMember([{ tenantId: tenant, status }]);
      const rejection = await resolverOver(appPool)(cookieHeaders(member.cookies[0])).then(
        () => undefined,
        (error: unknown) => error,
      );

      expect(rejection, `status ${String(status)} is rejected`).toMatchObject({
        code: 'CATALOG_CONTEXT_REQUIRED',
      });
      // The message (the body the HTTP layer answers with) is the one of a
      // missing credential, and neither it nor the serialized error names a reason.
      expect((rejection as Error).message).toBe(controlMessage);
      const serialized = JSON.stringify(rejection) + (rejection as Error).message;
      expect(serialized).not.toMatch(
        /user_disabled|user_missing|user_banned|disabled|missing_row/i,
      );
    }
  }, 120_000);

  /**
   * 005 task 5.2 (design D4; spec auth-and-rbac, "The context names the caller's user
   * entity"): `principal.userIdentifier` is the identifier of the caller's `_user` entity.
   */
  it('A session: the context names the `_user` entity of the signed-in user', async () => {
    // GIVEN a signed-in user with a `_user` entity
    const tenantId = await newTenant();
    const member = await newMember([{ tenantId, status: 'Active' }]);

    // WHEN the host resolves the context
    const resolved = await resolverOver(appPool)(cookieHeaders(member.cookies[0]));

    // THEN the context names that entity
    expect(resolved).toEqual({
      tenantId,
      actor: { type: 'user', id: member.userId },
      principal: {
        roles: ['member'],
        teams: [],
        moderatedBlueprints: [],
        userIdentifier: member.email,
      },
    });
  });

  /** The person's team `platform` and the blueprint `service` that they moderate, written directly. */
  async function giveGrants(tenantId: string, email: string): Promise<void> {
    await withTenantTransaction(appPool, { tenantId }, async (client) => {
      const copyBlueprint = await client.query(
        `insert into catalog_blueprint
           (id, tenant_id, identifier, title, schema, version,
            created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
         select gen_random_uuid(), tenant_id, '_team', title, schema, 1,
                created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id
           from catalog_blueprint where tenant_id = $1 and identifier = '_user'`,
        [tenantId],
      );
      expect(copyBlueprint.rowCount).toBe(1);
      await client.query(
        `insert into catalog_entity
           (id, tenant_id, blueprint_id, identifier, title, spec_properties, generation, version,
            created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
         select gen_random_uuid(), tenant_id, id, 'platform', 'Platform', '{}'::jsonb, 1, 1,
                created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id
           from catalog_blueprint where tenant_id = $1 and identifier = '_team'`,
        [tenantId],
      );
      await client.query(
        `insert into catalog_relation_definition
           (id, tenant_id, source_blueprint_id, identifier, title, target_blueprint_id, many, required)
         select gen_random_uuid(), u.tenant_id, u.id, 'teams', u.title, t.id, true, false
           from catalog_blueprint u join catalog_blueprint t on t.tenant_id = u.tenant_id
          where u.tenant_id = $1 and u.identifier = '_user' and t.identifier = '_team'`,
        [tenantId],
      );
      const related = await client.query(
        `insert into catalog_entity_relation
           (tenant_id, source_entity_id, relation_definition_id, scope, target_entity_id, position)
         select p.tenant_id, p.id, d.id, 'spec', t.id, 0
           from catalog_entity p
           join catalog_entity t on t.tenant_id = p.tenant_id and t.identifier = 'platform'
           join catalog_relation_definition d
             on d.tenant_id = p.tenant_id and d.identifier = 'teams'
          where p.tenant_id = $1 and p.identifier = $2`,
        [tenantId, email],
      );
      expect(related.rowCount).toBe(1);
      await client.query(
        `update catalog_entity
            set spec_properties = spec_properties || '{"moderatedBlueprints": ["service"]}'::jsonb
          where tenant_id = $1 and identifier = $2`,
        [tenantId, email],
      );
    });
  }

  it.each([
    ['member', 'member'],
    ['admin', 'admin'],
    ['owner', 'admin'],
  ])(
    'readMemberPrincipal gives the principal of the session of a member with the role %s (014 task 4.1, D4)',
    async (memberRole, role) => {
      const tenantId = await newTenant();
      const member = await newMember([{ tenantId, status: 'Active' }]);
      await giveGrants(tenantId, member.email);
      await db.execute(sql`
        update auth.member set role = ${memberRole}
        where organization_id = ${tenantId} and user_id = ${member.userId}
      `);

      const principal = await readMemberPrincipal(appPool, tenantId, {
        email: member.email,
        memberRole,
      });
      expect(principal).toEqual({
        roles: [role],
        teams: ['platform'],
        moderatedBlueprints: ['service'],
        userIdentifier: member.email,
      });
      expect(await resolverOver(appPool)(cookieHeaders(member.cookies[0]))).toEqual({
        tenantId,
        actor: { type: 'user', id: member.userId },
        principal,
      });
    },
  );

  it('readMemberPrincipal: with no `_user` in that tenant, no grants and no identifier (014 task 4.1)', async () => {
    const tenantId = await newTenant();
    const other = await newTenant();
    const member = await newMember([{ tenantId, status: 'Active' }]);
    await giveGrants(tenantId, member.email);
    expect(
      await readMemberPrincipal(appPool, other, { email: member.email, memberRole: 'member' }),
    ).toEqual({ roles: ['member'], teams: [], moderatedBlueprints: [] });
  });

  it('A session whose `_user` entity no longer exists: the context names no entity', async () => {
    // GIVEN a session admitted while its `_user` was `Active`. A session without a
    // `_user` is rejected (`user_missing`), so the only one the host still resolves is
    // inside the 5 s status cache; the clock is frozen to stay in it.
    const tenantId = await newTenant();
    const member = await newMember([{ tenantId, status: 'Active' }]);
    const resolveContext = resolverOver(appPool);
    advanceClock(0);
    try {
      expect(await resolveContext(cookieHeaders(member.cookies[0]))).toMatchObject({
        principal: { userIdentifier: member.email },
      });
      await withTenantTransaction(appPool, { tenantId }, async (client) => {
        const result = await client.query(
          'delete from catalog_entity where tenant_id = $1 and identifier = $2',
          [tenantId, member.email],
        );
        expect(result.rowCount, 'sanity: the _user row existed').toBe(1);
      });

      // WHEN it is resolved again THEN no entity is named
      expect(await resolveContext(cookieHeaders(member.cookies[0]))).toEqual({
        tenantId,
        actor: { type: 'user', id: member.userId },
        principal: { roles: ['member'], teams: [], moderatedBlueprints: [] },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('A value in the request: a user identifier in a header does not change the context', async () => {
    const tenantId = await newTenant();
    const member = await newMember([{ tenantId, status: 'Active' }]);
    const forged = 'forged@example.test';

    const resolved = await resolverOver(appPool)(
      new Headers({
        cookie: member.cookies[0] ?? '',
        'x-tayzu-user-identifier': forged,
        'x-tayzu-user': forged,
        'x-tayzu-principal': JSON.stringify({ roles: ['admin'], userIdentifier: forged }),
      }),
    );

    expect(resolved).toMatchObject({
      tenantId,
      actor: { type: 'user', id: member.userId },
      principal: { roles: ['member'], userIdentifier: member.email },
    });
  });

  it('A second request within 5 seconds does not repeat the status lookup', async () => {
    const tenant = await newTenant();
    const member = await newMember([{ tenantId: tenant, status: 'Active' }]);
    const probe: PoolProbe = { fail: false, entityQueries: 0 };
    const resolveContext = resolverOver(probedPool(appPool, probe));

    // WHEN the member is resolved: the status read and the grants read both query.
    await resolveContext(cookieHeaders(member.cookies[0]));
    const firstRequest = probe.entityQueries;
    expect(firstRequest, 'sanity: the first request queried the catalog').toBeGreaterThan(0);

    // THEN a second request within the window skips the status read (the
    // grants read stays uncached, so it still queries).
    probe.entityQueries = 0;
    await resolveContext(cookieHeaders(member.cookies[0]));
    expect(probe.entityQueries, 'the status lookup is not repeated').toBeLessThan(firstRequest);

    // AND after the 5-second window the lookup is made again.
    probe.entityQueries = 0;
    advanceClock(PAST_CACHE_WINDOW_MS);
    try {
      await resolveContext(cookieHeaders(member.cookies[0]));
    } finally {
      vi.useRealTimers();
    }
    expect(probe.entityQueries, 'the cache expired after 5 seconds').toBe(firstRequest);
  }, 60_000);

  it('A lookup failure rejects and is not cached', async () => {
    const tenant = await newTenant();
    const member = await newMember([{ tenantId: tenant, status: 'Active' }]);
    const probe: PoolProbe = { fail: true, entityQueries: 0 };
    const resolveContext = resolverOver(probedPool(appPool, probe));

    // GIVEN the `_user` lookup is unreachable, THEN the member is rejected
    // (fail closed), not resolved without a principal.
    await expectContextRequiredRejection(resolveContext(cookieHeaders(member.cookies[0])));

    // AND the failure was not cached: once the lookup works, the next request
    // (inside the 5-second window) looks again and is admitted.
    probe.fail = false;
    expect(await resolveContext(cookieHeaders(member.cookies[0]))).toMatchObject({
      tenantId: tenant,
      actor: { type: 'user', id: member.userId },
      principal: { roles: ['member'] },
    });
  }, 60_000);
});

/**
 * Task 13.4 of openspec/changes/archive/2026-10-14-043-identity-lifecycle-and-org-admin (Resolved
 * decision Q77; design D13). Spec scenario, quoted from
 * `specs/identity-lifecycle-and-org-admin/spec.md`:
 *
 * #### Scenario: A disabled user's sessions stop working
 * - GIVEN an `Active` user with a single membership and a live session
 * - WHEN an admin disables the user
 * - THEN the next request on that session is rejected with
 *   `CATALOG_CONTEXT_REQUIRED` (401) and no reason in the body, a new sign-in
 *   (local or SSO) is refused, and a session of that user that the deletion did
 *   not reach (seeded directly) is rejected with
 *   `catalog.security.principal_rejected` and the reason `user_banned`
 *
 * The admin operation (`setStatus`) is a later task; the ban it makes is
 * standing in here as a direct write of `auth."user".banned`, and the session
 * "the deletion did not reach" is simply a session row left in place. The
 * deletion-reached half (a deleted session row) is covered too. The refused
 * sign-ins are in `banned-sign-in.int.test.ts`.
 *
 * ## Production symbols expected
 *
 * No new symbol: `createContextResolver` (`./context-resolver.ts`) rejects, in
 * its session-cookie branch, a session whose Better Auth user is `banned`, with
 * the same `AuthContextError` as a missing session (no reason in the error),
 * logs `catalog.security.principal_rejected` (WARN; `tayzu.identity.rejection.
 * reason` `user_banned`, `tayzu.actor.type` `user`) and increments
 * `tayzu.identity.principal_rejections` with the same attributes. The ban is
 * checked from the session read, whatever the `_user` status.
 */
describe('resolveContext: a banned user is rejected (task 13.4, D13, Q77)', () => {
  let db: TestDb;
  let auth: AuthInstance;
  let appPool: TestDb['$client'];

  const SUM_DATA_POINT_TYPE = 3;

  beforeAll(async () => {
    db = connect(databaseUrl());
    await runMigrations(db.$client);
    auth = createAuth({ db, secret: TEST_SECRET });
    appPool = connect(databaseUrl()).$client;
    appPool.on('connect', (client) => {
      void client.query('SET ROLE tayzu_app');
    });
  }, 60_000);

  afterAll(async () => {
    await endQuietly(appPool);
    await endQuietly(db.$client);
  });

  function registeredHarness(): TelemetryTestHarness {
    if ('error' in registration) {
      throw new Error(
        `createTelemetryTestHarness() failed while the test module graph loaded: ${String(registration.error)}`,
        { cause: registration.error },
      );
    }
    return registration.harness;
  }

  function resolver(): (headers: Headers) => Promise<unknown> {
    return (createContextResolver as ContextResolverFactory)({ auth, revocationPool: appPool });
  }

  async function newTenant(): Promise<{
    readonly tenantId: string;
    readonly userId: string;
    readonly email: string;
    readonly cookie: string;
  }> {
    const email = randomEmail();
    const tenant = await bootstrapTestTenant(auth, {
      pool: testAppPool(),
      name: TEST_USER_NAME,
      email,
      password: TEST_PASSWORD,
      organizationName: 'Banned Resolver Test Org',
      organizationSlug: randomSlug(),
      ip: randomIp(),
    });
    return {
      tenantId: tenant.organizationId,
      userId: tenant.userId,
      email,
      cookie: tenant.cookie,
    };
  }

  async function setBanned(userId: string, banned: boolean): Promise<void> {
    await db.execute(sql`update auth."user" set banned = ${banned} where id = ${userId}`);
  }

  function principalRejectedLogs(
    harness: TelemetryTestHarness,
  ): ReturnType<TelemetryTestHarness['logExporter']['getFinishedLogRecords']>[number][] {
    return [...harness.logExporter.getFinishedLogRecords()].filter(
      (record) => record.eventName === 'catalog.security.principal_rejected',
    );
  }

  function rejectionPoints(
    harness: TelemetryTestHarness,
  ): { attributes: Attributes; value: number }[] {
    const points: { attributes: Attributes; value: number }[] = [];
    for (const resourceMetrics of harness.metricExporter.getMetrics()) {
      for (const scopeMetrics of resourceMetrics.scopeMetrics) {
        for (const metric of scopeMetrics.metrics) {
          if (
            metric.descriptor.name === 'tayzu.identity.principal_rejections' &&
            // eslint-disable-next-line @typescript-eslint/no-unsafe-enum-comparison
            metric.dataPointType === SUM_DATA_POINT_TYPE
          ) {
            for (const dataPoint of metric.dataPoints) {
              points.push({ attributes: dataPoint.attributes, value: dataPoint.value });
            }
          }
        }
      }
    }
    return points;
  }

  async function expectBannedRejection(
    resolveContext: (headers: Headers) => Promise<unknown>,
    cookie: string,
  ): Promise<void> {
    const harness = registeredHarness();
    await harness.reset();

    await expectContextRequiredRejection(resolveContext(new Headers({ cookie })));
    await harness.forceFlush();

    const expected = {
      'tayzu.identity.rejection.reason': 'user_banned',
      'tayzu.actor.type': 'user',
    };
    const logs = principalRejectedLogs(harness);
    expect(logs, 'exactly one principal_rejected log record').toHaveLength(1);
    expect(logs[0]?.severityNumber).toBe(SeverityNumber.WARN);
    expect(logs[0]?.attributes).toEqual(expected);
    const points = rejectionPoints(harness);
    expect(points, 'exactly one rejection counted').toHaveLength(1);
    expect(points[0]?.value).toBe(1);
    expect(points[0]?.attributes).toEqual(expected);
  }

  it("A disabled user's sessions stop working: a session the deletion did not reach is rejected with user_banned and a deleted session is rejected without a reason", async () => {
    // GIVEN an `Active` user with a single membership and two live sessions.
    const member = await newTenant();
    const second = await signInAdminUser(auth, {
      email: member.email,
      password: TEST_PASSWORD,
      ip: randomIp(),
    });
    const resolveContext = resolver();
    expect(await resolveContext(new Headers({ cookie: member.cookie })), 'control').toMatchObject({
      tenantId: member.tenantId,
      actor: { type: 'user', id: member.userId },
    });

    // WHEN the user is disabled: banned, and one session deleted; the other
    // session row is left in place (seeded directly).
    await setBanned(member.userId, true);
    await db.execute(sql`delete from auth.session where token = ${second.token}`);

    // THEN the deleted session is rejected with CATALOG_CONTEXT_REQUIRED and no
    // principal_rejected record (it never resolves to a user) ...
    const harness = registeredHarness();
    await harness.reset();
    await expectContextRequiredRejection(resolveContext(new Headers({ cookie: second.cookie })));
    await harness.forceFlush();
    expect(principalRejectedLogs(harness)).toHaveLength(0);

    // ... and the session the deletion did not reach is rejected with the reason `user_banned`.
    await expectBannedRejection(resolveContext, member.cookie);

    // AND the rejection carries no reason in its message or serialization.
    const rejection = await resolveContext(new Headers({ cookie: member.cookie })).then(
      () => undefined,
      (error: unknown) => error,
    );
    const control = await resolveContext(new Headers()).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(rejection).toMatchObject({ code: 'CATALOG_CONTEXT_REQUIRED' });
    expect((rejection as Error).message).toBe((control as Error).message);
    expect(JSON.stringify(rejection) + (rejection as Error).message).not.toMatch(
      /user_banned|banned/i,
    );

    // AND re-enabling (clearing the ban) admits the session again.
    await setBanned(member.userId, false);
    expect(await resolveContext(new Headers({ cookie: member.cookie }))).toMatchObject({
      tenantId: member.tenantId,
      actor: { type: 'user', id: member.userId },
    });
  }, 60_000);

  it('A banned user whose _user is still Active is rejected with the reason user_banned', async () => {
    const member = await newTenant();
    const other = await newTenant();
    const status = await withTenantTransaction(
      appPool,
      { tenantId: member.tenantId },
      async (client) => {
        const result = await client.query<{ status: unknown }>(
          `select spec_properties ->> 'status' as status
           from catalog_entity where tenant_id = $1 and identifier = $2`,
          [member.tenantId, member.email],
        );
        return result.rows[0]?.status;
      },
    );
    expect(status, 'sanity: the _user is Active').toBe('Active');
    const resolveContext = resolver();

    await setBanned(member.userId, true);

    await expectBannedRejection(resolveContext, member.cookie);
    // AND another user (not banned) is unaffected.
    expect(await resolveContext(new Headers({ cookie: other.cookie }))).toMatchObject({
      tenantId: other.tenantId,
      actor: { type: 'user', id: other.userId },
    });
  }, 60_000);
});

type QueryFunction = (...args: unknown[]) => Promise<unknown>;

/**
 * A view of `pool` whose clients fail every query that reads `catalog_entity`
 * and delegate everything else, so only the `_user` lookup is unreachable.
 */
function poolFailingOnEntityReads(pool: TestDb['$client']): TestDb['$client'] {
  const bound = (target: object, property: string | symbol): unknown => {
    const value: unknown = Reflect.get(target, property);
    return typeof value === 'function' ? (value as QueryFunction).bind(target) : value;
  };
  return new Proxy(pool, {
    get(target, property) {
      if (property !== 'connect') {
        return bound(target, property);
      }
      return async (): Promise<unknown> => {
        const client = await target.connect();
        return new Proxy(client, {
          get(clientTarget, clientProperty) {
            if (clientProperty !== 'query') {
              return bound(clientTarget, clientProperty);
            }
            return (...args: unknown[]): Promise<unknown> => {
              const text: unknown = args[0];
              if (typeof text === 'string' && text.includes('catalog_entity')) {
                return Promise.reject(new Error('simulated _user lookup failure'));
              }
              return (clientTarget.query as unknown as QueryFunction).apply(clientTarget, args);
            };
          },
        });
      };
    },
  });
}
