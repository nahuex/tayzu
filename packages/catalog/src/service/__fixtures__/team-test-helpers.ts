/**
 * Helpers for the integration tests of teams and membership (053 tasks 4.2 to 5.3).
 *
 * `beforeCheckout` is how the races are made deterministic. Every step an operation takes on the
 * database starts by taking a connection of its pool, and between two steps it holds none
 * (design D2). So a change that lands just before the nth checkout lands at a known point, and
 * trying every n covers every point where another transaction can come in between.
 */
import { randomUUID } from 'node:crypto';

import type { CerbosClient } from '@tayzu/authz';
import { sql } from 'drizzle-orm';
import type { Pool } from 'pg';

import { createEntityService, type EntityOutput, type EntityService } from '../entities.js';
import { bootstrapSystemBlueprints } from '../system-blueprints.js';
import { authz } from './authz-test-helpers.js';
import { randomTenantId, type TestDb } from './blueprint-test-helpers.js';

/** `unknown` inputs, because the tests also send malformed ones. */
export interface Teams {
  create(context: unknown, input: unknown): Promise<EntityOutput>;
  update(context: unknown, input: unknown): Promise<EntityOutput>;
  addMember(context: unknown, input: unknown): Promise<{ readonly changed: boolean }>;
  removeMember(context: unknown, input: unknown): Promise<{ readonly changed: boolean }>;
}

export type PersonStatus = 'Staged' | 'Invited' | 'Active' | 'Disabled';

export interface CallerContext {
  readonly tenantId: string;
  readonly actor: { readonly type: string; readonly id: string };
  readonly principal: { readonly roles: readonly string[] };
}

export function caller(tenantId: string, role: 'admin' | 'member'): CallerContext {
  return {
    tenantId,
    actor: { type: 'user', id: `u-${randomUUID()}` },
    principal: { roles: [role] },
  };
}

/** The only actor that may write `_team` and `_user`. */
export function system(tenantId: string): CallerContext {
  return { tenantId, actor: { type: 'system', id: 'seed' }, principal: { roles: ['admin'] } };
}

/** All a caller can see of an answer, as plain data to compare. */
export async function answer(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  return promise.then(
    () => ({ code: 'ok' }),
    (error: unknown) => {
      const { name, code, message, details, issues } = error as Record<string, unknown>;
      return { name, code, message, details, issues };
    },
  );
}

export interface PersonOptions {
  readonly status?: PersonStatus;
  readonly accountKind?: 'standard' | 'service';
  readonly teams?: readonly string[];
}

export interface StoredPerson {
  readonly status: unknown;
  readonly teams: readonly string[];
  readonly version: number;
}

/** Seeds and reads what is stored, with no use of the module under test. */
export function teamSeeds(pool: Pool, ownerDb: TestDb) {
  const entities: EntityService = createEntityService({ pool, authz });

  const read = async (tenantId: string, blueprint: string, identifier: string) =>
    entities.get(system(tenantId), { blueprint, identifier }).catch((error: unknown) => {
      if ((error as { code?: unknown }).code === 'CATALOG_NOT_FOUND') return null;
      throw error;
    });

  return {
    entities,

    async newTenant(...teams: string[]): Promise<string> {
      const tenantId = randomTenantId();
      await bootstrapSystemBlueprints({ pool, authz }, tenantId);
      for (const team of teams) await this.seedTeam(tenantId, team);
      return tenantId;
    },

    async seedTeam(tenantId: string, identifier: string): Promise<void> {
      await entities.create(system(tenantId), {
        blueprint: '_team',
        identifier,
        title: `Team ${identifier}`,
      });
    },

    /** Returns the identifier, which is an email. */
    async seedPerson(tenantId: string, options: PersonOptions = {}): Promise<string> {
      const { status = 'Active', accountKind = 'standard', teams } = options;
      const identifier = `p-${randomUUID()}@example.test`;
      await entities.create(system(tenantId), {
        blueprint: '_user',
        identifier,
        title: 'Some Person',
        spec: { properties: { status, accountKind }, ...(teams && { relations: { teams } }) },
      });
      return identifier;
    },

    async setStatus(tenantId: string, person: string, status: PersonStatus): Promise<void> {
      await entities.upsert(system(tenantId), {
        blueprint: '_user',
        identifier: person,
        title: 'Some Person',
        mode: 'merge',
        spec: { properties: { status } },
      });
    },

    async deleteEntity(tenantId: string, blueprint: string, identifier: string): Promise<void> {
      await entities.delete(system(tenantId), { blueprint, identifier });
    },

    storedTeam: (tenantId: string, identifier: string) => read(tenantId, '_team', identifier),

    async storedPerson(tenantId: string, person: string): Promise<StoredPerson | null> {
      const entity = await read(tenantId, '_user', person);
      if (entity === null) return null;
      const teams = entity.spec.relations['teams'] ?? [];
      return {
        status: entity.spec.properties['status'],
        teams: typeof teams === 'string' ? [teams] : [...teams].sort(),
        version: entity.version,
      };
    },

    /** Who the last change of an entity is attributed to. */
    async lastChange(tenantId: string, identifier: string): Promise<unknown> {
      const { rows } = await ownerDb.execute(sql`
        select actor_type, on_behalf_of_type, on_behalf_of_id from catalog_change_event
        where tenant_id = ${tenantId} and resource_identifier = ${identifier}
        order by seq desc limit 1
      `);
      return rows[0];
    },
  };
}

/** The real pool, with `hook(n)` awaited before its nth connection is taken. */
export function beforeCheckout(pool: Pool, hook: (n: number) => Promise<void>): Pool {
  let checkouts = 0;
  return new Proxy(pool, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      const method = value as (...args: unknown[]) => unknown;
      if (prop !== 'connect' && prop !== 'query') return method.bind(target);
      return async (...args: unknown[]) => {
        checkouts += 1;
        await hook(checkouts);
        return method.apply(target, args);
      };
    },
  });
}

export interface CheckRequest {
  readonly resources: readonly {
    readonly resource: { readonly kind: string; readonly id: string };
    readonly actions: readonly string[];
  }[];
}

/** The real Cerbos client, with `hook` awaited after each decision and before the caller gets it. */
export function afterDecision(hook: (request: CheckRequest) => Promise<void> | void): CerbosClient {
  return new Proxy(authz, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      const method = value as (...args: unknown[]) => unknown;
      if (prop !== 'checkResources') return method.bind(target);
      return async (request: CheckRequest) => {
        const decision = await (method.call(target, request) as Promise<unknown>);
        await hook(request);
        return decision;
      };
    },
  });
}
