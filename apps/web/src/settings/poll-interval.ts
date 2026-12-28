import { toApiError } from '../api/errors.js';

const POLL_MS = 5000;

/** While what it shows can still change, a page asks again, unless it is gone. */
export function pollInterval(
  isActive: boolean,
  error: unknown,
  interval = POLL_MS,
): number | false {
  if (!isActive) return false;
  const isRefused = error !== null && ['not_found', 'forbidden'].includes(toApiError(error).kind);
  return isRefused ? false : interval;
}
