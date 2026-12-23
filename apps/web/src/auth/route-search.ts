/**
 * Reading an authentication page's validated route search (design D15 and Q71, Q73), and
 * leaving the page for its `returnTo`.
 */
import type { RouterHistory } from '@tanstack/react-router';

import { returnFilter } from '../app/filter-hash.js';
import { safeReturnPath } from '../lib/return-path.js';

/**
 * One own field of the route's search. The search is read as `unknown` (the hook is typed
 * `any` inside the tree the router type comes from), so each field is checked again.
 */
export function searchField(search: unknown, key: string): unknown {
  return typeof search === 'object' && search !== null && Object.hasOwn(search, key)
    ? (search as Record<string, unknown>)[key]
    : undefined;
}

/** The route's `returnTo`, failing closed on `/`. */
export function returnToOf(search: unknown): string {
  return safeReturnPath(searchField(search, 'returnTo'));
}

/** Goes to `returnTo`, with the table's filter that the page kept after its `#` (005 D7). */
export function leaveFor(history: RouterHistory, returnTo: string): void {
  const filter = returnFilter(returnTo, history.location.hash);
  history.push(filter === '' ? returnTo : `${returnTo}#${filter}`);
}
