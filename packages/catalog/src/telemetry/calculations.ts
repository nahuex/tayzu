/**
 * What the worker of the calculations tells (011 design, "Observability contract"). Counts and codes
 * only: nothing of a property, a value or an expression.
 */
import { metrics, SpanStatusCode } from '@opentelemetry/api';
import { SeverityNumber } from '@opentelemetry/api-logs';
import { sharedAttributeKeys } from '@tayzu/observability/semconv';

import { isCatalogError } from '../domain/errors.js';
import { pgErrorInfo } from '../persistence/db-errors.js';
import { INSTRUMENTATION_SCOPE_NAME } from './contract.js';
import { INSTRUMENTATION_SCOPE_VERSION, logger, tracer } from './instruments.js';

const TENANT = sharedAttributeKeys.tenantId;
const OUTCOME = 'tayzu.catalog.calculations.outcome';
const meter = metrics.getMeter(INSTRUMENTATION_SCOPE_NAME, INSTRUMENTATION_SCOPE_VERSION);
const calculations = meter.createCounter('tayzu.catalog.calculations', { unit: '{calculation}' });
const lag = meter.createHistogram('tayzu.catalog.calculations.lag', { unit: 's' });

export function observeCalculations<
  Step extends { readonly outcome: string; readonly entities: number },
>(tenantId: string, work: () => Promise<Step>): Promise<Step> {
  const attributes = { [TENANT]: tenantId };
  return tracer.startActiveSpan('catalog.calculations.turn', { attributes }, async (span) => {
    try {
      const step = await work();
      span.setAttributes({
        [OUTCOME]: step.outcome,
        'tayzu.catalog.calculations.entities': step.entities,
      });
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

/** What a step stored. A null or absent result is not counted. */
export function countCalculations(
  tenantId: string,
  counts: { readonly stored: number; readonly failed: number; readonly too_large: number },
): void {
  for (const [outcome, count] of Object.entries(counts)) {
    if (count > 0) calculations.add(count, { [OUTCOME]: outcome });
  }
  const count = counts.failed + counts.too_large;
  if (count === 0) return;
  logger.emit({
    eventName: 'catalog.calculations_failed',
    severityNumber: SeverityNumber.WARN,
    attributes: { [TENANT]: tenantId, 'tayzu.catalog.calculations.count': count },
  });
}

/** One did not end for a group of entities. Its values are counted as failed too. */
export function countTimeout(): void {
  calculations.add(1, { [OUTCOME]: 'timeout' });
}

/** From the oldest change of a step to its evaluation. */
export function recordCalculationLag(milliseconds: number): void {
  // The clock of the database wrote it, and can be some milliseconds ahead.
  lag.record(Math.max(0, milliseconds) / 1000);
}
