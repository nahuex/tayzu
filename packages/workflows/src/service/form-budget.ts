/**
 * How many times a form can be worked out in a minute (010 design, "Limits"). Each replica counts
 * its own: what protects the others is the time of a form, and the runner of each organization.
 */
import { type CatalogContext, limitExceeded } from '@tayzu/catalog/pipeline';

const WINDOW_MS = 60_000;
/** Of each kind. The one that was used the longest ago goes first. */
const MAX_KEYS = 10_000;

export interface FormLimits {
  readonly perCaller: number;
  readonly perTenant: number;
}

export interface FormBudget {
  /** Throws when there is nothing left, and spends nothing. */
  check(ctx: CatalogContext): void;
  /** Spends one, or throws. */
  spend(ctx: CatalogContext): void;
}

interface Window {
  readonly startedAt: number;
  readonly count: number;
}

function createCounter(max: number, now: () => number) {
  const windows = new Map<string, Window>();
  const countOf = (key: string): Window => {
    const window = windows.get(key);
    const isCurrent = window !== undefined && now() - window.startedAt < WINDOW_MS;
    return isCurrent ? window : { startedAt: now(), count: 0 };
  };
  return {
    hasRoom: (key: string) => countOf(key).count < max,
    add(key: string): void {
      const { startedAt, count } = countOf(key);
      windows.delete(key);
      windows.set(key, { startedAt, count: count + 1 });
      const [oldest] = windows.keys();
      if (windows.size > MAX_KEYS && oldest !== undefined) windows.delete(oldest);
    },
  };
}

export function createFormBudget(
  { perCaller, perTenant }: FormLimits = { perCaller: 120, perTenant: 600 },
  now: () => number = Date.now,
): FormBudget {
  const callers = createCounter(perCaller, now);
  const tenants = createCounter(perTenant, now);
  const callerOf = ({ tenantId, actor }: CatalogContext) =>
    JSON.stringify([tenantId, actor.type, actor.id]);

  function check(ctx: CatalogContext): void {
    if (callers.hasRoom(callerOf(ctx)) && tenants.hasRoom(ctx.tenantId)) return;
    limitExceeded('workflows.formsPerMinute', 'Too many forms were asked for in a minute');
  }

  return {
    check,
    spend(ctx) {
      check(ctx);
      callers.add(callerOf(ctx));
      tenants.add(ctx.tenantId);
    },
  };
}
