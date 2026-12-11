/**
 * The prune job of `auth.rate_limit` (`046-azure-deployment-and-first-release` design D12, the
 * Job bullet; Resolved decisions Q31 and b5): a daily Container Apps Job, started by the
 * `auth:prune-rate-limit` package script through `main`, that holds `tayzu_rate_limit_prune`
 * (`RATE_LIMIT_PRUNE_DATABASE_URL`) and nothing else. Like the warning job's, its entry point
 * refuses to start without telemetry (`045` Resolved decision Q178). It opens no listener.
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { createPool } from '@tayzu/db';

import { hasOtlpEndpoint, type Telemetry } from '../src/telemetry.js';
import { FixedMessageError, loadScriptConfig } from './script-config.js';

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
    // The prune itself (D12: the role check, the batched delete under the statement cap, its
    // span, counter and events, and the final flush) is not part of task 10.4: it comes with the
    // tests of tasks 10.5 to 10.7. Until then this pass runs no statement.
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
