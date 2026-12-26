/** The instruments of this package (006 design, "Observability contract"). */
import { logs, SeverityNumber } from '@opentelemetry/api-logs';

const SCOPE = '@tayzu/workflows';
const VERSION = '0.0.0';

export const logger = logs.getLogger(SCOPE, VERSION);

/** For the route of the reports, in `apps/api`. It says nothing of the request. */
export function emitCallbackRejected(): void {
  logger.emit({ eventName: 'workflows.callback_rejected', severityNumber: SeverityNumber.WARN });
}
