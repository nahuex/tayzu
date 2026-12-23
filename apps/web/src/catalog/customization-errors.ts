/**
 * The text of a refused write of a layout or a saved view, by the error's kind and code
 * only, never the server's message. `undefined` when the shell answers (a lost session).
 */
import { distinctErrorCode, toApiError } from '../api/errors.js';

export function layoutErrorKey(error: unknown): string | undefined {
  if (distinctErrorCode(error) === 'CATALOG_VERSION_CONFLICT') return 'table.layout.error.conflict';
  switch (toApiError(error).kind) {
    case 'unauthenticated':
      return undefined;
    case 'forbidden':
      return 'table.layout.error.forbidden';
    case 'rate_limited':
      return 'table.error.rateLimited';
    default:
      return 'table.layout.error.server';
  }
}

export function viewErrorKey(error: unknown): string | undefined {
  switch (distinctErrorCode(error)) {
    case 'CATALOG_ALREADY_EXISTS':
      return 'table.views.error.nameTaken';
    case 'CATALOG_VERSION_CONFLICT':
      return 'table.views.error.conflict';
    case 'CATALOG_LIMIT_EXCEEDED':
      return 'table.views.error.limit';
    case undefined:
      break;
  }
  const failure = toApiError(error);
  switch (failure.kind) {
    case 'unauthenticated':
      return undefined;
    case 'forbidden':
      return 'table.views.error.forbidden';
    case 'not_found':
      return 'table.notice.viewNotFound';
    case 'rate_limited':
      return 'table.error.rateLimited';
    case 'validation':
      return failure.issues.some(({ path }) => path === '/name')
        ? 'table.views.error.invalidName'
        : 'table.views.error.server';
    default:
      return 'table.views.error.server';
  }
}
