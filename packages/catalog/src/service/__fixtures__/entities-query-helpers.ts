/** The pool, the Cerbos client and the callers of the `../entities-query*.int.test.ts` files. */
import type { CerbosClient } from '@tayzu/authz';
import type { Pool, PoolClient } from 'pg';

import type { CatalogContext } from '../../domain/context.js';
import { isCatalogError } from '../../domain/errors.js';
import { authz } from './authz-test-helpers.js';

export const and = (...rules: unknown[]) => ({ combinator: 'and', rules });
export const or = (...rules: unknown[]) => ({ combinator: 'or', rules });
export const rule = (property: string, operator: string, value?: unknown) =>
  value === undefined ? { property, operator } : { property, operator, value };

/** A filter that every entity of the seed matches. */
export const EVERY_ENTITY = and(rule('$identifier', '!=', 'no-such-entity'));

export interface Statement {
  readonly text: string;
  readonly values: readonly unknown[];
}

export interface PoolHooks {
  /** Before a connection is taken. */
  readonly connect?: () => Promise<void> | void;
  /** Before a statement is sent, on the connection that sends it. */
  readonly statement?: (statement: Statement, client: PoolClient) => Promise<unknown> | undefined;
}

type AnyFunction = (...args: unknown[]) => unknown;

/** `target`, with some of its methods replaced. */
function withMethods<T extends object>(target: T, methods: Record<string, AnyFunction>): T {
  return new Proxy(target, {
    get(object, name) {
      if (typeof name === 'string' && Object.hasOwn(methods, name)) return methods[name];
      const value: unknown = Reflect.get(object, name);
      return typeof value === 'function' ? (value as AnyFunction).bind(object) : value;
    },
  });
}

/** The real pool, which counts the connections taken, records the statements and calls `hooks`. */
export function observedPool(real: Pool, hooks: PoolHooks = {}) {
  const statements: Statement[] = [];
  const counts = { connections: 0 };
  const pool = withMethods(real, {
    connect: async () => {
      counts.connections += 1;
      await hooks.connect?.();
      const client = await real.connect();
      return withMethods(client, {
        query: async (...args) => {
          const config = args[0] as string | { text: string; values?: unknown[] };
          const text = typeof config === 'string' ? config : config.text;
          const own = typeof config === 'string' ? undefined : config.values;
          const statement = { text, values: (args[1] as unknown[] | undefined) ?? own ?? [] };
          statements.push(statement);
          await hooks.statement?.(statement, client);
          return (client.query as AnyFunction).apply(client, args);
        },
      });
    },
  });
  return { pool, statements, counts };
}

/** The statement that reads the page: the only one on `catalog_entity` with an order and a limit. */
export const isPage = ({ text }: Statement): boolean =>
  /\bfrom\s+"?catalog_entity"?\s/i.test(text) &&
  /\border by\b/i.test(text) &&
  /\blimit\b/i.test(text);

/** A duck-typed `PlanResources` answer. */
export type FakePlan = { readonly kind: string; readonly condition?: unknown };

export const DENIED: FakePlan = { kind: 'KIND_ALWAYS_DENIED' };

/** The plan of a caller who may list only what `userId` created. */
export const createdByPlan = (userId: string): FakePlan => ({
  kind: 'KIND_CONDITIONAL',
  condition: {
    operator: 'eq',
    operands: [{ name: 'request.resource.attr.createdBy' }, { value: userId }],
  },
});

/** The real Cerbos client, which records its requests; `plan` answers instead of the real plan. */
export function observedAuthz(plan?: () => FakePlan) {
  const plans: unknown[] = [];
  const checks: unknown[] = [];
  const client: CerbosClient = withMethods(authz, {
    planResources: async (request) => {
      plans.push(request);
      if (plan === undefined)
        return await (authz.planResources as AnyFunction).call(authz, request);
      return { cerbosCallId: 'test', requestId: 'test', validationErrors: [], ...plan() };
    },
    checkResources: (request) => {
      checks.push(request);
      return (authz.checkResources as AnyFunction).call(authz, request);
    },
  });
  return { client, plans, checks };
}

export interface CallerOptions {
  readonly type?: CatalogContext['actor']['type'];
  readonly id?: string;
  readonly teams?: string[];
  readonly userIdentifier?: string;
}

/** An administrator of the tenant, so the real plan lets them list everything. */
export function callerOf(tenantId: string, options: CallerOptions = {}): CatalogContext {
  const { type = 'user', id = 'caller', ...principal } = options;
  return { tenantId, actor: { type, id }, principal: { roles: ['admin'], ...principal } };
}

export interface Refusal {
  readonly code: string;
  readonly message: string;
  readonly paths: readonly string[];
  readonly details: unknown;
}

/** All a caller can see of a refused call. */
export async function refusal(call: Promise<unknown>): Promise<Refusal> {
  const error: unknown = await call.then(
    () => new Error('the call was not refused'),
    (thrown: unknown) => thrown,
  );
  if (!isCatalogError(error)) throw error;
  const { code, message, issues, details } = error;
  return { code, message, paths: (issues ?? []).map(({ path }) => path), details };
}

/** A promise that is resolved by `open`. */
export function gate() {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return {
    opened,
    open: () => {
      open();
    },
  };
}
