/**
 * `entities.query`: a page of the entities of a blueprint that match a filter
 * (005 design D3 to D6). It is the page of `entities.list` with one more
 * condition, a shorter time limit and a cap on the searches at once.
 */
import type { CerbosClient } from '@tayzu/authz';
import { trace } from '@opentelemetry/api';
import type { SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import type { CatalogContext } from '../domain/context.js';
import { CatalogError, isCatalogError } from '../domain/errors.js';
import {
  countFilterRules,
  parseFilter,
  resolveFilter,
  type Filter,
  type FilterBlueprint,
  type FilterPropertySchema,
  type FilterRule,
} from '../domain/filter.js';
import type { CatalogLimits } from '../domain/limits.js';
import {
  selectBlueprintRelationTargets,
  selectBlueprintRow,
} from '../persistence/blueprints-repository.js';
import { pgErrorInfo, QUERY_CANCELED_SQLSTATE } from '../persistence/db-errors.js';
import type { EntityRepositoryTx } from '../persistence/entities-repository.js';
import { compileFilter } from '../persistence/filter-sql.js';
import { queryRefusalsCounter } from '../telemetry/instruments.js';
import type { ListEntitiesOutput } from './entities.js';
import {
  parsePageRequest,
  readEntityPage,
  recordPageRequest,
  type PageInput,
  type PageRequest,
  type PageScope,
} from './entity-page.js';
import { defineCatalogOperation, PLAN_AUTHORIZED } from './pipeline.js';
import { createQueryPlaces } from './query-places.js';

export interface QueryEntitiesInput extends PageInput {
  /** The filter, untrusted. Without it, the page is the one of the list. */
  readonly query?: unknown;
  /** An IANA name, for the periods of the filter. UTC without it. */
  readonly timeZone?: string;
}

export interface EntityQueryOptions {
  readonly statementTimeoutMs?: number;
  /** Searches at once in this service instance. */
  readonly maxPerCaller?: number;
  readonly maxPerTenant?: number;
}

const TIME_ZONE_PATH = '/timeZone';

function refuse(reason: 'duration' | 'concurrency', message: string): never {
  queryRefusalsCounter.add(1, { 'tayzu.catalog.query.refusal.reason': reason });
  throw new CatalogError('CATALOG_LIMIT_EXCEEDED', message, {
    details: { limit: `filter.${reason}` },
  });
}

/** The filter modules give paths from the filter; the caller needs them from the input. */
function withInputPaths<T>(check: () => T): T {
  try {
    return check();
  } catch (error) {
    if (!isCatalogError(error) || error.issues === undefined) throw error;
    const { code, message, details } = error;
    const issues = error.issues.map((issue) =>
      issue.path === TIME_ZONE_PATH ? issue : { ...issue, path: `/query${issue.path}` },
    );
    throw new CatalogError(code, message, { issues, details });
  }
}

/** Every check that needs no blueprint, in the order of the input. Pure. */
function parseQueryInput(
  input: QueryEntitiesInput,
  limits: CatalogLimits,
): { request: PageRequest; filter: Filter | undefined } {
  const { pageSize, query } = input;
  if (pageSize !== undefined && !(Number.isInteger(pageSize) && pageSize >= 1)) {
    throw new CatalogError('CATALOG_VALIDATION_FAILED', 'Page size is invalid', {
      issues: [{ path: '/pageSize', message: 'Must be a whole number from 1' }],
    });
  }
  const request = parsePageRequest(input, limits);
  const filter = query === undefined ? undefined : withInputPaths(() => parseFilter(query, limits));
  return { request, filter };
}

/** Whether a rule names another blueprint, or leads to one. */
function reachesOtherBlueprints(rule: FilterRule): boolean {
  if ('rules' in rule) return rule.rules.some(reachesOtherBlueprints);
  return rule.operator === 'relatedTo' || rule.operator === 'matchAny';
}

/** The blueprints of the tenant, with their relations only: no rule reads another schema. */
async function loadBlueprints(
  tx: EntityRepositoryTx,
  tenantId: string,
): Promise<ReadonlyMap<string, FilterBlueprint>> {
  const blueprints = new Map<string, FilterBlueprint>();
  for (const { blueprint, relation, target } of await selectBlueprintRelationTargets(
    tx,
    tenantId,
  )) {
    const found = blueprints.get(blueprint) ?? {
      identifier: blueprint,
      schema: { properties: {} },
      relations: Object.create(null) as FilterBlueprint['relations'],
    };
    if (relation !== null && target !== null) found.relations[relation] = { target };
    blueprints.set(blueprint, found);
  }
  return blueprints;
}

async function filterToSql(
  tx: EntityRepositoryTx,
  ctx: CatalogContext,
  { blueprint: identifier, timeZone }: QueryEntitiesInput,
  filter: Filter,
  { relationDefs, authorizationFilter }: PageScope,
): Promise<SQL> {
  const { tenantId, actor, principal } = ctx;
  const row = await selectBlueprintRow(tx, tenantId, identifier);
  if (row === undefined) throw new CatalogError('CATALOG_NOT_FOUND', 'Blueprint not found');
  const others = reachesOtherBlueprints(filter) ? await loadBlueprints(tx, tenantId) : undefined;

  const resolved = withInputPaths(() =>
    resolveFilter(filter, {
      blueprint: {
        identifier,
        schema: row.schema as FilterPropertySchema,
        statusSchema: (row.status_schema ?? undefined) as FilterPropertySchema | undefined,
        relations: relationDefs.definitions,
      },
      blueprints: (name) => others?.get(name),
      now: new Date(),
      timeZone,
    }),
  );
  return compileFilter(resolved, {
    tenantId,
    authorizationFilter,
    caller: {
      actorId: actor.id,
      userIdentifier: principal?.userIdentifier,
      teams: principal?.teams ?? [],
    },
  });
}

export function defineEntityQuery(
  options: EntityQueryOptions & {
    readonly pool: Pool;
    readonly authz: CerbosClient;
    readonly limits: CatalogLimits;
  },
): (rawContext: unknown, input: QueryEntitiesInput) => Promise<ListEntitiesOutput> {
  const { pool, authz, limits } = options;
  const { statementTimeoutMs = 3000, maxPerCaller = 3, maxPerTenant = 5 } = options;
  const takePlace = createQueryPlaces({ maxPerCaller, maxPerTenant });

  return defineCatalogOperation<QueryEntitiesInput, ListEntitiesOutput>({
    name: 'entity.query',
    pool,
    authz,
    authorization: PLAN_AUTHORIZED,
    statementTimeoutMs,
    validateInput: (input) => {
      recordPageRequest(input, limits);
      const { filter } = parseQueryInput(input, limits);
      const { rules, relations } = filter ? countFilterRules(filter) : { rules: 0, relations: 0 };
      trace.getActiveSpan()?.setAttributes({
        'tayzu.catalog.filter.rule.count': rules,
        'tayzu.catalog.filter.relation.count': relations,
      });
    },
    takePlace: (ctx) => takePlace(ctx) ?? refuse('concurrency', 'Too many searches at once'),
    handler: async ({ ctx, client, input }) => {
      // Pure and already checked by `validateInput`; parsed again for its values.
      const { request, filter } = parseQueryInput(input, limits);
      const tx = drizzle(client);
      try {
        const output = await readEntityPage({
          tx,
          authz,
          ctx,
          blueprint: input.blueprint,
          request,
          filter: filter && ((scope) => filterToSql(tx, ctx, input, filter, scope)),
        });
        return { output };
      } catch (error) {
        if (pgErrorInfo(error).code !== QUERY_CANCELED_SQLSTATE) throw error;
        return refuse('duration', 'The search took too long');
      }
    },
  });
}
