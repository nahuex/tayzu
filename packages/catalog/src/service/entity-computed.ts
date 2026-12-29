/**
 * `entities.computed`: the values of the properties that Tayzu works out, for some entities (011
 * design D3, D5, D6). It is apart from the page of entities, because it can be slow.
 */
import { RESOURCE_KINDS, type CerbosClient } from '@tayzu/authz';
import { withTenantTransaction } from '@tayzu/db';
import { trace } from '@opentelemetry/api';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import type { ComputedProperty } from '../domain/computed-resolve.js';
import type { CatalogContext } from '../domain/context.js';
import { invalidField } from '../domain/customization-document.js';
import { CatalogError } from '../domain/errors.js';
import { ENTITY_IDENTIFIER_PATTERN } from '../domain/identifiers.js';
import type { CatalogLimits } from '../domain/limits.js';
import { selectBlueprintRow } from '../persistence/blueprints-repository.js';
import { selectComputedValues } from '../persistence/computed-repository.js';
import type { ComputedProblemCode } from '../persistence/computed-sql.js';
import { pgErrorInfo, QUERY_CANCELED_SQLSTATE } from '../persistence/db-errors.js';
import { selectEntityRowsByIdentifiers } from '../persistence/entities-repository.js';
import { callerMayEach } from './caller-may.js';
import { loadComputedBlueprints, resolveIn } from './computed-blueprints.js';
import {
  type EntityAuthzAttributes,
  type EntityOwnershipOptions,
  loadEntityAuthzAttributesByIds,
} from './entity-authz-attributes.js';
import { planEntityList } from './entity-list-plan.js';
import type { EntityQueryOptions } from './entity-query.js';
import { CHECKED_INSIDE, defineCatalogOperation, maskUserIdentifier } from './pipeline.js';
import { createQueryPlaces } from './query-places.js';
import { refuseSearch } from './query-refusal.js';

export interface ComputedValuesInput {
  readonly blueprint: string;
  readonly identifiers: readonly string[];
  /** The names of the properties. */
  readonly properties: readonly string[];
}

export type ComputedValueOutput = (
  { readonly value: unknown } | { readonly problem: ComputedProblemCode }
) & {
  /** It is from before the last change of the entity. */
  readonly stale?: true;
};

export interface ComputedValuesOutput {
  /** Those that the caller may see, in the order of the input. */
  readonly items: readonly {
    readonly identifier: string;
    /** One with no value and no problem is not there. */
    readonly values: Readonly<Record<string, ComputedValueOutput>>;
  }[];
}

const OUTCOME_ATTRIBUTE = 'tayzu.catalog.computed.outcome';

/** Each text once. */
function readList(value: unknown, path: string, max: number, limit: string): string[] {
  if (!Array.isArray(value)) invalidField(path, 'Must be a list');
  if (value.length > max) {
    throw new CatalogError('CATALOG_LIMIT_EXCEEDED', 'Too many values are asked for', {
      details: { limit },
    });
  }
  for (const [index, item] of value.entries()) {
    if (typeof item !== 'string') invalidField(`${path}/${String(index)}`, 'Must be a text');
  }
  return [...new Set(value as string[])];
}

function parseInput(input: ComputedValuesInput, { computed }: CatalogLimits) {
  const maxProperties = computed.maxMirrors + computed.maxCalculations + computed.maxAggregations;
  return {
    identifiers: readList(
      input.identifiers,
      '/identifiers',
      computed.maxEntities,
      'computed.maxEntities',
    ),
    properties: readList(input.properties, '/properties', maxProperties, 'computed.maxProperties'),
  };
}

export function defineEntityComputed(
  options: EntityQueryOptions & {
    readonly pool: Pool;
    readonly authz: CerbosClient;
    readonly limits: CatalogLimits;
    readonly ownership?: EntityOwnershipOptions | undefined;
  },
): (rawContext: unknown, input: ComputedValuesInput) => Promise<ComputedValuesOutput> {
  const { pool, authz, limits, ownership } = options;
  const { statementTimeoutMs = 3000, places: takePlace = createQueryPlaces(options) } = options;

  interface Found {
    /** By their names. One that is not there is not a property that Tayzu works out. */
    readonly known: ReadonlyMap<string, ComputedProperty>;
    readonly entities: readonly {
      readonly id: string;
      readonly identifier: string;
      readonly attributes: EntityAuthzAttributes;
    }[];
  }

  function read(ctx: CatalogContext, input: ComputedValuesInput): Promise<Found> {
    const { identifiers } = parseInput(input, limits);
    return withTenantTransaction(pool, ctx, async (client) => {
      const tx = drizzle(client);
      const { tenantId } = ctx;
      const row = await selectBlueprintRow(tx, tenantId, input.blueprint);
      if (!row) throw new CatalogError('CATALOG_NOT_FOUND', 'Blueprint not found');
      const known =
        row.computed === null
          ? new Map<string, ComputedProperty>()
          : resolveIn(await loadComputedBlueprints(tx, tenantId), row.identifier);
      // PostgreSQL refuses some of the texts that are not an identifier.
      const rows = await selectEntityRowsByIdentifiers(
        tx,
        tenantId,
        row.id,
        identifiers.filter((identifier) => ENTITY_IDENTIFIER_PATTERN.test(identifier)),
      );
      const attributes = await loadEntityAuthzAttributesByIds({
        ctx,
        client,
        entityIds: rows.map(({ id }) => id),
        ownership,
      });
      return {
        known,
        entities: identifiers.flatMap((identifier) => {
          const id = rows.find((each) => each.identifier === identifier)?.id;
          const ofRow = id === undefined ? undefined : attributes.get(id);
          if (id === undefined || ofRow === undefined) return [];
          return [{ id, identifier, attributes: ofRow }];
        }),
      };
    });
  }

  return defineCatalogOperation<ComputedValuesInput, ComputedValuesOutput>({
    name: 'entity.computed',
    pool,
    authz,
    authorization: CHECKED_INSIDE,
    validateInput: (input) => {
      const { identifiers, properties } = parseInput(input, limits);
      trace
        .getActiveSpan()
        ?.setAttribute('tayzu.catalog.computed.count', identifiers.length * properties.length);
    },
    takePlace: (ctx) => takePlace(ctx) ?? refuseSearch('concurrency', 'Too many searches at once'),
    // No connection is held while Cerbos answers.
    compose: async ({ ctx, input }) => {
      const { blueprint } = input;
      const { known, entities } = await read(ctx, input);
      const answers = await callerMayEach(
        authz,
        ctx,
        entities.map(({ identifier, attributes }) => ({
          kind: RESOURCE_KINDS.catalogEntity,
          action: 'view',
          resourceId: maskUserIdentifier(blueprint, identifier),
          attributes: { ...attributes, blueprintId: blueprint },
        })),
      );
      const visible = entities.filter((_each, index) => answers[index] === true);
      // Before the names are looked at: who sees none of them learns nothing of the definition.
      if (visible.length === 0) {
        trace.getActiveSpan()?.setAttribute(OUTCOME_ATTRIBUTE, 'ok');
        return { items: [] };
      }
      const properties = parseInput(input, limits).properties.map(
        (name) =>
          known.get(name) ??
          invalidField(
            `/properties/${String(input.properties.indexOf(name))}`,
            'Not a property that Tayzu works out',
          ),
      );
      const plan = await planEntityList(authz, ctx);
      const { tenantId } = ctx;
      try {
        const rows = await withTenantTransaction(
          pool,
          ctx,
          (client) =>
            selectComputedValues(
              drizzle(client),
              properties,
              visible.map(({ id }) => id),
              // Who may list nothing sees no other entity, and never everything.
              {
                tenantId,
                authorizationFilter: plan.kind === 'denied' ? sql`false` : plan.filter,
              },
            ),
          { statementTimeoutMs },
        );
        trace.getActiveSpan()?.setAttribute(OUTCOME_ATTRIBUTE, 'ok');
        return {
          items: visible.map(({ id, identifier }) => ({
            identifier,
            values: Object.fromEntries(
              rows
                .filter((row) => row.entity_id === id)
                .map(({ property, value, problem, stale }): [string, ComputedValueOutput] => [
                  properties[property]?.name ?? '',
                  {
                    ...(problem === null ? { value } : { problem }),
                    ...(stale === true && { stale }),
                  },
                ]),
            ),
          })),
        };
      } catch (error) {
        if (pgErrorInfo(error).code !== QUERY_CANCELED_SQLSTATE) throw error;
        trace.getActiveSpan()?.setAttribute(OUTCOME_ATTRIBUTE, 'timeout');
        return refuseSearch('duration', 'The search took too long');
      }
    },
  });
}
