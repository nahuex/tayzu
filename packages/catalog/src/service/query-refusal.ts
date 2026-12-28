/** The refusal of a search, for its time or for how many run at once (005 design D5). */
import { CatalogError } from '../domain/errors.js';
import { queryRefusalsCounter } from '../telemetry/instruments.js';

export function refuseSearch(reason: 'duration' | 'concurrency', message: string): never {
  queryRefusalsCounter.add(1, { 'tayzu.catalog.query.refusal.reason': reason });
  throw new CatalogError('CATALOG_LIMIT_EXCEEDED', message, {
    details: { limit: `filter.${reason}` },
  });
}
