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
 * Failures, the counter and the span (12.7, 12.8) are not asserted here.
 *
 * Task 12.6 (design D14, Resolved decision Q24) adds the notice controls (quoted):
 *
 * > #### Scenario: The warning is under the notice controls
 * >
 * > - **GIVEN** the kill switch is on, or the per-tenant notice cap is exhausted, or a
 * >   recipient's notice bucket is full, or the tenant is on the list of disabled tenants
 * > - **WHEN** the warning job runs for that tenant's due marker
 * > - **THEN** no email goes to the affected recipients, the suppression is logged with the
 * >   template `org_deletion_warning` and the reason, and the marker is still recorded as
 * >   warned
 *
 * > #### Scenario: The warning goes to at most 20 administrators
 * >
 * > - **GIVEN** an organization with 25 administrators and a marker due in 30 hours
 * > - **WHEN** the warning job runs
 * > - **THEN** exactly 20 warnings are sent, to the administrators who have been members the
 * >   longest, and the truncation is logged
 *
 * D14 sends through the notice dispatcher of `src/identity/notices.ts` (kill switch, disabled
 * tenants, per-tenant notice cap, the notices' own per-recipient bucket, 20 longest-standing
 * administrators, the suppression and truncation events). Its events are `043`'s:
 * `catalog.security.notice_suppressed` (WARN; `tayzu.tenant.id`,
 * `tayzu.identity.notice.template`, `tayzu.identity.notice.suppression` = `global` | `tenant`
 * | `recipient` | `truncated`, `tayzu.identity.notice.dropped`) and, for a disabled tenant,
 * `catalog.security.email_tenant_blocked` (WARN; `tayzu.tenant.id`,
 * `tayzu.identity.email.template`), whose name is the reason. "Still recorded as warned" is
 * at most once (Q24): a suppressed warning is never retried, so a later run with every
 * control lifted sends nothing for that marker. The controls are driven through a cap store
 * double, and once more through the job's default store over `auth.rate_limit`, filled with
 * the request path's notice rules (`server.ts`: `notice_tenant` 60 per hour,
 * `notice_recipient` 3 per day), so the job counts in the same buckets as the request path.
 *
 * Task 12.7 (design D14, Resolved decision Q24) adds the failure path (quoted):
 *
 * > #### Scenario: A failed send does not block other tenants
 * >
 * > - **GIVEN** two tenants with markers due in 30 hours, and an email provider that fails
 * >   for the first
 * > - **WHEN** the warning job runs
 * > - **THEN** `catalog.security.org_deletion_warning_failed` is logged for the first tenant,
 * >   the second tenant's administrators are warned, and the job completes
 *
 * D14: after the notice dispatcher, "`tayzu.identity.org_deletion_warnings` with
 * `dispatched`, or, on any failure, `catalog.security.org_deletion_warning_failed` (WARN,
 * tenant id) and the counter with `failed` ... A failure never stops the other tenants". The
 * Observability contract: the counter (`{marker}`) carries exactly
 * `tayzu.identity.org_deletion_warning.outcome` (`dispatched` | `failed`); the event (WARN)
 * exactly `tayzu.tenant.id`. "The first" tenant is whichever claimed tenant the job reaches
 * first (the claim's row order is the database's), so the failure always comes before the
 * other tenants. "Any failure" covers a provider refusal (which the dispatcher swallows and
 * reports only through `onSendFailure`), a refusal for only one of the administrators, and a
 * failure of the administrator lookup itself. The failing error's message is a random marker
 * string that must reach no span, metric point or log record (no tenant free text, no
 * provider text). A failed marker stays claimed (at most once, Q24). "Dispatched" is the
 * dispatcher returning without reporting a failure: a suppressed warning (kill switch) counts
 * `dispatched`, never `failed`.
 *
 * Task 12.8 (design D14 "Job" and "Run") adds the telemetry guard, the role check and the
 * final flush (quoted):
 *
 * > #### Scenario: The warning job needs telemetry
 * >
 * > - **WHEN** the warning job starts with telemetry disabled, or with no export endpoint
 * > - **THEN** it exits non-zero before any database or email work and warns no one
 *
 * The requirement adds: "The job MUST run as its own database role ... Like the purge and the
 * reversal, the job MUST refuse to run with telemetry disabled or without an export endpoint,
 * before any database or email work, and MUST flush its telemetry before it exits." D14: "It
 * refuses to start, before any pool or email, with `TAYZU_TELEMETRY_DISABLED=true` or no OTLP
 * endpoint (`045` Q178), and refuses a database role other than its own"; "One span,
 * `identity.organization.purge_warning`, per tenant"; "the job flushes telemetry before it
 * exits". The span table: `INTERNAL`, required attribute `tayzu.tenant.id`, and
 * "`error.type` (`warning_failed`) on a failed warning (Q39)". Q39: "A failed warning (the
 * provider refused an administrator, or the administrator lookup failed) is an expected, handled
 * error under `001`'s rule: its `identity.organization.purge_warning` span gets status ERROR and
 * `error.type` `warning_failed`, a bounded code, with no exception event ... `internal` stays
 * for unexpected throws." So a failed tenant's span carries exactly `{ tayzu.tenant.id,
 * error.type: 'warning_failed' }`, status ERROR with no status message and no `exception`
 * event, and a warned tenant's span exactly `{ tayzu.tenant.id }` with status UNSET or OK. The
 * task's Verify clause: the guard "under any `NODE_ENV`", "a run under another
 * database role refused before any claim", and "the audit event exported by the time the
 * process ends".
 *
 * - The guard is tested on `main` with an injected environment under `NODE_ENV` `test`,
 *   `production`, `development` and unset, and once more on the real entry point in a child
 *   process (its exit status and its stderr line). The fixed messages follow the purge job's and
 *   the reversal's (`045` Q178): `purge-warning-job refuses to run with
 *   TAYZU_TELEMETRY_DISABLED=true.` and `purge-warning-job requires an OTLP endpoint
 *   (OTEL_EXPORTER_OTLP_ENDPOINT).`, as a `FixedMessageError`, which the entry point prints as
 *   it is. "Before any database or email work" is no `createPool` call, no `createEmailSender`
 *   call and no telemetry started (so none flushed).
 * - The role is `runScript`'s check (`043` task 2.0, Q79), as the purge job's: `current_user`
 *   must be `tayzu_purge_warning` on the warning pool, else the fixed `script database role is
 *   not one of its declared roles`, before the claim statement reaches the pool.
 * - The flush: the harness exports log records and spans as they end, but metric points only on
 *   a flush, so the counter's point being exported once `main` (or `runPurgeWarning`) resolves,
 *   with no flush by the test, shows that the job's own flush ran; a delayed `shutdown` shows
 *   that the run waited for it.
 *
 * `main` has no `tenantIds` seam, so a `main` run here never reaches the shared database's
 * claim: a refused start builds no pool (its pools would be sentinels that reject every use); a
 * start under another role gets a view whose claim statement is recorded and rejected without
 * reaching the database; and the one `main` run under the right role gets a view of the
 * `tayzu_purge_warning` pool that runs, in place of the claim statement, the same statement
 * scoped to this file's tenant (what the seam does). Every other run passes `tenantIds`.
 *
 * ## Production symbols expected
 *
 * ```ts
 * // apps/api/scripts/purge-warning-job.ts
 * export interface PurgeWarningJobOptions {
 *   readonly env?: Readonly<Record<string, string | undefined>>; // default process.env
 *   readonly telemetry?: Telemetry; // replaces startTelemetry(env); forwarded to runScript
 * }
 * // The guard first (before any pool, sender or telemetry), then the pools from
 * // PURGE_WARNING_DATABASE_URL and AUTH_DATABASE_URL (`createPool` of `@tayzu/db`), the sender
 * // (`createEmailSender` of `src/email-sender.ts`), and one pass.
 * export function main(options?: PurgeWarningJobOptions): Promise<void>;
 *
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
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { api } from '@opentelemetry/sdk-node';
import {
  AuthRateLimitedError,
  authSchema,
  createBucketStoreAdapter,
  createRateLimitBucketStore,
  type EmailSender,
  type EmailTemplate,
} from '@tayzu/auth';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool, PoolClient } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getAuthTestDatabase,
  getOwnerPool,
  getPurgeTestDatabase,
  getPurgeWarningTestDatabase,
  getTestDatabase,
} from '../../../packages/db/src/harness.js';
import { main, runPurgeWarning } from '../scripts/purge-warning-job.js';
import { FixedMessageError } from '../scripts/script-config.js';
import { createDbEmailCapStore } from './identity/email-cap-store.js';
import type { EmailCapStore } from './identity/email-tenant-gate.js';
import { recipientKey } from './identity/recipient-key.js';
import type { Telemetry } from './telemetry.js';

/**
 * `createPool` of `@tayzu/db`, mocked for `main` (task 12.8): the injected env carries sentinel
 * URLs, and a test hands back a harness pool (or a view of one) per sentinel. No other test of
 * this file builds a pool through it.
 */
const createPoolMock = vi.hoisted(() => vi.fn<(url: string) => Pool>());

vi.mock('@tayzu/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tayzu/db')>()),
  createPool: createPoolMock,
}));

/**
 * `createEmailSender` of `src/email-sender.ts`, counted (task 12.8): `built` is how many senders
 * `main` built, and `next`, when set, is the sender it gets instead of the environment's.
 */
const emailSenders = vi.hoisted(() => ({
  built: 0,
  next: undefined as EmailSender | undefined,
}));

vi.mock('./email-sender.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('./email-sender.js')>();
  return {
    ...original,
    createEmailSender: (...args: Parameters<typeof original.createEmailSender>): EmailSender => {
      emailSenders.built += 1;
      return emailSenders.next ?? original.createEmailSender(...args);
    },
  };
});

/**
 * `050` task 3.5 (design D3): `parseSmtpEmailConfig` and `createSmtpEmailSender` of
 * `@tayzu/auth`, spied at the package boundary. The relay check is the real one, observed; the
 * relay adapter is replaced by a recorder that hands back `next` (or throws if a send reaches it
 * without one). No other test of this file selects `EMAIL_PROVIDER=smtp`.
 */
const smtp = vi.hoisted(() => ({
  parsed: [] as Record<string, unknown>[],
  adapterOptions: [] as Record<string, unknown>[],
  next: undefined as EmailSender | undefined,
}));

vi.mock('@tayzu/auth', async (importOriginal) => {
  const original = await importOriginal<typeof import('@tayzu/auth')>();
  return {
    ...original,
    parseSmtpEmailConfig: (env: Parameters<typeof original.parseSmtpEmailConfig>[0]) => {
      smtp.parsed.push({ ...env });
      return original.parseSmtpEmailConfig(env);
    },
    createSmtpEmailSender: (options: Record<string, unknown>): EmailSender => {
      smtp.adapterOptions.push({ ...options });
      return (
        smtp.next ?? {
          send: () => Promise.reject(new Error('the relay recorder has no sender')),
        }
      );
    },
  };
});

/** Every `@azure/identity` credential constructed (050 task 3.5: there must be none). */
const credentialsBuilt = vi.hoisted(() => [] as string[]);

vi.mock('@azure/identity', () => {
  function recordingCredential(name: string) {
    return class {
      constructor() {
        credentialsBuilt.push(name);
      }

      getToken() {
        return Promise.resolve({ token: 'stub-token', expiresOnTimestamp: 0 });
      }
    };
  }
  return {
    ManagedIdentityCredential: recordingCredential('ManagedIdentityCredential'),
    AzureCliCredential: recordingCredential('AzureCliCredential'),
    ChainedTokenCredential: recordingCredential('ChainedTokenCredential'),
    ClientSecretCredential: recordingCredential('ClientSecretCredential'),
    DefaultAzureCredential: recordingCredential('DefaultAzureCredential'),
    EnvironmentCredential: recordingCredential('EnvironmentCredential'),
    WorkloadIdentityCredential: recordingCredential('WorkloadIdentityCredential'),
  };
});

const SEEN_EVENT = 'catalog.audit.org_deletion_marker_seen';
const SUPPRESSED_EVENT = 'catalog.security.notice_suppressed';
const BLOCKED_EVENT = 'catalog.security.email_tenant_blocked';
const WARNING_TEMPLATE = 'org_deletion_warning';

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

/**
 * A user of `tenantId` with `role`, a member since `minutesAgo` minutes before the seeding
 * statement's `now()`; returns the address.
 */
async function seedMember(
  tenantId: string,
  role: 'owner' | 'admin' | 'member',
  minutesAgo = 0,
): Promise<string> {
  const userId = `user-${randomUUID()}`;
  const email = `purge-warning-${role}-${randomUUID()}@example.test`;
  await ownerQuery(
    `insert into auth."user" (id, name, email, email_verified, created_at, updated_at)
     values ($1, 'User', $2, true, now(), now())`,
    [userId, email],
  );
  await ownerQuery(
    `insert into auth.member (id, organization_id, user_id, role, created_at)
     values ($1, $2, $3, $4, now() - make_interval(mins => $5::int))`,
    [`member-${randomUUID()}`, tenantId, userId, role, minutesAgo],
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
  const tenantId = await seedOrganization(hoursToPurge, state);
  const owner = await seedMember(tenantId, 'owner');
  const admin = await seedMember(tenantId, 'admin');
  const member = await seedMember(tenantId, 'member');
  return { tenantId, administrators: [owner, admin], member };
}

/** An organization and its marker (as `seedTenant`), with no member yet; returns the id. */
async function seedOrganization(hoursToPurge: number, state: MarkerState): Promise<string> {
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
  return tenantId;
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

// ---------------------------------------------------------------------------
// Task 12.6: the notice controls (D14, Q24).

function eventRecords(harness: TelemetryTestHarness, eventName: string, tenantId: string) {
  return harness.logExporter
    .getFinishedLogRecords()
    .filter(
      (record) =>
        record.eventName === eventName && record.attributes['tayzu.tenant.id'] === tenantId,
    );
}

/** Exactly one `notice_suppressed` for the tenant, with the warning template and the reason. */
function expectSuppressedOnce(
  harness: TelemetryTestHarness,
  tenant: { readonly tenantId: string; readonly administrators: readonly string[] },
  suppression: 'global' | 'tenant' | 'recipient' | 'truncated',
  dropped: number,
): void {
  const records = eventRecords(harness, SUPPRESSED_EVENT, tenant.tenantId);
  expect(records, `exactly one ${SUPPRESSED_EVENT} for the tenant`).toHaveLength(1);
  expect(records[0]?.severityText, 'the declared severity').toBe('WARN');
  expect(records[0]?.attributes, 'the template, the reason and a count').toEqual({
    'tayzu.tenant.id': tenant.tenantId,
    'tayzu.identity.notice.template': WARNING_TEMPLATE,
    'tayzu.identity.notice.suppression': suppression,
    'tayzu.identity.notice.dropped': dropped,
  });
  expectNoAddress(records, tenant.administrators);
}

/** A suppression or truncation event never carries an address. */
function expectNoAddress(
  records: readonly { readonly attributes: unknown; readonly body?: unknown }[],
  addresses: readonly string[],
): void {
  const serialized = JSON.stringify(
    records.map((record) => ({ attributes: record.attributes, body: record.body })),
  );
  for (const address of addresses) {
    expect(serialized, 'no address in the event').not.toContain(address);
  }
}

interface ConsumedCap {
  readonly scope: string;
  readonly key: string;
}

/**
 * A notice cap store double: `notice_tenant` refuses for the tenants in `exhaustedTenants`,
 * `notice_recipient` refuses for the recipient keys in `fullRecipientKeys`, both with the
 * dispatcher's `AuthRateLimitedError`; everything else in those two scopes is allowed. Any
 * other scope is unexpected.
 */
function controlledNoticeStore(controls: {
  readonly exhaustedTenants?: readonly string[];
  readonly fullRecipientKeys?: readonly string[];
}): EmailCapStore & { readonly consumed: readonly ConsumedCap[] } {
  const exhausted = new Set(controls.exhaustedTenants ?? []);
  const full = new Set(controls.fullRecipientKeys ?? []);
  const consumed: ConsumedCap[] = [];
  return {
    consumed,
    consume(scope, key) {
      consumed.push({ scope, key });
      if (scope === 'notice_tenant') {
        return exhausted.has(key)
          ? Promise.reject(new AuthRateLimitedError(3600))
          : Promise.resolve();
      }
      if (scope === 'notice_recipient') {
        return full.has(key) ? Promise.reject(new AuthRateLimitedError(3600)) : Promise.resolve();
      }
      return Promise.reject(new Error(`unexpected scope ${scope}`));
    },
  };
}

/**
 * The request path's notice buckets on `auth.rate_limit` (`server.ts` defaults:
 * `notice_tenant` 60 per hour, `notice_recipient` 3 per day), over the `tayzu_auth` pool.
 */
async function requestPathNoticeStore(): Promise<EmailCapStore> {
  return createDbEmailCapStore({
    store: createRateLimitBucketStore({
      adapter: createBucketStoreAdapter(drizzle(await authPool(), { schema: authSchema })),
      rules: {
        notice_tenant: { max: 60, window: 3600 },
        notice_recipient: { max: 3, window: 86_400 },
      },
    }),
  });
}

/** Consumes `count` hits of `scope` for `key` through `store`; each must be allowed. */
async function fillBucket(
  store: EmailCapStore,
  scope: 'notice_tenant' | 'notice_recipient',
  key: string,
  count: number,
): Promise<void> {
  for (let hit = 0; hit < count; hit += 1) {
    await store.consume(scope, key);
  }
}

describe('the pre-purge warning goes through the notice controls (048 task 12.6, D14, Q24)', () => {
  let harness: TelemetryTestHarness;

  beforeEach(async () => {
    harness = registeredHarness();
    await harness.reset();
  });

  interface ControlledRun {
    readonly sender: EmailSender;
    readonly tenants: readonly { readonly tenantId: string }[];
    readonly recipientKeySecret: string;
    /** `'default'` leaves `capStore` unset: the job's own store over `authPool`. */
    readonly capStore: EmailCapStore | 'default';
    readonly killSwitch?: boolean;
    readonly disabledTenantIds?: readonly string[];
  }

  async function run(options: ControlledRun): Promise<unknown> {
    return await runPurgeWarning({
      pool: await warningPool(),
      authPool: await authPool(),
      sender: options.sender,
      recipientKeySecret: options.recipientKeySecret,
      ...(options.capStore === 'default' ? {} : { capStore: options.capStore }),
      ...(options.killSwitch === undefined ? {} : { killSwitch: options.killSwitch }),
      ...(options.disabledTenantIds === undefined
        ? {}
        : { disabledTenantIds: options.disabledTenantIds }),
      tenantIds: options.tenants.map((tenant) => tenant.tenantId),
      telemetry: harnessTelemetry(harness),
    });
  }

  function testSecret(): string {
    return `purge-warning-test-only-secret-${randomUUID()}`;
  }

  /**
   * At most once (Q24): the marker keeps its warned time, and a later run with every control
   * lifted claims nothing and sends nothing for that tenant.
   */
  async function expectNeverRetried(
    sender: EmailSender & { readonly sent: readonly RecordedSend[] },
    tenant: SeededTenant,
  ): Promise<void> {
    const marker = await readMarker(tenant.tenantId);
    expect(marker.warnedAt, 'the marker is still recorded as warned').not.toBeNull();
    const before = [...tenant.administrators, tenant.member].map(
      (address) => sendsTo(sender.sent, address).length,
    );

    await run({
      sender,
      tenants: [tenant],
      recipientKeySecret: testSecret(),
      capStore: roomyNoticeStore(),
      killSwitch: false,
      disabledTenantIds: [],
    });

    const after = [...tenant.administrators, tenant.member].map(
      (address) => sendsTo(sender.sent, address).length,
    );
    expect(after, 'a suppressed warning is never retried').toEqual(before);
    expect((await readMarker(tenant.tenantId)).warnedAt, 'warned_at is unchanged').toBe(
      marker.warnedAt,
    );
    await harness.forceFlush();
    expectSeenOnce(harness, tenant.tenantId);
  }

  describe('Scenario: The warning is under the notice controls', () => {
    it('GIVEN the kill switch is on, WHEN the warning job runs for the tenant due marker, THEN no administrator is emailed, notice_suppressed names org_deletion_warning with the reason global, and the marker is still recorded as warned (never retried)', async () => {
      const tenant = await seedTenant(30, 'pending');
      const sender = recordingSender(harness, [tenant]);

      await run({
        sender,
        tenants: [tenant],
        recipientKeySecret: testSecret(),
        capStore: roomyNoticeStore(),
        killSwitch: true,
      });

      expectNotWarned(sender.sent, tenant);
      await harness.forceFlush();
      expectSuppressedOnce(harness, tenant, 'global', tenant.administrators.length);
      expectSeenOnce(harness, tenant.tenantId);
      await expectNeverRetried(sender, tenant);
    });

    it('GIVEN the per-tenant notice cap is exhausted for one tenant, WHEN the warning job runs, THEN none of its administrators is emailed, notice_suppressed names org_deletion_warning with the reason tenant, its marker is still recorded as warned (never retried), and another tenant is warned', async () => {
      const capped = await seedTenant(30, 'pending');
      const other = await seedTenant(30, 'pending');
      const sender = recordingSender(harness, [capped, other]);
      const store = controlledNoticeStore({ exhaustedTenants: [capped.tenantId] });

      await run({
        sender,
        tenants: [capped, other],
        recipientKeySecret: testSecret(),
        capStore: store,
      });

      expectNotWarned(sender.sent, capped);
      await expectWarnedOnce(sender.sent, other);
      expect(
        store.consumed.filter((call) => call.scope === 'notice_tenant').map((call) => call.key),
        'the per-tenant cap is keyed by the tenant id',
      ).toEqual(expect.arrayContaining([capped.tenantId, other.tenantId]));
      await harness.forceFlush();
      expectSuppressedOnce(harness, capped, 'tenant', capped.administrators.length);
      expect(
        eventRecords(harness, SUPPRESSED_EVENT, other.tenantId),
        'nothing suppressed for the other tenant',
      ).toHaveLength(0);
      await expectNeverRetried(sender, capped);
    });

    it('GIVEN one administrator notice bucket is full, WHEN the warning job runs, THEN that administrator is skipped, the other is warned, notice_suppressed names org_deletion_warning with the reason recipient, and the marker is still recorded as warned (never retried)', async () => {
      const tenant = await seedTenant(30, 'pending');
      const [full, open] = tenant.administrators;
      if (full === undefined || open === undefined) throw new Error('two administrators');
      const secret = testSecret();
      const sender = recordingSender(harness, [tenant]);
      const store = controlledNoticeStore({ fullRecipientKeys: [recipientKey(full, secret)] });

      await run({ sender, tenants: [tenant], recipientKeySecret: secret, capStore: store });

      expect(sendsTo(sender.sent, full), 'the full bucket is skipped').toHaveLength(0);
      const marker = await readMarker(tenant.tenantId);
      const openSends = sendsTo(sender.sent, open);
      expect(openSends, 'the other administrator is warned once').toHaveLength(1);
      expect(openSends[0]?.template, 'the fixed warning with the purge date').toEqual({
        kind: 'OrgPurgeWarningNotice',
        purgeDate: marker.purgeDate,
      });
      expect(sendsTo(sender.sent, tenant.member), 'a plain member is never warned').toHaveLength(0);
      for (const call of store.consumed) {
        expect(call.key, 'a bucket key is never an address').not.toContain('example.test');
      }
      await harness.forceFlush();
      expectSuppressedOnce(harness, tenant, 'recipient', 1);
      await expectNeverRetried(sender, tenant);
    });

    it('GIVEN the tenant is on the list of disabled tenants, WHEN the warning job runs, THEN none of its administrators is emailed, email_tenant_blocked names org_deletion_warning, its marker is still recorded as warned (never retried), and another tenant is warned', async () => {
      const disabled = await seedTenant(30, 'pending');
      const other = await seedTenant(30, 'pending');
      const sender = recordingSender(harness, [disabled, other]);

      await run({
        sender,
        tenants: [disabled, other],
        recipientKeySecret: testSecret(),
        capStore: roomyNoticeStore(),
        disabledTenantIds: [disabled.tenantId],
      });

      expectNotWarned(sender.sent, disabled);
      await expectWarnedOnce(sender.sent, other);
      await harness.forceFlush();
      const blocked = eventRecords(harness, BLOCKED_EVENT, disabled.tenantId);
      expect(blocked, `exactly one ${BLOCKED_EVENT} for the disabled tenant`).toHaveLength(1);
      expect(blocked[0]?.severityText, 'the declared severity').toBe('WARN');
      expect(blocked[0]?.attributes, 'the tenant and the warning template').toEqual({
        'tayzu.tenant.id': disabled.tenantId,
        'tayzu.identity.email.template': WARNING_TEMPLATE,
      });
      expectNoAddress(blocked, disabled.administrators);
      expect(
        eventRecords(harness, BLOCKED_EVENT, other.tenantId),
        'the other tenant is not blocked',
      ).toHaveLength(0);
      expectSeenOnce(harness, disabled.tenantId);
      await expectNeverRetried(sender, disabled);
    });

    it('GIVEN one administrator bucket of the request path is full (3 notices today), WHEN the warning job runs with its default store, THEN that administrator is skipped, the other is warned, and notice_suppressed names org_deletion_warning with the reason recipient', async () => {
      const tenant = await seedTenant(30, 'pending');
      const [full, open] = tenant.administrators;
      if (full === undefined || open === undefined) throw new Error('two administrators');
      const secret = testSecret();
      await fillBucket(
        await requestPathNoticeStore(),
        'notice_recipient',
        recipientKey(full, secret),
        3,
      );
      const sender = recordingSender(harness, [tenant]);

      await run({ sender, tenants: [tenant], recipientKeySecret: secret, capStore: 'default' });

      expect(sendsTo(sender.sent, full), 'the full bucket is skipped').toHaveLength(0);
      expect(sendsTo(sender.sent, open), 'the other administrator is warned once').toHaveLength(1);
      expect((await readMarker(tenant.tenantId)).warnedAt, 'still warned').not.toBeNull();
      await harness.forceFlush();
      expectSuppressedOnce(harness, tenant, 'recipient', 1);
    });

    it('GIVEN the request path exhausted the per-tenant notice cap (60 notices this hour), WHEN the warning job runs with its default store, THEN none of its administrators is emailed and notice_suppressed names org_deletion_warning with the reason tenant', async () => {
      const tenant = await seedTenant(30, 'pending');
      await fillBucket(await requestPathNoticeStore(), 'notice_tenant', tenant.tenantId, 60);
      const sender = recordingSender(harness, [tenant]);

      await run({
        sender,
        tenants: [tenant],
        recipientKeySecret: testSecret(),
        capStore: 'default',
      });

      expectNotWarned(sender.sent, tenant);
      expect((await readMarker(tenant.tenantId)).warnedAt, 'still warned').not.toBeNull();
      await harness.forceFlush();
      expectSuppressedOnce(harness, tenant, 'tenant', tenant.administrators.length);
    });
  });

  describe('Scenario: The warning goes to at most 20 administrators', () => {
    it('GIVEN an organization with 25 administrators and a marker due in 30 hours, WHEN the warning job runs, THEN exactly 20 warnings are sent, to the 20 longest-standing administrators, and the truncation is logged', async () => {
      const tenantId = await seedOrganization(30, 'pending');
      // Seeded out of tenure order: administrator `index` has been a member for
      // `tenure[index]` minutes, a permutation of 1..25 (7 and 25 are coprime).
      const tenure = Array.from({ length: 25 }, (_, index) => ((index * 7) % 25) + 1);
      const administrators: { readonly email: string; readonly minutes: number }[] = [];
      for (const [index, minutes] of tenure.entries()) {
        const role = index === 0 ? 'owner' : 'admin';
        administrators.push({ email: await seedMember(tenantId, role, minutes), minutes });
      }
      // A plain member older than every administrator: never a recipient, never counted.
      const member = await seedMember(tenantId, 'member', 10_000);
      const tenant: SeededTenant = {
        tenantId,
        administrators: administrators.map((admin) => admin.email),
        member,
      };
      const longestStanding = [...administrators]
        .sort((a, b) => b.minutes - a.minutes)
        .slice(0, 20)
        .map((admin) => admin.email);
      const sender = recordingSender(harness, [tenant]);

      await run({
        sender,
        tenants: [tenant],
        recipientKeySecret: testSecret(),
        capStore: roomyNoticeStore(),
      });

      const marker = await readMarker(tenantId);
      const tenantSends = sender.sent.filter((send) => tenant.administrators.includes(send.to));
      expect(tenantSends, 'exactly 20 warnings').toHaveLength(20);
      expect(
        tenantSends.map((send) => send.to).sort(),
        'to the 20 longest-standing administrators',
      ).toEqual([...longestStanding].sort());
      for (const send of tenantSends) {
        expect(send.template, 'the fixed warning with the purge date').toEqual({
          kind: 'OrgPurgeWarningNotice',
          purgeDate: marker.purgeDate,
        });
      }
      expect(sendsTo(sender.sent, member), 'a plain member is never warned').toHaveLength(0);
      expect(marker.warnedAt, 'the marker is recorded as warned').not.toBeNull();
      await harness.forceFlush();
      expectSuppressedOnce(harness, tenant, 'truncated', 5);
      expectSeenOnce(harness, tenantId);
    });
  });
});

// ---------------------------------------------------------------------------
// Task 12.7: a failed warning never blocks other tenants (D14, Q24).

const FAILED_EVENT = 'catalog.security.org_deletion_warning_failed';
const WARNINGS_COUNTER = 'tayzu.identity.org_deletion_warnings';
const OUTCOME = 'tayzu.identity.org_deletion_warning.outcome';

interface CounterPoint {
  readonly value: number;
  readonly attributes: Readonly<Record<string, unknown>>;
}

/** Every exported point of the warnings counter since the last `reset()` (delta temporality). */
function warningCounterPoints(harness: TelemetryTestHarness): readonly CounterPoint[] {
  const points: CounterPoint[] = [];
  for (const resourceMetrics of harness.metricExporter.getMetrics()) {
    for (const scopeMetrics of resourceMetrics.scopeMetrics) {
      for (const metric of scopeMetrics.metrics) {
        if (metric.descriptor.name !== WARNINGS_COUNTER) continue;
        for (const point of metric.dataPoints) {
          if (typeof point.value !== 'number') {
            throw new Error(`${WARNINGS_COUNTER} is a counter: a numeric point`);
          }
          points.push({ value: point.value, attributes: point.attributes });
        }
      }
    }
  }
  return points;
}

/**
 * The counter's total per outcome. Every point carries exactly the outcome attribute (no
 * tenant id: the counter is not per tenant). This file's tests run one after the other and
 * each starts from `reset()`, so the totals are this test's own.
 */
function warningOutcomes(harness: TelemetryTestHarness): {
  readonly dispatched: number;
  readonly failed: number;
} {
  let dispatched = 0;
  let failed = 0;
  for (const point of warningCounterPoints(harness)) {
    const outcome = point.attributes[OUTCOME];
    expect(point.attributes, `${WARNINGS_COUNTER} carries exactly the outcome`).toEqual({
      [OUTCOME]: outcome,
    });
    if (outcome === 'dispatched') dispatched += point.value;
    else if (outcome === 'failed') failed += point.value;
    else throw new Error(`unexpected ${OUTCOME}: ${String(outcome)}`);
  }
  return { dispatched, failed };
}

/** Exactly one failure event for the tenant: WARN, exactly the tenant id, no body. */
function expectFailedOnce(harness: TelemetryTestHarness, tenant: SeededTenant): void {
  const records = eventRecords(harness, FAILED_EVENT, tenant.tenantId);
  expect(records, `exactly one ${FAILED_EVENT} for the failing tenant`).toHaveLength(1);
  expect(records[0]?.severityText, 'the declared severity').toBe('WARN');
  expect(records[0]?.attributes, 'exactly the declared attribute').toEqual({
    'tayzu.tenant.id': tenant.tenantId,
  });
  expect(records[0]?.body, 'no body: no free text').toBeUndefined();
  expectNoAddress(records, [...tenant.administrators, tenant.member]);
}

function failedEventsInTotal(harness: TelemetryTestHarness): number {
  return harness.logExporter
    .getFinishedLogRecords()
    .filter((record) => record.eventName === FAILED_EVENT).length;
}

/** Every exported span, metric point and log record since the last `reset()`, serialized. */
function exportedSignals(harness: TelemetryTestHarness): string[] {
  const serialized: string[] = [];
  for (const span of harness.spanExporter.getFinishedSpans()) {
    serialized.push(
      JSON.stringify({
        span: span.name,
        attributes: span.attributes,
        status: span.status,
        events: span.events.map((event) => ({ name: event.name, attributes: event.attributes })),
        links: span.links.map((link) => link.attributes),
      }),
    );
  }
  for (const resourceMetrics of harness.metricExporter.getMetrics()) {
    for (const scopeMetrics of resourceMetrics.scopeMetrics) {
      for (const metric of scopeMetrics.metrics) {
        for (const point of metric.dataPoints) {
          serialized.push(
            JSON.stringify({
              metric: metric.descriptor.name,
              description: metric.descriptor.description,
              attributes: point.attributes,
            }),
          );
        }
      }
    }
  }
  for (const record of harness.logExporter.getFinishedLogRecords()) {
    serialized.push(
      JSON.stringify({
        log: record.eventName,
        severity: record.severityText,
        body: record.body,
        attributes: record.attributes,
      }),
    );
  }
  return serialized;
}

function expectInNoSignal(harness: TelemetryTestHarness, text: string): void {
  const leaking = exportedSignals(harness).filter((signal) => signal.includes(text));
  expect(leaking, "the failure's text reaches no span, metric or log record").toEqual([]);
}

function failureText(): string {
  return `provider-refused-${randomUUID()}`;
}

/**
 * A recording sender (as `recordingSender`) that rejects, with `message`, every send to the
 * administrators of the first of `tenants` it is asked to send to; with `onlyOne`, only the
 * first such administrator's send. `failing()` names that tenant.
 */
function failingSender(
  harness: TelemetryTestHarness,
  tenants: readonly SeededTenant[],
  message: string,
  onlyOne = false,
): EmailSender & {
  readonly sent: readonly RecordedSend[];
  readonly refused: readonly string[];
  readonly failing: () => SeededTenant | undefined;
} {
  const inner = recordingSender(harness, tenants);
  let failing: SeededTenant | undefined;
  const refused: string[] = [];
  return {
    sent: inner.sent,
    refused,
    failing: () => failing,
    async send(to, template) {
      const tenant = tenants.find((candidate) => candidate.administrators.includes(to));
      failing ??= tenant;
      if (tenant !== undefined && tenant === failing && !(onlyOne && refused.length > 0)) {
        refused.push(to);
        throw new Error(message);
      }
      await inner.send(to, template);
    },
  };
}

/**
 * A view of the `tayzu_auth` pool whose queries reject, with `message`, once their bind values
 * name the first of `tenants` to be looked up (the administrator lookup), and for that tenant
 * from then on; `failing()` names it. Every other query is the pool's.
 */
function failingLookupPool(
  pool: Pool,
  tenants: readonly SeededTenant[],
  message: string,
): Pool & { readonly failing: () => SeededTenant | undefined } {
  let failing: SeededTenant | undefined;
  const tenantIn = (args: readonly unknown[]): SeededTenant | undefined => {
    const params = args.find((arg): arg is unknown[] => Array.isArray(arg)) ?? [];
    const first = args[0];
    const configValues =
      typeof first === 'object' &&
      first !== null &&
      'values' in first &&
      Array.isArray(first.values)
        ? (first.values as unknown[])
        : [];
    const bound = [...params, ...configValues];
    return tenants.find((tenant) => bound.includes(tenant.tenantId));
  };
  const view = new Proxy(pool, {
    get(object, property) {
      if (property === 'failing') return () => failing;
      if (property === 'query') {
        const query: unknown = Reflect.get(object, 'query', object);
        return async (...args: unknown[]) => {
          const tenant = tenantIn(args);
          failing ??= tenant;
          if (tenant !== undefined && tenant === failing) throw new Error(message);
          return await (query as QueryFn).apply(object, args);
        };
      }
      const value: unknown = Reflect.get(object, property, object);
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(object)
        : value;
    },
  });
  return view as Pool & { readonly failing: () => SeededTenant | undefined };
}

describe('a failed warning never blocks other tenants (048 task 12.7, D14, Q24)', () => {
  let harness: TelemetryTestHarness;

  beforeEach(async () => {
    harness = registeredHarness();
    await harness.reset();
  });

  async function run(
    sender: EmailSender,
    tenants: readonly SeededTenant[],
    options: { readonly authPool?: Pool; readonly killSwitch?: boolean } = {},
  ): Promise<void> {
    await runPurgeWarning({
      pool: await warningPool(),
      authPool: options.authPool ?? (await authPool()),
      sender,
      recipientKeySecret: `purge-warning-test-only-secret-${randomUUID()}`,
      capStore: roomyNoticeStore(),
      ...(options.killSwitch === undefined ? {} : { killSwitch: options.killSwitch }),
      tenantIds: tenants.map((tenant) => tenant.tenantId),
      telemetry: harnessTelemetry(harness),
    });
  }

  function requireFailing(tenant: SeededTenant | undefined): SeededTenant {
    if (tenant === undefined) throw new Error('the failure was never triggered');
    return tenant;
  }

  /**
   * At most once (Q24): a later healthy run claims nothing for the failed marker, sends it
   * nothing, logs no new failure and counts nothing.
   */
  async function expectFailedNeverRetried(
    tenant: SeededTenant,
    sent: readonly RecordedSend[],
  ): Promise<void> {
    const marker = await readMarker(tenant.tenantId);
    expect(marker.warnedAt, 'the failed marker stays claimed').not.toBeNull();
    await harness.reset();
    const healthy = recordingSender(harness, [tenant]);

    await run(healthy, [tenant]);

    expectNotWarned(healthy.sent, tenant);
    expect(
      [...tenant.administrators, tenant.member].filter((address) =>
        sent.some((send) => send.to === address),
      ),
      'nothing was ever delivered to the failed tenant',
    ).toEqual([]);
    expect((await readMarker(tenant.tenantId)).warnedAt, 'warned_at is unchanged').toBe(
      marker.warnedAt,
    );
    await harness.forceFlush();
    expect(failedEventsInTotal(harness), 'no new failure event').toBe(0);
    expect(warningOutcomes(harness), 'nothing counted: nothing was claimed').toEqual({
      dispatched: 0,
      failed: 0,
    });
    expect(seenRecords(harness, tenant.tenantId), 'no new seen event').toHaveLength(0);
  }

  describe('Scenario: A failed send does not block other tenants', () => {
    it('GIVEN three tenants with markers due in 30 hours and an email provider that fails for the first one reached, WHEN the warning job runs, THEN org_deletion_warning_failed is logged once for the first tenant, the other tenants are warned, the job completes, the counter counts failed once and dispatched twice, the provider error text is in no signal, and the failed marker stays warned', async () => {
      const tenants = [
        await seedTenant(30, 'pending'),
        await seedTenant(30, 'pending'),
        await seedTenant(30, 'pending'),
      ];
      const text = failureText();
      const sender = failingSender(harness, tenants, text);

      // AND the job completes: the run resolves.
      await run(sender, tenants);

      const failing = requireFailing(sender.failing());
      const others = tenants.filter((tenant) => tenant !== failing);
      expect(
        [...sender.refused].sort(),
        'the provider refused every administrator of the first tenant',
      ).toEqual([...failing.administrators].sort());

      // THEN the other tenants' administrators are warned.
      for (const tenant of others) {
        await expectWarnedOnce(sender.sent, tenant);
      }
      expectNotWarned(sender.sent, failing);

      await harness.forceFlush();
      // AND org_deletion_warning_failed is logged for the first tenant, and for no other.
      expectFailedOnce(harness, failing);
      expect(failedEventsInTotal(harness), `${FAILED_EVENT} only for the failing tenant`).toBe(1);
      // The counter: failed once, dispatched once per warned tenant.
      expect(warningOutcomes(harness), 'one failed marker, two dispatched').toEqual({
        dispatched: 2,
        failed: 1,
      });
      for (const tenant of tenants) {
        expectSeenOnce(harness, tenant.tenantId);
      }
      // The provider's error text is in no span, metric or log record.
      expectInNoSignal(harness, text);

      await expectFailedNeverRetried(failing, sender.sent);
    });

    it('GIVEN two tenants and a provider that refuses only one administrator of the first tenant reached, WHEN the warning job runs, THEN that marker counts failed (any failure) with one org_deletion_warning_failed, and the second tenant counts dispatched', async () => {
      const tenants = [await seedTenant(30, 'pending'), await seedTenant(30, 'pending')];
      const text = failureText();
      const sender = failingSender(harness, tenants, text, true);

      await run(sender, tenants);

      const failing = requireFailing(sender.failing());
      const [other] = tenants.filter((tenant) => tenant !== failing);
      if (other === undefined) throw new Error('a second tenant');
      expect(sender.refused, 'one administrator refused').toHaveLength(1);
      await expectWarnedOnce(sender.sent, other);

      await harness.forceFlush();
      expectFailedOnce(harness, failing);
      expect(failedEventsInTotal(harness), `${FAILED_EVENT} only for the failing tenant`).toBe(1);
      expect(warningOutcomes(harness), 'one failed marker, one dispatched').toEqual({
        dispatched: 1,
        failed: 1,
      });
      expectInNoSignal(harness, text);
      expect((await readMarker(failing.tenantId)).warnedAt, 'still warned').not.toBeNull();
    });

    it('GIVEN two tenants and an administrator lookup that fails for the first tenant reached, WHEN the warning job runs, THEN org_deletion_warning_failed is logged once for it, the second tenant is warned, the job completes, the counter counts failed once and dispatched once, the error text is in no signal, and the failed marker stays warned', async () => {
      const tenants = [await seedTenant(30, 'pending'), await seedTenant(30, 'pending')];
      const text = failureText();
      const lookup = failingLookupPool(await authPool(), tenants, text);
      const sender = recordingSender(harness, tenants);

      await run(sender, tenants, { authPool: lookup });

      const failing = requireFailing(lookup.failing());
      const [other] = tenants.filter((tenant) => tenant !== failing);
      if (other === undefined) throw new Error('a second tenant');
      expectNotWarned(sender.sent, failing);
      await expectWarnedOnce(sender.sent, other);

      await harness.forceFlush();
      expectFailedOnce(harness, failing);
      expect(failedEventsInTotal(harness), `${FAILED_EVENT} only for the failing tenant`).toBe(1);
      expect(warningOutcomes(harness), 'one failed marker, one dispatched').toEqual({
        dispatched: 1,
        failed: 1,
      });
      for (const tenant of tenants) {
        expectSeenOnce(harness, tenant.tenantId);
      }
      expectInNoSignal(harness, text);

      await expectFailedNeverRetried(failing, sender.sent);
    });
  });

  describe('what dispatched means', () => {
    it('GIVEN the kill switch is on, WHEN the warning job runs, THEN the suppressed warning counts dispatched (the dispatcher returned without a failure), never failed, and no org_deletion_warning_failed is logged', async () => {
      const tenant = await seedTenant(30, 'pending');
      const sender = recordingSender(harness, [tenant]);

      await run(sender, [tenant], { killSwitch: true });

      expectNotWarned(sender.sent, tenant);
      await harness.forceFlush();
      expectSuppressedOnce(harness, tenant, 'global', tenant.administrators.length);
      expect(failedEventsInTotal(harness), `no ${FAILED_EVENT}`).toBe(0);
      expect(warningOutcomes(harness), 'one dispatched marker').toEqual({
        dispatched: 1,
        failed: 0,
      });
    });
  });
});

// ---------------------------------------------------------------------------
// Task 12.8: the job needs telemetry and its own role, and flushes before it exits (D14).

const PURGE_WARNING_SPAN = 'identity.organization.purge_warning';
const TELEMETRY_DISABLED_MESSAGE =
  'purge-warning-job refuses to run with TAYZU_TELEMETRY_DISABLED=true.';
const NO_ENDPOINT_MESSAGE =
  'purge-warning-job requires an OTLP endpoint (OTEL_EXPORTER_OTLP_ENDPOINT).';
const ROLE_MESSAGE = 'script database role is not one of its declared roles';

const WARNING_URL_SENTINEL =
  'postgres://tayzu_purge_warning@warning.invalid:5432/tayzu?sslmode=verify-full';
const AUTH_URL_SENTINEL = 'postgres://tayzu_auth@auth.invalid:5432/tayzu?sslmode=verify-full';

/**
 * The job's environment with every variable it reads, `EMAIL_PROVIDER=none` and an OTLP
 * endpoint (never dialled: the telemetry is injected), with `changes` applied (`undefined`
 * removes a variable).
 */
function jobEnv(
  changes: Readonly<Record<string, string | undefined>> = {},
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    PURGE_WARNING_DATABASE_URL: WARNING_URL_SENTINEL,
    AUTH_DATABASE_URL: AUTH_URL_SENTINEL,
    IDENTITY_TOKEN_HMAC_SECRET: `purge-warning-test-only-secret-${randomUUID()}`,
    EMAIL_PROVIDER: 'none',
    OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:4318',
  };
  for (const [name, value] of Object.entries(changes)) {
    if (value === undefined) {
      Reflect.deleteProperty(env, name);
    } else {
      env[name] = value;
    }
  }
  return env;
}

/** `runScript`'s flush, counted: a refused start starts no telemetry, so it flushes none. */
function countedTelemetry(): { readonly telemetry: Telemetry; readonly shutdowns: () => number } {
  let shutdowns = 0;
  return {
    telemetry: {
      async shutdown() {
        shutdowns += 1;
      },
    },
    shutdowns: () => shutdowns,
  };
}

/**
 * `runScript`'s flush, delayed: `shutdown` records how many seen events of `tenantId` were
 * already exported when it was called, waits a macrotask, flushes the harness, and only then
 * marks itself complete.
 */
function delayedFlush(
  harness: TelemetryTestHarness,
  tenantId: string,
): {
  readonly telemetry: Telemetry;
  readonly state: () => {
    readonly calls: number;
    readonly seenAtShutdown: number;
    readonly complete: boolean;
  };
} {
  let calls = 0;
  let seenAtShutdown = -1;
  let complete = false;
  return {
    telemetry: {
      async shutdown() {
        calls += 1;
        seenAtShutdown = seenRecords(harness, tenantId).length;
        await new Promise<void>((resolveDelay) => {
          setTimeout(resolveDelay, 25);
        });
        await harness.forceFlush();
        complete = true;
      },
    },
    state: () => ({ calls, seenAtShutdown, complete }),
  };
}

/** A pool whose every use rejects with `sentinel` and is recorded; `end` resolves. */
function sentinelPool(sentinel: Error): { readonly pool: Pool; readonly reached: string[] } {
  const reached: string[] = [];
  const pool = {
    query: (statement: unknown): Promise<never> => {
      reached.push(typeof statement === 'string' ? statement : 'a non-text query');
      return Promise.reject(sentinel);
    },
    connect: (): Promise<never> => {
      reached.push('connect');
      return Promise.reject(sentinel);
    },
    end: (): Promise<void> => Promise.resolve(),
  };
  return { pool: pool as unknown as Pool, reached };
}

/**
 * A view of `target` (a shared harness pool, or a client of it) whose claim statements go to
 * `onClaim` instead of the target; every other query is the target's, and the pool's `end`
 * leaves the shared pool open.
 */
function claimHooked<T extends Pool | PoolClient>(
  target: T,
  onClaim: (args: readonly unknown[]) => Promise<unknown>,
): T {
  return new Proxy(target, {
    get(object, property) {
      if (property === 'query') {
        const query: unknown = Reflect.get(object, 'query', object);
        return async (...args: unknown[]) => {
          if (isClaim(args)) return await onClaim(args);
          return await (query as QueryFn).apply(object, args);
        };
      }
      if ('totalCount' in object) {
        if (property === 'connect') {
          return async () => claimHooked(await object.connect(), onClaim);
        }
        if (property === 'end') return async () => undefined;
      }
      const value: unknown = Reflect.get(object, property, object);
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(object)
        : value;
    },
  });
}

/** `pool` as `main` may end it: `end` leaves the shared harness pool open. */
function unended(pool: Pool): Pool {
  return claimHooked(pool, (args) => (pool.query as unknown as QueryFn).apply(pool, [...args]));
}

/** The claim statement scoped to `tenantIds` (what the `tenantIds` seam does), bound. */
const SCOPED_CLAIM_SQL = `update tenant_deletion_marker
    set warned_at = now()
  where state = 'pending'
    and purge_after > now() + interval '24 hours'
    and purge_after <= now() + interval '48 hours'
    and warned_at is null
    and tenant_id = any($1::text[])
  returning tenant_id, purge_after`;

function purgeWarningSpans(harness: TelemetryTestHarness) {
  return harness.spanExporter.getFinishedSpans().filter((span) => span.name === PURGE_WARNING_SPAN);
}

/**
 * A warned (not failed) tenant's span: exactly `tayzu.tenant.id`, status UNSET or OK, and no
 * `exception` event (Q39: only a failed warning sets `error.type` and ERROR).
 */
function expectWarnedSpan(
  span: ReturnType<typeof purgeWarningSpans>[number] | undefined,
  tenant: SeededTenant,
): void {
  expect(span, `a ${PURGE_WARNING_SPAN} span for the warned tenant`).toBeDefined();
  expect(span?.attributes, 'exactly the declared attribute').toEqual({
    'tayzu.tenant.id': tenant.tenantId,
  });
  expect([api.SpanStatusCode.UNSET, api.SpanStatusCode.OK], 'status UNSET or OK').toContain(
    span?.status.code,
  );
  expect(
    span?.events.filter((event) => event.name === 'exception'),
    'no exception event',
  ).toEqual([]);
}

/** Nothing of the job's own names reached the harness: no seen or failure event, no point, no span. */
async function expectNoJobSignal(harness: TelemetryTestHarness): Promise<void> {
  await harness.forceFlush();
  const records = harness.logExporter
    .getFinishedLogRecords()
    .filter((record) => record.eventName === SEEN_EVENT || record.eventName === FAILED_EVENT);
  expect(records, 'no seen or failure event').toEqual([]);
  expect(warningCounterPoints(harness), `no ${WARNINGS_COUNTER} point`).toEqual([]);
  expect(purgeWarningSpans(harness), `no ${PURGE_WARNING_SPAN} span`).toEqual([]);
}

function messageOf(error: unknown): string {
  expect(error, 'the job refuses').toBeInstanceOf(Error);
  return (error as Error).message;
}

/** The message names no URL and no host. */
function expectNoUrl(message: string): void {
  for (const secret of [
    process.env['DATABASE_URL'] ?? '',
    WARNING_URL_SENTINEL,
    AUTH_URL_SENTINEL,
  ]) {
    expect(secret !== '' && message.includes(secret), 'the message names no URL').toBe(false);
  }
  expect(message, 'the message names no host').not.toMatch(/\.invalid|localhost|postgres:\/\//);
}

const OTHER_ROLES = [
  { role: 'tayzu_app', why: 'the request role', pool: async () => (await getTestDatabase()).pool },
  {
    role: 'tayzu_auth',
    why: 'the job’s other pool',
    pool: async () => (await getAuthTestDatabase()).pool,
  },
  {
    role: 'tayzu_purge',
    why: 'the purge job’s role',
    pool: async () => (await getPurgeTestDatabase()).pool,
  },
  { role: 'the database owner', why: 'can stamp any marker', pool: getOwnerPool },
] as const;

describe('the warning job needs telemetry and its own role, and flushes before it exits (048 task 12.8, D14)', () => {
  let harness: TelemetryTestHarness;

  beforeEach(async () => {
    harness = registeredHarness();
    await harness.reset();
    emailSenders.built = 0;
    emailSenders.next = undefined;
  });

  afterEach(() => {
    createPoolMock.mockReset();
    emailSenders.next = undefined;
  });

  describe('Scenario: The warning job needs telemetry', () => {
    describe.each([
      { nodeEnv: 'test' },
      { nodeEnv: 'production' },
      { nodeEnv: 'development' },
      { nodeEnv: undefined },
    ])('under NODE_ENV=$nodeEnv', ({ nodeEnv }) => {
      it.each([
        {
          start: 'TAYZU_TELEMETRY_DISABLED=true, even with an endpoint set',
          changes: { TAYZU_TELEMETRY_DISABLED: 'true' },
          message: TELEMETRY_DISABLED_MESSAGE,
        },
        {
          start: 'no OTLP endpoint variable set',
          changes: { OTEL_EXPORTER_OTLP_ENDPOINT: undefined },
          message: NO_ENDPOINT_MESSAGE,
        },
        {
          start: 'an empty OTLP endpoint value',
          changes: { OTEL_EXPORTER_OTLP_ENDPOINT: '' },
          message: NO_ENDPOINT_MESSAGE,
        },
      ])(
        'WHEN the warning job starts with $start, THEN main rejects with the fixed message before any pool, sender or telemetry, and warns no one',
        async ({ changes, message }) => {
          const tenant = await seedTenant(30, 'pending');
          const sender = recordingSender(harness, [tenant]);
          emailSenders.next = sender;
          const sentinel = new Error('the refused start reached a pool');
          createPoolMock.mockImplementation(() => sentinelPool(sentinel).pool);
          const { telemetry, shutdowns } = countedTelemetry();

          const error: unknown = await main({
            env: jobEnv({ NODE_ENV: nodeEnv, ...changes }),
            telemetry,
          }).then(
            () => undefined,
            (reason: unknown) => reason,
          );

          // THEN it exits non-zero: main rejects, with the fixed message the entry point prints.
          expect(error, 'a refusal of the guard').toBeInstanceOf(FixedMessageError);
          expect(messageOf(error), 'the fixed message').toBe(message);
          // before any database or email work
          expect(createPoolMock, 'no pool is built').not.toHaveBeenCalled();
          expect(emailSenders.built, 'no email sender is built').toBe(0);
          expect(shutdowns(), 'no telemetry was started, so none is flushed').toBe(0);
          // AND warns no one
          expectNotWarned(sender.sent, tenant);
          expect(
            (await readMarker(tenant.tenantId)).warnedAt,
            'the marker is not claimed',
          ).toBeNull();
          await expectNoJobSignal(harness);
        },
      );
    });

    it('accepts a start with only a per-signal endpoint set: it reaches its pools (the guard shares the endpoint list of src/telemetry.ts)', async () => {
      const sentinel = new Error('the accepted start reached the database');
      const warning = sentinelPool(sentinel);
      const auth = sentinelPool(sentinel);
      createPoolMock.mockImplementation((url: string) =>
        url === WARNING_URL_SENTINEL ? warning.pool : auth.pool,
      );
      const { telemetry, shutdowns } = countedTelemetry();

      const error: unknown = await main({
        env: jobEnv({
          NODE_ENV: 'production',
          OTEL_EXPORTER_OTLP_ENDPOINT: undefined,
          OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: 'http://127.0.0.1:4318/v1/logs',
        }),
        telemetry,
      }).then(
        () => undefined,
        (reason: unknown) => reason,
      );

      expect(error, 'the guard let the start through to the database').toBe(sentinel);
      expect(warning.reached.length, 'the warning pool was used').toBeGreaterThan(0);
      expect(shutdowns(), 'the final flush ran once').toBe(1);
    });

    const here = dirname(fileURLToPath(import.meta.url));
    const scriptPath = resolve(here, '../scripts/purge-warning-job.ts');
    const apiRoot = resolve(here, '..');
    const execFileAsync = promisify(execFile);

    it.each([
      {
        start: 'TAYZU_TELEMETRY_DISABLED=true under NODE_ENV=production',
        changes: { NODE_ENV: 'production', TAYZU_TELEMETRY_DISABLED: 'true' },
        message: TELEMETRY_DISABLED_MESSAGE,
      },
      {
        start: 'no OTLP endpoint with NODE_ENV unset',
        changes: { OTEL_EXPORTER_OTLP_ENDPOINT: undefined },
        message: NO_ENDPOINT_MESSAGE,
      },
    ])(
      'WHEN the real entry point starts with $start, THEN it exits non-zero with the fixed message on stderr and nothing on stdout',
      async ({ changes, message }) => {
        // Sentinel database URLs (`.invalid` hosts): the child never reaches a database.
        const childEnv: Record<string, string> = { PATH: process.env['PATH'] ?? '' };
        for (const [name, value] of Object.entries(jobEnv(changes))) {
          if (value !== undefined) childEnv[name] = value;
        }

        const outcome = await execFileAsync(process.execPath, ['--import', 'tsx', scriptPath], {
          cwd: apiRoot,
          env: childEnv,
          timeout: 90_000,
        }).then(
          () => ({ code: 0, stdout: '', stderr: '' }),
          (error: unknown) => {
            const failure = error as { code?: number; stdout?: string; stderr?: string };
            return {
              code: failure.code ?? 1,
              stdout: failure.stdout ?? '',
              stderr: failure.stderr ?? '',
            };
          },
        );

        expect(outcome.code, 'a non-zero exit').not.toBe(0);
        expect(outcome.stderr, 'the fixed message').toContain(message);
        expectNoUrl(outcome.stderr);
        expect(outcome.stdout.trim(), 'nothing on stdout').toBe('');
      },
      120_000,
    );
  });

  describe.each(OTHER_ROLES)(
    'a run as $role ($why) is refused before any claim',
    ({ role, pool }) => {
      it(`runPurgeWarning rejects with the fixed role message as ${role}: the claim statement never reaches the pool, the marker keeps no warned time, and no one is warned`, async () => {
        const tenant = await seedTenant(30, 'pending');
        const sender = recordingSender(harness, [tenant]);
        const target = await pool();
        let claims = 0;
        const view = claimHooked(target, async (args) => {
          claims += 1;
          return await (target.query as unknown as QueryFn).apply(target, [...args]);
        });

        const error: unknown = await runPurgeWarning({
          pool: view,
          authPool: await authPool(),
          sender,
          recipientKeySecret: `purge-warning-test-only-secret-${randomUUID()}`,
          capStore: roomyNoticeStore(),
          tenantIds: [tenant.tenantId],
          telemetry: harnessTelemetry(harness),
        }).then(
          () => undefined,
          (reason: unknown) => reason,
        );

        expect(messageOf(error), 'the fixed role message').toBe(ROLE_MESSAGE);
        expectNoUrl(messageOf(error));
        expect(claims, 'no claim statement reached the pool').toBe(0);
        expect(
          (await readMarker(tenant.tenantId)).warnedAt,
          'the marker is not claimed',
        ).toBeNull();
        expectNotWarned(sender.sent, tenant);
        await expectNoJobSignal(harness);
      });

      it(`main refuses to start as ${role}: the claim statement never reaches the pool and no one is warned`, async () => {
        const tenant = await seedTenant(30, 'pending');
        const sender = recordingSender(harness, [tenant]);
        emailSenders.next = sender;
        const target = await pool();
        let claims = 0;
        const fenced = claimHooked(target, () => {
          claims += 1;
          return Promise.reject(new Error('a claim reached the fenced pool'));
        });
        const auth = unended(await authPool());
        createPoolMock.mockImplementation((url: string) => {
          if (url === WARNING_URL_SENTINEL) return fenced;
          if (url === AUTH_URL_SENTINEL) return auth;
          throw new Error('an unexpected pool URL');
        });

        const error: unknown = await main({
          env: jobEnv({ NODE_ENV: 'production' }),
          telemetry: harnessTelemetry(harness),
        }).then(
          () => undefined,
          (reason: unknown) => reason,
        );

        expect(messageOf(error), 'the fixed role message').toBe(ROLE_MESSAGE);
        expectNoUrl(messageOf(error));
        expect(claims, 'no claim statement reached the pool').toBe(0);
        expect(
          (await readMarker(tenant.tenantId)).warnedAt,
          'the marker is not claimed',
        ).toBeNull();
        expectNotWarned(sender.sent, tenant);
        await expectNoJobSignal(harness);
      });
    },
  );

  describe(`one ${PURGE_WARNING_SPAN} span per claimed tenant`, () => {
    it('GIVEN two tenants due in 30 hours and one due in 49 hours, WHEN the warning job runs, THEN each claimed tenant has exactly one INTERNAL span carrying exactly tayzu.tenant.id, and the unclaimed tenant none', async () => {
      const claimed = [await seedTenant(30, 'pending'), await seedTenant(30, 'pending')];
      const unclaimed = await seedTenant(49, 'pending');
      const tenants = [...claimed, unclaimed];
      const sender = recordingSender(harness, tenants);

      await runPurgeWarning({
        pool: await warningPool(),
        authPool: await authPool(),
        sender,
        recipientKeySecret: `purge-warning-test-only-secret-${randomUUID()}`,
        capStore: roomyNoticeStore(),
        tenantIds: tenants.map((tenant) => tenant.tenantId),
        telemetry: harnessTelemetry(harness),
      });

      await harness.forceFlush();
      const spans = purgeWarningSpans(harness);
      expect(spans, 'one span per claimed tenant, and no other').toHaveLength(claimed.length);
      for (const tenant of claimed) {
        const own = spans.filter((span) => span.attributes['tayzu.tenant.id'] === tenant.tenantId);
        expect(own, `exactly one ${PURGE_WARNING_SPAN} for the claimed tenant`).toHaveLength(1);
        expect(own[0]?.kind, 'INTERNAL').toBe(api.SpanKind.INTERNAL);
        expectWarnedSpan(own[0], tenant);
      }
      expect(
        spans.filter((span) => span.attributes['tayzu.tenant.id'] === unclaimed.tenantId),
        'no span for a marker the job did not claim',
      ).toEqual([]);
    });

    it('GIVEN two tenants due in 30 hours and a provider that fails for the first one reached, WHEN the warning job runs, THEN the failed tenant still has exactly one span, with its tenant id and no provider text', async () => {
      const tenants = [await seedTenant(30, 'pending'), await seedTenant(30, 'pending')];
      const text = failureText();
      const sender = failingSender(harness, tenants, text);

      await runPurgeWarning({
        pool: await warningPool(),
        authPool: await authPool(),
        sender,
        recipientKeySecret: `purge-warning-test-only-secret-${randomUUID()}`,
        capStore: roomyNoticeStore(),
        tenantIds: tenants.map((tenant) => tenant.tenantId),
        telemetry: harnessTelemetry(harness),
      });

      const failing = sender.failing();
      if (failing === undefined) throw new Error('the failure was never triggered');
      await harness.forceFlush();
      const spans = purgeWarningSpans(harness);
      expect(spans, 'one span per claimed tenant').toHaveLength(tenants.length);
      const own = spans.filter((span) => span.attributes['tayzu.tenant.id'] === failing.tenantId);
      expect(own, `exactly one ${PURGE_WARNING_SPAN} for the failed tenant`).toHaveLength(1);
      expect(own[0]?.kind, 'INTERNAL').toBe(api.SpanKind.INTERNAL);
      expectInNoSignal(harness, text);
    });

    /*
     * Q39 (task 12.8): each kind of failed warning ends its span as an expected, handled error,
     * and the other tenant's span is a success.
     */
    it.each([
      {
        failure: 'a provider that fails every administrator of the first tenant reached',
        drive: (tenants: readonly SeededTenant[], text: string) =>
          Promise.resolve(failingSender(harness, tenants, text)),
      },
      {
        failure: 'a provider that refuses only one administrator of the first tenant reached',
        drive: (tenants: readonly SeededTenant[], text: string) =>
          Promise.resolve(failingSender(harness, tenants, text, true)),
      },
      {
        failure: 'an administrator lookup that fails for the first tenant reached',
        drive: async (tenants: readonly SeededTenant[], text: string) => {
          const lookup = failingLookupPool(await authPool(), tenants, text);
          return Object.assign(recordingSender(harness, tenants), {
            authPool: lookup,
            failing: lookup.failing,
          });
        },
      },
    ])(
      'GIVEN two tenants due in 30 hours and $failure, WHEN the warning job runs, THEN the failed tenant span has status ERROR with no status message, exactly tayzu.tenant.id and error.type warning_failed and no exception event, and the other tenant span exactly tayzu.tenant.id with status UNSET or OK',
      async ({ drive }) => {
        const tenants = [await seedTenant(30, 'pending'), await seedTenant(30, 'pending')];
        const text = failureText();
        const driven: EmailSender & {
          readonly failing: () => SeededTenant | undefined;
          readonly authPool?: Pool;
        } = await drive(tenants, text);

        await runPurgeWarning({
          pool: await warningPool(),
          authPool: driven.authPool ?? (await authPool()),
          sender: driven,
          recipientKeySecret: `purge-warning-test-only-secret-${randomUUID()}`,
          capStore: roomyNoticeStore(),
          tenantIds: tenants.map((tenant) => tenant.tenantId),
          telemetry: harnessTelemetry(harness),
        });

        const failing = driven.failing();
        if (failing === undefined) throw new Error('the failure was never triggered');
        const [other] = tenants.filter((tenant) => tenant !== failing);
        if (other === undefined) throw new Error('a second tenant');
        await harness.forceFlush();
        const spans = purgeWarningSpans(harness);
        expect(spans, 'one span per claimed tenant').toHaveLength(tenants.length);
        const spanOf = (tenant: SeededTenant) =>
          spans.filter((span) => span.attributes['tayzu.tenant.id'] === tenant.tenantId);

        const failed = spanOf(failing);
        expect(failed, `exactly one ${PURGE_WARNING_SPAN} for the failed tenant`).toHaveLength(1);
        expect(failed[0]?.kind, 'INTERNAL').toBe(api.SpanKind.INTERNAL);
        expect(failed[0]?.status.code, 'a failed warning ends its span with ERROR').toBe(
          api.SpanStatusCode.ERROR,
        );
        expect(failed[0]?.status.message ?? '', 'no status message').toBe('');
        expect(failed[0]?.attributes, 'exactly the tenant and the bounded error.type').toEqual({
          'tayzu.tenant.id': failing.tenantId,
          'error.type': 'warning_failed',
        });
        expect(
          failed[0]?.events.filter((event) => event.name === 'exception'),
          'an expected, handled error records no exception event',
        ).toEqual([]);

        const warned = spanOf(other);
        expect(warned, `exactly one ${PURGE_WARNING_SPAN} for the warned tenant`).toHaveLength(1);
        expectWarnedSpan(warned[0], other);
        expectInNoSignal(harness, text);
      },
    );
  });

  describe('the audit event is exported by the time the job ends', () => {
    it('runPurgeWarning resolves only after its final flush: org_deletion_marker_seen and the counter point are exported with no flush by the test', async () => {
      const tenant = await seedTenant(30, 'pending');
      const sender = recordingSender(harness, [tenant]);
      const flush = delayedFlush(harness, tenant.tenantId);

      await runPurgeWarning({
        pool: await warningPool(),
        authPool: await authPool(),
        sender,
        recipientKeySecret: `purge-warning-test-only-secret-${randomUUID()}`,
        capStore: roomyNoticeStore(),
        tenantIds: [tenant.tenantId],
        telemetry: flush.telemetry,
      });

      expect(flush.state(), 'one final flush, after the seen event, awaited').toEqual({
        calls: 1,
        seenAtShutdown: 1,
        complete: true,
      });
      // No `harness.forceFlush()` here: what is exported is what the job's flush exported.
      expectSeenOnce(harness, tenant.tenantId);
      expect(warningOutcomes(harness), 'the counter point, exported by the job’s flush').toEqual({
        dispatched: 1,
        failed: 0,
      });
      await expectWarnedOnce(sender.sent, tenant);
    });

    it('main resolves only after its final flush: on its own role, the tenant is warned, and org_deletion_marker_seen and the counter point are exported with no flush by the test', async () => {
      const tenant = await seedTenant(30, 'pending');
      const sender = recordingSender(harness, [tenant]);
      emailSenders.next = sender;
      const warning = await warningPool();
      // The claim scoped to this file's tenant: `main` has no `tenantIds` seam.
      const scoped = claimHooked(warning, () =>
        warning.query(SCOPED_CLAIM_SQL, [[tenant.tenantId]]),
      );
      const auth = unended(await authPool());
      createPoolMock.mockImplementation((url: string) => {
        if (url === WARNING_URL_SENTINEL) return scoped;
        if (url === AUTH_URL_SENTINEL) return auth;
        throw new Error('an unexpected pool URL');
      });
      const flush = delayedFlush(harness, tenant.tenantId);

      await main({ env: jobEnv({ NODE_ENV: 'production' }), telemetry: flush.telemetry });

      expect(flush.state(), 'one final flush, after the seen event, awaited').toEqual({
        calls: 1,
        seenAtShutdown: 1,
        complete: true,
      });
      expectSeenOnce(harness, tenant.tenantId);
      expect(warningOutcomes(harness), 'the counter point, exported by the job’s flush').toEqual({
        dispatched: 1,
        failed: 0,
      });
      await expectWarnedOnce(sender.sent, tenant);
      expect((await readMarker(tenant.tenantId)).warnedAt, 'the marker is claimed').not.toBeNull();
    });
  });
});

// ---- 050 task 3.5 (design D3) ------------------------------------------------------------

describe('the warning job sends through the SMTP relay (050 task 3.5, D3)', () => {
  const SMTP_HOST = 'smtp.relay.warning.invalid';
  const SMTP_USERNAME = 'warning-relay-user';
  const SMTP_PASSWORD = 'warning-relay-password-value-0123456789';
  const SENDER_ADDRESS = 'donotreply@mail.warning.invalid';
  let harness: TelemetryTestHarness;

  beforeEach(async () => {
    harness = registeredHarness();
    await harness.reset();
    emailSenders.built = 0;
    emailSenders.next = undefined;
    smtp.parsed.length = 0;
    smtp.adapterOptions.length = 0;
    smtp.next = undefined;
    credentialsBuilt.length = 0;
  });

  afterEach(() => {
    createPoolMock.mockReset();
    smtp.next = undefined;
  });

  it('the warning job builds the SMTP sender from its declared variables and never a managed-identity credential', async () => {
    const tenant = await seedTenant(30, 'pending');
    const sender = recordingSender(harness, [tenant]);
    // The relay adapter hands back the recorder; `main` builds its sender from the environment.
    smtp.next = sender;
    const warning = await warningPool();
    // The claim scoped to this file's tenant: `main` has no `tenantIds` seam.
    const scoped = claimHooked(warning, () => warning.query(SCOPED_CLAIM_SQL, [[tenant.tenantId]]));
    const auth = unended(await authPool());
    createPoolMock.mockImplementation((url: string) => {
      if (url === WARNING_URL_SENTINEL) return scoped;
      if (url === AUTH_URL_SENTINEL) return auth;
      throw new Error('an unexpected pool URL');
    });

    await main({
      env: jobEnv({
        NODE_ENV: 'production',
        EMAIL_PROVIDER: 'smtp',
        SMTP_HOST,
        SMTP_PORT: '465',
        SMTP_USERNAME,
        SMTP_PASSWORD,
        EMAIL_SENDER_ADDRESS: SENDER_ADDRESS,
        // A platform variable set on every workload (D3): the job must not turn it into a
        // managed-identity credential.
        AZURE_CLIENT_ID: randomUUID(),
      }),
      telemetry: harnessTelemetry(harness),
    });

    expect(emailSenders.built, 'one sender, built by createEmailSender').toBe(1);
    // The relay variables are checked by `parseSmtpEmailConfig` (D3).
    expect(smtp.parsed.length, 'the relay configuration is checked').toBeGreaterThanOrEqual(1);
    for (const parsed of smtp.parsed) {
      expect(parsed, 'checked from the job’s declared variables').toMatchObject({
        SMTP_HOST,
        SMTP_PORT: '465',
        SMTP_USERNAME,
        SMTP_PASSWORD,
        EMAIL_SENDER_ADDRESS: SENDER_ADDRESS,
      });
    }
    // One relay adapter, built from exactly those values: no credential object, no CA option.
    expect(smtp.adapterOptions, 'one relay adapter, from the declared variables alone').toEqual([
      {
        host: SMTP_HOST,
        port: 465,
        username: SMTP_USERNAME,
        password: SMTP_PASSWORD,
        senderAddress: SENDER_ADDRESS,
      },
    ]);
    expect(credentialsBuilt, 'no Azure credential of any kind, no managed identity').toEqual([]);
    // The warning goes out through the relay sender.
    await expectWarnedOnce(sender.sent, tenant);
    expect((await readMarker(tenant.tenantId)).warnedAt, 'the marker is claimed').not.toBeNull();
  });
});
