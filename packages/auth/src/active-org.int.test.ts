/**
 * Integration test for task 3.5 (design D19; `specs/auth-and-rbac/spec.md`,
 * "Tenant-switch membership is independently re-verified").
 *
 * "Better Auth's `setActiveOrganization` rejects setting an organization the
 * caller is not a member of (design D19)." This file covers exactly the one
 * scenario task 3.5's own Verify clause names, quoted in full from
 * `specs/auth-and-rbac/spec.md`:
 *
 * #### Scenario: Setting an active organization you are not a member of is rejected
 * - GIVEN a signed-in user who is not a member of organization `t2`
 * - WHEN they attempt to set their active organization to `t2`
 * - THEN the request is rejected and their active organization is unchanged
 *
 * The sibling scenario named in the same requirement, "Context resolution
 * independently rejects a stale non-membership", is task 3.6's own Verify
 * clause (`context-resolver.int.test.ts`, "using a membership row removed
 * after the session was established" -- a different fixture, a
 * `resolveContext` re-check rather than `setActiveOrganization` itself), not
 * this file's.
 *
 * ## Why "unchanged" -- not merely "rejected" -- is asserted here
 *
 * The requirement text is explicit that both halves of the THEN clause are
 * load-bearing: "the request is rejected **and** their active organization
 * is unchanged." D19's own prose frames this scenario as the reason a
 * *second*, independent defense (task 3.6's `resolveContext` re-check) is
 * needed at all: "The VCDM pre-assessment found no task verifying that
 * Better Auth's `setActiveOrganization` endpoint ... refuses to set an
 * organization the caller is not a member of." A test that only checked "the
 * request errors" would leave a real gap unexercised: Better Auth's own
 * installed `/organization/set-active` route (`better-auth@1.7.6`,
 * `dist/plugins/organization/routes/crud-org.mjs`) does throw a `FORBIDDEN`
 * `APIError` (`USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION`) when
 * `adapter.checkMembership` fails -- but, in the very same branch, it first
 * calls `adapter.setActiveOrganization(session.session.token, null, ctx)`,
 * which persists `activeOrganizationId = null` on the session row *before*
 * throwing. Confirmed directly against a live instance while writing this
 * file (`DATABASE_URL`-backed probe script, discarded, not committed): a
 * user with an active organization who attempts to switch to an org they do
 * not belong to gets a `403 FORBIDDEN
 * USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION` response, and their session's
 * `active_organization_id` column is left `null`, not restored to the
 * organization it held immediately before the attempt. That is a rejected
 * request whose active organization was still *changed* (from a real
 * organization to none), which is not what "unchanged" means. This test
 * therefore asserts both halves, exactly as the scenario states.
 *
 * ## Why this is expected to fail for the right reason right now
 *
 * `./auth.ts` (task 2.1 onward) registers the `organization` plugin with no
 * options and adds no hook around `/organization/set-active` at all: the
 * rejection half of this test already passes today (Better Auth's own
 * membership check, unmodified), but the "active organization is unchanged"
 * assertion fails -- a plain **assertion failure** (the read-back
 * `active_organization_id` is `null` instead of the organization the session
 * held before the attempt), not a missing export or a typo: `./auth.js`,
 * `createAuth`, and every table this file queries already exist (tasks
 * 2.1-2.4).
 *
 * ## Why this test connects, seeds and asserts the way it does
 *
 * Same shared-`DATABASE_URL` / `runMigrations`-then-`randomUUID()`-per-test
 * isolation pattern every other int test file in `@tayzu/auth` already
 * establishes (`auth-flow.int.test.ts`, `context-resolver.int.test.ts`,
 * `session-policy.int.test.ts`), and the same `drizzle(url, { schema:
 * authSchema })` handle those files use.
 *
 * Real session cookies are obtained by signing up/in through
 * `auth.handler(new Request(...))`, not `auth.api.signUpEmail`/
 * `signInEmail` (no `Set-Cookie` header to read back from the latter),
 * matching every other int test file in this package. Every request below
 * carries its own fresh, random `x-forwarded-for` IP (`randomIp()`), per this
 * task's own instructions, even though `./auth.ts`'s custom rate limiter
 * (task 2.5) is never configured by this file (`createAuth({ db, secret })`,
 * no `rateLimit` option) and so is not in play either way.
 *
 * `POST /organization/set-active` is a cookie-authenticated, state-changing
 * route, so Better Auth's own origin-check middleware
 * (`dist/api/middlewares/origin-check.mjs`, `originCheckMiddleware`) runs
 * for it: any request carrying a `cookie` header must also carry a
 * same-origin `origin` header, or it fails with `403
 * MISSING_OR_NULL_ORIGIN` before the membership check this scenario is about
 * ever runs (confirmed directly against a live instance while writing this
 * file). `./auth.ts` sets no `baseURL`, so Better Auth derives its trusted
 * origin from the incoming request itself (its own startup warning: "Without
 * it the origin is derived from the incoming request") -- `AUTH_BASE_URL`
 * below (`http://localhost:3000/api/auth`, the same constant every other int
 * test file in this package uses) is passed as both the request URL's origin
 * and the `origin` header on this one mutating call, so the scenario's own
 * membership check is what is exercised, not an incidental CSRF rejection. A
 * real browser sending this same request would include this header
 * automatically; this test supplies it explicitly for the same reason
 * `x-forwarded-for` is supplied explicitly throughout this package's int
 * tests.
 *
 * ## Task 10.4 (change `048-production-hardening`, design D12)
 *
 * The second test covers, quoted in full from
 * `openspec/changes/archive/2026-11-30-048-production-hardening/specs/auth-and-rbac/spec.md`:
 *
 * #### Scenario: A rejected tenant switch is logged without the supplied organization
 * - GIVEN a signed-in user who is not a member of organization `t2`
 * - WHEN they attempt to set their active organization to `t2`
 * - THEN `auth.security.active_organization_rejected` is logged with the
 *   user's opaque id and a fixed outcome, the session-event counter records
 *   the rejection, and `t2` appears in no exported signal
 *
 * Design D12: the `hooks.before` snapshot of `/organization/set-active` also
 * keeps the session's user id; when `hooks.after` restores it, it emits
 * `auth.security.active_organization_rejected` (WARN, `tayzu.actor.id`,
 * `tayzu.auth.set_active.outcome` = `not_member` when Better Auth's error is
 * its membership refusal, else `other`) and adds `set_active_rejected` to
 * `tayzu.auth.session.events`. The body's `organizationId` is never read for
 * telemetry, and the design's "Forbidden on every signal" list names "the
 * organization id a caller supplied to `set-active`". The fixture is a real,
 * existing foreign organization (a valid id the caller is simply not a
 * member of), so Better Auth's refusal is its membership refusal, hence
 * `not_member`. The rejection itself (status, error code, active
 * organization unchanged) is asserted unchanged from the first test.
 *
 * The third test is a control the task allows: a successful switch to an
 * organization the user does belong to emits no rejection event and no
 * `set_active_rejected` increment.
 *
 * Both telemetry tests read the in-memory harness
 * (`./__fixtures__/registered-harness.js`) after `harness.reset()` right
 * before the WHEN step, so the sign-in and organization setup of the GIVEN
 * step never count.
 */
import { randomInt, randomUUID } from 'node:crypto';

import type { Attributes } from '@opentelemetry/api';
import { SeverityNumber } from '@opentelemetry/api-logs';
import { runMigrations } from '@tayzu/db';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Import order is load-bearing (design D1; `packages/observability/CLAUDE.md`,
// "Import order"): the harness must register before `./auth.js`, which
// imports a telemetry/instruments module that creates its tracer, meter and
// logger at import time. Same rationale as every other int test file in this
// package; task 10.4's tests below read this harness.
import { bootstrapTestTenant, createAdminUser, testAppPool } from './__fixtures__/admin-user.js';
import { registration, type TelemetryTestHarness } from './__fixtures__/registered-harness.js';
import { createAuth, type AuthInstance } from './auth.js';
import * as authSchema from './persistence/schema.js';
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

function randomEmail(prefix: string): string {
  return `${prefix}-${randomUUID()}@example.test`;
}

function randomSlug(prefix: string): string {
  return `${prefix}-${randomUUID()}`;
}

/** A password long enough for Better Auth's default 8-character minimum. */
const TEST_PASSWORD = 'correct horse battery staple';

const AUTH_BASE_URL = 'http://localhost:3000/api/auth';
/** Same origin as `AUTH_BASE_URL` -- see this file's own module doc comment. */
const TEST_ORIGIN = 'http://localhost:3000';

/**
 * `./auth.ts`'s `AuthInstance.api` is typed `unknown`; `.handler` is Better
 * Auth's real, documented HTTP entry point, not otherwise exposed on
 * `AuthInstance` yet -- same cast every other int test file in this package
 * already uses.
 */
function handlerOf(auth: AuthInstance): (request: Request) => Promise<Response> {
  return (auth as unknown as { handler: (request: Request) => Promise<Response> }).handler;
}

interface CreateOrganizationResult {
  readonly id: string;
  readonly slug: string;
}

/**
 * The narrow slice of `auth.api` this file drives in-process (organization
 * creation only -- sign-up/sign-in/set-active go through `auth.handler`
 * instead, see this file's own module doc comment), typed locally the same
 * way `auth-flow.int.test.ts`'s own `AuthApiSurface` is.
 */
interface AuthApiSurface {
  createOrganization(args: {
    body: { name: string; slug: string; userId: string };
  }): Promise<CreateOrganizationResult>;
}

function apiOf(auth: AuthInstance): AuthApiSurface {
  return auth.api as AuthApiSurface;
}

function postJson(
  handler: (request: Request) => Promise<Response>,
  path: string,
  body: Record<string, unknown>,
  headers: Record<string, string>,
): Promise<Response> {
  return handler(
    new Request(`${AUTH_BASE_URL}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...headers,
      },
      body: JSON.stringify(body),
    }),
  );
}

type SessionRow = {
  readonly active_organization_id: string | null;
};

async function findSessionByToken(db: TestDb, token: string): Promise<SessionRow | undefined> {
  const result = await db.execute<SessionRow>(sql`
    select active_organization_id from auth.session where token = ${token}
  `);
  return result.rows[0];
}

describe('setActiveOrganization: rejects a non-member organization (task 3.5, design D19)', () => {
  let db: TestDb;
  let auth: AuthInstance;

  beforeAll(async () => {
    db = connect(databaseUrl());
    await runMigrations(db.$client);
    auth = createAuth({ db, secret: TEST_SECRET });
  }, 60_000);

  afterAll(async () => {
    await endQuietly(db.$client);
  });

  it('Setting an active organization you are not a member of is rejected', async () => {
    const handler = handlerOf(auth);

    // GIVEN "a signed-in user who is not a member of organization t2": task
    // 18.1 (design D22) provisions the user under test through the
    // admin-creation path (`./__fixtures__/admin-user.js`'s
    // `bootstrapTestTenant`, no self-service `/sign-up/email` route left to
    // call), becoming t1's sole member; a second, unrelated user (also
    // admin-created) creates a second organization (t2) that the user under
    // test never joins.
    const userA = await bootstrapTestTenant(auth, {
      pool: testAppPool(),
      name: 'Active Org Test User A',
      email: randomEmail('active-org-a'),
      password: TEST_PASSWORD,
      organizationName: 'Active Org Test Org 1',
      organizationSlug: randomSlug('active-org-t1'),
      ip: randomIp(),
    });
    const t1Id = userA.organizationId;
    const cookieA = userA.cookie;

    const adminB = await createAdminUser(auth, {
      name: 'Active Org Test User B',
      email: randomEmail('active-org-b'),
      password: TEST_PASSWORD,
    });
    const t2 = await apiOf(auth).createOrganization({
      body: {
        name: 'Active Org Test Org 2',
        slug: randomSlug('active-org-t2'),
        userId: adminB.userId,
      },
    });

    // GIVEN sanity check: the signed-in session really is active on t1, and
    // user A really has no membership row for t2 -- independent of whatever
    // `/organization/set-active` itself does with it.
    const beforeAttempt = await findSessionByToken(db, userA.token);
    expect(
      beforeAttempt?.active_organization_id,
      "user A's session is active on their own organization (t1) before the attempt",
    ).toBe(t1Id);

    // WHEN "they attempt to set their active organization to t2".
    const setActiveResponse = await postJson(
      handler,
      '/organization/set-active',
      { organizationId: t2.id },
      { cookie: cookieA, origin: TEST_ORIGIN, 'x-forwarded-for': randomIp() },
    );

    // THEN "the request is rejected ...".
    expect(
      setActiveResponse.ok,
      'setting an active organization the caller is not a member of fails',
    ).toBe(false);

    // THEN "... and their active organization is unchanged": still t1, the
    // same organization the session was active on immediately before the
    // rejected attempt -- not `null`, and not t2.
    const afterAttempt = await findSessionByToken(db, userA.token);
    expect(
      afterAttempt?.active_organization_id,
      "user A's active organization is unchanged (still t1) after the rejected attempt",
    ).toBe(t1Id);
  });

  // ---------------------------------------------------------------------------
  // Task 10.4 (change 048, design D12): a rejected tenant switch is logged and
  // counted, and the supplied organization id reaches no exported signal.
  // ---------------------------------------------------------------------------

  /** The harness `./__fixtures__/registered-harness.js` registered while the module graph loaded. */
  function registeredHarness(): TelemetryTestHarness {
    if ('error' in registration) {
      throw new Error(
        `createTelemetryTestHarness() failed while the test module graph loaded: ${String(registration.error)}`,
        { cause: registration.error },
      );
    }
    return registration.harness;
  }

  /** 048 design.md, Log events table. */
  const REJECTED_EVENT = 'auth.security.active_organization_rejected';
  /** 048 design.md, Metrics: `tayzu.auth.session.events` gains `set_active_rejected` (D12). */
  const SESSION_EVENTS_METRIC = 'tayzu.auth.session.events';
  const SET_ACTIVE_REJECTED = 'set_active_rejected';

  /** `@opentelemetry/sdk-metrics`'s `DataPointType.SUM` value, inlined (same as `pre-auth-rate-limit.int.test.ts`). */
  const METRIC_DATA_POINT_TYPE_SUM = 3;

  interface CapturedSumPoint {
    readonly attributes: Attributes;
    readonly value: number;
  }

  function sumDataPoints(harness: TelemetryTestHarness, name: string): CapturedSumPoint[] {
    const points: CapturedSumPoint[] = [];
    for (const resourceMetrics of harness.metricExporter.getMetrics()) {
      for (const scopeMetrics of resourceMetrics.scopeMetrics) {
        for (const metric of scopeMetrics.metrics) {
          if (
            metric.descriptor.name === name &&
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

  function setActiveRejectedPoints(harness: TelemetryTestHarness): CapturedSumPoint[] {
    return sumDataPoints(harness, SESSION_EVENTS_METRIC).filter(
      (point) => point.attributes['tayzu.auth.event'] === SET_ACTIVE_REJECTED,
    );
  }

  /**
   * Every exported signal, projected onto the parts a value could leak
   * through: span names, attributes, events, status and links; log event
   * names, severity text, attributes and bodies; metric names, descriptions
   * and data-point attributes.
   */
  function serializedSignals(harness: TelemetryTestHarness): string {
    const spans = harness.spanExporter.getFinishedSpans().map((span) => ({
      name: span.name,
      attributes: span.attributes,
      events: span.events.map((event) => ({ name: event.name, attributes: event.attributes })),
      status: span.status,
      links: span.links.map((link) => link.attributes),
    }));
    const logs = harness.logExporter.getFinishedLogRecords().map((record) => ({
      eventName: record.eventName,
      severityText: record.severityText,
      attributes: record.attributes,
      body: record.body,
    }));
    const metrics: unknown[] = [];
    for (const resourceMetrics of harness.metricExporter.getMetrics()) {
      for (const scopeMetrics of resourceMetrics.scopeMetrics) {
        for (const metric of scopeMetrics.metrics) {
          metrics.push({
            name: metric.descriptor.name,
            description: metric.descriptor.description,
            dataPoints: metric.dataPoints.map((dataPoint) => dataPoint.attributes),
          });
        }
      }
    }
    return JSON.stringify({ spans, logs, metrics }, (_key, value: unknown) =>
      typeof value === 'bigint' ? value.toString() : value,
    );
  }

  it('A rejected tenant switch is logged without the supplied organization', async () => {
    const handler = handlerOf(auth);
    const harness = registeredHarness();

    // GIVEN "a signed-in user who is not a member of organization t2": the
    // same fixture as the scenario above -- user A is t1's sole member, and
    // t2 is a real, existing organization of an unrelated user B, so its id
    // is valid but foreign to user A.
    const userA = await bootstrapTestTenant(auth, {
      pool: testAppPool(),
      name: 'Active Org Telemetry User A',
      email: randomEmail('active-org-tel-a'),
      password: TEST_PASSWORD,
      organizationName: 'Active Org Telemetry Org 1',
      organizationSlug: randomSlug('active-org-tel-t1'),
      ip: randomIp(),
    });
    const t1Id = userA.organizationId;

    const adminB = await createAdminUser(auth, {
      name: 'Active Org Telemetry User B',
      email: randomEmail('active-org-tel-b'),
      password: TEST_PASSWORD,
    });
    const t2 = await apiOf(auth).createOrganization({
      body: {
        name: 'Active Org Telemetry Org 2',
        slug: randomSlug('active-org-tel-t2'),
        userId: adminB.userId,
      },
    });
    expect(t2.id, 'control: t2 is a different organization from t1').not.toBe(t1Id);

    const beforeAttempt = await findSessionByToken(db, userA.token);
    expect(
      beforeAttempt?.active_organization_id,
      "user A's session is active on their own organization (t1) before the attempt",
    ).toBe(t1Id);

    // Only the WHEN step's telemetry counts from here on.
    await harness.reset();

    // WHEN "they attempt to set their active organization to t2".
    const setActiveResponse = await postJson(
      handler,
      '/organization/set-active',
      { organizationId: t2.id },
      { cookie: userA.cookie, origin: TEST_ORIGIN, 'x-forwarded-for': randomIp() },
    );

    // Today's rejection is unchanged: Better Auth's own membership refusal
    // (403 USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION), and the active
    // organization is still t1.
    expect(setActiveResponse.ok, 'the tenant switch is still rejected').toBe(false);
    expect(setActiveResponse.status, 'the rejection status is unchanged').toBe(403);
    const responseBody = (await setActiveResponse.json()) as { code?: unknown };
    expect(responseBody.code, 'the rejection is still the membership refusal').toBe(
      'USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION',
    );
    const afterAttempt = await findSessionByToken(db, userA.token);
    expect(
      afterAttempt?.active_organization_id,
      "user A's active organization is unchanged (still t1) after the rejected attempt",
    ).toBe(t1Id);

    await harness.forceFlush();

    // THEN "auth.security.active_organization_rejected is logged with the
    // user's opaque id and a fixed outcome": exactly one WARN record whose
    // attributes are exactly the two the contract declares.
    const rejectedLogs = harness.logExporter
      .getFinishedLogRecords()
      .filter((record) => record.eventName === REJECTED_EVENT);
    expect(rejectedLogs, `exactly one ${REJECTED_EVENT} log record`).toHaveLength(1);
    const record = rejectedLogs[0];
    expect(record?.severityNumber, `${REJECTED_EVENT} is logged at WARN`).toBe(SeverityNumber.WARN);
    expect(
      record?.attributes,
      `${REJECTED_EVENT} carries exactly the actor id and the not_member outcome`,
    ).toEqual({
      'tayzu.actor.id': userA.userId,
      'tayzu.auth.set_active.outcome': 'not_member',
    });

    // AND "the session-event counter records the rejection": one
    // `set_active_rejected` data point, incremented once.
    const points = setActiveRejectedPoints(harness);
    expect(
      points,
      `exactly one ${SESSION_EVENTS_METRIC} ${SET_ACTIVE_REJECTED} point`,
    ).toHaveLength(1);
    expect(points[0]?.value, `${SET_ACTIVE_REJECTED} is counted once`).toBe(1);
    expect(points[0]?.attributes, 'the counter carries only tayzu.auth.event').toEqual({
      'tayzu.auth.event': SET_ACTIVE_REJECTED,
    });

    // AND "t2 appears in no exported signal": not in any span, log or metric
    // name, attribute or body.
    const emitted = serializedSignals(harness);
    expect(emitted.includes(t2.id), 'the supplied organization id reached telemetry').toBe(false);
  }, 60_000);

  it('A successful tenant switch emits no rejection event', async () => {
    const handler = handlerOf(auth);
    const harness = registeredHarness();

    // GIVEN a signed-in user who is a member of a second organization (t3).
    const userA = await bootstrapTestTenant(auth, {
      pool: testAppPool(),
      name: 'Active Org Switch User A',
      email: randomEmail('active-org-switch-a'),
      password: TEST_PASSWORD,
      organizationName: 'Active Org Switch Org 1',
      organizationSlug: randomSlug('active-org-switch-t1'),
      ip: randomIp(),
    });
    const t3 = await apiOf(auth).createOrganization({
      body: {
        name: 'Active Org Switch Org 3',
        slug: randomSlug('active-org-switch-t3'),
        userId: userA.userId,
      },
    });

    await harness.reset();

    // WHEN they set their active organization to t3.
    const setActiveResponse = await postJson(
      handler,
      '/organization/set-active',
      { organizationId: t3.id },
      { cookie: userA.cookie, origin: TEST_ORIGIN, 'x-forwarded-for': randomIp() },
    );

    // THEN the switch succeeds, and no rejection is logged or counted.
    expect(setActiveResponse.ok, 'switching to an organization the user belongs to succeeds').toBe(
      true,
    );
    const afterSwitch = await findSessionByToken(db, userA.token);
    expect(afterSwitch?.active_organization_id, 'the session is now active on t3').toBe(t3.id);

    await harness.forceFlush();
    const rejectedLogs = harness.logExporter
      .getFinishedLogRecords()
      .filter((logRecord) => logRecord.eventName === REJECTED_EVENT);
    expect(rejectedLogs, `a successful switch logs no ${REJECTED_EVENT}`).toHaveLength(0);
    expect(
      setActiveRejectedPoints(harness),
      `a successful switch records no ${SET_ACTIVE_REJECTED}`,
    ).toHaveLength(0);
  }, 60_000);
});
