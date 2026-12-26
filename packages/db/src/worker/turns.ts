/**
 * Whose turn is next, in one worker (004 design D7). It is in memory: what is stored of a tenant goes
 * away when it disconnects, and one that connects again would always be the first.
 */

/** The ones before are of so long ago that they count as new. */
const MAX_TENANTS = 1000;

export interface Turns {
  /** The tenants that had a turn, the one of longest ago first. */
  readonly past: () => readonly string[];
  readonly took: (tenantId: string) => void;
}

export function createTurns(): Turns {
  const tenants = new Set<string>();
  return {
    past: () => [...tenants],
    took: (tenantId) => {
      tenants.delete(tenantId);
      tenants.add(tenantId);
      const [oldest] = tenants;
      if (tenants.size > MAX_TENANTS && oldest !== undefined) tenants.delete(oldest);
    },
  };
}
