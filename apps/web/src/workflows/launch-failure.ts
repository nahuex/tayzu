import { exceededLimit } from '../api/errors.js';
import { failureKey } from '../settings/failure-key.js';

/** Those that end if somebody waits. */
const LIMITS: Readonly<Partial<Record<string, string>>> = {
  'workflows.launchesPerMinute': 'launch.error.tooMany',
  'workflows.formsPerMinute': 'form.tooMany',
  'workflows.forms': 'form.tooMany',
};

/** Why a form could not be read. */
export function formFailureKey(error: unknown) {
  return failureKey(error, {
    server: 'form.error',
    limit: 'form.tooMany',
    notFound: 'launch.error.notAvailable',
  });
}

/** Why a run did not start, or was not tried again: what may start it is the same. */
export function launchFailureKey(error: unknown) {
  const limit = exceededLimit(error);
  return failureKey(error, {
    server: 'launch.error.server',
    validation: 'launch.error.invalid',
    limit: (limit !== undefined && LIMITS[limit]) || 'launch.error.tooLarge',
    notFound: 'launch.error.notAvailable',
    codes: {
      WORKFLOW_QUEUE_FULL: 'launch.error.queueFull',
      WORKFLOW_NOT_AVAILABLE: 'launch.error.notAvailable',
      WORKFLOW_NOT_ALLOWED: 'launch.error.notAllowed',
      WORKFLOW_RUN_NOT_RETRYABLE: 'retry.error.changed',
    },
  });
}
