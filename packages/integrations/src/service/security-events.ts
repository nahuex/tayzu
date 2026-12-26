/** The security events of the operations (004 design, observability contract). */
import { SeverityNumber } from '@opentelemetry/api-logs';
import type { CatalogContext } from '@tayzu/catalog/pipeline';

import { logger } from '../telemetry/instruments.js';

const SEVERITIES = {
  'catalog.security.integration_connected': SeverityNumber.INFO,
  'catalog.security.integration_mapping_changed': SeverityNumber.INFO,
  'catalog.security.integration_deletions_accepted': SeverityNumber.INFO,
  'catalog.security.integration_disconnected': SeverityNumber.INFO,
  'catalog.security.integration_connection_refused': SeverityNumber.WARN,
} as const;

/** A webhook that was refused. No tenant is known, and the event says nothing of the request. */
export function emitWebhookRejected(): void {
  logger.emit({
    eventName: 'integrations.webhook_rejected',
    severityNumber: SeverityNumber.WARN,
    attributes: { 'tayzu.integration.kind': 'github' },
  });
}

/** Call it after the commit. It has who did it, and nothing of the source or the mapping. */
export function emitSecurityEvent(
  eventName: keyof typeof SEVERITIES,
  { tenantId, actor }: CatalogContext,
): void {
  logger.emit({
    eventName,
    severityNumber: SEVERITIES[eventName],
    attributes: {
      'tayzu.tenant.id': tenantId,
      'tayzu.actor.type': actor.type,
      'tayzu.actor.id': actor.id,
    },
  });
}
