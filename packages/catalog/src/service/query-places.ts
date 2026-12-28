/**
 * How many searches run at once, for a caller and for a tenant (005 design D5).
 * In memory, so each replica counts its own.
 */
import type { CatalogContext } from '../domain/context.js';

export interface PlaceLimits {
  readonly maxPerCaller: number;
  readonly maxPerTenant: number;
}

/** Takes a place and returns the function that frees it, or `undefined` when there is none. */
export type TakePlace = (ctx: CatalogContext) => (() => void) | undefined;

export function createQueryPlaces({
  maxPerCaller = 3,
  maxPerTenant = 5,
}: Partial<PlaceLimits> = {}): TakePlace {
  const taken = new Map<string, number>();
  const count = (key: string): number => taken.get(key) ?? 0;
  const free = (key: string): void => {
    // Without the entry at zero, the map only holds who is searching now.
    if (count(key) <= 1) taken.delete(key);
    else taken.set(key, count(key) - 1);
  };

  return ({ tenantId, actor }) => {
    const tenant = JSON.stringify([tenantId]);
    const caller = JSON.stringify([tenantId, actor.type, actor.id]);
    if (count(caller) >= maxPerCaller || count(tenant) >= maxPerTenant) return undefined;

    const keys = [tenant, caller];
    for (const key of keys) taken.set(key, count(key) + 1);
    return () => {
      keys.forEach(free);
    };
  };
}
