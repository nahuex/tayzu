/** The security events of the operations (006 design, "Observability contract"). */
import { SeverityNumber } from '@opentelemetry/api-logs';
import type { CatalogContext } from '@tayzu/catalog/pipeline';

import { logger } from '../telemetry/instruments.js';

export type SecurityEvent = `catalog.security.workflow_${
  'changed' | 'deleted' | 'launched' | 'secret_set' | 'secret_deleted' | 'signing_key_rotated'}`;

/** Call it after the commit. It has who did it, and nothing of the workflow. */
export function emitSecurityEvent(
  eventName: SecurityEvent,
  { tenantId, actor }: CatalogContext,
): void {
  logger.emit({
    eventName,
    severityNumber: SeverityNumber.INFO,
    attributes: {
      'tayzu.tenant.id': tenantId,
      'tayzu.actor.type': actor.type,
      'tayzu.actor.id': actor.id,
    },
  });
}
