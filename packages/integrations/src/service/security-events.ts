/** The security events of the operations (004 design, observability contract). */
import { logs, SeverityNumber } from '@opentelemetry/api-logs';
import type { CatalogContext } from '@tayzu/catalog/pipeline';

const logger = logs.getLogger('@tayzu/integrations', '0.0.0');

const SEVERITIES = {
  'catalog.security.integration_connected': SeverityNumber.INFO,
  'catalog.security.integration_mapping_changed': SeverityNumber.INFO,
  'catalog.security.integration_disconnected': SeverityNumber.INFO,
  'catalog.security.integration_connection_refused': SeverityNumber.WARN,
} as const;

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
