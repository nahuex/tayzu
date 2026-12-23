/**
 * The text of a refused write of a layout or a saved view, by the error's kind and code
 * only, never the server's message. `undefined` when the shell answers (a lost session).
 */
import { distinctErrorCode, exceededLimit, toApiError } from '../api/errors.js';

type ErrorKey = (error: unknown) => string | undefined;

/** The table and the entity page edit the same layout, each with its own texts. */
function layoutErrorKeys(
  keys: Readonly<Record<'conflict' | 'forbidden' | 'rateLimited' | 'server', string>>,
): ErrorKey {
  return (error) => {
    if (distinctErrorCode(error) === 'CATALOG_VERSION_CONFLICT') return keys.conflict;
    switch (toApiError(error).kind) {
      case 'unauthenticated':
        return undefined;
      case 'forbidden':
        return keys.forbidden;
      case 'rate_limited':
        return keys.rateLimited;
      default:
        return keys.server;
    }
  };
}

export const layoutErrorKey = layoutErrorKeys({
  conflict: 'table.layout.error.conflict',
  forbidden: 'table.layout.error.forbidden',
  rateLimited: 'table.error.rateLimited',
  server: 'table.layout.error.server',
});

export const entityLayoutErrorKey = layoutErrorKeys({
  conflict: 'entity.layout.conflict',
  forbidden: 'entity.layout.error.forbidden',
  rateLimited: 'entity.error.rateLimited',
  server: 'entity.layout.error.server',
});

export function viewErrorKey(error: unknown): string | undefined {
  switch (distinctErrorCode(error)) {
    case 'CATALOG_ALREADY_EXISTS':
      return 'table.views.error.nameTaken';
    case 'CATALOG_VERSION_CONFLICT':
      return 'table.views.error.conflict';
    case 'CATALOG_LIMIT_EXCEEDED':
      return exceededLimit(error)?.startsWith('filter.') === true
        ? 'table.filter.limit.other'
        : 'table.views.error.limit';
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
      if (failure.issues.some(({ path }) => /^\/config\/filter(\/|$)/.test(path))) {
        return 'table.filter.save.invalid';
      }
      return failure.issues.some(({ path }) => path === '/name')
        ? 'table.views.error.invalidName'
        : 'table.views.error.server';
    default:
      return 'table.views.error.server';
  }
}
