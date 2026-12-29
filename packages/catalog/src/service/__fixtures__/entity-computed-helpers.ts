/**
 * What `../entity-computed.int.test.ts` and `../entity-query-computed.int.test.ts` share (011 tasks 3.3
 * to 3.5): an organization with the properties that Tayzu works out, made through the services.
 */
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { expect } from 'vitest';

import { resolveComputed } from '../../domain/computed-resolve.js';
import type { AuthorizationPrincipal, CatalogContext } from '../../domain/context.js';
import { createBlueprintService, type CreateBlueprintInput } from '../blueprints.js';
import { loadComputedBlueprints } from '../computed-blueprints.js';
import { createEntityService, type EntityService } from '../entities.js';
import { authz } from './authz-test-helpers.js';
import type { TestDb } from './blueprint-test-helpers.js';
import { teamSeeds } from './team-test-helpers.js';

type Json = Record<string, unknown>;

export interface ComputedValue {
  readonly value?: unknown;
  readonly problem?: 'too_large' | 'not_allowed' | 'not_ready' | 'failed';
  readonly stale?: boolean;
}
export interface ComputedOutput {
  readonly items: readonly {
    readonly identifier: string;
    readonly values: Readonly<Record<string, ComputedValue>>;
  }[];
}

/** `entities.computed`, with an `unknown` input because the tests also send malformed ones. */
export const computedOf = (service: EntityService) =>
  service as unknown as {
    computed(context: unknown, input: unknown): Promise<ComputedOutput>;
  };

/** Somebody of the organization, with exactly these grants. */
export const as = (
  tenantId: string,
  principal: AuthorizationPrincipal,
  type: CatalogContext['actor']['type'] = 'user',
): CatalogContext => ({ tenantId, actor: { type, id: 'somebody' }, principal });

export const ADMIN = { roles: ['admin'] };
export const MEMBER = { roles: ['member'] };
/** May view what the team owns, and list nothing. */
export const OF_WEB = { roles: ['viewer'], teams: ['web'] };
/** Not a member: may list the entities of these blueprints only. */
export const moderatorOf = (...moderatedBlueprints: string[]) => ({
  roles: ['viewer'],
  teams: [],
  moderatedBlueprints,
});
export const EVERY_BLUEPRINT = ['domain', 'system', 'service', 'incident'];

const title = 'Title';
const text = { type: 'string', title: { en: title } };
const to = (target: string, many = false) => ({ title: { en: title }, target, many });
const mirror = (path: string) => ({ title, path });
const calculation = (expression: string, rest: Json = {}) => ({
  title,
  type: 'string',
  calculation: expression,
  ...rest,
});

export const NOTES = ['note1', 'note2', 'note3', 'note4', 'note5'];
const notes = <T>(make: (name: string) => T): Record<string, T> =>
  Object.fromEntries(NOTES.map((name) => [name, make(name)]));

const SERVICE = {
  schema: { properties: { tier: text }, required: [] },
  relations: { system: to('system'), systems: to('system', true), ownerTeam: to('_team') },
};
const COUNT = {
  title,
  target: 'incident',
  calculationSpec: { calculationBy: 'entities', func: 'count' },
};

/** In the order in which they can be made: `service` counts what points at it, so it comes twice. */
const DEFINITIONS: readonly Json[] = [
  { identifier: 'domain', schema: { properties: {}, required: [] } },
  {
    identifier: 'system',
    schema: { properties: notes(() => text), required: [] },
    relations: { domain: to('domain'), ownerTeam: to('_team') },
    mirrorProperties: { domainTitle: mirror('domain.$title') },
    calculationProperties: {
      label: calculation('"system " + .identifier'),
      shownDomain: calculation('.properties.domainTitle'),
    },
  },
  { identifier: 'service', ...SERVICE },
  {
    identifier: 'incident',
    schema: { properties: { status: text }, required: [] },
    relations: { service: to('service') },
  },
];
const SERVICE_WITH_COMPUTED: Json = {
  identifier: 'service',
  ...SERVICE,
  mirrorProperties: {
    systemTitle: mirror('system.$title'),
    systemTitles: mirror('systems.$title'),
    domainTitle: mirror('system.domain.$title'),
    systemLabel: mirror('system.label'),
    systemShownDomain: mirror('system.shownDomain'),
    ...notes((name) => mirror(`system.${name}`)),
  },
  calculationProperties: {
    docs: calculation('"https://docs.example.com/" + .identifier', { format: 'url' }),
    shownTitle: calculation('.properties.systemTitle'),
  },
  aggregationProperties: {
    incidents: COUNT,
    openIncidents: {
      ...COUNT,
      query: { combinator: 'and', rules: [{ property: 'status', operator: '=', value: 'OPEN' }] },
    },
  },
};

export interface EntityOfSeed {
  readonly title?: string;
  readonly properties?: Json;
  readonly relations?: Json;
  /** The id of who creates it. */
  readonly by?: string;
}
export type Seed = Partial<
  Record<'domain' | 'system' | 'service' | 'incident', Record<string, EntityOfSeed>>
>;

export function computedSeeds(app: TestDb, owner: TestDb) {
  const pool = app.$client;
  const blueprints = createBlueprintService({ pool, authz });
  const entities = createEntityService({ pool, authz });

  return {
    /** A new tenant with the teams `web` and `payments`, the blueprints and these entities. */
    async organization(seed: Seed): Promise<string> {
      const tenantId = await teamSeeds(pool, owner).newTenant('web', 'payments');
      const admin = as(tenantId, ADMIN);
      const named = (definition: Json) =>
        ({ title: { en: title }, ...definition }) as unknown as CreateBlueprintInput;
      for (const definition of DEFINITIONS) await blueprints.create(admin, named(definition));
      await blueprints.update(admin, named(SERVICE_WITH_COMPUTED));

      for (const blueprint of ['domain', 'system', 'service', 'incident'] as const) {
        for (const [identifier, entity] of Object.entries(seed[blueprint] ?? {})) {
          const { properties = {}, relations = {}, by = 'seed' } = entity;
          await entities.create(
            { ...admin, actor: { type: 'user', id: by } },
            {
              blueprint,
              identifier,
              title: entity.title ?? identifier,
              spec: { properties, relations },
            },
          );
        }
      }
      return tenantId;
    },

    /** Changes an entity, so it gets a new version. */
    async change(tenantId: string, blueprint: string, identifier: string, change: EntityOfSeed) {
      const { properties = {}, relations = {} } = change;
      await entities.upsert(as(tenantId, ADMIN), {
        blueprint,
        identifier,
        title: change.title ?? identifier,
        mode: 'merge',
        spec: { properties, relations },
      });
    },

    /** What the worker stores for the version of now, with the definitions of now or with `basis`. */
    async storeCalculations(
      tenantId: string,
      blueprint: 'system' | 'service',
      identifier: string,
      results: Record<string, { value: unknown } | { problem: string }>,
      basis?: string,
    ): Promise<void> {
      const all = await loadComputedBlueprints(drizzle(owner.$client), tenantId);
      const own = all.get(blueprint);
      if (own === undefined) throw new Error('precondition: the blueprint exists');
      const plan = resolveComputed(own, (name) => all.get(name), new Date()).get(
        blueprint === 'system' ? 'label' : 'docs',
      );
      if (plan?.kind !== 'calculation') throw new Error('precondition: it is a calculation');
      const { rowCount } = await owner.execute(sql`
        insert into catalog_entity_calculation
          (tenant_id, entity_id, entity_version, basis, results, computed_at)
        select e.tenant_id, e.id, e.version, ${basis ?? plan.storedBasis},
          ${JSON.stringify(results)}::jsonb, now()
        from catalog_entity e
        join catalog_blueprint b on b.tenant_id = e.tenant_id and b.id = e.blueprint_id
        where e.tenant_id = ${tenantId} and b.identifier = ${blueprint}
          and e.identifier = ${identifier}`);
      expect(rowCount, 'precondition: one row stored').toBe(1);
    },
  };
}
