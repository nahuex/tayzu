/**
 * Which entities a write would leave as they are (056 design D1), for a sync that reads a whole
 * page. It writes nothing. Whatever it does not say to be unchanged, `writeEntity` decides.
 */
import type { CerbosClient } from '@tayzu/authz';
import { withTenantTransaction } from '@tayzu/db';
import { trace } from '@opentelemetry/api';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool, PoolClient } from 'pg';

import { applyWrite } from '../domain/apply-write.js';
import type { ParsedPropertySchema } from '../domain/blueprint-definition.js';
import { areCanonicallyEqual } from '../domain/canonical.js';
import type { CatalogContext } from '../domain/context.js';
import { assertEntitySpecSize } from '../domain/entity-limits.js';
import { CatalogError, isCatalogError } from '../domain/errors.js';
import { ENTITY_IDENTIFIER_PATTERN, OWNER_TEAM_RELATION } from '../domain/identifiers.js';
import type { CatalogLimits } from '../domain/limits.js';
import { validateRelationValues } from '../domain/relation-values.js';
import { parseSafeInput } from '../domain/safe-parse.js';
import { type BlueprintRow, selectBlueprintRow } from '../persistence/blueprints-repository.js';
import {
  type EntityRow,
  selectEntityRowsByIdentifiers,
} from '../persistence/entities-repository.js';
import { callerMayEach } from './caller-may.js';
import {
  type EntityAuthzAttributes,
  type EntityOwnershipOptions,
  loadEntityAuthzAttributesByIds,
} from './entity-authz-attributes.js';
import { entityCheck, type EntityLists, loadEntityLists } from './entity-permissions.js';
import {
  type LoadedRelationDefinitions,
  loadEntityRelationDefinitions,
  loadSpecRelationsByIds,
} from './entity-page.js';
import { CHECKED_INSIDE, defineCatalogOperation } from './pipeline.js';
import { getCachedSpecValidator } from './schema-validator-cache.js';
import type { EntityRef, EntityToWrite } from './write-entity.js';

export const MAX_COMPARED = 100;

export interface CompareEntitiesInput {
  readonly entities: readonly EntityToWrite[];
}

export type CompareResult =
  | {
      readonly outcome: 'unchanged';
      /** Whether the caller is its author. */
      readonly own: boolean;
    }
  /** It is different, or the caller may not write it, or nobody can: the write says which. */
  | { readonly outcome: 'unknown' };

export interface CompareEntitiesOutput {
  /** In the order of the input. */
  readonly results: readonly CompareResult[];
}

interface StoredEntity {
  readonly blueprint: BlueprintRow;
  readonly relationDefs: LoadedRelationDefinitions;
  readonly row: EntityRow;
  readonly relations: Record<string, string | string[]>;
  readonly attributes: EntityAuthzAttributes;
  readonly lists: EntityLists;
}

const UNKNOWN: CompareResult = { outcome: 'unknown' };

function keyOf({ blueprint, identifier }: EntityRef): string {
  return JSON.stringify([blueprint, identifier]);
}

/** A write may refuse an owner, and it decides who writes what is of the system. */
function isForTheWrite({ blueprint, identifier, relations }: EntityToWrite): boolean {
  return (
    blueprint.startsWith('_') ||
    // PostgreSQL may refuse the text, and then the whole list would fail.
    !ENTITY_IDENTIFIER_PATTERN.test(identifier) ||
    Object.hasOwn(relations, OWNER_TEAM_RELATION)
  );
}

/** Those that are once in the list. The last write of an entity wins, so all of them have to run. */
function onlyOnce(entities: readonly EntityToWrite[]): readonly EntityToWrite[] {
  const times = new Map<string, number>();
  for (const entity of entities) times.set(keyOf(entity), (times.get(keyOf(entity)) ?? 0) + 1);
  return entities.filter((entity) => times.get(keyOf(entity)) === 1);
}

async function readStored(
  { ctx, client, ownership }: ReadOptions,
  entities: readonly EntityToWrite[],
): Promise<ReadonlyMap<string, StoredEntity>> {
  const tx = drizzle(client);
  const stored = new Map<string, StoredEntity>();
  const listsOf = await loadEntityLists(
    ctx,
    client,
    entities.map(({ blueprint }) => blueprint),
  );
  for (const name of new Set(entities.map(({ blueprint }) => blueprint))) {
    const blueprint = await selectBlueprintRow(tx, ctx.tenantId, name);
    if (!blueprint) continue;
    const identifiers = entities.filter((each) => each.blueprint === name);
    const rows = await selectEntityRowsByIdentifiers(
      tx,
      ctx.tenantId,
      blueprint.id,
      identifiers.map(({ identifier }) => identifier),
    );
    const entityIds = rows.map(({ id }) => id);
    const relationDefs = await loadEntityRelationDefinitions(tx, ctx.tenantId, blueprint.id);
    const relations = await loadSpecRelationsByIds(tx, ctx.tenantId, entityIds, relationDefs);
    const attributes = await loadEntityAuthzAttributesByIds({ ctx, client, entityIds, ownership });
    for (const row of rows) {
      const ofRow = attributes.get(row.id);
      if (ofRow === undefined) continue;
      stored.set(keyOf({ blueprint: name, identifier: row.identifier }), {
        blueprint,
        relationDefs,
        row,
        relations: relations.get(row.id) ?? {},
        attributes: ofRow,
        lists: listsOf(name),
      });
    }
  }
  return stored;
}

interface ReadOptions {
  readonly ctx: CatalogContext;
  readonly client: PoolClient;
  readonly ownership?: EntityOwnershipOptions | undefined;
}

/** Whether the merge of `entity` is valid and equal to what is stored, as `entity.upsert` decides it. */
function isEqual(
  tenantId: string,
  { title, icon, properties, relations }: EntityToWrite,
  stored: StoredEntity,
  limits: CatalogLimits,
): boolean {
  const { blueprint, relationDefs, row } = stored;
  if (title !== undefined && title !== row.title) return false;
  if (icon !== undefined && icon !== row.icon) return false;
  const current = {
    properties: row.spec_properties as Record<string, unknown>,
    relations: stored.relations,
  };
  try {
    const written = parseSafeInput(
      { properties, relations },
      { maxDepth: limits.object.maxNestingDepth },
    ) as { properties: Record<string, unknown>; relations: Record<string, unknown> };
    const next = applyWrite(current, written, 'merge');
    assertEntitySpecSize(next, limits);
    const validator = getCachedSpecValidator(
      { tenantId, blueprintId: blueprint.identifier, version: blueprint.version },
      blueprint.schema as ParsedPropertySchema,
      limits,
    );
    return (
      areCanonicallyEqual(
        validator.validate(next.properties, '/spec/properties'),
        current.properties,
      ) &&
      // The targets are those of today, so they exist.
      areCanonicallyEqual(
        validateRelationValues(relationDefs.definitions, next.relations, 'spec', { limits }),
        current.relations,
      )
    );
  } catch (error: unknown) {
    if (isCatalogError(error)) return false;
    throw error;
  }
}

export function defineEntityCompare({
  pool,
  authz,
  limits,
  ownership,
}: {
  readonly pool: Pool;
  readonly authz: CerbosClient;
  readonly limits: CatalogLimits;
  readonly ownership?: EntityOwnershipOptions | undefined;
}): (rawContext: unknown, input: CompareEntitiesInput) => Promise<CompareEntitiesOutput> {
  return defineCatalogOperation<CompareEntitiesInput, CompareEntitiesOutput>({
    name: 'entity.compare',
    pool,
    authz,
    authorization: CHECKED_INSIDE,
    validateInput: ({ entities }) => {
      trace.getActiveSpan()?.setAttribute('tayzu.catalog.compare.count', entities.length);
      if (entities.length > MAX_COMPARED) {
        throw new CatalogError('CATALOG_LIMIT_EXCEEDED', 'Too many entities to compare');
      }
    },
    compose: async ({ ctx, input: { entities } }) => {
      const compared = onlyOnce(entities.filter((entity) => !isForTheWrite(entity)));
      const stored =
        compared.length === 0
          ? new Map<string, StoredEntity>()
          : await withTenantTransaction(pool, ctx, (client) =>
              readStored({ ctx, client, ownership }, compared),
            );
      // No connection is held from here on.
      const equal = compared.flatMap((entity) => {
        const found = stored.get(keyOf(entity));
        if (found === undefined || found.attributes['locked'] === true) return [];
        return isEqual(ctx.tenantId, entity, found, limits) ? [{ entity, found }] : [];
      });
      const answers = await callerMayEach(
        authz,
        ctx,
        (['view', 'update'] as const).flatMap((action) =>
          equal.map(({ entity, found: { attributes, lists } }) =>
            // A write that changes nothing asks for the whole entity.
            entityCheck(entity, action, attributes, lists.ofAction('update')),
          ),
        ),
      );
      const unchanged = new Map(
        equal
          .filter((_each, index) => answers[index] && answers[index + equal.length])
          .map(({ entity, found }) => [entity, found.row.created_by_id === ctx.actor.id]),
      );
      trace.getActiveSpan()?.setAttribute('tayzu.catalog.compare.unchanged', unchanged.size);
      return {
        results: entities.map((entity) => {
          const own = unchanged.get(entity);
          return own === undefined ? UNKNOWN : { outcome: 'unchanged', own };
        }),
      };
    },
  });
}
