/**
 * Task 12.5 of `048-production-hardening` (design D14 "Run", Resolved decision Q24): the
 * pre-purge warning job claims each marker in the 24-to-48-hour window once, and emits
 * `catalog.audit.org_deletion_marker_seen` for each claimed marker before its send.
 *
 * Spec scenarios (`specs/org-deletion-and-data-retention/spec.md`, quoted):
 *
 * > #### Scenario: Only markers due in 24 to 48 hours are warned
 * >
 * > - **GIVEN** pending markers due in 23 hours, 25 hours, 47 hours and 49 hours, and a
 * >   cancelled marker due in 30 hours
 * > - **WHEN** the warning job runs
 * > - **THEN** only the organizations whose markers are due in 25 and 47 hours are warned,
 * >   and each of those markers now has a warned time
 *
 * > #### Scenario: A marker is warned once
 * >
 * > - **GIVEN** a pending marker due in 30 hours
 * > - **WHEN** the warning job runs twice, one run after the other or both at the same time
 * > - **THEN** each administrator receives exactly one warning, and
 * >   `catalog.audit.org_deletion_marker_seen` is emitted once for that tenant
 *
 * The requirement adds: "For every marker it claims, the job MUST emit
 * `catalog.audit.org_deletion_marker_seen` with the tenant id alone, before it sends". D14:
 * one statement claims the markers (`update tenant_deletion_marker set warned_at = now()
 * where state = 'pending' and purge_after > now() + interval '24 hours' and purge_after <=
 * now() + interval '48 hours' and warned_at is null returning tenant_id, purge_after`); for
 * each claimed marker the event (INFO, tenant id), then the fixed `OrgPurgeWarningNotice {
 * purgeDate }` through the notice dispatcher of `src/identity/notices.ts` to the tenant's
 * administrators (`authRepository.administratorsOf`: the `owner` and `admin` members). The
 * cancelled scenario is extended with a purged marker inside the window (task 12.1's matrix).
 * The notice controls (12.6), failures, the counter and the span (12.7, 12.8) are not
 * asserted here.
 *
 * ## Production symbols expected
 *
 * ```ts
 * // apps/api/scripts/purge-warning-job.ts
 * export interface RunPurgeWarningOptions {
 *   // A `tayzu_purge_warning` pool (PURGE_WARNING_DATABASE_URL in production).
 *   readonly pool: Pool;
 *   // A `tayzu_auth` pool (AUTH_DATABASE_URL, Q23): the administrators are read through
 *   // `createAuthRepository(authPool).administratorsOf`, and the default cap store holds
 *   // the notice buckets of `auth.rate_limit` on it.
 *   readonly authPool: Pool;
 *   // The notice dispatcher's dependencies; the run builds `createNoticeDispatcher` from
 *   // them (`disabledTenantIds` defaults to [], `killSwitch` to false, `capStore` to the
 *   // DB-backed store over `authPool`).
 *   readonly sender: EmailSender;
 *   readonly recipientKeySecret: string;
 *   readonly capStore?: EmailCapStore;
 *   readonly disabledTenantIds?: readonly string[];
 *   readonly killSwitch?: boolean;
 *   // Test seam, like `RunPurgeOptions.tenantIds` of `purge-job.ts`: when given, the one
 *   // claim statement also carries `and tenant_id = any($1)`. When absent (production,
 *   // `main`), the claim is D14's statement with no tenant filter.
 *   readonly tenantIds?: readonly string[];
 *   readonly env?: RunScriptOptions['env'];
 *   // Forwarded to `runScript` (its final flush).
 *   readonly telemetry?: Telemetry;
 * }
 * // One pass inside `runScript('purge-warning-job', ...)`: one claim statement, then per
 * // claimed marker (own `try`) the seen event, then the notice dispatcher's `send`.
 * export function runPurgeWarning(options: RunPurgeWarningOptions): Promise<unknown>;
 * ```
 *
 * ## Shared database
 *
 * D14's claim statement has no tenant filter, and other test files (task 12.1's grants test
 * in `packages/db`, in parallel under Turborepo) seed pending markers inside the window and
 * assert on their warned time. An unscoped claim from this file would stamp their markers
 * under them. So every run here passes `tenantIds` with this file's own random tenants (the
 * seam above, as `purge-job.int.test.ts` scopes `runPurge`), and one test pins that the seam
 * leaves an in-window marker outside the list untouched. Independently of the seam, every
 * assertion is scoped to this file's tenants: sends are counted per seeded recipient address
 * (an address of another test's tenant is never looked at), events are filtered by
 * `tayzu.tenant.id`, and marker rows are read by tenant id through the owner pool.
 *
 * ## Concurrency
 *
 * D15: "two connections that start their statements together, not timing assumptions". The
 * two concurrent runs get two views of the warning pool that hold each claim statement (an
 * `update` of `tenant_deletion_marker`, through `pool.query` or a client of `pool.connect`)
 * at a barrier until both runs have reached it, then release both together.
 *
 * ## Why this fails right now
 *
 * `scripts/purge-warning-job.ts` is the task 1.3 scaffold: it exports only `main`, which runs
 * an empty pass, so `runPurgeWarning` does not exist, nothing is claimed and nothing is sent.
 *
 * Seeding and every read go through the owner pool; every id and address is random per run.
 */
// Load-bearing import order (design D1 of `043`): the telemetry harness registers before
// `../scripts/purge-warning-job.js` (and anything it loads) obtains its logger.
import { registration, type TelemetryTestHarness } from './__fixtures__/link-telemetry.js';
import { randomUUID } from 'node:crypto';

import type { EmailSender, EmailTemplate } from '@tayzu/auth';
import type { Pool, PoolClient } from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  getAuthTestDatabase,
  getOwnerPool,
  getPurgeWarningTestDatabase,
} from '../../../packages/db/src/harness.js';
import { runPurgeWarning } from '../scripts/purge-warning-job.js';
import type { EmailCapStore } from './identity/email-tenant-gate.js';
import type { Telemetry } from './telemetry.js';

const SEEN_EVENT = 'catalog.audit.org_deletion_marker_seen';

function registeredHarness(): TelemetryTestHarness {
  if ('error' in registration) {
    throw new Error(`createTelemetryTestHarness() failed: ${String(registration.error)}`, {
      cause: registration.error,
    });
  }
  return registration.harness;
}

async function warningPool(): Promise<Pool> {
  return (await getPurgeWarningTestDatabase()).pool;
}

async function authPool(): Promise<Pool> {
  return (await getAuthTestDatabase()).pool;
}

async function ownerQuery(statement: string, params: unknown[]): Promise<void> {
  await (await getOwnerPool()).query(statement, params);
}

/** `runScript`'s final flush: the harness's, so no SDK starts. */
function harnessTelemetry(harness: TelemetryTestHarness): Telemetry {
  return { shutdown: () => harness.forceFlush() };
}

/** Roomy notice caps (the controls are task 12.6's); any other scope is unexpected. */
function roomyNoticeStore(): EmailCapStore {
  return {
    consume(scope) {
      if (scope === 'notice_tenant' || scope === 'notice_recipient') return Promise.resolve();
      return Promise.reject(new Error(`unexpected scope ${scope}`));
    },
  };
}

// ---------------------------------------------------------------------------
// Seeding, through the owner pool.

type MarkerState = 'pending' | 'cancelled' | 'purged';

interface SeededTenant {
  readonly tenantId: string;
  /** The owner and the admin: the recipients of a warning. */
  readonly administrators: readonly string[];
  /** A plain member: never a recipient. */
  readonly member: string;
}

/** A user of `tenantId` with `role`; returns the address. */
async function seedMember(tenantId: string, role: 'owner' | 'admin' | 'member'): Promise<string> {
  const userId = `user-${randomUUID()}`;
  const email = `purge-warning-${role}-${randomUUID()}@example.test`;
  await ownerQuery(
    `insert into auth."user" (id, name, email, email_verified, created_at, updated_at)
     values ($1, 'User', $2, true, now(), now())`,
    [userId, email],
  );
  await ownerQuery(
    `insert into auth.member (id, organization_id, user_id, role, created_at)
     values ($1, $2, $3, $4, now())`,
    [`member-${randomUUID()}`, tenantId, userId, role],
  );
  return email;
}

/**
 * An organization with an owner, an admin and a member, and one marker in `state` whose
 * `purge_after` is `hoursToPurge` hours after the seeding statement's `now()`. `requested_at`
 * is ten days before `purge_after` (inside the 7-to-14-day `CHECK`); a purged marker carries
 * both purge steps, a cancelled one its tombstone (the shapes of task 12.1's test). No marker
 * carries a warned time.
 */
async function seedTenant(hoursToPurge: number, state: MarkerState): Promise<SeededTenant> {
  const tenantId = `org-${randomUUID()}`;
  await ownerQuery(
    'insert into auth.organization (id, name, slug, created_at) values ($1, $2, $3, now())',
    [tenantId, 'Org', `slug-${tenantId}`],
  );
  await ownerQuery(
    `insert into tenant_deletion_marker
       (tenant_id, requested_at, purge_after, requested_by, state,
        catalog_purged_at, auth_purged_at, cancelled_at, cancelled_by)
     values ($1,
             now() + make_interval(hours => $2::int) - interval '10 days',
             now() + make_interval(hours => $2::int),
             $3, $4::text,
             case when $4::text = 'purged' then now() - interval '1 hour' end,
             case when $4::text = 'purged' then now() - interval '1 hour' end,
             case when $4::text = 'cancelled' then now() - interval '1 hour' end,
             case when $4::text = 'cancelled' then $5::text end)`,
    [tenantId, hoursToPurge, `actor-${randomUUID()}`, state, `actor-${randomUUID()}`],
  );
  const owner = await seedMember(tenantId, 'owner');
  const admin = await seedMember(tenantId, 'admin');
  const member = await seedMember(tenantId, 'member');
  return { tenantId, administrators: [owner, admin], member };
}

// ---------------------------------------------------------------------------
// Reads, through the owner pool.

interface MarkerRead {
  /** `purge_after` as the ISO 8601 string the warning carries. */
  readonly purgeDate: string;
  /** Text form, so two reads compare at full microsecond precision. */
  readonly warnedAt: string | null;
}

async function readMarker(tenantId: string): Promise<MarkerRead> {
  const owner = await getOwnerPool();
  const { rows } = await owner.query<{ purge_after: Date; warned_at: string | null }>(
    `select purge_after, warned_at::text as warned_at
       from tenant_deletion_marker where tenant_id = $1`,
    [tenantId],
  );
  expect(rows, `one marker for ${tenantId}`).toHaveLength(1);
  const [row] = rows;
  if (row === undefined) throw new Error(`no marker for ${tenantId}`);
  return { purgeDate: new Date(row.purge_after).toISOString(), warnedAt: row.warned_at };
}

function seenRecords(harness: TelemetryTestHarness, tenantId: string) {
  return harness.logExporter
    .getFinishedLogRecords()
    .filter(
      (record) =>
        record.eventName === SEEN_EVENT && record.attributes['tayzu.tenant.id'] === tenantId,
    );
}

// ---------------------------------------------------------------------------
// The sender stub.

interface RecordedSend {
  readonly to: string;
  readonly template: EmailTemplate;
  /** The tenant's seen events already exported when this send was made. */
  readonly seenBeforeSend: number;
}

/**
 * Records every send, with how many seen events the recipient's tenant had by then. A
 * recipient is mapped back to its tenant through the seeded addresses only; a send to any
 * other address (another test's tenant) is recorded with `seenBeforeSend` -1 and never
 * asserted on.
 */
function recordingSender(
  harness: TelemetryTestHarness,
  tenants: readonly SeededTenant[],
): EmailSender & { readonly sent: readonly RecordedSend[] } {
  const tenantOf = new Map<string, string>();
  for (const tenant of tenants) {
    for (const address of [...tenant.administrators, tenant.member]) {
      tenantOf.set(address, tenant.tenantId);
    }
  }
  const sent: RecordedSend[] = [];
  return {
    sent,
    async send(to, template) {
      await harness.forceFlush();
      const tenantId = tenantOf.get(to);
      sent.push({
        to,
        template,
        seenBeforeSend: tenantId === undefined ? -1 : seenRecords(harness, tenantId).length,
      });
    },
  };
}

function sendsTo(sent: readonly RecordedSend[], address: string): readonly RecordedSend[] {
  return sent.filter((send) => send.to === address);
}

/** Each administrator of `tenant` got exactly one warning carrying the marker's purge date. */
async function expectWarnedOnce(
  sent: readonly RecordedSend[],
  tenant: SeededTenant,
): Promise<void> {
  const marker = await readMarker(tenant.tenantId);
  for (const address of tenant.administrators) {
    const sends = sendsTo(sent, address);
    expect(sends, 'exactly one warning per administrator').toHaveLength(1);
    expect(sends[0]?.template, 'the fixed warning with the purge date').toEqual({
      kind: 'OrgPurgeWarningNotice',
      purgeDate: marker.purgeDate,
    });
  }
  expect(sendsTo(sent, tenant.member), 'a plain member is never warned').toHaveLength(0);
}

function expectNotWarned(sent: readonly RecordedSend[], tenant: SeededTenant): void {
  for (const address of [...tenant.administrators, tenant.member]) {
    expect(sendsTo(sent, address), 'no warning for this tenant').toHaveLength(0);
  }
}

/** Exactly one seen event for the tenant: INFO, exactly the tenant id, no body. */
function expectSeenOnce(harness: TelemetryTestHarness, tenantId: string): void {
  const seen = seenRecords(harness, tenantId);
  expect(seen, `exactly one ${SEEN_EVENT} for the claimed tenant`).toHaveLength(1);
  expect(seen[0]?.severityText, 'the declared severity').toBe('INFO');
  expect(seen[0]?.attributes, 'exactly the declared attribute').toEqual({
    'tayzu.tenant.id': tenantId,
  });
  expect(seen[0]?.body, 'no body: no free text').toBeUndefined();
}

/** Every send to the tenant's administrators came after its seen event. */
function expectSeenBeforeEachSend(sent: readonly RecordedSend[], tenant: SeededTenant): void {
  for (const address of tenant.administrators) {
    for (const send of sendsTo(sent, address)) {
      expect(send.seenBeforeSend, `${SEEN_EVENT} is emitted before the send`).toBe(1);
    }
  }
}

// ---------------------------------------------------------------------------
// The claim barrier (D15: statements started together, not timing).

const CLAIM_STATEMENT = /\bupdate\s+(?:public\.)?"?tenant_deletion_marker"?\s/i;

function isClaim(args: readonly unknown[]): boolean {
  const [first] = args;
  let text = '';
  if (typeof first === 'string') {
    text = first;
  } else if (typeof first === 'object' && first !== null && 'text' in first) {
    text = typeof first.text === 'string' ? first.text : '';
  }
  return CLAIM_STATEMENT.test(text);
}

interface ClaimBarrier {
  /** Claim statements that reached the barrier, across every view. */
  readonly arrived: () => number;
  /** Resolves once `parties` claims have arrived (or after a guard timeout). */
  readonly arrive: () => Promise<void>;
}

function claimBarrier(parties: number): ClaimBarrier {
  let arrived = 0;
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  // A guard only: a run that never reaches its claim must not hang the other one forever.
  setTimeout(() => {
    release();
  }, 15_000).unref();
  return {
    arrived: () => arrived,
    arrive: async () => {
      arrived += 1;
      if (arrived >= parties) release();
      await released;
    },
  };
}

type QueryFn = (...args: unknown[]) => Promise<unknown>;

/** A view of `target` whose claim statements wait at `barrier`; everything else is the target's. */
function gated<T extends Pool | PoolClient>(target: T, barrier: ClaimBarrier): T {
  return new Proxy(target, {
    get(object, property) {
      if (property === 'query') {
        const query: unknown = Reflect.get(object, 'query', object);
        return async (...args: unknown[]) => {
          if (isClaim(args)) await barrier.arrive();
          return await (query as QueryFn).apply(object, args);
        };
      }
      if (property === 'connect' && 'totalCount' in object) {
        return async () => gated(await object.connect(), barrier);
      }
      const value: unknown = Reflect.get(object, property, object);
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(object)
        : value;
    },
  });
}

// ---------------------------------------------------------------------------

describe('the pre-purge warning claims each marker in the window once (048 task 12.5, D14, Q24)', () => {
  let harness: TelemetryTestHarness;

  beforeEach(async () => {
    harness = registeredHarness();
    await harness.reset();
  });

  async function run(
    sender: EmailSender,
    tenants: readonly SeededTenant[],
    pool?: Pool,
  ): Promise<unknown> {
    return await runPurgeWarning({
      pool: pool ?? (await warningPool()),
      authPool: await authPool(),
      sender,
      recipientKeySecret: `purge-warning-test-only-secret-${randomUUID()}`,
      capStore: roomyNoticeStore(),
      tenantIds: tenants.map((tenant) => tenant.tenantId),
      telemetry: harnessTelemetry(harness),
    });
  }

  describe('Scenario: Only markers due in 24 to 48 hours are warned', () => {
    it('GIVEN pending markers due in 23, 25, 47 and 49 hours and a cancelled and a purged marker due in 30 hours, WHEN the warning job runs, THEN only the 25- and 47-hour organizations are warned (one OrgPurgeWarningNotice per administrator with the purge date) and only those markers have a warned time', async () => {
      const in23h = await seedTenant(23, 'pending');
      const in25h = await seedTenant(25, 'pending');
      const in47h = await seedTenant(47, 'pending');
      const in49h = await seedTenant(49, 'pending');
      const cancelled = await seedTenant(30, 'cancelled');
      const purged = await seedTenant(30, 'purged');
      const tenants = [in23h, in25h, in47h, in49h, cancelled, purged];
      const sender = recordingSender(harness, tenants);

      await run(sender, tenants);

      // THEN only the organizations whose markers are due in 25 and 47 hours are warned.
      await expectWarnedOnce(sender.sent, in25h);
      await expectWarnedOnce(sender.sent, in47h);
      for (const tenant of [in23h, in49h, cancelled, purged]) {
        expectNotWarned(sender.sent, tenant);
      }

      // AND each of those markers now has a warned time; no other marker does.
      expect((await readMarker(in25h.tenantId)).warnedAt, 'the 25-hour marker').not.toBeNull();
      expect((await readMarker(in47h.tenantId)).warnedAt, 'the 47-hour marker').not.toBeNull();
      for (const tenant of [in23h, in49h, cancelled, purged]) {
        expect((await readMarker(tenant.tenantId)).warnedAt, 'not claimed').toBeNull();
      }

      // The seen event: once per claimed marker, before its send, and for no other marker.
      await harness.forceFlush();
      for (const tenant of [in25h, in47h]) {
        expectSeenOnce(harness, tenant.tenantId);
        expectSeenBeforeEachSend(sender.sent, tenant);
      }
      for (const tenant of [in23h, in49h, cancelled, purged]) {
        expect(seenRecords(harness, tenant.tenantId), 'no seen event').toHaveLength(0);
      }
    });
  });

  describe('Scenario: A marker is warned once', () => {
    it('GIVEN a pending marker due in 30 hours, WHEN the warning job runs twice one run after the other, THEN each administrator receives exactly one warning, the second run claims nothing, and org_deletion_marker_seen is emitted once for that tenant', async () => {
      const tenant = await seedTenant(30, 'pending');
      const sender = recordingSender(harness, [tenant]);

      await run(sender, [tenant]);
      const afterFirst = await readMarker(tenant.tenantId);
      expect(afterFirst.warnedAt, 'the first run claims the marker').not.toBeNull();
      await expectWarnedOnce(sender.sent, tenant);
      const sentAfterFirst = sender.sent.length;

      await run(sender, [tenant]);

      expect(sender.sent.length, 'the second run sends nothing').toBe(sentAfterFirst);
      expect((await readMarker(tenant.tenantId)).warnedAt, 'warned_at is unchanged').toBe(
        afterFirst.warnedAt,
      );
      await expectWarnedOnce(sender.sent, tenant);
      await harness.forceFlush();
      expectSeenOnce(harness, tenant.tenantId);
      expectSeenBeforeEachSend(sender.sent, tenant);
    });

    it('GIVEN pending markers due in 30 hours, WHEN two warning runs start their claim statements together, THEN each marker is claimed and each administrator receives exactly one warning in total, and org_deletion_marker_seen is emitted once per tenant', async () => {
      const tenants = [
        await seedTenant(30, 'pending'),
        await seedTenant(30, 'pending'),
        await seedTenant(30, 'pending'),
      ];
      const sender = recordingSender(harness, tenants);
      const barrier = claimBarrier(2);
      const pool = await warningPool();

      await Promise.all([
        run(sender, tenants, gated(pool, barrier)),
        run(sender, tenants, gated(pool, barrier)),
      ]);

      expect(barrier.arrived(), 'each run issued its one claim statement').toBe(2);
      for (const tenant of tenants) {
        expect(
          (await readMarker(tenant.tenantId)).warnedAt,
          'the marker is claimed',
        ).not.toBeNull();
        await expectWarnedOnce(sender.sent, tenant);
      }
      await harness.forceFlush();
      for (const tenant of tenants) {
        expectSeenOnce(harness, tenant.tenantId);
        expectSeenBeforeEachSend(sender.sent, tenant);
      }
    });
  });

  describe('the tenantIds test seam (shared database)', () => {
    it('leaves an in-window pending marker of a tenant outside tenantIds unclaimed and unwarned', async () => {
      const listed = await seedTenant(30, 'pending');
      const unlisted = await seedTenant(30, 'pending');
      const sender = recordingSender(harness, [listed, unlisted]);

      await run(sender, [listed]);

      await expectWarnedOnce(sender.sent, listed);
      expectNotWarned(sender.sent, unlisted);
      expect((await readMarker(unlisted.tenantId)).warnedAt, 'not claimed').toBeNull();
      await harness.forceFlush();
      expect(seenRecords(harness, unlisted.tenantId), 'no seen event').toHaveLength(0);
    });
  });
});
