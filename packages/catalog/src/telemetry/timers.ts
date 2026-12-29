/**
 * What the turns of the timers tell (060 design, "Observability contract"). Counts and codes only:
 * nothing of a property or a value.
 */
import { metrics, SpanStatusCode } from '@opentelemetry/api';
import { sharedAttributeKeys } from '@tayzu/observability/semconv';

import { isCatalogError } from '../domain/errors.js';
import { pgErrorInfo } from '../persistence/db-errors.js';
import { INSTRUMENTATION_SCOPE_NAME } from './contract.js';
import { INSTRUMENTATION_SCOPE_VERSION, tracer } from './instruments.js';

const OUTCOME = 'tayzu.catalog.timers.outcome';
const meter = metrics.getMeter(INSTRUMENTATION_SCOPE_NAME, INSTRUMENTATION_SCOPE_VERSION);
const timers = meter.createCounter('tayzu.catalog.timers', { unit: '{timer}' });
const lag = meter.createHistogram('tayzu.catalog.timers.lag', { unit: 's' });

export function observeTimers<Step extends { readonly ended: number }>(
  tenantId: string,
  work: () => Promise<Step>,
): Promise<Step> {
  const attributes = { [sharedAttributeKeys.tenantId]: tenantId };
  return tracer.startActiveSpan('catalog.timers.turn', { attributes }, async (span) => {
    try {
      const step = await work();
      span.setAttribute('tayzu.catalog.timers.count', step.ended);
      return step;
    } catch (error: unknown) {
      // A message can have a text of the tenant.
      const code = isCatalogError(error) ? error.code : (pgErrorInfo(error).code ?? 'internal');
      span.setAttribute('error.type', code);
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw error;
    } finally {
      span.end();
    }
  });
}

/** One that ended, and how long after its date or its write. */
export function countEnded(lateMs: number): void {
  timers.add(1, { [OUTCOME]: 'ended' });
  // The clock of the database wrote it, and can be some milliseconds ahead.
  lag.record(Math.max(0, lateMs) / 1000);
}

/** They were already too old when they were written. */
export function countTooOld(count: number): void {
  if (count > 0) timers.add(count, { [OUTCOME]: 'too_old' });
}
