import { exceededLimit } from '../api/errors.js';
import { failureKey } from '../settings/failure-key.js';

/** Why there are no numbers of a scorecard: a key below its texts. */
export function summaryFailure(error: unknown): string | undefined {
  switch (exceededLimit(error)) {
    case 'filter.duration':
      return 'summary.error.slow';
    case 'filter.concurrency':
      return 'summary.error.busy';
    default:
      return failureKey(error, { server: 'summary.error.server' });
  }
}
