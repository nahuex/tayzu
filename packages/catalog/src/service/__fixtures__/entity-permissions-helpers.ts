/**
 * What `../entity-permissions.int.test.ts` and `../entity-permissions-locks.int.test.ts` share (014 design
 * D1 to D3). The permissions are written straight into their table, so that these tests need no other
 * service.
 */
import type { CerbosClient } from '@tayzu/authz';
import { runMigrations } from '@tayzu/db';
import type { PoolClient } from 'pg';

import type { AuthorizationPrincipal, CatalogContext } from '../../domain/context.js';
import { createBlueprintService } from '../blueprints.js';
import {
  createEntityService,
  type EntityOutput,
  type EntityService,
  type UpsertEntityMode,
} from '../entities.js';
import { bootstrapSystemBlueprints } from '../system-blueprints.js';
import { authz } from './authz-test-helpers.js';
import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  randomTenantId,
} from './blueprint-test-helpers.js';

type Json = Record<string, unknown>;
type Actor = CatalogContext['actor'];

export const ADMIN: AuthorizationPrincipal = { roles: ['admin'] };
/** Everybody who is not named has this role. */
export const memberOf = (...teams: string[]): AuthorizationPrincipal => ({
  roles: ['member'],
  teams,
});
export const personWith = (email: string, ...teams: string[]): AuthorizationPrincipal => ({
  ...memberOf(...teams),
  userIdentifier: email,
});
export const MODERATOR: AuthorizationPrincipal = {
  roles: ['member'],
  teams: [],
  moderatedBlueprints: ['service'],
};

export const ANA = 'ana@example.com';

const title = { en: 'Title' };
const text = { type: 'string', title };

/** The teams, and what a relation can point to. */
const TEAMS = ['alpha', 'beta', 'platform'];
const PLACES = ['prod', 'staging', 'dev'];

const PROPERTIES = {
  tier: text,
  oncall: text,
  note: text,
  channel: { ...text, default: 'general' },
  settings: { type: 'object', title },
  locked: { type: 'boolean', title },
};
const RELATIONS = {
  ownerTeam: { title, target: '_team' },
  environment: { title, target: 'environment' },
  fallback: { title, target: 'environment' },
};

/** What a call answered. `fields` is only of a refusal. */
export interface Outcome {
  readonly code: unknown;
  readonly fields?: unknown;
}
export const DONE: Outcome = { code: 'ok' };
/** Refused because of these values, or as a whole when there are none. */
export const refusedFor = (...fields: string[]): Outcome => ({ code: 'AUTH_FORBIDDEN', fields });
export const REFUSED = refusedFor();

export async function outcomeOf(call: Promise<unknown>): Promise<Outcome> {
  return call.then(
    () => DONE,
    (error: unknown) => {
      const { code, fields } = error as { code?: unknown; fields?: unknown };
      return { code, ...(fields !== undefined && { fields }) };
    },
  );
}

export interface Parts {
  readonly title?: string;
  readonly icon?: string;
  readonly properties?: Json;
  readonly relations?: Json;
}

export interface TenantOptions {
  readonly permissions?: unknown;
  /** Besides the ones that every service has. */
  readonly properties?: Json;
  readonly relations?: Json;
}

export async function openPermissionsWorld() {
  const app = connect(databaseUrl()).$client;
  const owner = connectAsOwner(databaseUrl()).$client;
  await runMigrations(owner);
  const blueprints = createBlueprintService({ pool: app, authz });
  const entities = createEntityService({ pool: app, authz });

  /** Saves the permissions of a blueprint, over the ones that it has. */
  async function permit(
    on: Pick<PoolClient, 'query'>,
    tenantId: string,
    permissions: unknown,
    blueprint = 'service',
  ): Promise<void> {
    const { rowCount } = await on.query(
      `insert into catalog_blueprint_permissions
         (tenant_id, blueprint_id, permissions, version, updated_at, updated_by_type, updated_by_id)
       select tenant_id, id, $3::jsonb, 1, now(), 'user', 'admin-1'
         from catalog_blueprint where tenant_id = $1 and identifier = $2
       on conflict (tenant_id, blueprint_id) do update
         set permissions = excluded.permissions,
             version = catalog_blueprint_permissions.version + 1`,
      [tenantId, blueprint, JSON.stringify(permissions)],
    );
    if (rowCount !== 1) throw new Error('there is no such blueprint');
  }

  /** The blueprints `service` and `environment`, with the teams and the environments. */
  async function tenant({ permissions, properties = {}, relations = {} }: TenantOptions = {}) {
    const tenantId = randomTenantId();
    await bootstrapSystemBlueprints({ pool: app, authz }, tenantId);
    const as = (principal: AuthorizationPrincipal, actor: Partial<Actor> = {}): CatalogContext => ({
      tenantId,
      actor: { type: 'user', id: 'somebody', ...actor },
      principal,
    });
    const admin = as(ADMIN, { id: 'admin-1' });
    const system = as(ADMIN, { type: 'system', id: 'seed' });
    for (const team of TEAMS) {
      await entities.create(system, { blueprint: '_team', identifier: team, title: team });
    }
    await blueprints.create(admin, {
      identifier: 'environment',
      title,
      schema: { properties: {} },
    });
    for (const place of PLACES) {
      await entities.create(admin, { blueprint: 'environment', identifier: place, title: place });
    }
    await blueprints.create(admin, {
      identifier: 'service',
      title,
      schema: { properties: { ...PROPERTIES, ...properties } },
      statusSchema: { properties: { health: text } },
      relations: { ...RELATIONS, ...relations },
    });
    if (permissions !== undefined) await permit(owner, tenantId, permissions);

    const parts = ({ title: name, icon, properties: own, relations }: Parts) => ({
      title: name ?? 'Stored',
      ...(icon !== undefined && { icon }),
      spec: { properties: own ?? {}, relations: relations ?? {} },
    });
    const through = (service: EntityService) => ({
      create: (by: CatalogContext, identifier: string, own: Parts = {}) =>
        outcomeOf(service.create(by, { blueprint: 'service', identifier, ...parts(own) })),
      /** An upsert, with the title that is stored if there is no other. */
      change: (
        by: CatalogContext,
        identifier: string,
        own: Parts = {},
        mode: UpsertEntityMode = 'merge',
      ) => outcomeOf(service.upsert(by, { blueprint: 'service', identifier, mode, ...parts(own) })),
      observe: (
        by: CatalogContext,
        identifier: string,
        { properties: own = { health: 'good' }, relations = {} }: Parts = {},
      ) =>
        outcomeOf(
          service.writeStatus(by, {
            blueprint: 'service',
            identifier,
            properties: own,
            relations,
            observedGeneration: 1,
            source: 'probe',
          }),
        ),
      remove: (by: CatalogContext, identifier: string) =>
        outcomeOf(service.delete(by, { blueprint: 'service', identifier })),
      /** Deletes an environment, and takes it out of the services. */
      removePlace: (by: CatalogContext, identifier: string) =>
        outcomeOf(
          service.delete(by, { blueprint: 'environment', identifier, detachReferences: true }),
        ),
    });

    return {
      tenantId,
      admin,
      as,
      ...through(entities),
      through,
      permit: (document: unknown, blueprint?: string) =>
        permit(owner, tenantId, document, blueprint),
      /** A service that is there before the test. Its creator is an administrator, or `createdBy`. */
      put: async (identifier: string, own: Parts = {}, createdBy = 'admin-1'): Promise<void> => {
        await entities.create(as(ADMIN, { id: createdBy }), {
          blueprint: 'service',
          identifier,
          ...parts(own),
        });
      },
      stored: async (identifier: string, blueprint = 'service'): Promise<EntityOutput | null> =>
        entities.get(admin, { blueprint, identifier }).catch((error: unknown) => {
          if ((error as { code?: unknown }).code === 'CATALOG_NOT_FOUND') return null;
          throw error;
        }),
    };
  }

  return {
    app,
    owner,
    entities,
    permit,
    tenant,
    end: async () => {
      await endQuietly(app);
      await endQuietly(owner);
    },
  };
}

export type PermissionsWorld = Awaited<ReturnType<typeof openPermissionsWorld>>;
export type PermissionsTenant = Awaited<ReturnType<PermissionsWorld['tenant']>>;

type CheckRequest = Parameters<CerbosClient['checkResources']>[0];
type CheckAnswer = Awaited<ReturnType<CerbosClient['checkResources']>>;

/** The real Cerbos, that keeps what it is asked, and whose answers go through `answer`. */
export function observedAuthz(
  answer: (request: CheckRequest, real: CheckAnswer) => CheckAnswer = (_request, real) => real,
) {
  const requests: CheckRequest[] = [];
  const observed = new Proxy(authz, {
    get: (target, name) =>
      name === 'checkResources'
        ? async (request: CheckRequest) => {
            requests.push(request);
            return answer(request, await target.checkResources(request));
          }
        : (Reflect.get(target, name) as unknown),
  });
  return { authz: observed, requests };
}
