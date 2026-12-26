/**
 * The text of a failure on the teams, the integrations and the workflows pages, by its kind and
 * code only, never the server's message: a key below the texts of the page.
 */
import { distinctErrorCode, toApiError, type DistinctErrorCode } from '../api/errors.js';

export interface FailureKeys {
  /** Any failure with no text of its own. */
  readonly server: string;
  readonly limit?: string;
  readonly conflict?: string;
  readonly validation?: string;
  readonly notFound?: string;
  /** The texts of codes that only this page tells apart. */
  readonly codes?: Readonly<Partial<Record<DistinctErrorCode, string>>>;
}

/** `undefined` when there is nothing to say: a cancelled step-up, or a lost session. */
export function failureKey(error: unknown, keys: FailureKeys): string | undefined {
  const code = distinctErrorCode(error);
  const ownKey = code && keys.codes?.[code];
  if (ownKey !== undefined) return ownKey;
  switch (code) {
    case 'CATALOG_LIMIT_EXCEEDED':
      return keys.limit ?? keys.server;
    case 'CATALOG_VERSION_CONFLICT':
      return keys.conflict ?? 'error.busy';
    case 'INTEGRATION_NOT_AVAILABLE':
      return 'notAvailable';
    default:
      break;
  }
  switch (toApiError(error).kind) {
    case 'unauthenticated':
    case 'step_up_required':
      return undefined;
    case 'forbidden':
      return 'error.forbidden';
    case 'rate_limited':
      return 'error.rateLimited';
    case 'not_found':
      return keys.notFound ?? 'error.notFound';
    case 'validation':
      return keys.validation ?? keys.server;
    default:
      return keys.server;
  }
}
