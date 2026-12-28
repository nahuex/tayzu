/** What `../scorecard-groups.int.test.ts` and `../scorecard-of-group.int.test.ts` share (013 design D4). */
import type { CerbosClient } from '@tayzu/authz';
import type { Pool } from 'pg';

import type { CatalogContext } from '../../domain/context.js';
import { seedCatalog } from '../../persistence/__fixtures__/filter-seed.js';
import { createBlueprintService } from '../blueprints.js';
import { createEntityService } from '../entities.js';
import { createScorecardGroupService } from '../scorecard-groups.js';
import { authz } from './authz-test-helpers.js';
import type { TestDb } from './blueprint-test-helpers.js';
import { callerOf } from './entities-query-helpers.js';
import { condition, ruleOf, type Level } from './scorecard-helpers.js';

type Json = Record<string, unknown>;

interface Author {
  readonly type: string;
  readonly id: string;
}

export interface Group {
  readonly identifier: string;
  readonly title: string;
  readonly levels: readonly Level[];
  readonly blueprints?: readonly string[];
  readonly rules?: readonly unknown[];
  readonly filters?: Readonly<Record<string, unknown>>;
  readonly scorecards?: Readonly<Record<string, unknown>>;
  readonly members: readonly { readonly blueprint: string; readonly scorecard: string }[];
  readonly version: number;
  readonly createdAt: string;
  readonly createdBy: Author;
  readonly updatedAt: string;
  readonly updatedBy: Author;
  readonly canUpdate: boolean;
}

export interface GroupItem {
  readonly identifier: string;
  readonly title: string;
  readonly levels: readonly Level[];
  readonly blueprints: readonly string[];
  readonly version: number;
  readonly updatedAt: string;
}

/** Method signatures with `unknown` inputs, because the tests also send malformed ones. */
export interface Groups {
  list(
    context: unknown,
    input: unknown,
  ): Promise<{ readonly items: readonly GroupItem[]; readonly canCreate: boolean }>;
  get(context: unknown, input: unknown): Promise<Group>;
  create(context: unknown, input: unknown): Promise<Group>;
  update(context: unknown, input: unknown): Promise<Group>;
  delete(context: unknown, input: unknown): Promise<undefined>;
}

/** With the real Cerbos, unless `options` has another. */
export function groupService(options: {
  readonly pool: Pool;
  readonly authz?: CerbosClient;
}): Groups {
  return createScorecardGroupService({ authz, ...options });
}

export const LEVELS: readonly Level[] = [
  { title: 'Basic', color: 'paleBlue' },
  { title: 'Bronze', color: 'bronze' },
];
/** Both `service` and `library` have the property. */
export const HAS_OWNER = ruleOf('has-owner', 'Bronze', condition('owner', 'isNotEmpty'));
/** Only `service` has the property. */
export const HAS_TIER = ruleOf('has-tier', 'Bronze', condition('tier', 'isNotEmpty'));

const HEAD = { identifier: 'readiness', title: 'Readiness', levels: LEVELS };

/** The group `readiness`, with the same rules for `service` and `library`. */
export const sharedGroup = (overrides: Json = {}): Json => ({
  ...HEAD,
  blueprints: ['service', 'library'],
  rules: [HAS_OWNER],
  ...overrides,
});
/** The group `readiness`, with the rules of each blueprint. */
export const ownGroup = (scorecards: Json, overrides: Json = {}): Json => ({
  ...HEAD,
  scorecards,
  ...overrides,
});

/**
 * The administrator of a new tenant, with `service` and `library`. The service `api` and the
 * library `ui` have an owner, and the library `bare` has none.
 */
export async function newGroupTenant(
  { owner, pool }: { readonly owner: TestDb; readonly pool: Pool },
  { withLibraries = true } = {},
): Promise<CatalogContext> {
  const { tenantId } = await seedCatalog(owner, {
    service: { api: { spec: { owner: 'ana', tier: 'critical' } } },
  });
  const admin = callerOf(tenantId);
  await createBlueprintService({ pool, authz }).create(admin, {
    identifier: 'library',
    title: { en: 'Library' },
    schema: { properties: { owner: { type: 'string', title: { en: 'Owner' } } }, required: [] },
    relations: {},
  });
  if (withLibraries) {
    const entities = createEntityService({ pool, authz });
    for (const [identifier, properties] of [
      ['ui', { owner: 'ana' }],
      ['bare', {}],
    ] as const) {
      await entities.create(admin, {
        blueprint: 'library',
        identifier,
        title: identifier,
        spec: { properties, relations: {} },
      });
    }
  }
  return admin;
}

/** Another caller of the same tenant. */
export const callerWith = (
  admin: CatalogContext,
  principal: NonNullable<CatalogContext['principal']>,
  type: CatalogContext['actor']['type'] = 'user',
): CatalogContext => ({ ...admin, actor: { type, id: 'another' }, principal });
