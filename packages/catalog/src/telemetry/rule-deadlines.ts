/**
 * What the loop of the deadlines tells (057 design, "Observability contract"). Counts and codes only:
 * nothing of a scorecard or an entity.
 */
import { SpanStatusCode } from '@opentelemetry/api';
import { SeverityNumber } from '@opentelemetry/api-logs';
import { sharedAttributeKeys } from '@tayzu/observability/semconv';

import { isCatalogError } from '../domain/errors.js';
import { pgErrorInfo } from '../persistence/db-errors.js';
import { logger, tracer } from './instruments.js';

const TENANT = sharedAttributeKeys.tenantId;

/** A message can have a text of the tenant, so only its code is told. */
export function observeDeadlines<Step>(
  tenantId: string,
  name: 'catalog.rule_deadlines.refresh' | 'catalog.rule_deadlines.turn',
  work: () => Promise<Step>,
  countOf: (step: Step) => number,
): Promise<Step> {
  const attributes = { [TENANT]: tenantId };
  return tracer.startActiveSpan(name, { attributes }, async (span) => {
    try {
      const step = await work();
      span.setAttribute('tayzu.catalog.rule_deadlines.count', countOf(step));
      return step;
    } catch (error: unknown) {
      const code = isCatalogError(error) ? error.code : (pgErrorInfo(error).code ?? 'internal');
      span.setAttribute('error.type', code);
      span.setStatus({ code: SpanStatusCode.ERROR });
      logger.emit({
        eventName: 'catalog.rule_deadlines.failed',
        severityNumber: SeverityNumber.ERROR,
        attributes: { [TENANT]: tenantId, 'error.type': code },
      });
      throw error;
    } finally {
      span.end();
    }
  });
}
