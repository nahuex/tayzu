/**
 * The pre-purge warning job (`048-production-hardening` design D14, Resolved decisions Q12,
 * Q23 and Q24): a daily Container Apps Job, started by the `identity:purge-warning` package
 * script through `main`, that emails an organization's administrators 24 to 48 hours before
 * its purge. It opens no listener.
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  authSchema,
  createBucketStoreAdapter,
  createRateLimitBucketStore,
  emitIdentityEvent,
  recordIdentityMetric,
  withIdentitySpan,
  type EmailSender,
} from '@tayzu/auth';
import { createPool } from '@tayzu/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import { createEmailSender } from '../src/email-sender.js';
import { createAuthRepository } from '../src/identity/auth-repository.js';
import { createDbEmailCapStore } from '../src/identity/email-cap-store.js';
import type { EmailCapStore } from '../src/identity/email-tenant-gate.js';
import { createNoticeDispatcher, type NoticeDispatcher } from '../src/identity/notices.js';
import { hasOtlpEndpoint, type Telemetry } from '../src/telemetry.js';
import { runScript, type RunScriptOptions } from './run-script.js';
import { FixedMessageError, loadScriptConfig } from './script-config.js';

const MARKER_SEEN_EVENT = 'catalog.audit.org_deletion_marker_seen';
const WARNING_FAILED_EVENT = 'catalog.security.org_deletion_warning_failed';
const WARNINGS_METRIC = 'tayzu.identity.org_deletion_warnings';
const WARNING_OUTCOME = 'tayzu.identity.org_deletion_warning.outcome';
const PURGE_WARNING_SPAN = 'identity.organization.purge_warning';

type WarningOutcome = 'dispatched' | 'failed';

/**
 * The notice buckets' rules: the request path's defaults (`NOTICE_TENANT_RATE_LIMIT_*` unset in
 * `src/config.ts`, and `server.ts`'s per-recipient notice cap), so both count alike.
 */
const NOTICE_RULES = {
  notice_tenant: { max: 60, window: 3600 },
  notice_recipient: { max: 3, window: 86_400 },
} as const;

/**
 * D14's claim statement: it stamps and returns the pending markers due in 24 to 48 hours that
 * were never warned, in one statement, so two overlapping runs never claim one marker twice
 * and a claimed marker is never warned again (at most once, Q24). `0017`'s policies limit
 * `tayzu_purge_warning` to the same predicate and make `warned_at` the database's own `now()`.
 */
const CLAIM_SQL = `update tenant_deletion_marker
    set warned_at = now()
  where state = 'pending'
    and purge_after > now() + interval '24 hours'
    and purge_after <= now() + interval '48 hours'
    and warned_at is null
  returning tenant_id, purge_after`;

/** The claim statement scoped to the tenants bound as `$1`: the `tenantIds` test seam only. */
const CLAIM_LISTED_SQL = `update tenant_deletion_marker
    set warned_at = now()
  where state = 'pending'
    and purge_after > now() + interval '24 hours'
    and purge_after <= now() + interval '48 hours'
    and warned_at is null
    and tenant_id = any($1)
  returning tenant_id, purge_after`;

export interface RunPurgeWarningOptions {
  /** A `tayzu_purge_warning` pool (`PURGE_WARNING_DATABASE_URL`). */
  readonly pool: Pool;
  /**
   * A `tayzu_auth` pool (`AUTH_DATABASE_URL`, Q23): the administrators are read through
   * `createAuthRepository(authPool).administratorsOf`, and the default cap store holds the
   * notice buckets of `auth.rate_limit` on it.
   */
  readonly authPool: Pool;
  readonly sender: EmailSender;
  /** The per-recipient notice key (`IDENTITY_TOKEN_HMAC_SECRET`). */
  readonly recipientKeySecret: string;
  /** Defaults to the DB-backed store over `authPool`. */
  readonly capStore?: EmailCapStore;
  /** Defaults to none. */
  readonly disabledTenantIds?: readonly string[];
  /** Defaults to off. */
  readonly killSwitch?: boolean;
  /**
   * Test seam only (as `RunPurgeOptions.tenantIds` of `purge-job.ts`), so that a test on a
   * shared database never claims another test's markers: when given, the claim statement also
   * carries `and tenant_id = any($1)`, bound. `main` never sets it, and it is never read from
   * the environment or the command line.
   */
  readonly tenantIds?: readonly string[];
  readonly env?: RunScriptOptions['env'];
  /** Forwarded to `runScript` (its final flush). */
  readonly telemetry?: Telemetry;
}

interface ClaimedMarker {
  readonly tenant_id: string;
  readonly purge_after: Date;
}

async function claimMarkers(
  pool: Pool,
  tenantIds: readonly string[] | undefined,
): Promise<readonly ClaimedMarker[]> {
  const { rows } =
    tenantIds === undefined
      ? await pool.query<ClaimedMarker>(CLAIM_SQL)
      : await pool.query<ClaimedMarker>(CLAIM_LISTED_SQL, [[...tenantIds]]);
  return rows;
}

/** The notice buckets of the request path, on `auth.rate_limit` through `authPool`. */
function createNoticeCapStore(authPool: Pool): EmailCapStore {
  return createDbEmailCapStore({
    store: createRateLimitBucketStore({
      adapter: createBucketStoreAdapter(drizzle(authPool, { schema: authSchema })),
      rules: NOTICE_RULES,
    }),
  });
}

/**
 * Warns one claimed marker's administrators. The outcome is `failed` when the administrator
 * lookup throws or the dispatcher reports any refused send through `onSendFailure`, and
 * `dispatched` otherwise: a suppression (kill switch, disabled tenant, caps) is not a failure.
 * The error itself is never read, so no provider or driver text can reach a signal.
 */
async function warnMarker(
  repository: ReturnType<typeof createAuthRepository>,
  notices: NoticeDispatcher,
  marker: ClaimedMarker,
): Promise<WarningOutcome> {
  const tenantId = marker.tenant_id;
  let failed = false;
  try {
    emitIdentityEvent({
      name: MARKER_SEEN_EVENT,
      severity: 'INFO',
      attributes: { 'tayzu.tenant.id': tenantId },
    });
    const recipients = await repository.administratorsOf(tenantId);
    await notices.send({
      tenantId,
      template: { kind: 'OrgPurgeWarningNotice', purgeDate: marker.purge_after.toISOString() },
      recipients,
      onSendFailure: () => {
        failed = true;
      },
    });
  } catch {
    failed = true;
  }
  return failed ? 'failed' : 'dispatched';
}

/** The outcome's signals: the counter always, and on a failure the event with the tenant id. */
function recordOutcome(tenantId: string, outcome: WarningOutcome): void {
  if (outcome === 'failed') {
    emitIdentityEvent({
      name: WARNING_FAILED_EVENT,
      severity: 'WARN',
      attributes: { 'tayzu.tenant.id': tenantId },
    });
  }
  recordIdentityMetric(WARNINGS_METRIC, 1, { [WARNING_OUTCOME]: outcome });
}

/**
 * One claimed marker's work in its `identity.organization.purge_warning` span (INTERNAL, the
 * tenant id alone). `warnMarker` never throws, so a failed warning still ends its one span. A
 * failed warning is an expected, handled error (048 Q39): the span gets status ERROR and the
 * bounded `error.type` `warning_failed`, with no exception event and no error text.
 */
async function warnTenant(
  repository: ReturnType<typeof createAuthRepository>,
  notices: NoticeDispatcher,
  marker: ClaimedMarker,
): Promise<void> {
  const tenantId = marker.tenant_id;
  await withIdentitySpan(PURGE_WARNING_SPAN, { 'tayzu.tenant.id': tenantId }, async (span) => {
    const outcome = await warnMarker(repository, notices, marker);
    if (outcome === 'failed') span.fail('warning_failed');
    recordOutcome(tenantId, outcome);
  });
}

/**
 * One warning pass inside `runScript('purge-warning-job', ...)`, which first asserts
 * `current_user = 'tayzu_purge_warning'` on `pool` and `'tayzu_auth'` on `authPool` and rejects
 * with its fixed message under any other role (the owner included), before the claim. Its final
 * flush exports the audit events before this resolves. One statement claims the markers; then,
 * for each claimed marker in its own span (`warnTenant`), `catalog.audit.org_deletion_marker_seen`
 * with the tenant id alone, then the fixed `OrgPurgeWarningNotice { purgeDate }` to the tenant's
 * administrators through the notice dispatcher (kill switch, disabled tenants, the notice caps,
 * at most 20 recipients), then the outcome (`recordOutcome`). A marker whose warning fails stays
 * claimed: the warning is at most once, and one tenant's failure never stops the others.
 */
export async function runPurgeWarning(options: RunPurgeWarningOptions): Promise<void> {
  const { pool, authPool } = options;
  const repository = createAuthRepository(authPool);
  const notices = createNoticeDispatcher({
    disabledTenantIds: options.disabledTenantIds ?? [],
    capStore: options.capStore ?? createNoticeCapStore(authPool),
    sender: options.sender,
    recipientKeySecret: options.recipientKeySecret,
    killSwitch: options.killSwitch ?? false,
  });
  await runScript(
    'purge-warning-job',
    async () => {
      const claimed = await claimMarkers(pool, options.tenantIds);
      for (const marker of claimed) {
        await warnTenant(repository, notices, marker);
      }
    },
    {
      env: options.env,
      roles: [
        { pool, roles: ['tayzu_purge_warning'] },
        { pool: authPool, roles: ['tayzu_auth'] },
      ],
      telemetry: options.telemetry,
    },
  );
}

function splitList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
}

/** Unset (or blank) is off, `true` is on, `false` is off; anything else refuses to start. */
function parseKillSwitch(value: string | undefined): boolean {
  if (value === undefined || value === 'false') return false;
  if (value === 'true') return true;
  throw new FixedMessageError('INVITATION_EMAIL_KILL_SWITCH is malformed (true or false).');
}

type PurgeWarningConfig = ReturnType<typeof loadScriptConfig<'purge-warning-job'>>;

/**
 * The sender the environment selects (048 D13): for `acs`, the job's own managed identity
 * (`AZURE_CLIENT_ID` when set), built by `createEmailSender`; for `none`, the non-sending one.
 */
function createJobEmailSender(config: PurgeWarningConfig): EmailSender {
  return createEmailSender({
    emailProvider: config.EMAIL_PROVIDER === 'acs' ? 'acs' : 'none',
    ...(config.ACS_ENDPOINT === undefined ? {} : { acsEndpoint: config.ACS_ENDPOINT }),
    ...(config.EMAIL_SENDER_ADDRESS === undefined
      ? {}
      : { emailSenderAddress: config.EMAIL_SENDER_ADDRESS }),
    ...(config.AZURE_CLIENT_ID === undefined ? {} : { azureClientId: config.AZURE_CLIENT_ID }),
    emailRecipientDomainAllowlist: splitList(config.EMAIL_RECIPIENT_DOMAIN_ALLOWLIST),
  });
}

export interface PurgeWarningJobOptions {
  /** Defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Replaces `startTelemetry(env)`; a test seam. */
  readonly telemetry?: Telemetry;
}

/**
 * The entry point: one warning pass over every marker in the window, on a `tayzu_purge_warning`
 * pool (`PURGE_WARNING_DATABASE_URL`) and a `tayzu_auth` pool (`AUTH_DATABASE_URL`), both built
 * by `createPool` (which requires `sslmode=verify-full`) and ended before it returns.
 *
 * The guard ignores `NODE_ENV` (`045` Resolved decision Q178, 048 D14): it refuses to start,
 * before any configuration, pool, sender, telemetry or event, with `TAYZU_TELEMETRY_DISABLED=true`
 * or without an OTLP endpoint, because the marker-seen events are what `046` joins to detect an
 * orphan marker.
 */
export async function main(options: PurgeWarningJobOptions = {}): Promise<void> {
  const env = options.env ?? process.env;
  if (env['TAYZU_TELEMETRY_DISABLED'] === 'true') {
    throw new FixedMessageError(
      'purge-warning-job refuses to run with TAYZU_TELEMETRY_DISABLED=true.',
    );
  }
  if (!hasOtlpEndpoint(env)) {
    throw new FixedMessageError(
      'purge-warning-job requires an OTLP endpoint (OTEL_EXPORTER_OTLP_ENDPOINT).',
    );
  }
  const config = loadScriptConfig('purge-warning-job', env);
  const killSwitch = parseKillSwitch(config.INVITATION_EMAIL_KILL_SWITCH);
  const sender = createJobEmailSender(config);
  const pool = createPool(config.PURGE_WARNING_DATABASE_URL);
  const authPool = createPool(config.AUTH_DATABASE_URL);
  try {
    await runPurgeWarning({
      pool,
      authPool,
      sender,
      recipientKeySecret: config.IDENTITY_TOKEN_HMAC_SECRET,
      disabledTenantIds: splitList(config.EMAIL_DISABLED_TENANT_IDS),
      killSwitch,
      env,
      telemetry: options.telemetry,
    });
  } finally {
    await Promise.all([pool.end(), authPool.end()]);
  }
}

const GENERIC_FAILURE_MESSAGE =
  'the purge warning job failed; check the database roles and the environment.';

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  main().then(
    () => undefined,
    (error: unknown) => {
      // Only a fixed text: a driver error can quote a host or a bind value.
      process.stderr.write(
        `purge-warning-job failed: ${error instanceof FixedMessageError ? error.message : GENERIC_FAILURE_MESSAGE}\n`,
      );
      process.exitCode = 1;
    },
  );
}
