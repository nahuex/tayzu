/** What the reads about scorecards have in common. */
import { invalidField, limitExceeded } from '../domain/customization-document.js';
import type { CatalogLimits } from '../domain/limits.js';
import { pgErrorInfo, QUERY_CANCELED_SQLSTATE } from '../persistence/db-errors.js';

/** Runs the queries of a read, and `refuse` when they pass its time. */
export async function withinTime<Result>(
  read: () => Promise<Result>,
  refuse: () => never = tooSlow,
): Promise<Result> {
  try {
    return await read();
  } catch (error) {
    if (pgErrorInfo(error).code !== QUERY_CANCELED_SQLSTATE) throw error;
    return refuse();
  }
}

export function tooSlow(): never {
  return limitExceeded('scorecard.duration', 'The scorecards took too long');
}

export function assertPageSize(pageSize: number, limits: CatalogLimits): void {
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    invalidField('/pageSize', 'Must be a whole number from 1');
  }
  if (pageSize > limits.scorecard.maxPageSize) {
    limitExceeded('scorecard.maxPageSize', 'Page size exceeds the limit');
  }
}
