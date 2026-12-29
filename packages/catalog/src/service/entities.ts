/**
 * Entity operations (tasks 8.1-8.10; design D3-D5, D7, D9-D11; spec "Entity
 * shape with spec and status", "Entity create and upsert semantics", "Status
 * is written only through the status operation", "Entity relations and
 * referential integrity", "Related entities traversal", "Entity read, list
 * and delete", "Reserved system identifiers", "Tenant data isolation",
 * "Actor attribution and change events").
 *
 * Every operation is declared through `defineCatalogOperation` (design D3,
 * `./pipeline.js`), so context validation, the tenant transaction, error
 * mapping and telemetry are the same for every operation and every actor
 * type, exactly like `./blueprints.ts`. Every entity write additionally locks
 * its target blueprint row `FOR SHARE` (design D7), so it can never interleave
 * with a concurrent `blueprints.update`'s own `FOR UPDATE` and commit against
 * a stale schema.
 */
import { trace } from '@opentelemetry/api';
import { SeverityNumber } from '@opentelemetry/api-logs';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from 'uuidv7';

import { applyWrite } from '../domain/apply-write.js';
import type { ParsedPropertySchema } from '../domain/blueprint-definition.js';
import { areCanonicallyEqual } from '../domain/canonical.js';
import type { ActorType, CatalogContext, Principal } from '../domain/context.js';
import { assertEntitySpecSize, assertEntityStatusSize } from '../domain/entity-limits.js';
import { AuthorizationError, CatalogError, isCatalogError } from '../domain/errors.js';
import { OWNER_TEAM_RELATION, parseEntityIdentifier } from '../domain/identifiers.js';
import { defaultCatalogLimits, type CatalogLimits } from '../domain/limits.js';
import {
  assertCursorLength,
  type EntitySortField,
  type EntitySortOrder,
} from '../domain/pagination.js';
import { assertReservedAccess, type ReservedOperationKind } from '../domain/reserved.js';
import { normalizedQueryLength, parseSearchQuery } from '../domain/search-query.js';
import { parseSafeInput } from '../domain/safe-parse.js';
import { validateRelationValues } from '../domain/relation-values.js';
import type { ValidatorCacheKey } from '../domain/validator-cache.js';
import { appendChangeEvent } from '../persistence/change-events.js';
import {
  findBlueprintIdByIdentifier,
  selectBlueprintRow,
} from '../persistence/blueprints-repository.js';
import {
  DEADLOCK_DETECTED_SQLSTATE,
  UNIQUE_VIOLATION_SQLSTATE,
  isForeignKeyViolationCode,
  pgErrorInfo,
} from '../persistence/db-errors.js';
import {
  bumpEntityVersionRow,
  deleteEntityRelationEdgesForSource,
  deleteEntityRelationEdgesForTarget,
  deleteEntityRow,
  findEntityIdsByIdentifiers,
  insertEntityRelationEdges,
  insertEntityRow,
  lockReferrers,
  selectBackwardRelatedPage,
  selectBlueprintIdentifierById,
  selectDistinctStatusReferrerIds,
  selectEntityRow,
  selectEntityRowById,
  selectForwardRelatedPage,
  selectSpecReferrers,
  searchEntities,
  updateEntitySpecRow,
  updateEntityStatusRow,
  type EntityRelationEdgeInput,
  type EntityRepositoryTx,
  type EntitySearchRow,
  type SpecReferrerRow,
} from '../persistence/entities-repository.js';
import { selectIgnoredTimers } from '../persistence/timers-repository.js';
import { entityMutationsCounter, logger, tracer } from '../telemetry/instruments.js';
import { RESOURCE_KINDS, redactUnreadable, type CerbosClient } from '@tayzu/authz';
import { withTenantTransaction } from '@tayzu/db';
import {
  assertAuthorizedStateUnchanged,
  type EntityAuthzAttributes,
  type EntityOwnershipOptions,
  loadEntityAuthzAttributes,
  loadEntityAuthzAttributesByIds,
  newEntityAuthzAttributes,
} from './entity-authz-attributes.js';
import { callerMayEach } from './caller-may.js';
import {
  type CompareEntitiesInput,
  type CompareEntitiesOutput,
  defineEntityCompare,
} from './entity-compare.js';
import {
  askToCreate,
  askToDelete,
  askToUpdate,
  changedNames,
  changedRelations,
  decide,
  decidesAfterLocks,
  type EntityLists,
  entityCheck,
  findEntityLists,
  GENERAL_RULE,
  loadEntityLists,
} from './entity-permissions.js';
import {
  type ComputedValuesInput,
  type ComputedValuesOutput,
  defineEntityComputed,
} from './entity-computed.js';
import { createQueryPlaces } from './query-places.js';
import { planEntityList } from './entity-list-plan.js';
import {
  buildEntityOutput,
  buildEntitySnapshot,
  buildStatusOutput,
  loadEntityRelationBags,
  loadEntityRelationDefinitions,
  parsePageRequest,
  readEntityPage,
  recordPageRequest,
  type LoadedRelationDefinitions,
} from './entity-page.js';
import { keepTimers } from './timers.js';
import {
  defineEntityQuery,
  type EntityQueryOptions,
  type QueryEntitiesInput,
} from './entity-query.js';
import {
  type AuthorizationDeclaration,
  type CatalogOperationHandler,
  type CatalogOperationHandlerParams,
  PLAN_AUTHORIZED,
  defineCatalogOperation,
  inputString,
  maskUserIdentifier,
} from './pipeline.js';
import { getCachedSpecValidator, getCachedStatusValidator } from './schema-validator-cache.js';

export interface EntitySpecWriteInput {
  readonly properties?: Record<string, unknown>;
  readonly relations?: Record<string, unknown>;
}

export interface CreateEntityInput {
  readonly blueprint: string;
  readonly identifier: string;
  readonly title: string;
  readonly icon?: string;
  readonly spec?: EntitySpecWriteInput;
}

export type UpsertEntityMode = 'replace' | 'merge';
export type UpsertEntityInput = CreateEntityInput & {
  readonly mode: UpsertEntityMode;
  readonly expectedVersion?: number;
};

export type UpsertOutcome = 'created' | 'updated' | 'unchanged';
export type UpsertEntityOutput = EntityOutput & { readonly outcome: UpsertOutcome };

export interface WriteEntityStatusInput {
  readonly blueprint: string;
  readonly identifier: string;
  readonly properties?: Record<string, unknown>;
  readonly relations?: Record<string, unknown>;
  readonly observedGeneration: number;
  readonly source: string;
}

export interface GetEntityInput {
  readonly blueprint: string;
  readonly identifier: string;
}
export interface DeleteEntityInput {
  readonly blueprint: string;
  readonly identifier: string;
  readonly detachReferences?: boolean;
  /** For a caller that checked this version first (004-integrations-sdk-core design D5). Not in the API. */
  readonly expectedVersion?: number;
}
export interface ListEntitiesInput {
  readonly blueprint: string;
  readonly pageSize?: number;
  readonly cursor?: string;
  /** 003 design D6; defaults to `identifier`. */
  readonly sort?: EntitySortField;
  /** 003 design D6; defaults to `asc`. */
  readonly order?: EntitySortOrder;
}
export interface ListEntitiesOutput {
  readonly items: readonly EntityOutput[];
  readonly cursor?: string;
}

export type { QueryEntitiesInput } from './entity-query.js';

/** 003 design D5: `q` is required, `limit` defaults to `search.defaultLimit`. */
export interface SearchEntitiesInput {
  readonly q: string;
  readonly limit?: number;
}
/** 003 design D5: a ranked top-N list, so no cursor and no count. */
export interface SearchEntitiesOutput {
  readonly items: readonly EntitySearchRow[];
}

export type RelatedDirection = 'forward' | 'backward';
export type RelatedScopeFilter = 'spec' | 'status' | 'both';
export interface ListRelatedInput {
  readonly blueprint: string;
  readonly identifier: string;
  readonly direction: RelatedDirection;
  readonly scope?: RelatedScopeFilter;
  readonly pageSize?: number;
  readonly cursor?: string;
}
export interface RelatedEntitySummary {
  readonly blueprint: string;
  readonly identifier: string;
  readonly title: string;
}
export interface RelatedEntityItem {
  readonly relation: string;
  readonly scope: 'spec' | 'status';
  /** Forward: the traversal root's own blueprint. Backward: the referrer's (source) blueprint. */
  readonly sourceBlueprint: string;
  /** Forward: the relation's target. Backward: the referrer itself. */
  readonly entity: RelatedEntitySummary;
}
export interface ListRelatedOutput {
  readonly items: readonly RelatedEntityItem[];
  readonly cursor?: string;
}

export interface EntityStatusOutput {
  readonly properties: Record<string, unknown>;
  readonly relations: Record<string, string | string[]>;
  readonly observedGeneration: number;
  readonly observedAt: string;
  readonly source: string;
}

export interface EntityOutput {
  readonly blueprint: string;
  readonly identifier: string;
  readonly title: string;
  readonly icon?: string;
  readonly spec: {
    readonly properties: Record<string, unknown>;
    readonly relations: Record<string, string | string[]>;
  };
  readonly status: EntityStatusOutput | null;
  readonly generation: number;
  readonly version: number;
  readonly createdAt: string;
  readonly createdBy: CatalogContext['actor'];
  readonly updatedAt: string;
  readonly updatedBy: CatalogContext['actor'];
  /** Only from `get`: the timers whose date was already too old when it was written (060 D2). */
  readonly ignoredTimers?: readonly string[];
}

export interface CreateEntityServiceOptions {
  readonly pool: Pool;
  /** The Cerbos client every operation authorizes through (design Q27). */
  readonly authz: CerbosClient;
  readonly limits?: CatalogLimits;
  /** Ownership resolution for the attributes sent to Cerbos (Q137); defaults to the direct `ownerTeam` relation. */
  readonly ownership?: EntityOwnershipOptions;
  /** The share of the database that `entities.query` gets (005 design D5). */
  readonly query?: EntityQueryOptions;
  /**
   * A deadlock that ends `create`, `upsert` or `delete` is `CATALOG_VERSION_CONFLICT`, for a caller
   * that tries again (053 design D4; 056 D2). Otherwise it is an internal error.
   */
  readonly deadlockIsConflict?: boolean;
}

/** For the services of this package only: not exported from it, and never read from an input. */
interface InternalEntityServiceOptions {
  /** `upsert` never creates: a missing entity is `CATALOG_NOT_FOUND` (053 design D4). */
  readonly upsertMustExist?: boolean;
  /** How `delete` treats the references to the entity (053 design D5). */
  readonly deletion?: {
    /** The one relation whose references it detaches. Any other one refuses the deletion. */
    readonly detaches: { readonly blueprint: string; readonly relation: string };
    /** Who a refusal is for: it names only what they may see. */
    readonly refusalReader: CatalogContext;
  };
}

interface InternalUpsertOutput {
  readonly entity: UpsertEntityOutput;
  /** The internal id, which no answer of the API has. */
  readonly entityId: string;
}

/**
 * The entity service, whose `upsert` also answers the internal id of the entity, and
 * whose `delete` answers how many entities it detached.
 */
type InternalEntityService = Omit<EntityService, 'upsert' | 'delete'> & {
  readonly upsert: (rawContext: unknown, input: UpsertEntityInput) => Promise<InternalUpsertOutput>;
  readonly delete: (
    rawContext: unknown,
    input: DeleteEntityInput,
  ) => Promise<{ readonly detached: number }>;
};

export interface EntityService {
  readonly create: (rawContext: unknown, input: CreateEntityInput) => Promise<EntityOutput>;
  readonly upsert: (rawContext: unknown, input: UpsertEntityInput) => Promise<UpsertEntityOutput>;
  readonly writeStatus: (
    rawContext: unknown,
    input: WriteEntityStatusInput,
  ) => Promise<EntityOutput>;
  readonly get: (rawContext: unknown, input: GetEntityInput) => Promise<EntityOutput>;
  /** Which of these a write would leave as they are (056 design D1). No route of the API has it. */
  readonly compare: (
    rawContext: unknown,
    input: CompareEntitiesInput,
  ) => Promise<CompareEntitiesOutput>;
  readonly list: (rawContext: unknown, input: ListEntitiesInput) => Promise<ListEntitiesOutput>;
  readonly query: (rawContext: unknown, input: QueryEntitiesInput) => Promise<ListEntitiesOutput>;
  /** What Tayzu works out for some entities (011 design D6). */
  readonly computed: (
    rawContext: unknown,
    input: ComputedValuesInput,
  ) => Promise<ComputedValuesOutput>;
  readonly search: (
    rawContext: unknown,
    input: SearchEntitiesInput,
  ) => Promise<SearchEntitiesOutput>;
  readonly delete: (rawContext: unknown, input: DeleteEntityInput) => Promise<void>;
  readonly listRelated: (
    rawContext: unknown,
    input: ListRelatedInput,
  ) => Promise<ListRelatedOutput>;
}

const BLUEPRINT_IDENTIFIER_ATTRIBUTE = 'tayzu.catalog.blueprint.identifier';
const ENTITY_IDENTIFIER_ATTRIBUTE = 'tayzu.catalog.entity.identifier';

/** design.md, "Log events" table: the reserved-identifier WARN, emitted before `assertReservedAccess` throws (mirrors `blueprints.ts`'s own `denyIfReserved`). */
function denyIfReserved(
  ctx: CatalogContext,
  blueprintIdentifier: string,
  operation: ReservedOperationKind,
): void {
  try {
    assertReservedAccess(blueprintIdentifier, operation, ctx.actor);
  } catch (error) {
    if (isCatalogError(error) && error.code === 'CATALOG_RESERVED_IDENTIFIER') {
      logger.emit({
        eventName: 'catalog.security.reserved_identifier_denied',
        severityNumber: SeverityNumber.WARN,
        attributes: {
          'tayzu.tenant.id': ctx.tenantId,
          'tayzu.actor.type': ctx.actor.type,
          'tayzu.actor.id': ctx.actor.id,
          [BLUEPRINT_IDENTIFIER_ATTRIBUTE]: blueprintIdentifier,
        },
      });
    }
    throw error;
  }
}

/**
 * design D9, spec Conventions "Unsafe keys are rejected": the service
 * boundary guard for every entity write. Rebuilds `rawInput` as
 * null-prototype objects and rejects `__proto__`/`constructor`/`prototype`
 * at every depth, before limits, `applyWrite` or Ajv ever see it.
 */
function parseSafeEntityInput(rawInput: unknown, limits: CatalogLimits): unknown {
  return parseSafeInput(rawInput, { maxDepth: limits.object.maxNestingDepth });
}

/** Spec "Entity shape with spec and status": a plain string of 1-256 characters. */
function parseEntityTitle(value: string, path: string): string {
  if (value.length < 1 || value.length > 256) {
    throw new CatalogError('CATALOG_VALIDATION_FAILED', 'Entity title is invalid', {
      issues: [{ path, message: 'Entity title is invalid' }],
    });
  }
  return value;
}

function parseEntityIcon(value: string | undefined, limits: CatalogLimits): string | undefined {
  if (value === undefined) return undefined;
  if (value.length > limits.icon.maxLength) {
    throw new CatalogError('CATALOG_VALIDATION_FAILED', 'Entity icon is too long', {
      issues: [{ path: '/icon', message: 'Entity icon is too long' }],
    });
  }
  return value;
}

/** Spec "Status is written only through the status operation": `source` matches the property/relation identifier pattern. */
function parseStatusSource(value: string, limits: CatalogLimits): string {
  if (!limits.statusSource.pattern.test(value)) {
    throw new CatalogError('CATALOG_VALIDATION_FAILED', 'Status source is invalid', {
      issues: [{ path: '/source', message: 'Status source is invalid' }],
    });
  }
  return value;
}

/** design D9: `23505` on the entity identifier uniqueness constraint -> `CATALOG_ALREADY_EXISTS`; a foreign-key violation (`23503`, or `23001` for a `RESTRICT` action on PostgreSQL 18+) on known edge/blueprint/relation-definition FKs -> `CATALOG_REFERENCE_VIOLATION`; anything else propagates unchanged. */
const ENTITY_REFERENCE_VIOLATION_CONSTRAINTS: ReadonlySet<string> = new Set([
  'catalog_entity_relation_target_fk',
  'catalog_entity_blueprint_fk',
  'catalog_entity_relation_definition_fk',
]);

function throwMappedEntityWriteError(error: unknown): never {
  const info = pgErrorInfo(error);
  if (
    info.code === UNIQUE_VIOLATION_SQLSTATE &&
    info.constraint === 'catalog_entity_tenant_blueprint_identifier_uq'
  ) {
    throw new CatalogError('CATALOG_ALREADY_EXISTS', 'Entity identifier already exists');
  }
  if (
    isForeignKeyViolationCode(info.code) &&
    info.constraint !== undefined &&
    ENTITY_REFERENCE_VIOLATION_CONSTRAINTS.has(info.constraint)
  ) {
    throw new CatalogError('CATALOG_REFERENCE_VIOLATION', 'Entity reference is invalid');
  }
  throw error;
}

/** Identifies the compiled validator this write needs (design D6: `(tenantId, blueprintId, version)`, one instance per schema role). */
interface ValidatedSchemaRef {
  readonly tenantId: string;
  readonly blueprintIdentifier: string;
  readonly blueprintVersion: number;
  readonly scope: 'spec' | 'status';
}

/**
 * design.md, Spans table: `catalog.entity.validate`, `tayzu.catalog.validation.issue.count`
 * conditional on failure. The compiled validator itself comes from
 * `./schema-validator-cache.js` (task 4.8's LRU, design D6), keyed by
 * `(tenantId, blueprintId, version)`: a cache hit skips Ajv compilation
 * entirely, and a miss emits its own child `catalog.schema.compile` span.
 */
function runEntityValidation(
  schema: ParsedPropertySchema,
  properties: unknown,
  path: string,
  limits: CatalogLimits,
  ref: ValidatedSchemaRef,
): Record<string, unknown> {
  return tracer.startActiveSpan('catalog.entity.validate', (span) => {
    span.setAttribute(BLUEPRINT_IDENTIFIER_ATTRIBUTE, ref.blueprintIdentifier);
    try {
      const key: ValidatorCacheKey = {
        tenantId: ref.tenantId,
        blueprintId: ref.blueprintIdentifier,
        version: ref.blueprintVersion,
      };
      const validator =
        ref.scope === 'spec'
          ? getCachedSpecValidator(key, schema, limits)
          : getCachedStatusValidator(key, schema, limits);
      return validator.validate(properties, path);
    } catch (error) {
      if (isCatalogError(error) && error.issues) {
        span.setAttribute('tayzu.catalog.validation.issue.count', error.issues.length);
      }
      throw error;
    } finally {
      span.end();
    }
  });
}

interface ResolvedRelationTargets {
  readonly resolved: Map<string, string[]>;
  readonly totalTargets: number;
}

/**
 * Skips `resolveEntityRelationTargets` (and its child span) entirely when the
 * source blueprint declares no relations at all: there is nothing to
 * resolve, and every entity write otherwise calls this on every create,
 * upsert and status write, which would emit a `catalog.relations.resolve`
 * span with `target.count: 0` even for a blueprint with no relations.
 */
async function resolveRelationsIfDeclared(
  tx: EntityRepositoryTx,
  tenantId: string,
  relationDefs: LoadedRelationDefinitions,
  relationValues: Record<string, string | string[]>,
  scope: 'spec' | 'status',
): Promise<ResolvedRelationTargets> {
  if (Object.keys(relationDefs.definitions).length === 0) {
    return { resolved: new Map(), totalTargets: 0 };
  }
  return resolveEntityRelationTargets(tx, tenantId, relationDefs, relationValues, scope);
}

/**
 * design.md, Spans table: `catalog.relations.resolve`. Resolves every
 * `relationValues` target to an existing entity of the relation's declared
 * target blueprint, in the same tenant (spec "Entity relations and
 * referential integrity", "Tenant data isolation"). Throws
 * `CATALOG_REFERENCE_VIOLATION` naming the first relation with a missing
 * target, before any row is written.
 */
async function resolveEntityRelationTargets(
  tx: EntityRepositoryTx,
  tenantId: string,
  relationDefs: LoadedRelationDefinitions,
  relationValues: Record<string, string | string[]>,
  scope: 'spec' | 'status',
): Promise<ResolvedRelationTargets> {
  return tracer.startActiveSpan('catalog.relations.resolve', async (span) => {
    try {
      const resolved = new Map<string, string[]>();
      let totalTargets = 0;
      let totalMissing = 0;
      let firstMissingRelation: string | undefined;
      let firstMissingIdentifiers: string[] = [];

      for (const [name, value] of Object.entries(relationValues)) {
        const targetBlueprintId = relationDefs.targetBlueprintIdByName.get(name);
        if (targetBlueprintId === undefined) {
          throw new Error(`unreachable: relation target blueprint id for "${name}" was not loaded`);
        }
        const identifiers = Array.isArray(value) ? value : [value];
        totalTargets += identifiers.length;
        if (identifiers.length === 0) {
          resolved.set(name, []);
          continue;
        }

        const idsByIdentifier = await findEntityIdsByIdentifiers(
          tx,
          tenantId,
          targetBlueprintId,
          identifiers,
        );
        const targetIds: string[] = [];
        const missing: string[] = [];
        for (const identifier of identifiers) {
          const entityId = idsByIdentifier.get(identifier);
          if (entityId === undefined) missing.push(identifier);
          else targetIds.push(entityId);
        }

        if (missing.length > 0) {
          totalMissing += missing.length;
          if (firstMissingRelation === undefined) {
            firstMissingRelation = name;
            firstMissingIdentifiers = missing;
          }
        } else {
          resolved.set(name, targetIds);
        }
      }

      span.setAttribute('tayzu.catalog.relation.target.count', totalTargets);
      if (totalMissing > 0) span.setAttribute('tayzu.catalog.relation.missing.count', totalMissing);

      if (firstMissingRelation !== undefined) {
        throw new CatalogError('CATALOG_REFERENCE_VIOLATION', 'Relation target does not exist', {
          issues: [
            {
              path: `/${scope}/relations/${firstMissingRelation}`,
              message: 'Relation target does not exist',
            },
          ],
          details: { relation: firstMissingRelation, missing: firstMissingIdentifiers },
        });
      }

      return { resolved, totalTargets };
    } finally {
      span.end();
    }
  });
}

async function writeRelationEdges(
  tx: EntityRepositoryTx,
  tenantId: string,
  sourceEntityId: string,
  scope: 'spec' | 'status',
  relationDefs: LoadedRelationDefinitions,
  resolved: ReadonlyMap<string, string[]>,
): Promise<void> {
  const edges: EntityRelationEdgeInput[] = [];
  for (const [name, targetIds] of resolved) {
    const relationDefinitionId = relationDefs.relationDefinitionIdByName.get(name);
    if (relationDefinitionId === undefined) {
      throw new Error(`unreachable: relation definition id for "${name}" was not loaded`);
    }
    targetIds.forEach((targetEntityId, index) => {
      edges.push({ relationDefinitionId, targetEntityId, position: index });
    });
  }
  if (edges.length === 0) return;
  try {
    await insertEntityRelationEdges(tx, tenantId, sourceEntityId, scope, edges);
  } catch (error) {
    // A target can be deleted after it was resolved.
    throwMappedEntityWriteError(error);
  }
}

interface FreshEntityOutputParams {
  readonly blueprintIdentifier: string;
  readonly identifier: string;
  readonly title: string;
  readonly icon?: string;
  readonly specProperties: Record<string, unknown>;
  readonly specRelations: Record<string, string | string[]>;
  readonly generation: number;
  readonly version: number;
  readonly now: Date;
  readonly actor: Principal;
}

/** Builds the output of a just-inserted row, without a database round trip. */
function buildFreshEntityOutput(params: FreshEntityOutputParams): EntityOutput {
  return {
    blueprint: params.blueprintIdentifier,
    identifier: params.identifier,
    title: params.title,
    icon: params.icon,
    spec: { properties: params.specProperties, relations: params.specRelations },
    status: null,
    generation: params.generation,
    version: params.version,
    createdAt: params.now.toISOString(),
    createdBy: params.actor,
    updatedAt: params.now.toISOString(),
    updatedBy: params.actor,
  };
}

function emitEntityMutation(
  tenantId: string,
  blueprintIdentifier: string,
  mutation: string,
  actorType: ActorType,
): void {
  entityMutationsCounter.add(1, {
    'tayzu.tenant.id': tenantId,
    'tayzu.catalog.blueprint.identifier': blueprintIdentifier,
    'tayzu.catalog.mutation': mutation,
    'tayzu.actor.type': actorType,
  });
}

/** A two-field opaque cursor for `listRelated`'s `(relation, identifier)` keyset (design D10). */
interface RelatedCursorKey {
  readonly relation: string;
  readonly identifier: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function invalidRelatedCursor(): never {
  throw new CatalogError('CATALOG_VALIDATION_FAILED', 'Pagination cursor is invalid', {
    issues: [{ path: '/cursor', message: 'Pagination cursor is invalid' }],
  });
}

function encodeRelatedCursor(key: RelatedCursorKey): string {
  return Buffer.from(JSON.stringify({ r: key.relation, i: key.identifier }), 'utf8').toString(
    'base64url',
  );
}

function decodeRelatedCursor(cursor: string): RelatedCursorKey {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    invalidRelatedCursor();
  }
  if (!isRecord(parsed) || typeof parsed['r'] !== 'string' || typeof parsed['i'] !== 'string') {
    invalidRelatedCursor();
  }
  return { relation: parsed['r'], identifier: parsed['i'] };
}

/** Caches a delete's per-blueprint relation definitions and identifier, since referrers may span several blueprints. */
interface ReferrerCache {
  readonly relationDefsByBlueprintId: Map<string, LoadedRelationDefinitions>;
  readonly identifierByBlueprintId: Map<string, string>;
}

async function relationDefsFor(
  tx: EntityRepositoryTx,
  tenantId: string,
  blueprintId: string,
  cache: ReferrerCache,
): Promise<LoadedRelationDefinitions> {
  const cached = cache.relationDefsByBlueprintId.get(blueprintId);
  if (cached) return cached;
  const loaded = await loadEntityRelationDefinitions(tx, tenantId, blueprintId);
  cache.relationDefsByBlueprintId.set(blueprintId, loaded);
  return loaded;
}

async function blueprintIdentifierFor(
  tx: EntityRepositoryTx,
  tenantId: string,
  blueprintId: string,
  cache: ReferrerCache,
): Promise<string> {
  const cached = cache.identifierByBlueprintId.get(blueprintId);
  if (cached !== undefined) return cached;
  const found = await selectBlueprintIdentifierById(tx, tenantId, blueprintId);
  if (found === undefined) {
    throw new Error(`unreachable: blueprint ${blueprintId} vanished mid-transaction`);
  }
  cache.identifierByBlueprintId.set(blueprintId, found);
  return found;
}

/** Most readable referrer identifiers a delete error names; the rest are only counted (design D12). */
const MAX_NAMED_REFERRERS = 10;

/** Most delete-blocking referrers considered for redaction. */
const MAX_REFERRER_CANDIDATES = 1000;

/** design D12: names the referrers the caller can read (one batch `CheckResources(read)`) and counts the rest. */
async function redactReferrers(
  authz: CerbosClient,
  ctx: CatalogContext,
  identifiers: readonly string[],
): Promise<{ referrers: string[]; notVisible: number }> {
  const distinct = [...new Set(identifiers)];
  const candidates = distinct.slice(0, MAX_REFERRER_CANDIDATES);
  const { readable, notVisible } = await redactUnreadable({
    authz,
    tenantId: ctx.tenantId,
    actor: ctx.actor,
    principal: {
      roles: ctx.principal?.roles ?? [],
      teams: ctx.principal?.teams ?? [],
      moderatedBlueprints: ctx.principal?.moderatedBlueprints ?? [],
    },
    kind: RESOURCE_KINDS.catalogEntity,
    candidates: candidates.map((id) => ({ id })),
  });
  const readableSet = new Set(readable);
  return {
    referrers: candidates.filter((id) => readableSet.has(id)).slice(0, MAX_NAMED_REFERRERS),
    // Candidates beyond the cap cannot be checked, so they are reported as not visible.
    notVisible: notVisible + (distinct.length - candidates.length),
  };
}

/** Blocks a delete with the redacted referrer list. */
async function throwReferenceViolation(
  authz: CerbosClient,
  ctx: CatalogContext,
  message: string,
  identifiers: readonly string[],
): Promise<never> {
  const { referrers, notVisible } = await redactReferrers(authz, ctx, identifiers);
  throw new CatalogError('CATALOG_REFERENCE_VIOLATION', message, {
    details: notVisible > 0 ? { referrers, notVisible } : { referrers },
  });
}

/**
 * design Q65, 014 design D2: whether the caller may take the entity out of every referrer, each
 * judged on its own stored attributes and on the list of each relation that points to it. The
 * referrers are locked first, so nobody changes them in between. One that cannot be loaded is a deny
 * (fail closed). The checks go in batches, because all of it is locked meanwhile.
 */
async function mayUpdateReferrers(
  authz: CerbosClient,
  ctx: CatalogContext,
  client: PoolClient,
  referrers: readonly SpecReferrerRow[],
  ownership: EntityOwnershipOptions | undefined,
): Promise<boolean> {
  const entityIds = [...new Set(referrers.map((referrer) => referrer.source_entity_id))];
  await lockReferrers(drizzle(client), ctx.tenantId, entityIds);
  const stored = await loadEntityAuthzAttributesByIds({ ctx, client, entityIds, ownership });
  const listsOf = await loadEntityLists(
    ctx,
    client,
    referrers.map((referrer) => referrer.source_blueprint_identifier),
  );
  const checks: AuthorizationDeclaration[] = [];
  for (const referrer of referrers) {
    const attributes = stored.get(referrer.source_entity_id);
    if (attributes === undefined) return false;
    const { relation_identifier: relation, source_blueprint_identifier: blueprint } = referrer;
    const isOwner = relation === OWNER_TEAM_RELATION;
    const questions = askToUpdate(
      { blueprint, identifier: referrer.source_identifier },
      attributes,
      listsOf(blueprint),
      {
        changed: { scope: 'spec', relations: [relation] },
        // It is left without one, and then a member can make it theirs.
        newOwner: isOwner ? { tenantId: ctx.tenantId, createdBy: ctx.actor.id } : undefined,
      },
    );
    checks.push(...questions.map(({ declaration }) => declaration));
  }
  return (await callerMayEach(authz, ctx, checks)).every((allowed) => allowed);
}

interface BumpReferrerOptions {
  readonly bumpGeneration: boolean;
  readonly action: 'updated' | 'status_updated';
}

/** Rebuilds and bumps one referrer affected by another entity's delete, appending its own change event (design D9, spec "Detach on delete records every affected entity"). */
async function bumpReferrerAndAppendEvent(
  tx: EntityRepositoryTx,
  ctx: CatalogContext,
  referrerId: string,
  cache: ReferrerCache,
  options: BumpReferrerOptions,
): Promise<void> {
  const referrerRow = await selectEntityRowById(tx, ctx.tenantId, referrerId);
  if (!referrerRow) return; // deleted by another transaction since the referrers were read

  const relationDefs = await relationDefsFor(tx, ctx.tenantId, referrerRow.blueprint_id, cache);
  const blueprintIdentifier = await blueprintIdentifierFor(
    tx,
    ctx.tenantId,
    referrerRow.blueprint_id,
    cache,
  );
  const bags = await loadEntityRelationBags(tx, ctx.tenantId, referrerId, relationDefs);

  const now = new Date();
  const newVersion = referrerRow.version + 1;
  const newGeneration = options.bumpGeneration
    ? referrerRow.generation + 1
    : referrerRow.generation;

  await bumpEntityVersionRow(tx, {
    tenantId: ctx.tenantId,
    id: referrerId,
    version: newVersion,
    generation: options.bumpGeneration ? newGeneration : undefined,
    now,
    actor: ctx.actor,
  });

  const output = buildEntityOutput(
    blueprintIdentifier,
    { ...referrerRow, generation: newGeneration, version: newVersion },
    bags,
  );

  await appendChangeEvent(tx, {
    tenantId: ctx.tenantId,
    actor: ctx.actor,
    cause: ctx.cause,
    action: options.action,
    resourceKind: 'entity',
    blueprintIdentifier,
    resourceIdentifier: referrerRow.identifier,
    version: newVersion,
    changedFields: options.action === 'updated' ? ['spec'] : ['status'],
    snapshot: buildEntitySnapshot(output),
    traceId: trace.getActiveSpan()?.spanContext().traceId,
  });

  emitEntityMutation(
    ctx.tenantId,
    blueprintIdentifier,
    options.action === 'updated' ? 'updated' : 'status_updated',
    ctx.actor.type,
  );
}

/** PostgreSQL ended the transaction because of another one, so nothing is wrong inside. */
function deadlockAsConflict(error: unknown): unknown {
  return pgErrorInfo(error).code === DEADLOCK_DETECTED_SQLSTATE
    ? new CatalogError('CATALOG_VERSION_CONFLICT', 'Entity was updated by someone else')
    : error;
}

interface EntityWriteDependencies {
  readonly limits: CatalogLimits;
  readonly ownership: CreateEntityServiceOptions['ownership'];
  /** False where the operation around was authorized for something else (`reserved-entities.ts`). */
  readonly recheck?: boolean;
}

/**
 * After the locks of a write (014 design D3): the lists to decide with, when the blueprint has
 * permissions, or `undefined` when what was authorized before is still so.
 */
async function listsToDecide(
  {
    ctx,
    client,
    input,
    authorizedAttributes,
    decision,
  }: CatalogOperationHandlerParams<{ readonly blueprint: string }>,
  { isNew = false, ownership }: Pick<EntityWriteDependencies, 'ownership'> & { isNew?: boolean },
): Promise<EntityLists | undefined> {
  const lists = await findEntityLists(ctx, client, input.blueprint);
  if (lists !== undefined) return lists;
  // Its permissions were there before the locks, and are not: the blueprint is another one.
  if (decision.isPending) throw new AuthorizationError();
  if (!isNew) {
    await assertAuthorizedStateUnchanged({
      ctx,
      client,
      input,
      authorized: authorizedAttributes,
      ownership,
    });
  }
  return undefined;
}

/**
 * What the entity would be with the owner that `input` gives it, or `undefined` when it keeps the
 * one it has.
 */
function withNewOwner(
  input: unknown,
  stored: NonNullable<AuthorizationDeclaration['attributes']>,
  next: EntityAuthzAttributes,
): EntityAuthzAttributes | undefined {
  const replaces = (input as { mode?: unknown }).mode === 'replace';
  // Task 13.6b (002 VCDM M15): a replace that omits `ownerTeam` would silently release
  // ownership, so it is refused; naming a team (or `merge`) is the way to change it.
  if (replaces && stored['ownerTeam'] !== undefined && next['ownerTeam'] === undefined) {
    throw new AuthorizationError();
  }
  if (next['ownerTeam'] === undefined && !replaces) return undefined;
  return next['ownerTeam'] === stored['ownerTeam'] ? undefined : next;
}

/** The body of `entity.upsert`, in the transaction that it receives. */
export function upsertEntityHandler({
  limits,
  ownership,
  mustExist = false,
  recheck = true,
}: EntityWriteDependencies & { readonly mustExist?: boolean }): CatalogOperationHandler<
  UpsertEntityInput,
  InternalUpsertOutput
> {
  return async (params) => {
    const { ctx, client, input: rawInput, authorizedAttributes, decision } = params;
    const input = parseSafeEntityInput(rawInput, limits) as UpsertEntityInput;
    const tx = drizzle(client);
    trace.getActiveSpan()?.setAttribute(BLUEPRINT_IDENTIFIER_ATTRIBUTE, input.blueprint);
    const identifier = parseEntityIdentifier(input.identifier, '/identifier');
    trace
      .getActiveSpan()
      ?.setAttribute(ENTITY_IDENTIFIER_ATTRIBUTE, maskUserIdentifier(input.blueprint, identifier));
    trace.getActiveSpan()?.setAttribute('tayzu.catalog.upsert.mode', input.mode);
    denyIfReserved(ctx, input.blueprint, 'entity_write');

    const blueprintRow = await selectBlueprintRow(tx, ctx.tenantId, input.blueprint, {
      forShare: true,
    });
    if (!blueprintRow) throw new CatalogError('CATALOG_NOT_FOUND', 'Blueprint not found');

    const relationDefs = await loadEntityRelationDefinitions(tx, ctx.tenantId, blueprintRow.id);
    const currentRow = await selectEntityRow(tx, ctx.tenantId, blueprintRow.id, identifier, {
      forUpdate: true,
    });
    // Missing now, or when the write was authorized: before the re-check, which would refuse it.
    if (mustExist && (!currentRow || authorizedAttributes === undefined)) {
      throw new CatalogError('CATALOG_NOT_FOUND', 'Entity not found');
    }
    const lists = recheck ? await listsToDecide(params, { ownership }) : undefined;

    if (
      currentRow &&
      input.expectedVersion !== undefined &&
      input.expectedVersion !== currentRow.version
    ) {
      throw new CatalogError('CATALOG_VERSION_CONFLICT', 'Entity was updated by someone else');
    }

    const title = parseEntityTitle(input.title, '/title');
    const icon = parseEntityIcon(input.icon, limits);

    let currentSpecRelations: Record<string, string | string[]> = {};
    let currentStatusRelations: Record<string, string | string[]> = {};
    if (currentRow) {
      const bags = await loadEntityRelationBags(tx, ctx.tenantId, currentRow.id, relationDefs);
      currentSpecRelations = bags.spec;
      currentStatusRelations = bags.status;
    }

    const currentSpec = currentRow
      ? {
          properties: currentRow.spec_properties as Record<string, unknown>,
          relations: currentSpecRelations,
        }
      : undefined;
    const nextSpec = applyWrite(
      currentSpec,
      { properties: input.spec?.properties, relations: input.spec?.relations },
      input.mode,
    );
    assertEntitySpecSize(nextSpec, limits);

    const schema = blueprintRow.schema as ParsedPropertySchema;
    const validatedProperties = runEntityValidation(
      schema,
      nextSpec.properties,
      '/spec/properties',
      limits,
      {
        tenantId: ctx.tenantId,
        blueprintIdentifier: input.blueprint,
        blueprintVersion: blueprintRow.version,
        scope: 'spec',
      },
    );
    const relationValues = validateRelationValues(
      relationDefs.definitions,
      nextSpec.relations,
      'spec',
      { limits },
    );
    const { resolved, totalTargets } = await resolveRelationsIfDeclared(
      tx,
      ctx.tenantId,
      relationDefs,
      relationValues,
      'spec',
    );
    if (totalTargets > 0) {
      trace.getActiveSpan()?.setAttribute('tayzu.catalog.relation.target.count', totalTargets);
    }

    const now = new Date();
    const titleIconUnchanged =
      currentRow !== undefined &&
      title === currentRow.title &&
      (icon ?? null) === (currentRow.icon ?? null);

    if (lists !== undefined) {
      const entity = { blueprint: input.blueprint, identifier };
      const next = await newEntityAuthzAttributes({
        ctx,
        input,
        ownership,
        withClient: (read) => read(client),
      });
      const stored =
        currentRow && (await loadEntityAuthzAttributes({ ctx, client, input: entity, ownership }));
      await decide(
        decision,
        currentRow === undefined || stored === undefined
          ? askToCreate(entity, next, lists, input.spec)
          : askToUpdate(entity, stored, lists, {
              changed: {
                scope: 'spec',
                properties: changedNames(
                  currentRow.spec_properties as Record<string, unknown>,
                  validatedProperties,
                  input.spec?.properties,
                ),
                relations: changedRelations(
                  currentSpecRelations,
                  relationValues,
                  input.spec?.relations,
                ),
              },
              changesTitle: !titleIconUnchanged,
              newOwner: withNewOwner(input, stored, next),
            }),
      );
    }

    if (currentRow) {
      const propertiesUnchanged = areCanonicallyEqual(
        validatedProperties,
        currentRow.spec_properties,
      );
      const relationsUnchanged = areCanonicallyEqual(relationValues, currentSpecRelations);

      if (propertiesUnchanged && relationsUnchanged && titleIconUnchanged) {
        const output: UpsertEntityOutput = {
          ...buildEntityOutput(input.blueprint, currentRow, {
            spec: currentSpecRelations,
            status: currentStatusRelations,
          }),
          outcome: 'unchanged',
        };
        // design.md, Spans table: tayzu.catalog.mutation's conditional
        // attribute records 'unchanged' too, exactly like 'created' and
        // 'updated' below -- an idempotent upsert is not a mutation (no
        // counter increment, no change event), but it is still one of the
        // attribute's three enumerated values.
        trace.getActiveSpan()?.setAttribute('tayzu.catalog.mutation', 'unchanged');
        return { output: { entity: output, entityId: currentRow.id } };
      }

      const specUnchanged = propertiesUnchanged && relationsUnchanged;
      const generation = specUnchanged ? currentRow.generation : currentRow.generation + 1;
      const version = currentRow.version + 1;

      await updateEntitySpecRow(tx, {
        tenantId: ctx.tenantId,
        id: currentRow.id,
        title,
        icon,
        specProperties: validatedProperties,
        generation,
        version,
        now,
        actor: ctx.actor,
      });

      if (!relationsUnchanged) {
        await deleteEntityRelationEdgesForSource(tx, ctx.tenantId, currentRow.id, 'spec');
        await writeRelationEdges(tx, ctx.tenantId, currentRow.id, 'spec', relationDefs, resolved);
      }

      const output: UpsertEntityOutput = {
        blueprint: input.blueprint,
        identifier,
        title,
        icon,
        spec: { properties: validatedProperties, relations: relationValues },
        status: buildStatusOutput(currentRow, currentStatusRelations),
        generation,
        version,
        createdAt: new Date(currentRow.created_at).toISOString(),
        createdBy: {
          type: currentRow.created_by_type as ActorType,
          id: currentRow.created_by_id,
        },
        updatedAt: now.toISOString(),
        updatedBy: ctx.actor,
        outcome: 'updated',
      };

      const traceId = trace.getActiveSpan()?.spanContext().traceId;
      const changeEventSeq = await appendChangeEvent(tx, {
        tenantId: ctx.tenantId,
        actor: ctx.actor,
        cause: ctx.cause,
        action: 'updated',
        resourceKind: 'entity',
        blueprintIdentifier: input.blueprint,
        resourceIdentifier: identifier,
        version,
        changedFields: ['title', 'icon', 'spec'],
        snapshot: buildEntitySnapshot(output),
        traceId,
      });
      await keepTimers(
        tx,
        { tenantId: ctx.tenantId, entityId: currentRow.id },
        {
          schema,
          before: currentRow.spec_properties,
          after: validatedProperties,
          setSeq: changeEventSeq,
          now,
        },
      );

      emitEntityMutation(ctx.tenantId, input.blueprint, 'updated', ctx.actor.type);
      trace.getActiveSpan()?.setAttribute('tayzu.catalog.mutation', 'updated');

      return {
        output: { entity: output, entityId: currentRow.id },
        audit: {
          mutation: 'updated',
          resourceKind: 'entity',
          blueprintIdentifier: input.blueprint,
          resourceIdentifier: identifier,
          version,
          changeEventSeq,
        },
      };
    }

    // No current row: behaves like `create`.
    const id = uuidv7();
    try {
      await insertEntityRow(tx, {
        id,
        tenantId: ctx.tenantId,
        blueprintId: blueprintRow.id,
        identifier,
        title,
        icon,
        specProperties: validatedProperties,
        generation: 1,
        version: 1,
        now,
        actor: ctx.actor,
      });
    } catch (error) {
      throwMappedEntityWriteError(error);
    }

    await writeRelationEdges(tx, ctx.tenantId, id, 'spec', relationDefs, resolved);

    const output: UpsertEntityOutput = {
      ...buildFreshEntityOutput({
        blueprintIdentifier: input.blueprint,
        identifier,
        title,
        icon,
        specProperties: validatedProperties,
        specRelations: relationValues,
        generation: 1,
        version: 1,
        now,
        actor: ctx.actor,
      }),
      outcome: 'created',
    };

    const traceId = trace.getActiveSpan()?.spanContext().traceId;
    const changeEventSeq = await appendChangeEvent(tx, {
      tenantId: ctx.tenantId,
      actor: ctx.actor,
      cause: ctx.cause,
      action: 'created',
      resourceKind: 'entity',
      blueprintIdentifier: input.blueprint,
      resourceIdentifier: identifier,
      version: 1,
      changedFields: ['title', 'icon', 'spec'],
      snapshot: buildEntitySnapshot(output),
      traceId,
    });
    await keepTimers(
      tx,
      { tenantId: ctx.tenantId, entityId: id },
      { schema, after: validatedProperties, setSeq: changeEventSeq, now },
    );

    emitEntityMutation(ctx.tenantId, input.blueprint, 'created', ctx.actor.type);
    trace.getActiveSpan()?.setAttribute('tayzu.catalog.mutation', 'created');

    return {
      output: { entity: output, entityId: id },
      audit: {
        mutation: 'created',
        resourceKind: 'entity',
        blueprintIdentifier: input.blueprint,
        resourceIdentifier: identifier,
        version: 1,
        changeEventSeq,
      },
    };
  };
}

/** The body of `entity.delete`, in the transaction that it receives. */
export function deleteEntityHandler({
  authz,
  limits,
  ownership,
  deletion,
  recheck = true,
}: EntityWriteDependencies &
  Pick<InternalEntityServiceOptions, 'deletion'> & {
    readonly authz: CerbosClient;
  }): CatalogOperationHandler<DeleteEntityInput, { readonly detached: number }> {
  return async (params) => {
    const { ctx, client, input, decision } = params;
    const tx = drizzle(client);
    trace.getActiveSpan()?.setAttribute(BLUEPRINT_IDENTIFIER_ATTRIBUTE, input.blueprint);
    trace
      .getActiveSpan()
      ?.setAttribute(
        ENTITY_IDENTIFIER_ATTRIBUTE,
        maskUserIdentifier(input.blueprint, input.identifier),
      );
    const detachReferences = deletion !== undefined || (input.detachReferences ?? false);
    trace.getActiveSpan()?.setAttribute('tayzu.catalog.detach_references', detachReferences);
    denyIfReserved(ctx, input.blueprint, 'entity_write');

    const blueprintRow = await selectBlueprintRow(tx, ctx.tenantId, input.blueprint, {
      forShare: true,
    });
    if (!blueprintRow) throw new CatalogError('CATALOG_NOT_FOUND', 'Blueprint not found');

    const row = await selectEntityRow(tx, ctx.tenantId, blueprintRow.id, input.identifier, {
      forUpdate: true,
    });
    const lists = recheck ? await listsToDecide(params, { ownership }) : undefined;
    if (lists !== undefined) {
      const stored = await loadEntityAuthzAttributes({ ctx, client, input, ownership });
      await decide(decision, askToDelete(input, stored ?? {}, lists));
    }
    if (!row) throw new CatalogError('CATALOG_NOT_FOUND', 'Entity not found');
    if (input.expectedVersion !== undefined && input.expectedVersion !== row.version) {
      throw new CatalogError('CATALOG_VERSION_CONFLICT', 'Entity was updated by someone else');
    }

    const relationDefs = await loadEntityRelationDefinitions(tx, ctx.tenantId, blueprintRow.id);
    const ownBags = await loadEntityRelationBags(tx, ctx.tenantId, row.id, relationDefs);
    const snapshot = buildEntitySnapshot(buildEntityOutput(input.blueprint, row, ownBags));

    const cache: ReferrerCache = {
      relationDefsByBlueprintId: new Map([[blueprintRow.id, relationDefs]]),
      identifierByBlueprintId: new Map([[blueprintRow.id, input.blueprint]]),
    };

    const specReferrers = await selectSpecReferrers(tx, ctx.tenantId, row.id);

    const holders = specReferrers.filter((referrer) =>
      deletion === undefined
        ? !detachReferences
        : referrer.source_blueprint_identifier !== deletion.detaches.blueprint ||
          referrer.relation_identifier !== deletion.detaches.relation,
    );
    const refuse = (message: string) =>
      throwReferenceViolation(
        authz,
        deletion?.refusalReader ?? ctx,
        message,
        // A person's identifier is an email: a deletion that detaches people never names them.
        (deletion === undefined ? specReferrers : holders).map((r) => r.source_identifier),
      );

    if (holders.length > 0) return refuse('Entity is still referenced');
    if (specReferrers.some((referrer) => referrer.required)) {
      return refuse('A required relation blocks detach');
    }

    const referrersById = new Map(specReferrers.map((r) => [r.source_entity_id, r]));
    if (referrersById.size > limits.detach.maxReferrers) {
      throw new CatalogError('CATALOG_LIMIT_EXCEEDED', 'Too many referrers to detach', {
        details: { limit: 'detach.maxReferrers' },
      });
    }

    // Q65: every referrer must be updatable by the caller before any edge is detached.
    if (!(await mayUpdateReferrers(authz, ctx, client, specReferrers, ownership))) {
      return refuse('Entity is still referenced');
    }

    if (referrersById.size > 0) {
      await deleteEntityRelationEdgesForTarget(tx, ctx.tenantId, row.id, 'spec');
      for (const referrerId of referrersById.keys()) {
        await bumpReferrerAndAppendEvent(tx, ctx, referrerId, cache, {
          bumpGeneration: true,
          action: 'updated',
        });
      }
      trace.getActiveSpan()?.setAttribute('tayzu.catalog.detached.count', referrersById.size);
    }

    // Observed (status) references never block a delete: always removed (spec "Entity read, list and delete").
    // Q81: status edges are system-written and point at the deleted entity, so detaching them needs no `update` on each observer (unlike spec edges, Q65).
    const statusReferrerIds = await selectDistinctStatusReferrerIds(tx, ctx.tenantId, row.id);
    if (statusReferrerIds.length > 0) {
      await deleteEntityRelationEdgesForTarget(tx, ctx.tenantId, row.id, 'status');
      for (const referrerId of statusReferrerIds) {
        await bumpReferrerAndAppendEvent(tx, ctx, referrerId, cache, {
          bumpGeneration: false,
          action: 'status_updated',
        });
      }
    }

    try {
      await deleteEntityRow(tx, ctx.tenantId, row.id);
    } catch (error) {
      throwMappedEntityWriteError(error);
    }

    const traceId = trace.getActiveSpan()?.spanContext().traceId;
    const changeEventSeq = await appendChangeEvent(tx, {
      tenantId: ctx.tenantId,
      actor: ctx.actor,
      cause: ctx.cause,
      action: 'deleted',
      resourceKind: 'entity',
      blueprintIdentifier: input.blueprint,
      resourceIdentifier: input.identifier,
      version: row.version,
      changedFields: [],
      snapshot,
      traceId,
    });

    emitEntityMutation(ctx.tenantId, input.blueprint, 'deleted', ctx.actor.type);

    return {
      output: { detached: referrersById.size },
      audit: {
        mutation: 'deleted',
        resourceKind: 'entity',
        blueprintIdentifier: input.blueprint,
        resourceIdentifier: input.identifier,
        version: row.version,
        changeEventSeq,
      },
    };
  };
}

export function createEntityService(options: CreateEntityServiceOptions): EntityService {
  const service = createInternalEntityService(options, {});
  return {
    ...service,
    upsert: async (rawContext, input) => (await service.upsert(rawContext, input)).entity,
    delete: async (rawContext, input) => {
      await service.delete(rawContext, input);
    },
  };
}

export function createInternalEntityService(
  options: CreateEntityServiceOptions,
  { upsertMustExist = false, deletion }: InternalEntityServiceOptions,
): InternalEntityService {
  const { pool, authz, ownership, deadlockIsConflict = false } = options;
  const limits = options.limits ?? defaultCatalogLimits;
  const loadEntityAttributes = (params: {
    readonly ctx: CatalogContext;
    readonly client: PoolClient;
    readonly input: unknown;
  }) => loadEntityAuthzAttributes({ ...params, ownership });
  /** For an upsert, whose checks run between transactions: it opens one only to read an owner. */
  const upsertedEntityAttributes = (ctx: CatalogContext, input: unknown) =>
    newEntityAuthzAttributes({
      ctx,
      input,
      ownership,
      withClient: (read) => withTenantTransaction(pool, ctx, read),
    });

  /** Of the input that nobody checked yet. */
  const entityOf = (input: unknown) => ({
    blueprint: inputString(input, 'blueprint'),
    identifier: inputString(input, 'identifier'),
  });

  const create = defineCatalogOperation<CreateEntityInput, EntityOutput>({
    name: 'entity.create',
    pool,
    authz,
    ...(deadlockIsConflict && { mapError: deadlockAsConflict }),
    loadAttributes: ({ ctx, client, input }) =>
      newEntityAuthzAttributes({ ctx, input, ownership, withClient: (read) => read(client) }),
    authorization: ({ input }) => entityCheck(entityOf(input), 'create', GENERAL_RULE),
    decidesInside: decidesAfterLocks,
    handler: async (params) => {
      const { ctx, client, input: rawInput, decision } = params;
      const input = parseSafeEntityInput(rawInput, limits) as CreateEntityInput;
      const tx = drizzle(client);
      trace.getActiveSpan()?.setAttribute(BLUEPRINT_IDENTIFIER_ATTRIBUTE, input.blueprint);
      const identifier = parseEntityIdentifier(input.identifier, '/identifier');
      trace
        .getActiveSpan()
        ?.setAttribute(
          ENTITY_IDENTIFIER_ATTRIBUTE,
          maskUserIdentifier(input.blueprint, identifier),
        );
      denyIfReserved(ctx, input.blueprint, 'entity_write');

      const blueprintRow = await selectBlueprintRow(tx, ctx.tenantId, input.blueprint, {
        forShare: true,
      });
      if (!blueprintRow) throw new CatalogError('CATALOG_NOT_FOUND', 'Blueprint not found');

      const lists = await listsToDecide(params, { isNew: true, ownership });
      if (lists !== undefined) {
        const next = await newEntityAuthzAttributes({
          ctx,
          input,
          ownership,
          withClient: (read) => read(client),
        });
        const entity = { blueprint: input.blueprint, identifier };
        await decide(decision, askToCreate(entity, next, lists, input.spec));
      }

      const relationDefs = await loadEntityRelationDefinitions(tx, ctx.tenantId, blueprintRow.id);

      const title = parseEntityTitle(input.title, '/title');
      const icon = parseEntityIcon(input.icon, limits);

      const nextSpec = applyWrite(
        undefined,
        { properties: input.spec?.properties, relations: input.spec?.relations },
        'replace',
      );
      assertEntitySpecSize(nextSpec, limits);

      const schema = blueprintRow.schema as ParsedPropertySchema;
      const validatedProperties = runEntityValidation(
        schema,
        nextSpec.properties,
        '/spec/properties',
        limits,
        {
          tenantId: ctx.tenantId,
          blueprintIdentifier: input.blueprint,
          blueprintVersion: blueprintRow.version,
          scope: 'spec',
        },
      );
      const relationValues = validateRelationValues(
        relationDefs.definitions,
        nextSpec.relations,
        'spec',
        { limits },
      );
      const { resolved, totalTargets } = await resolveRelationsIfDeclared(
        tx,
        ctx.tenantId,
        relationDefs,
        relationValues,
        'spec',
      );
      if (totalTargets > 0) {
        trace.getActiveSpan()?.setAttribute('tayzu.catalog.relation.target.count', totalTargets);
      }

      const id = uuidv7();
      const now = new Date();

      try {
        await insertEntityRow(tx, {
          id,
          tenantId: ctx.tenantId,
          blueprintId: blueprintRow.id,
          identifier,
          title,
          icon,
          specProperties: validatedProperties,
          generation: 1,
          version: 1,
          now,
          actor: ctx.actor,
        });
      } catch (error) {
        throwMappedEntityWriteError(error);
      }

      await writeRelationEdges(tx, ctx.tenantId, id, 'spec', relationDefs, resolved);

      const output = buildFreshEntityOutput({
        blueprintIdentifier: input.blueprint,
        identifier,
        title,
        icon,
        specProperties: validatedProperties,
        specRelations: relationValues,
        generation: 1,
        version: 1,
        now,
        actor: ctx.actor,
      });

      const traceId = trace.getActiveSpan()?.spanContext().traceId;
      const changeEventSeq = await appendChangeEvent(tx, {
        tenantId: ctx.tenantId,
        actor: ctx.actor,
        cause: ctx.cause,
        action: 'created',
        resourceKind: 'entity',
        blueprintIdentifier: input.blueprint,
        resourceIdentifier: identifier,
        version: 1,
        changedFields: ['title', 'icon', 'spec'],
        snapshot: buildEntitySnapshot(output),
        traceId,
      });
      await keepTimers(
        tx,
        { tenantId: ctx.tenantId, entityId: id },
        { schema, after: validatedProperties, setSeq: changeEventSeq, now },
      );

      emitEntityMutation(ctx.tenantId, input.blueprint, 'created', ctx.actor.type);

      return {
        output,
        audit: {
          mutation: 'created',
          resourceKind: 'entity',
          blueprintIdentifier: input.blueprint,
          resourceIdentifier: identifier,
          version: 1,
          changeEventSeq,
        },
      };
    },
  });

  const upsert = defineCatalogOperation<UpsertEntityInput, InternalUpsertOutput>({
    name: 'entity.upsert',
    pool,
    authz,
    ...(deadlockIsConflict && { mapError: deadlockAsConflict }),
    loadAttributes: loadEntityAttributes,
    ...(!upsertMustExist && {
      authorizationWhenMissing: async ({ ctx, input }) =>
        entityCheck(
          entityOf(input),
          'create',
          await upsertedEntityAttributes(ctx, input),
          GENERAL_RULE,
        ),
    }),
    // Design Q63: handing an entity to another team also needs `create` for it.
    additionalAuthorization: async ({ ctx, input, stored }) => {
      const next = withNewOwner(input, stored, await upsertedEntityAttributes(ctx, input));
      return next && entityCheck(entityOf(input), 'create', next, GENERAL_RULE);
    },
    authorization: ({ input }) => entityCheck(entityOf(input), 'update', GENERAL_RULE),
    decidesInside: decidesAfterLocks,
    handler: upsertEntityHandler({ limits, ownership, mustExist: upsertMustExist }),
  });

  const writeStatus = defineCatalogOperation<WriteEntityStatusInput, EntityOutput>({
    name: 'entity.status.write',
    pool,
    authz,
    loadAttributes: loadEntityAttributes,
    authorization: ({ input }) => entityCheck(entityOf(input), 'update', GENERAL_RULE),
    decidesInside: decidesAfterLocks,
    handler: async (params) => {
      const { ctx, client, input: rawInput, decision } = params;
      const input = parseSafeEntityInput(rawInput, limits) as WriteEntityStatusInput;
      const tx = drizzle(client);
      trace.getActiveSpan()?.setAttribute(BLUEPRINT_IDENTIFIER_ATTRIBUTE, input.blueprint);
      const identifier = parseEntityIdentifier(input.identifier, '/identifier');
      trace
        .getActiveSpan()
        ?.setAttribute(
          ENTITY_IDENTIFIER_ATTRIBUTE,
          maskUserIdentifier(input.blueprint, identifier),
        );
      const source = parseStatusSource(input.source, limits);
      trace.getActiveSpan()?.setAttribute('tayzu.catalog.status.source', source);
      denyIfReserved(ctx, input.blueprint, 'entity_write');

      const blueprintRow = await selectBlueprintRow(tx, ctx.tenantId, input.blueprint, {
        forShare: true,
      });
      if (!blueprintRow) throw new CatalogError('CATALOG_NOT_FOUND', 'Blueprint not found');

      const relationDefs = await loadEntityRelationDefinitions(tx, ctx.tenantId, blueprintRow.id);
      const currentRow = await selectEntityRow(tx, ctx.tenantId, blueprintRow.id, identifier, {
        forUpdate: true,
      });
      if (!currentRow) throw new CatalogError('CATALOG_NOT_FOUND', 'Entity not found');

      if (input.observedGeneration > currentRow.generation) {
        throw new CatalogError(
          'CATALOG_VALIDATION_FAILED',
          'Observed generation is from the future',
          {
            issues: [
              { path: '/observedGeneration', message: 'Observed generation is from the future' },
            ],
          },
        );
      }

      const rawStatusProperties = input.properties ?? {};
      assertEntityStatusSize(
        { properties: rawStatusProperties, relations: input.relations ?? {} },
        limits,
      );

      const statusSchema = blueprintRow.status_schema as ParsedPropertySchema | null;
      if (statusSchema === null && Object.keys(rawStatusProperties).length > 0) {
        throw new CatalogError('CATALOG_VALIDATION_FAILED', 'Blueprint has no statusSchema', {
          issues: [{ path: '/status/properties', message: 'Blueprint has no statusSchema' }],
        });
      }
      const validatedStatusProperties: Record<string, unknown> =
        statusSchema === null
          ? {}
          : runEntityValidation(statusSchema, rawStatusProperties, '/status/properties', limits, {
              tenantId: ctx.tenantId,
              blueprintIdentifier: input.blueprint,
              blueprintVersion: blueprintRow.version,
              scope: 'status',
            });

      const statusRelationValues = validateRelationValues(
        relationDefs.definitions,
        input.relations ?? {},
        'status',
        {
          limits,
        },
      );
      const { resolved, totalTargets } = await resolveRelationsIfDeclared(
        tx,
        ctx.tenantId,
        relationDefs,
        statusRelationValues,
        'status',
      );
      if (totalTargets > 0) {
        trace.getActiveSpan()?.setAttribute('tayzu.catalog.relation.target.count', totalTargets);
      }

      const lists = await listsToDecide(params, { ownership });
      if (lists !== undefined) {
        const entity = { blueprint: input.blueprint, identifier };
        const stored = await loadEntityAuthzAttributes({ ctx, client, input: entity, ownership });
        const bags = await loadEntityRelationBags(tx, ctx.tenantId, currentRow.id, relationDefs);
        const relations = changedRelations(bags.status, statusRelationValues, input.relations);
        const changed = { scope: 'status', relations } as const;
        await decide(decision, askToUpdate(entity, stored ?? {}, lists, { changed }));
      }

      const now = new Date();
      const version = currentRow.version + 1;

      await updateEntityStatusRow(tx, {
        tenantId: ctx.tenantId,
        id: currentRow.id,
        statusProperties: validatedStatusProperties,
        statusObservedGeneration: input.observedGeneration,
        statusObservedAt: now,
        statusSource: source,
        version,
        now,
        actor: ctx.actor,
      });

      await deleteEntityRelationEdgesForSource(tx, ctx.tenantId, currentRow.id, 'status');
      await writeRelationEdges(tx, ctx.tenantId, currentRow.id, 'status', relationDefs, resolved);

      const specBags = await loadEntityRelationBags(tx, ctx.tenantId, currentRow.id, relationDefs);

      const output: EntityOutput = {
        blueprint: input.blueprint,
        identifier,
        title: currentRow.title,
        icon: currentRow.icon ?? undefined,
        spec: {
          properties: currentRow.spec_properties as Record<string, unknown>,
          relations: specBags.spec,
        },
        status: {
          properties: validatedStatusProperties,
          relations: statusRelationValues,
          observedGeneration: input.observedGeneration,
          observedAt: now.toISOString(),
          source,
        },
        generation: currentRow.generation,
        version,
        createdAt: new Date(currentRow.created_at).toISOString(),
        createdBy: { type: currentRow.created_by_type as ActorType, id: currentRow.created_by_id },
        updatedAt: now.toISOString(),
        updatedBy: ctx.actor,
      };

      const traceId = trace.getActiveSpan()?.spanContext().traceId;
      const changeEventSeq = await appendChangeEvent(tx, {
        tenantId: ctx.tenantId,
        actor: ctx.actor,
        cause: ctx.cause,
        action: 'status_updated',
        resourceKind: 'entity',
        blueprintIdentifier: input.blueprint,
        resourceIdentifier: identifier,
        version,
        changedFields: ['status'],
        snapshot: buildEntitySnapshot(output),
        traceId,
      });

      emitEntityMutation(ctx.tenantId, input.blueprint, 'status_updated', ctx.actor.type);

      return {
        output,
        audit: {
          mutation: 'status_updated',
          resourceKind: 'entity',
          blueprintIdentifier: input.blueprint,
          resourceIdentifier: identifier,
          version,
          changeEventSeq,
        },
      };
    },
  });

  const get = defineCatalogOperation<GetEntityInput, EntityOutput>({
    name: 'entity.get',
    pool,
    authz,
    loadAttributes: loadEntityAttributes,
    authorization: ({ input }) => ({
      kind: RESOURCE_KINDS.catalogEntity,
      action: 'view',
      resourceId: maskUserIdentifier(
        inputString(input, 'blueprint'),
        inputString(input, 'identifier'),
      ),
      attributes: { blueprintId: inputString(input, 'blueprint') },
    }),
    handler: async ({ ctx, client, input }) => {
      trace.getActiveSpan()?.setAttribute(BLUEPRINT_IDENTIFIER_ATTRIBUTE, input.blueprint);
      trace
        .getActiveSpan()
        ?.setAttribute(
          ENTITY_IDENTIFIER_ATTRIBUTE,
          maskUserIdentifier(input.blueprint, input.identifier),
        );
      const tx = drizzle(client);

      const blueprintId = await findBlueprintIdByIdentifier(tx, ctx.tenantId, input.blueprint);
      if (blueprintId === undefined)
        throw new CatalogError('CATALOG_NOT_FOUND', 'Entity not found');

      const row = await selectEntityRow(tx, ctx.tenantId, blueprintId, input.identifier);
      if (!row) throw new CatalogError('CATALOG_NOT_FOUND', 'Entity not found');

      const relationDefs = await loadEntityRelationDefinitions(tx, ctx.tenantId, blueprintId);
      const bags = await loadEntityRelationBags(tx, ctx.tenantId, row.id, relationDefs);

      const ignoredTimers = await selectIgnoredTimers(tx, ctx.tenantId, row.id);

      return {
        output: {
          ...buildEntityOutput(input.blueprint, row, bags),
          ...(ignoredTimers.length > 0 && { ignoredTimers }),
        },
      };
    },
  });

  const list = defineCatalogOperation<ListEntitiesInput, ListEntitiesOutput>({
    name: 'entity.list',
    pool,
    authz,
    authorization: PLAN_AUTHORIZED,
    handler: async ({ ctx, client, input }) => {
      recordPageRequest(input, limits);
      const request = parsePageRequest(input, limits);
      const { blueprint } = input;
      const tx = drizzle(client);
      return { output: await readEntityPage({ tx, authz, ctx, blueprint, request }) };
    },
  });

  // Both read the same tables for the same person, so they share the places.
  const searches = {
    ...options.query,
    places: options.query?.places ?? createQueryPlaces(options.query),
  };
  const query = defineEntityQuery({ pool, authz, limits, ...searches });
  const computed = defineEntityComputed({ pool, authz, limits, ownership, ...searches });

  const doDelete = defineCatalogOperation<DeleteEntityInput, { readonly detached: number }>({
    name: 'entity.delete',
    pool,
    authz,
    ...(deadlockIsConflict && { mapError: deadlockAsConflict }),
    loadAttributes: loadEntityAttributes,
    authorization: ({ input }) => entityCheck(entityOf(input), 'delete', GENERAL_RULE),
    decidesInside: decidesAfterLocks,
    handler: deleteEntityHandler({ authz, limits, ownership, deletion }),
  });

  const listRelated = defineCatalogOperation<ListRelatedInput, ListRelatedOutput>({
    name: 'entity.related.list',
    pool,
    authz,
    loadAttributes: loadEntityAttributes,
    authorization: ({ input }) => ({
      kind: RESOURCE_KINDS.catalogEntity,
      action: 'view',
      resourceId: maskUserIdentifier(
        inputString(input, 'blueprint'),
        inputString(input, 'identifier'),
      ),
      attributes: { blueprintId: inputString(input, 'blueprint') },
    }),
    handler: async ({ ctx, client, input }) => {
      trace.getActiveSpan()?.setAttribute(BLUEPRINT_IDENTIFIER_ATTRIBUTE, input.blueprint);
      trace
        .getActiveSpan()
        ?.setAttribute(
          ENTITY_IDENTIFIER_ATTRIBUTE,
          maskUserIdentifier(input.blueprint, input.identifier),
        );
      trace.getActiveSpan()?.setAttribute('tayzu.catalog.related.direction', input.direction);
      const scopeFilter = input.scope ?? 'both';
      trace.getActiveSpan()?.setAttribute('tayzu.catalog.related.scope', scopeFilter);

      const pageSize = input.pageSize ?? limits.pagination.defaultPageSize;
      if (pageSize > limits.pagination.maxPageSize) {
        throw new CatalogError('CATALOG_LIMIT_EXCEEDED', 'Page size exceeds the limit', {
          details: { limit: 'pagination.maxPageSize' },
        });
      }
      if (input.cursor !== undefined) assertCursorLength(input.cursor, limits);
      const after = input.cursor !== undefined ? decodeRelatedCursor(input.cursor) : undefined;
      const dbScope = scopeFilter === 'both' ? undefined : scopeFilter;

      const tx = drizzle(client);
      const blueprintId = await findBlueprintIdByIdentifier(tx, ctx.tenantId, input.blueprint);
      if (blueprintId === undefined)
        throw new CatalogError('CATALOG_NOT_FOUND', 'Entity not found');
      const entityRow = await selectEntityRow(tx, ctx.tenantId, blueprintId, input.identifier);
      if (!entityRow) throw new CatalogError('CATALOG_NOT_FOUND', 'Entity not found');

      let items: RelatedEntityItem[];
      let lastKey: RelatedCursorKey | undefined;

      if (input.direction === 'forward') {
        const rows = await selectForwardRelatedPage(tx, ctx.tenantId, entityRow.id, {
          scope: dbScope,
          limit: pageSize,
          after,
        });
        const hasMore = rows.length > pageSize;
        const pageRows = hasMore ? rows.slice(0, pageSize) : rows;
        items = pageRows.map((row) => ({
          relation: row.relation_identifier,
          scope: row.scope as 'spec' | 'status',
          sourceBlueprint: input.blueprint,
          entity: {
            blueprint: row.target_blueprint_identifier,
            identifier: row.target_identifier,
            title: row.target_title,
          },
        }));
        const last = pageRows[pageRows.length - 1];
        lastKey =
          hasMore && last
            ? { relation: last.relation_identifier, identifier: last.target_identifier }
            : undefined;
      } else {
        const rows = await selectBackwardRelatedPage(tx, ctx.tenantId, entityRow.id, {
          scope: dbScope,
          limit: pageSize,
          after,
        });
        const hasMore = rows.length > pageSize;
        const pageRows = hasMore ? rows.slice(0, pageSize) : rows;
        items = pageRows.map((row) => ({
          relation: row.relation_identifier,
          scope: row.scope as 'spec' | 'status',
          sourceBlueprint: row.source_blueprint_identifier,
          entity: {
            blueprint: row.source_blueprint_identifier,
            identifier: row.source_identifier,
            title: row.source_title,
          },
        }));
        const last = pageRows[pageRows.length - 1];
        lastKey =
          hasMore && last
            ? { relation: last.relation_identifier, identifier: last.source_identifier }
            : undefined;
      }

      trace.getActiveSpan()?.setAttribute('tayzu.catalog.result.count', items.length);

      return { output: { items, cursor: lastKey ? encodeRelatedCursor(lastKey) : undefined } };
    },
  });

  /**
   * 003 design D5: the cross-blueprint search, narrowed by the same
   * `catalog_entity` `list` plan as `entity.list`. The query and limit are
   * checked by `validateInput`, before Cerbos and the tenant transaction.
   */
  const search = defineCatalogOperation<SearchEntitiesInput, SearchEntitiesOutput>({
    name: 'entity.search',
    pool,
    authz,
    authorization: PLAN_AUTHORIZED,
    validateInput: (input) => {
      // 003 design, Spans table: both attributes are required, so they are
      // recorded before the checks below can throw. The query's length only,
      // never its text; the limit as requested, even when it is rejected
      // (a malformed number such as 1.5 included). Only a number is ever
      // recorded, so a direct caller's non-number cannot reach the span.
      trace.getActiveSpan()?.setAttributes({
        'tayzu.catalog.search.query_length': normalizedQueryLength(input.q),
        'tayzu.catalog.page.size':
          typeof input.limit === 'number' ? input.limit : limits.search.defaultLimit,
      });
      parseSearchQuery(input, limits);
    },
    handler: async ({ ctx, client, input }) => {
      // Pure and already checked by `validateInput`; parsed again for its values.
      const query = parseSearchQuery(input, limits);
      const planFilter = await planEntityList(authz, ctx);
      if (planFilter.kind === 'denied') {
        trace.getActiveSpan()?.setAttribute('tayzu.catalog.result.count', 0);
        return { output: { items: [] } };
      }

      const items = await searchEntities(drizzle(client), ctx.tenantId, {
        q: query.q,
        prefixPattern: query.prefixPattern,
        limit: query.limit,
        authorizationFilter: planFilter.filter,
      });
      trace.getActiveSpan()?.setAttribute('tayzu.catalog.result.count', items.length);
      return { output: { items } };
    },
  });

  const compare = defineEntityCompare({ pool, authz, limits, ownership });

  return {
    create,
    upsert,
    writeStatus,
    get,
    compare,
    list,
    query,
    computed,
    search,
    delete: doDelete,
    listRelated,
  };
}
