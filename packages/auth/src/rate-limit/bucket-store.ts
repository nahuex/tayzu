/**
 * Scope-generic bucket store on `002`'s DB-backed atomic rate limiter
 * (task 6.10 of change 043; `auth.rate_limit`, hashed keys, no migration).
 * Windows follow `002`'s store semantics (Resolved decision Q66).
 */
import { drizzleAdapter, type DB } from '@better-auth/drizzle-adapter';
import type { DBAdapter } from 'better-auth/types';

import {
  consumeRateLimitBucket,
  emitRateLimited,
  hashBucketKey,
  type BucketKeyKind,
  type ConsumeResult,
  type RateLimitRuleOptions,
  type RateLimitScope,
} from './pre-auth-rate-limit.js';

export interface RateLimitBucketStoreOptions {
  /** `(await auth.$context).adapter`. */
  readonly adapter: DBAdapter;
  /** The rule of every scope this store accepts; any other scope is refused. */
  readonly rules: Readonly<Partial<Record<RateLimitScope, RateLimitRuleOptions>>>;
}

export interface RateLimitBucketStore {
  /** Records one hit; throws for a scope without a rule, creating no row. */
  consume(bucket: {
    readonly scope: string;
    readonly kind: string;
    readonly value: string;
  }): Promise<ConsumeResult>;
}

export function createRateLimitBucketStore(
  options: RateLimitBucketStoreOptions,
): RateLimitBucketStore {
  const rules = new Map(Object.entries(options.rules));
  return {
    async consume({ scope, kind, value }) {
      const rule = rules.get(scope);
      if (rule === undefined) {
        throw new Error('Unknown rate-limit scope.');
      }
      const key = hashBucketKey(scope as RateLimitScope, kind as BucketKeyKind, value);
      const result = await consumeRateLimitBucket(options.adapter, key, rule);
      if (!result.allowed) {
        emitRateLimited(scope as RateLimitScope);
      }
      return result;
    },
  };
}

/**
 * The store's adapter for a host that builds no Better Auth instance (`048` design D14,
 * Resolved decision Q23): the pre-purge warning job holds `tayzu_auth` for the notice buckets
 * but no `BETTER_AUTH_SECRETS`. It is the adapter `createAuth` configures (Drizzle, schema
 * `auth`, the `rateLimit` table registered by `storage: 'database'`), so both share one
 * `auth.rate_limit` row per bucket. `db` is a Drizzle handle of a `tayzu_auth` pool with
 * `authSchema`.
 */
export function createBucketStoreAdapter(db: DB): DBAdapter {
  return drizzleAdapter(db, { provider: 'pg', schemaName: 'auth' })({
    rateLimit: { enabled: false, storage: 'database' },
  });
}
