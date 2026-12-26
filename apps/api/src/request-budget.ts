/**
 * The in-process limit of a public route that has no session to count by: the CSP reports (048 D9)
 * and the webhook of GitHub (004 D6). Each replica counts its own.
 */
import { clientIpKey } from './identity/client-ip-key.js';

/** A per-key budget of requests in a fixed window, over a store of bounded size (D9, Q26). */
export interface RequestBudget {
  /** Spends one request from `key`'s bucket: `true` within the budget, `false` over it. */
  take(key: string): boolean;
  /** How many keys the store holds now; never above `maxEntries`. */
  readonly size: number;
}

export interface RequestBudgetOptions {
  /** Requests per window per key. */
  readonly max: number;
  /** The window, in milliseconds. */
  readonly windowMs: number;
  /** The cap on keys; the least recently used key is evicted past it. */
  readonly maxEntries: number;
}

interface BudgetWindow {
  readonly startedAt: number;
  count: number;
}

/**
 * An in-process LRU of per-key fixed windows (D9: "another store with an explicit cap"). A
 * `Map` keeps insertion order, so re-inserting a key on every `take`, refused or not, makes
 * its first key the least recently used one, which a new key past the cap evicts.
 */
export function createRequestBudget(options: RequestBudgetOptions): RequestBudget {
  const { max, windowMs, maxEntries } = options;
  for (const value of [max, windowMs, maxEntries]) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new RangeError('Request budget options must be positive integers');
    }
  }
  const windows = new Map<string, BudgetWindow>();
  return {
    take(key: string): boolean {
      const now = Date.now();
      const existing = windows.get(key);
      windows.delete(key);
      const current =
        existing !== undefined && now - existing.startedAt < windowMs
          ? existing
          : { startedAt: now, count: 0 };
      windows.set(key, current);
      if (existing === undefined && windows.size > maxEntries) {
        const leastRecentlyUsed = windows.keys().next();
        if (leastRecentlyUsed.done !== true) {
          windows.delete(leastRecentlyUsed.value);
        }
      }
      if (current.count >= max) {
        return false;
      }
      current.count += 1;
      return true;
    },
    get size(): number {
      return windows.size;
    },
  };
}

/** Fails closed: an address that cannot be read has no budget. */
export function withinAddressBudget(budget: RequestBudget, address: string): boolean {
  let key: string;
  try {
    key = clientIpKey(address);
  } catch {
    return false;
  }
  return budget.take(key);
}
