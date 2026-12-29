/**
 * One page of the entities of a blueprint. `entities.list` and `entities.query`
 * share it, so both have the same authorization, order and cursor (005 design D5).
 */
import type { CerbosClient } from '@tayzu/authz';
import { trace } from '@opentelemetry/api';
import type { SQL } from 'drizzle-orm';

import type { ActorType, CatalogContext } from '../domain/context.js';
import { CatalogError } from '../domain/errors.js';
import type { CatalogLimits } from '../domain/limits.js';
import type { LocalizedText } from '../domain/localized-text.js';
import {
  decodeSortCursor,
  encodeSortCursor,
  invalidCursor,
  type EntitySortField,
  type EntitySortOrder,
  type SortCursorPosition,
} from '../domain/pagination.js';
import type { RelationDefinition } from '../domain/relation-definition.js';
import { findBlueprintIdByIdentifier } from '../persistence/blueprints-repository.js';
import {
  assembleEntityRelationBag,
  selectEntitiesPage,
  selectEntityPageBound,
  selectRelationDefinitionsForSource,
  type EntityEdgeRow,
  selectRelationEdgesForEntities,
  selectRelationEdgesForEntity,
  type EntityRelationDefinitionById,
  type EntityRepositoryTx,
  type EntityRow,
} from '../persistence/entities-repository.js';
import type { EntityOutput, EntityStatusOutput, ListEntitiesOutput } from './entities.js';
import { planEntityList } from './entity-list-plan.js';

/** The fields of the input that choose a page. */
export interface PageInput {
  readonly blueprint: string;
  readonly pageSize?: number;
  readonly cursor?: string;
  readonly sort?: EntitySortField;
  readonly order?: EntitySortOrder;
}

export interface PageRequest {
  readonly pageSize: number;
  readonly sort: EntitySortField;
  readonly order: EntitySortOrder;
  readonly position?: SortCursorPosition;
}

/** What a filter needs to become SQL, once the caller is known to have a plan. */
export interface PageScope {
  readonly relationDefs: LoadedRelationDefinitions;
  readonly authorizationFilter?: SQL;
}

const RESULT_COUNT_ATTRIBUTE = 'tayzu.catalog.result.count';

const ENTITY_SORT_FIELDS: readonly EntitySortField[] = ['identifier', 'title', 'updatedAt'];
const ENTITY_SORT_ORDERS: readonly EntitySortOrder[] = ['asc', 'desc'];

/** 003 design, Spans table: the `tayzu.catalog.sort.field` value of each API sort field. */
const SORT_FIELD_ATTRIBUTE_VALUES: Readonly<Record<EntitySortField, string>> = {
  identifier: 'identifier',
  title: 'title',
  updatedAt: 'updated_at',
};

/**
 * The attributes that both spans require (003 design, Spans table), recorded
 * before any check can throw. Of the sort, only an enum value is recorded: an
 * unknown one is caller input, which `parsePageRequest` then rejects.
 */
export function recordPageRequest(input: PageInput, limits: CatalogLimits): void {
  const span = trace.getActiveSpan();
  const { sort = 'identifier', order = 'asc' } = input;
  span?.setAttribute('tayzu.catalog.blueprint.identifier', input.blueprint);
  span?.setAttribute(
    'tayzu.catalog.page.size',
    input.pageSize ?? limits.pagination.defaultPageSize,
  );
  if (ENTITY_SORT_FIELDS.includes(sort)) {
    span?.setAttribute('tayzu.catalog.sort.field', SORT_FIELD_ATTRIBUTE_VALUES[sort]);
  }
  if (ENTITY_SORT_ORDERS.includes(order)) {
    span?.setAttribute('tayzu.catalog.sort.order', order);
  }
}

/**
 * 003 design D6: the sort of a page, `identifier` `asc` by default.
 * The contract already restricts both to their enums; a direct caller's
 * unknown value fails closed with `CATALOG_VALIDATION_FAILED` rather than
 * being ignored or reaching the repository's column mapping.
 */
function resolveEntitySort(input: PageInput): {
  sort: EntitySortField;
  order: EntitySortOrder;
} {
  const sort = input.sort ?? 'identifier';
  const order = input.order ?? 'asc';
  const issues: { path: string; message: string }[] = [];
  if (!ENTITY_SORT_FIELDS.includes(sort)) {
    issues.push({ path: '/sort', message: 'Sort is invalid' });
  }
  if (!ENTITY_SORT_ORDERS.includes(order)) {
    issues.push({ path: '/order', message: 'Order is invalid' });
  }
  if (issues.length > 0) {
    throw new CatalogError('CATALOG_VALIDATION_FAILED', 'Sort is invalid', { issues });
  }
  return { sort, order };
}

/** Checks the page size, the sort and the cursor, in this order. Pure. */
export function parsePageRequest(input: PageInput, limits: CatalogLimits): PageRequest {
  const pageSize = input.pageSize ?? limits.pagination.defaultPageSize;
  if (pageSize > limits.pagination.maxPageSize) {
    throw new CatalogError('CATALOG_LIMIT_EXCEEDED', 'Page size exceeds the limit', {
      details: { limit: 'pagination.maxPageSize' },
    });
  }
  const { sort, order } = resolveEntitySort(input);
  const position =
    input.cursor === undefined
      ? undefined
      : decodeSortCursor(input.cursor, { sort, order }, limits);
  return { pageSize, sort, order, position };
}

/** A source blueprint's relation definitions, indexed the ways entity writes and reads need them. */
export interface LoadedRelationDefinitions {
  /** For `domain/relation-values.js`'s shape/cardinality validation (`target` is the target blueprint's identifier). */
  readonly definitions: Record<string, RelationDefinition>;
  /** For assembling an entity's own relation bag back from its edges. */
  readonly byId: EntityRelationDefinitionById;
  readonly targetBlueprintIdByName: ReadonlyMap<string, string>;
  readonly relationDefinitionIdByName: ReadonlyMap<string, string>;
}

export async function loadEntityRelationDefinitions(
  tx: EntityRepositoryTx,
  tenantId: string,
  blueprintId: string,
): Promise<LoadedRelationDefinitions> {
  const rows = await selectRelationDefinitionsForSource(tx, tenantId, blueprintId);
  const definitions: Record<string, RelationDefinition> = {};
  const byId = new Map<string, { identifier: string; many: boolean }>();
  const targetBlueprintIdByName = new Map<string, string>();
  const relationDefinitionIdByName = new Map<string, string>();

  for (const row of rows) {
    definitions[row.identifier] = {
      title: row.title as LocalizedText,
      target: row.target_identifier,
      many: row.many,
      required: row.required,
    };
    byId.set(row.id, { identifier: row.identifier, many: row.many });
    targetBlueprintIdByName.set(row.identifier, row.target_blueprint_id);
    relationDefinitionIdByName.set(row.identifier, row.id);
  }

  return { definitions, byId, targetBlueprintIdByName, relationDefinitionIdByName };
}

export interface RelationBags {
  readonly spec: Record<string, string | string[]>;
  readonly status: Record<string, string | string[]>;
}

export async function loadEntityRelationBags(
  tx: EntityRepositoryTx,
  tenantId: string,
  entityId: string,
  relationDefs: LoadedRelationDefinitions,
): Promise<RelationBags> {
  const edges = await selectRelationEdgesForEntity(tx, tenantId, entityId);
  return {
    spec: assembleEntityRelationBag(edges, 'spec', relationDefs.byId),
    status: assembleEntityRelationBag(edges, 'status', relationDefs.byId),
  };
}

/** The relations of the spec of many entities, by internal id. One with no relation is not there. */
export async function loadSpecRelationsByIds(
  tx: EntityRepositoryTx,
  tenantId: string,
  entityIds: readonly string[],
  relationDefs: LoadedRelationDefinitions,
): Promise<ReadonlyMap<string, Record<string, string | string[]>>> {
  const edges = await selectEdgesBySource(tx, tenantId, entityIds);
  return new Map(
    [...edges].map(([id, own]) => [id, assembleEntityRelationBag(own, 'spec', relationDefs.byId)]),
  );
}

async function selectEdgesBySource(
  tx: EntityRepositoryTx,
  tenantId: string,
  entityIds: readonly string[],
): Promise<ReadonlyMap<string, readonly EntityEdgeRow[]>> {
  const edges = new Map<string, EntityEdgeRow[]>();
  for (const edge of await selectRelationEdgesForEntities(tx, tenantId, entityIds)) {
    const own = edges.get(edge.source_entity_id);
    if (own) own.push(edge);
    else edges.set(edge.source_entity_id, [edge]);
  }
  return edges;
}

/** Of each entity, by its id. They can be of several blueprints. */
export async function loadRelationBags(
  tx: EntityRepositoryTx,
  tenantId: string,
  entities: readonly EntityRow[],
): Promise<ReadonlyMap<string, RelationBags>> {
  const definitions = new Map<string, LoadedRelationDefinitions['byId']>();
  for (const id of new Set(entities.map(({ blueprint_id }) => blueprint_id))) {
    definitions.set(id, (await loadEntityRelationDefinitions(tx, tenantId, id)).byId);
  }
  const ids = entities.map(({ id }) => id);
  const edges = await selectEdgesBySource(tx, tenantId, ids);
  return new Map(
    entities.map(({ id, blueprint_id }) => {
      const byId = definitions.get(blueprint_id) ?? new Map();
      const own = edges.get(id) ?? [];
      const bagOf = (scope: 'spec' | 'status') => assembleEntityRelationBag(own, scope, byId);
      return [id, { spec: bagOf('spec'), status: bagOf('status') }];
    }),
  );
}

export function buildStatusOutput(
  row: EntityRow,
  statusRelations: Record<string, string | string[]>,
): EntityStatusOutput | null {
  if (row.status_properties === null) return null;
  return {
    properties: row.status_properties as Record<string, unknown>,
    relations: statusRelations,
    observedGeneration: row.status_observed_generation as number,
    observedAt: new Date(row.status_observed_at as string).toISOString(),
    source: row.status_source as string,
  };
}

export function buildEntityOutput(
  blueprintIdentifier: string,
  row: EntityRow,
  relationBags: RelationBags,
): EntityOutput {
  return {
    blueprint: blueprintIdentifier,
    identifier: row.identifier,
    title: row.title,
    icon: row.icon ?? undefined,
    spec: {
      properties: row.spec_properties as Record<string, unknown>,
      relations: relationBags.spec,
    },
    status: buildStatusOutput(row, relationBags.status),
    generation: row.generation,
    version: row.version,
    createdAt: new Date(row.created_at).toISOString(),
    createdBy: { type: row.created_by_type as ActorType, id: row.created_by_id },
    updatedAt: new Date(row.updated_at).toISOString(),
    updatedBy: { type: row.updated_by_type as ActorType, id: row.updated_by_id },
  };
}

/** Spec "Actor attribution and change events": `{ title, icon, spec, status }`, the last state for a delete. */
export function buildEntitySnapshot(output: EntityOutput): Record<string, unknown> {
  return { title: output.title, icon: output.icon, spec: output.spec, status: output.status };
}

export async function readEntityPage(options: {
  readonly tx: EntityRepositoryTx;
  readonly authz: CerbosClient;
  readonly ctx: CatalogContext;
  readonly blueprint: string;
  readonly request: PageRequest;
  /** Never called for a denied plan, so a refusal of the filter reveals no name (005 D5). */
  readonly filter?: (scope: PageScope) => Promise<SQL>;
}): Promise<ListEntitiesOutput> {
  const { tx, authz, ctx, blueprint, request } = options;
  const { pageSize, sort, order, position } = request;
  const blueprintId = await findBlueprintIdByIdentifier(tx, ctx.tenantId, blueprint);
  if (blueprintId === undefined) {
    throw new CatalogError('CATALOG_NOT_FOUND', 'Blueprint not found');
  }

  const plan = await planEntityList(authz, ctx);
  if (plan.kind === 'denied') {
    trace.getActiveSpan()?.setAttribute(RESULT_COUNT_ATTRIBUTE, 0);
    return { items: [] };
  }
  const authorizationFilter = plan.filter;

  const relationDefs = await loadEntityRelationDefinitions(tx, ctx.tenantId, blueprintId);
  const filter = await options.filter?.({ relationDefs, authorizationFilter });

  // The anchor is read under the plan, but not under the filter: the row may have
  // stopped matching since (005 D5). One that cannot be read is a malformed cursor.
  const after =
    position &&
    ((await selectEntityPageBound(tx, ctx.tenantId, blueprintId, {
      id: position.id,
      sort,
      authorizationFilter,
    })) ??
      invalidCursor());

  const rows = await selectEntitiesPage(tx, ctx.tenantId, blueprintId, {
    limit: pageSize,
    sort,
    order,
    after,
    authorizationFilter,
    filter,
  });
  const pageRows = rows.slice(0, pageSize);
  const items = await Promise.all(
    pageRows.map(async (row) => {
      const bags = await loadEntityRelationBags(tx, ctx.tenantId, row.id, relationDefs);
      return buildEntityOutput(blueprint, row, bags);
    }),
  );
  trace.getActiveSpan()?.setAttribute(RESULT_COUNT_ATTRIBUTE, items.length);

  const lastRow = pageRows.at(-1);
  const cursor =
    rows.length > pageSize && lastRow
      ? encodeSortCursor({ sort, order, id: lastRow.id })
      : undefined;
  return { items, cursor };
}
