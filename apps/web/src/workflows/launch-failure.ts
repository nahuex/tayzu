import { exceededLimit } from '../api/errors.js';
import { failureKey } from '../settings/failure-key.js';

/** Why a run did not start, or was not tried again: what may start it is the same. */
export function launchFailureKey(error: unknown) {
  const isTooMany = exceededLimit(error) === 'workflows.launchesPerMinute';
  return failureKey(error, {
    server: 'launch.error.server',
    validation: 'launch.error.invalid',
    limit: isTooMany ? 'launch.error.tooMany' : 'launch.error.tooLarge',
    notFound: 'launch.error.notAvailable',
    codes: {
      WORKFLOW_QUEUE_FULL: 'launch.error.queueFull',
      WORKFLOW_NOT_AVAILABLE: 'launch.error.notAvailable',
      WORKFLOW_NOT_ALLOWED: 'launch.error.notAllowed',
      WORKFLOW_RUN_NOT_RETRYABLE: 'retry.error.changed',
    },
  });
}
