/** The instruments of this package (006 design, "Observability contract"). */
import { logs } from '@opentelemetry/api-logs';

const SCOPE = '@tayzu/workflows';
const VERSION = '0.0.0';

export const logger = logs.getLogger(SCOPE, VERSION);
