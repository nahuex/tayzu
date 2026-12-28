/** What the `../scorecards*.int.test.ts` files share (012 design D1 to D4). */
import type { CerbosClient } from '@tayzu/authz';
import type { Pool } from 'pg';

import { isAuthorizationError } from '../../domain/errors.js';
import { createScorecardService } from '../scorecards.js';
import { authz } from './authz-test-helpers.js';
import { refusal as refusalOfCatalog, type Refusal } from './entities-query-helpers.js';

type Json = Record<string, unknown>;

export interface Level {
  readonly title: string;
  readonly color: string;
}

export interface ScorecardItem {
  readonly blueprint: string;
  readonly identifier: string;
  readonly title: string;
  readonly levels: readonly Level[];
  readonly ruleCount: number;
  readonly version: number;
  readonly updatedAt: string;
}

export interface Scorecard {
  readonly blueprint: string;
  readonly identifier: string;
  readonly title: string;
  readonly filter?: unknown;
  readonly levels: readonly Level[];
  readonly rules: readonly unknown[];
  readonly version: number;
  readonly createdAt: string;
  readonly createdBy: { readonly type: string; readonly id: string };
  readonly updatedAt: string;
  readonly updatedBy: { readonly type: string; readonly id: string };
  readonly canUpdate: boolean;
}

export interface ScorecardSummary {
  readonly blueprint: string;
  readonly identifier: string;
  readonly title: string;
  readonly filterCanBeChecked: boolean;
  readonly total: number;
  readonly levels: readonly (Level & { readonly count: number })[];
  readonly rules: readonly {
    readonly identifier: string;
    readonly title: string;
    readonly level: string;
    readonly canBeChecked: boolean;
    readonly passed: number;
  }[];
}

export type RuleResult = 'passed' | 'notPassed' | 'cannotBeChecked';

export interface EntityScorecard {
  readonly scorecard: string;
  readonly title: string;
  readonly filterCanBeChecked: boolean;
  readonly level: string | null;
  readonly levels: readonly Level[];
  readonly rules: readonly {
    readonly identifier: string;
    readonly title: string;
    readonly description?: string;
    readonly level: string;
    readonly result: RuleResult;
  }[];
}

export interface EntityLevels {
  readonly entity: string;
  readonly levels: readonly { readonly scorecard: string; readonly level: string | null }[];
}

/** Method signatures with `unknown` inputs, because the tests also send malformed ones. */
export interface Scorecards {
  list(
    context: unknown,
    input: unknown,
  ): Promise<{
    readonly items: readonly ScorecardItem[];
    readonly cursor?: string;
    readonly canCreate: boolean;
  }>;
  get(context: unknown, input: unknown): Promise<Scorecard>;
  create(context: unknown, input: unknown): Promise<Scorecard>;
  update(context: unknown, input: unknown): Promise<Scorecard>;
  delete(context: unknown, input: unknown): Promise<undefined>;
  summary(context: unknown, input: unknown): Promise<ScorecardSummary>;
  ofEntity(
    context: unknown,
    input: unknown,
  ): Promise<{ readonly items: readonly EntityScorecard[] }>;
  levels(context: unknown, input: unknown): Promise<{ readonly items: readonly EntityLevels[] }>;
}

/** With the real Cerbos, unless `options` has another. */
export function scorecardService(
  options: { readonly pool: Pool } & Partial<Parameters<typeof createScorecardService>[0]>,
): Scorecards {
  return createScorecardService({ authz, ...options });
}

/** All a caller can see of a refused call, also when they may not do it. */
export async function refusal(call: Promise<unknown>): Promise<Refusal> {
  const [result] = await Promise.allSettled([call]);
  if (result.status === 'rejected' && isAuthorizationError(result.reason)) {
    const { code, message } = result.reason;
    return { code, message, paths: [], details: undefined };
  }
  return refusalOfCatalog(call);
}

export const query = (...conditions: readonly unknown[]): Json => ({
  combinator: 'and',
  conditions,
});
export const condition = (property: string, operator: string, value?: unknown): Json =>
  value === undefined ? { property, operator } : { property, operator, value };
export const relation = (name: string, operator: string, value?: unknown): Json =>
  value === undefined ? { relation: name, operator } : { relation: name, operator, value };

/** A rule with these conditions, all of which must be true. */
export const ruleOf = (
  identifier: string,
  level: string,
  ...conditions: readonly unknown[]
): Json => ({ identifier, title: `Rule ${identifier}`, level, query: query(...conditions) });

/** A scorecard of `service` with Port's levels, as `create` takes it. */
export const scorecardOf = (
  identifier: string,
  rules: readonly unknown[],
  overrides: Json = {},
): Json => ({ blueprint: 'service', identifier, title: `Card ${identifier}`, rules, ...overrides });

/** The levels of a scorecard that has none of its own. */
export const PORT_LEVELS: readonly Level[] = [
  { title: 'Basic', color: 'paleBlue' },
  { title: 'Bronze', color: 'bronze' },
  { title: 'Silver', color: 'silver' },
  { title: 'Gold', color: 'gold' },
];

type AnyFunction = (...args: unknown[]) => unknown;
interface CheckRequest {
  readonly resources: readonly {
    readonly resource: { readonly kind: string; readonly attr?: Json };
    readonly actions: readonly string[];
  }[];
}

/**
 * The real Cerbos for a caller who may not `view` a scorecard, and may do the rest: each of those
 * checks is about a scorecard of another tenant.
 */
export const scorecardsHidden: CerbosClient = new Proxy(authz, {
  get(target, name) {
    const value: unknown = Reflect.get(target, name);
    if (typeof value !== 'function') return value;
    const method = (value as AnyFunction).bind(target);
    if (name !== 'checkResources') return method;
    return (request: CheckRequest) =>
      method({
        ...request,
        resources: request.resources.map((entry) => {
          const { resource, actions } = entry;
          if (resource.kind !== 'scorecard' || !actions.includes('view')) return entry;
          return {
            ...entry,
            resource: { ...resource, attr: { ...resource.attr, tenantId: 'another-tenant' } },
          };
        }),
      });
  },
});
