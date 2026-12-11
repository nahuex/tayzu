/**
 * The prune job of `auth.rate_limit` (`046-azure-deployment-and-first-release` design D12, the
 * Job bullet; Resolved decisions Q31 and b5): a daily Container Apps Job, started by the
 * `auth:prune-rate-limit` package script through `main`, that holds `tayzu_rate_limit_prune`
 * (`RATE_LIMIT_PRUNE_DATABASE_URL`) and nothing else. Like the warning job's, its entry point
 * refuses to start without telemetry (`045` Resolved decision Q178). It opens no listener.
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  RATE_LIMIT_PRUNE_AGE_SECONDS,
  withRateLimitPruneTelemetry,
  type RateLimitPruneOutcome,
} from '@tayzu/auth';
import { createPool } from '@tayzu/db';
import type { Pool } from 'pg';

import { hasOtlpEndpoint, type Telemetry } from '../src/telemetry.js';
import { runScript, type RunScriptOptions } from './run-script.js';
import { FixedMessageError, loadScriptConfig } from './script-config.js';

/** D12: rows per statement and statements per run (one million rows per run at most). */
const DEFAULT_BATCH_SIZE = 5000;
const DEFAULT_STATEMENT_CAP = 200;

/**
 * D12's statement: one bounded batch of the records whose last request is older than the prune
 * age (`$1`, seconds, bound from `RATE_LIMIT_PRUNE_AGE_SECONDS`; `last_request` is a
 * `timestamptz`, compared with the database's own `now()`), at most `$2` rows. The prune role
 * holds `SELECT (id, last_request)` and `DELETE` only, which is all this reads.
 */
const PRUNE_BATCH_SQL = `delete from auth.rate_limit
  where id in (
    select id from auth.rate_limit
     where last_request < now() - make_interval(secs => $1::double precision)
     limit $2)`;

/** The statement scoped to the record ids bound as `$3`: the `recordIds` test seam only. */
const PRUNE_LISTED_BATCH_SQL = `delete from auth.rate_limit
  where id in (
    select id from auth.rate_limit
     where last_request < now() - make_interval(secs => $1::double precision)
       and id = any($3::text[])
     limit $2)`;

export interface RunPruneRateLimitOptions {
  /** A `tayzu_rate_limit_prune` pool (`RATE_LIMIT_PRUNE_DATABASE_URL`). */
  readonly pool: Pool;
  /** Rows per statement; defaults to 5 000. A test seam, never read from the environment. */
  readonly batchSize?: number;
  /** Statements per run; defaults to 200. A test seam, never read from the environment. */
  readonly statementCap?: number;
  /**
   * Test seam only (as `RunPurgeWarningOptions.tenantIds`), so that a test on the shared
   * database never prunes another test's records: when given, the statement's sub-select also
   * carries `and id = any($3::text[])`, bound. `main` never sets it.
   */
  readonly recordIds?: readonly string[];
  readonly env?: RunScriptOptions['env'];
  /** Forwarded to `runScript` (its final flush). */
  readonly telemetry?: Telemetry;
}

function positiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new FixedMessageError(`prune-rate-limit-job: ${name} must be a positive integer.`);
  }
  return value;
}

/** One bounded delete statement; resolves to the number of rows it deleted. */
async function deleteBatch(
  pool: Pool,
  batchSize: number,
  recordIds: readonly string[] | undefined,
): Promise<number> {
  const result =
    recordIds === undefined
      ? await pool.query(PRUNE_BATCH_SQL, [RATE_LIMIT_PRUNE_AGE_SECONDS, batchSize])
      : await pool.query(PRUNE_LISTED_BATCH_SQL, [
          RATE_LIMIT_PRUNE_AGE_SECONDS,
          batchSize,
          [...recordIds],
        ]);
  return result.rowCount ?? 0;
}

/**
 * Repeats the batch statement until one deletes fewer than `batchSize` rows (`completed`) or
 * `statementCap` statements have run (`capped`, N16).
 */
async function pruneBatches(
  pool: Pool,
  batchSize: number,
  statementCap: number,
  recordIds: readonly string[] | undefined,
  countDeleted: (deleted: number) => void,
): Promise<RateLimitPruneOutcome> {
  for (let statements = 1; ; statements += 1) {
    const deleted = await deleteBatch(pool, batchSize, recordIds);
    countDeleted(deleted);
    if (deleted < batchSize) return 'completed';
    if (statements >= statementCap) return 'capped';
  }
}

/**
 * One prune pass inside `runScript('prune-rate-limit-job', ...)`, which first asserts
 * `current_user = 'tayzu_rate_limit_prune'` on `pool` and rejects with its fixed message under
 * any other role, before any delete. The batches run in one `auth.rate_limit.prune` span with
 * their counters and events (`withRateLimitPruneTelemetry` of `@tayzu/auth`); a failed
 * statement rejects the run after its signals, and `runScript`'s final flush exports them
 * before this settles.
 */
export async function runPruneRateLimit(
  options: RunPruneRateLimitOptions,
): Promise<RateLimitPruneOutcome> {
  const { pool, recordIds } = options;
  const batchSize = positiveInteger(options.batchSize ?? DEFAULT_BATCH_SIZE, 'batchSize');
  const statementCap = positiveInteger(
    options.statementCap ?? DEFAULT_STATEMENT_CAP,
    'statementCap',
  );
  return runScript(
    'prune-rate-limit-job',
    () =>
      withRateLimitPruneTelemetry((countDeleted) =>
        pruneBatches(pool, batchSize, statementCap, recordIds, countDeleted),
      ),
    {
      env: options.env,
      roles: [{ pool, roles: ['tayzu_rate_limit_prune'] }],
      telemetry: options.telemetry,
    },
  );
}

export interface PruneRateLimitJobOptions {
  /** Defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Replaces `startTelemetry(env)`; a test seam. */
  readonly telemetry?: Telemetry;
}

/**
 * The entry point: one prune pass on a `tayzu_rate_limit_prune` pool
 * (`RATE_LIMIT_PRUNE_DATABASE_URL`), built by `createPool` (which requires
 * `sslmode=verify-full`) and ended before it returns.
 *
 * The guard ignores `NODE_ENV` (`045` Q178, `046` b5): it refuses to start, before any
 * configuration, pool or signal, with `TAYZU_TELEMETRY_DISABLED=true` or without an OTLP
 * endpoint.
 */
export async function main(options: PruneRateLimitJobOptions = {}): Promise<void> {
  const env = options.env ?? process.env;
  if (env['TAYZU_TELEMETRY_DISABLED'] === 'true') {
    throw new FixedMessageError(
      'prune-rate-limit-job refuses to run with TAYZU_TELEMETRY_DISABLED=true.',
    );
  }
  if (!hasOtlpEndpoint(env)) {
    throw new FixedMessageError(
      'prune-rate-limit-job requires an OTLP endpoint (OTEL_EXPORTER_OTLP_ENDPOINT).',
    );
  }
  const config = loadScriptConfig('prune-rate-limit-job', env);
  const pool = createPool(config.RATE_LIMIT_PRUNE_DATABASE_URL);
  try {
    await runPruneRateLimit({ pool, env, telemetry: options.telemetry });
  } finally {
    await pool.end();
  }
}

const GENERIC_FAILURE_MESSAGE =
  'the rate-limit prune job failed; check the database role and the environment.';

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
        `prune-rate-limit-job failed: ${error instanceof FixedMessageError ? error.message : GENERIC_FAILURE_MESSAGE}\n`,
      );
      process.exitCode = 1;
    },
  );
}
