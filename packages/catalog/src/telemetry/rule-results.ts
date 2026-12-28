/**
 * What the refresh of the results of the rules tells (013 design, "Observability contract"). Counts
 * and codes only: nothing of a scorecard or an entity.
 */
import { metrics, SpanStatusCode } from '@opentelemetry/api';
import { SeverityNumber } from '@opentelemetry/api-logs';
import { sharedAttributeKeys } from '@tayzu/observability/semconv';

import { isCatalogError } from '../domain/errors.js';
import { pgErrorInfo } from '../persistence/db-errors.js';
import { INSTRUMENTATION_SCOPE_NAME } from './contract.js';
import { INSTRUMENTATION_SCOPE_VERSION, logger, tracer } from './instruments.js';

const TENANT = sharedAttributeKeys.tenantId;
const meter = metrics.getMeter(INSTRUMENTATION_SCOPE_NAME, INSTRUMENTATION_SCOPE_VERSION);
const changes = meter.createCounter('tayzu.catalog.rule_result.changes', { unit: '{change}' });
const lag = meter.createHistogram('tayzu.catalog.rule_result.lag', { unit: 's' });

interface Observed {
  readonly reason?: string;
  readonly entities: number;
  readonly changed: number;
}

/** One step. A message can have a text of the tenant, so only its code is told. */
export function observeRefresh<Step extends Observed>(
  tenantId: string,
  work: () => Promise<Step>,
): Promise<Step> {
  const attributes = { [TENANT]: tenantId };
  return tracer.startActiveSpan('catalog.rule_result.refresh', { attributes }, async (span) => {
    try {
      const step = await work();
      span.setAttributes({
        'tayzu.catalog.rule_result.entities': step.entities,
        'tayzu.catalog.rule_result.changed': step.changed,
        ...(step.reason !== undefined && { 'tayzu.catalog.rule_result.reason': step.reason }),
      });
      return step;
    } catch (error: unknown) {
      const code = isCatalogError(error) ? error.code : (pgErrorInfo(error).code ?? 'internal');
      span.setAttribute('error.type', code);
      span.setStatus({ code: SpanStatusCode.ERROR });
      logger.emit({
        eventName: 'catalog.rule_result.failed',
        severityNumber: SeverityNumber.ERROR,
        attributes: { [TENANT]: tenantId, 'error.type': code },
      });
      throw error;
    } finally {
      span.end();
    }
  });
}

export function countRuleChanges(counts: { readonly passed: number; readonly notPassed: number }) {
  if (counts.passed > 0) changes.add(counts.passed, { 'tayzu.catalog.rule_result': 'passed' });
  if (counts.notPassed > 0) {
    changes.add(counts.notPassed, { 'tayzu.catalog.rule_result': 'not_passed' });
  }
}

/** From the oldest change of a step to its evaluation. */
export function recordLag(milliseconds: number): void {
  // The clock of the database wrote it, and can be some milliseconds ahead.
  lag.record(Math.max(0, milliseconds) / 1000);
}

/** Every entity has a result, so a rule that changes starts something from now on. */
export function emitFirstDone(tenantId: string, entities: number): void {
  logger.emit({
    eventName: 'catalog.rule_result.first_done',
    severityNumber: SeverityNumber.INFO,
    attributes: { [TENANT]: tenantId, 'tayzu.catalog.rule_result.entities': entities },
  });
}
