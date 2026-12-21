/**
 * The prune of `auth.rate_limit` (`046-azure-deployment-and-first-release` design D12 and its
 * Observability contract): the fixed prune age, and the signals of one prune run. The job
 * itself, its role and its statements live in `apps/api/scripts/prune-rate-limit-job.ts`.
 *
 * No key, count per key, address, client id, error text or SQL text ever reaches a signal: the
 * span carries no attribute but `error.type` on failure, the counters only the closed outcome,
 * and the failure is never read beyond the fact that it happened.
 */
import { SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { SeverityNumber } from '@opentelemetry/api-logs';

import {
  logger,
  rateLimitPrunedCounter,
  rateLimitPruneRunsCounter,
  tracer,
} from '../telemetry/instruments.js';

/**
 * D12: a record whose last request is older than seven days is pruned. Fixed in code, never
 * configured; `loadConfig` refuses any rate-limit or cap window longer than it.
 */
export const RATE_LIMIT_PRUNE_AGE_SECONDS = 604_800;

/** How a run that did not throw ended: `capped` when it stopped at its statement cap (N16). */
export type RateLimitPruneOutcome = 'completed' | 'capped';

const OUTCOME_ATTRIBUTE = 'tayzu.auth.rate_limit.prune.outcome';

/**
 * Runs one prune pass in its `auth.rate_limit.prune` span (INTERNAL) and records its signals.
 * `prune` reports each statement's deleted rows through `countDeleted`, so a run that fails
 * part-way still counts what it deleted. On success: the outcome counter, and
 * `auth.rate_limit.prune_completed` (a capped run finished too; the capped alert reads the
 * outcome). On a throw: span status ERROR with `error.type` `internal`, the `failed` outcome
 * and `auth.rate_limit.prune_failed`, then the error is rethrown unchanged.
 */
export async function withRateLimitPruneTelemetry(
  prune: (countDeleted: (deleted: number) => void) => Promise<RateLimitPruneOutcome>,
): Promise<RateLimitPruneOutcome> {
  return tracer.startActiveSpan(
    'auth.rate_limit.prune',
    { kind: SpanKind.INTERNAL },
    async (span) => {
      let deleted = 0;
      try {
        const outcome = await prune((count) => {
          deleted += count;
        });
        rateLimitPruneRunsCounter.add(1, { [OUTCOME_ATTRIBUTE]: outcome });
        logger.emit({
          eventName: 'auth.rate_limit.prune_completed',
          severityNumber: SeverityNumber.INFO,
          severityText: 'INFO',
          attributes: {},
        });
        return outcome;
      } catch (error) {
        span.setStatus({ code: SpanStatusCode.ERROR });
        span.setAttribute('error.type', 'internal');
        rateLimitPruneRunsCounter.add(1, { [OUTCOME_ATTRIBUTE]: 'failed' });
        logger.emit({
          eventName: 'auth.rate_limit.prune_failed',
          severityNumber: SeverityNumber.ERROR,
          severityText: 'ERROR',
          attributes: { 'error.type': 'internal' },
        });
        throw error;
      } finally {
        rateLimitPrunedCounter.add(deleted);
        span.end();
      }
    },
  );
}
