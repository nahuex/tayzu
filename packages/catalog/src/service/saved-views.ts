/**
 * Saved view operations (047 design D5, D7, D9; tasks 7.2-7.5): the table
 * views of a blueprint, personal or shared with the tenant. Another person's
 * view is not found for everyone, administrators included, and no change event
 * is written (D9).
 */
import { trace } from '@opentelemetry/api';
import { RESOURCE_KINDS, type CerbosClient } from '@tayzu/authz';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from 'uuidv7';

import type { ParsedBlueprintDefinition } from '../domain/blueprint-definition.js';
import type { CatalogContext } from '../domain/context.js';
import { invalidField, limitExceeded, parseObject } from '../domain/customization-document.js';
import { CatalogError, withIssuePaths } from '../domain/errors.js';
import { type FilterBlueprint, resolveFilter } from '../domain/filter.js';
import { BLUEPRINT_IDENTIFIER_PATTERN, guardIdentifier } from '../domain/identifiers.js';
import { assertLayoutIds, type LayoutBlueprint } from '../domain/layout.js';
import { defaultCatalogLimits, type CatalogLimits } from '../domain/limits.js';
import {
  parseSavedViewConfig,
  parseSavedViewId,
  parseSavedViewName,
  resolveSavedViewConfig,
  type SavedViewConfig,
  type UncheckedSavedViewConfig,
} from '../domain/saved-view.js';
import { appendAuditEvent, type AuditEventRecord } from '../persistence/audit-events.js';
import {
  selectBlueprintRow,
  type BlueprintRepositoryTx,
  type BlueprintRow,
} from '../persistence/blueprints-repository.js';
import {
  UNIQUE_VIOLATION_SQLSTATE,
  isForeignKeyViolationCode,
  pgErrorInfo,
} from '../persistence/db-errors.js';
import {
  countSavedViewRows,
  deleteSavedViewRow,
  insertSavedViewRow,
  lockSavedViewOwner,
  selectSavedViewRow,
  selectSavedViewRows,
  updateSavedViewRow,
  type SavedViewRow,
} from '../persistence/saved-views-repository.js';
import { loadBlueprintDefinition } from './blueprints.js';
import { callerMay } from './caller-may.js';
import { loadComputedFields, loadFilterBlueprints } from './filter-blueprints.js';
import { loadFilterScorecards } from './filter-scorecards.js';
import { savedViewContent, savedViewRecord } from './audit-records.js';
import {
  defineCatalogOperation,
  type AuthorizationDeclaration,
  type CatalogMutationAudit,
  type MutationKind,
} from './pipeline.js';

export type SavedViewVisibility = 'personal' | 'shared';

export interface ListSavedViewsInput {
  readonly blueprint: string;
}
export interface GetSavedViewInput {
  readonly id: string;
}
export type DeleteSavedViewInput = GetSavedViewInput;
export interface CreateSavedViewInput {
  readonly blueprint: string;
  readonly visibility: SavedViewVisibility;
  readonly name: string;
  readonly config: UncheckedSavedViewConfig;
}
/** The visibility and the blueprint never change: sharing a view creates a copy (D5). */
export interface UpdateSavedViewInput {
  readonly id: string;
  readonly name: string;
  readonly config: UncheckedSavedViewConfig;
  /** The version the change is based on. */
  readonly expectedVersion: number;
}

export interface SavedViewOutput {
  readonly id: string;
  readonly blueprint: string;
  readonly visibility: SavedViewVisibility;
  readonly name: string;
  /** As stored, without the columns the blueprint no longer has. The filter is not checked. */
  readonly config: UncheckedSavedViewConfig;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Whether the caller may change it. The write is authorized again. */
  readonly canUpdate: boolean;
}

export interface ListSavedViewsOutput {
  /** The caller's own views, then the shared ones, each by name. */
  readonly items: readonly SavedViewOutput[];
}

export interface CreateSavedViewServiceOptions {
  readonly pool: Pool;
  readonly authz: CerbosClient;
  readonly limits?: CatalogLimits;
}

export interface SavedViewService {
  readonly list: (rawContext: unknown, input: ListSavedViewsInput) => Promise<ListSavedViewsOutput>;
  readonly get: (rawContext: unknown, input: GetSavedViewInput) => Promise<SavedViewOutput>;
  readonly create: (rawContext: unknown, input: CreateSavedViewInput) => Promise<SavedViewOutput>;
  readonly update: (rawContext: unknown, input: UpdateSavedViewInput) => Promise<SavedViewOutput>;
  readonly delete: (rawContext: unknown, input: DeleteSavedViewInput) => Promise<void>;
}

/** The resource id in Cerbos of an operation on no stored view. */
const NO_VIEW_ID = '_';

type ViewAttributes = NonNullable<AuthorizationDeclaration['attributes']>;

function viewCheck(
  action: 'list' | 'view' | 'create' | 'update' | 'delete',
  resourceId: string,
  attributes?: ViewAttributes,
): AuthorizationDeclaration {
  return {
    kind: RESOURCE_KINDS.savedView,
    action,
    resourceId,
    ...(attributes && { attributes }),
  };
}

/** What Cerbos decides on. `ownerId` is `null` for a shared view. */
function viewAttributes(blueprintId: string, ownerId: string | null): ViewAttributes {
  return ownerId === null
    ? { blueprintId, visibility: 'shared' }
    : { blueprintId, visibility: 'personal', viewOwnerId: ownerId };
}

function visibilityOf(row: SavedViewRow): SavedViewVisibility {
  return row.owner_id === null ? 'shared' : 'personal';
}

function attributesOf(row: SavedViewRow): ViewAttributes {
  return viewAttributes(row.blueprint_identifier, row.owner_id);
}

/** The blueprint of the input; a malformed one becomes `_`, which no blueprint has. */
function blueprintOf(input: ListSavedViewsInput): string {
  return guardIdentifier(input.blueprint, BLUEPRINT_IDENTIFIER_PATTERN);
}

/** Runs a check that reports its issues below `prefix`, and reports them below `/config`. */
function atConfig<Result>(prefix: '' | '/table', check: () => Result): Result {
  return withIssuePaths((path) => `/config${path.slice(prefix.length)}`, check);
}

/** Refuses a column or a sort field the blueprint does not have. */
function assertConfigIds(config: SavedViewConfig, blueprint: LayoutBlueprint): void {
  const { columns, sort } = config;
  atConfig('/table', () => {
    assertLayoutIds({ table: { ...(columns && { columns }), ...(sort && { sort }) } }, blueprint);
  });
}

/** Refuses a config that names what the blueprint does not have (on write only). */
async function assertConfigFits(
  scope: {
    readonly tx: BlueprintRepositoryTx;
    readonly authz: CerbosClient;
    readonly ctx: CatalogContext;
  },
  config: SavedViewConfig,
  definition: ParsedBlueprintDefinition,
): Promise<void> {
  assertConfigIds(config, definition);
  const { filter } = config;
  if (filter === undefined) return;
  const { identifier, computedDefinitions } = definition;
  const blueprint: FilterBlueprint =
    computedDefinitions === undefined
      ? definition
      : {
          ...definition,
          computed: await loadComputedFields(scope.tx, scope.ctx.tenantId, identifier),
        };
  const blueprints = await loadFilterBlueprints(scope.tx, scope.ctx.tenantId, filter);
  const scorecards = await loadFilterScorecards(scope, blueprint, filter);
  // Only for its errors: the periods and the caller are those of each search, not of the save.
  withIssuePaths(
    (path) => `/config/filter${path}`,
    () =>
      resolveFilter(filter, {
        blueprint,
        blueprints,
        scorecards: scorecards.find,
        now: new Date(),
      }),
  );
}

function parseVisibility(value: unknown): SavedViewVisibility {
  if (value !== 'personal' && value !== 'shared') {
    invalidField('/visibility', 'Visibility must be personal or shared');
  }
  return value;
}

function parseExpectedVersion(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    invalidField('/expectedVersion', 'Expected version must be an integer');
  }
  return value;
}

function parseIdInput(input: unknown): string {
  return parseSavedViewId(parseObject(input, '', ['id'])['id']);
}

function parseCreateInput(input: unknown, limits: CatalogLimits) {
  const { visibility, name, config } = parseObject(input, '', [
    'blueprint',
    'visibility',
    'name',
    'config',
  ]);
  return {
    visibility: parseVisibility(visibility),
    name: parseSavedViewName(name),
    config: atConfig('', () => parseSavedViewConfig(config, limits)),
  };
}

function parseUpdateInput(input: unknown, limits: CatalogLimits) {
  const { id, name, config, expectedVersion } = parseObject(input, '', [
    'id',
    'name',
    'config',
    'expectedVersion',
  ]);
  return {
    id: parseSavedViewId(id),
    name: parseSavedViewName(name),
    config: atConfig('', () => parseSavedViewConfig(config, limits)),
    expectedVersion: parseExpectedVersion(expectedVersion),
  };
}

function blueprintNotFound(): CatalogError {
  return new CatalogError('CATALOG_NOT_FOUND', 'Blueprint not found');
}

function viewNotFound(): CatalogError {
  return new CatalogError('CATALOG_NOT_FOUND', 'Saved view not found');
}

/** Records the blueprint, and the visibility of a known view, on the operation's span. */
function recordOnSpan(blueprint: string, visibility?: SavedViewVisibility): void {
  trace.getActiveSpan()?.setAttributes({
    'tayzu.catalog.blueprint.identifier': blueprint,
    ...(visibility && { 'tayzu.catalog.view.visibility': visibility }),
  });
}

async function requireBlueprint(
  tx: BlueprintRepositoryTx,
  tenantId: string,
  identifier: string,
): Promise<BlueprintRow> {
  const row = await selectBlueprintRow(tx, tenantId, identifier);
  if (!row) throw blueprintNotFound();
  return row;
}

/**
 * The view, when it is shared or the caller's own. Anything else is not found,
 * before any decision of Cerbos, so a refusal never tells that a view exists (D5).
 */
async function requireView(
  tx: BlueprintRepositoryTx,
  ctx: CatalogContext,
  id: string,
  options?: { readonly forUpdate?: boolean },
): Promise<SavedViewRow> {
  const row = await selectSavedViewRow(tx, ctx.tenantId, ctx.actor, id, options);
  if (!row) throw viewNotFound();
  recordOnSpan(row.blueprint_identifier, visibilityOf(row));
  return row;
}

/** The blueprint of a view as it is now. It goes with its views, so without it there is none. */
async function definitionOf(
  tx: BlueprintRepositoryTx,
  tenantId: string,
  view: SavedViewRow,
): Promise<ParsedBlueprintDefinition> {
  const blueprint = await selectBlueprintRow(tx, tenantId, view.blueprint_identifier);
  if (!blueprint) throw viewNotFound();
  return loadBlueprintDefinition(tx, tenantId, blueprint);
}

/** The name is taken, or the blueprint was deleted meanwhile; anything else is unchanged. */
function throwMappedWriteError(error: unknown): never {
  const { code, constraint } = pgErrorInfo(error);
  if (code === UNIQUE_VIOLATION_SQLSTATE && constraint === 'catalog_saved_view_name_uq') {
    throw new CatalogError('CATALOG_ALREADY_EXISTS', 'A saved view with this name already exists');
  }
  if (isForeignKeyViolationCode(code) && constraint === 'catalog_saved_view_blueprint_fk') {
    throw blueprintNotFound();
  }
  throw error;
}

function toOutput(
  row: SavedViewRow,
  blueprint: LayoutBlueprint,
  canUpdate: boolean,
): SavedViewOutput {
  return {
    id: row.id,
    blueprint: row.blueprint_identifier,
    visibility: visibilityOf(row),
    name: row.name,
    config: resolveSavedViewConfig(row.config, blueprint),
    version: row.version,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    canUpdate,
  };
}

/** A personal view is of one person, so it has no record (015 design D1). */
async function recordShared(
  tx: NodePgDatabase,
  ctx: CatalogContext,
  action: AuditEventRecord['action'],
  { row, before }: { readonly row: SavedViewRow; readonly before?: SavedViewRow },
): Promise<void> {
  if (visibilityOf(row) !== 'shared') return;
  await appendAuditEvent(tx, ctx, {
    action,
    ...savedViewRecord(row),
    ...(before && { before: savedViewContent(before) }),
    ...(action !== 'deleted' && { after: savedViewContent(row) }),
  });
}

function auditOf(mutation: MutationKind, row: SavedViewRow): CatalogMutationAudit {
  return {
    mutation,
    resourceKind: 'saved_view',
    blueprintIdentifier: row.blueprint_identifier,
    resourceIdentifier: row.id,
    visibility: visibilityOf(row),
    version: row.version,
  };
}

export function createSavedViewService({
  pool,
  authz,
  limits = defaultCatalogLimits,
}: CreateSavedViewServiceOptions): SavedViewService {
  /** The part of an operation on one stored view: Cerbos decides on the row, never on the input. */
  function storedViewAuthorization(action: 'view' | 'update' | 'delete') {
    return {
      authorization: ({ input }: { readonly input: GetSavedViewInput }) =>
        viewCheck(action, input.id),
      loadAttributes: async ({
        ctx,
        client,
        input,
      }: {
        readonly ctx: CatalogContext;
        readonly client: PoolClient;
        readonly input: GetSavedViewInput;
      }) => attributesOf(await requireView(drizzle(client), ctx, input.id)),
    };
  }

  const list = defineCatalogOperation<ListSavedViewsInput, ListSavedViewsOutput>({
    name: 'view.list',
    pool,
    authz,
    authorization: ({ input }) =>
      viewCheck('list', NO_VIEW_ID, { blueprintId: blueprintOf(input) }),
    handler: async ({ ctx, client, input }) => {
      const tx = drizzle(client);
      const identifier = blueprintOf(input);
      recordOnSpan(identifier);
      const blueprint = await requireBlueprint(tx, ctx.tenantId, identifier);
      const definition = await loadBlueprintDefinition(tx, ctx.tenantId, blueprint);
      const rows = await selectSavedViewRows(tx, ctx.tenantId, ctx.actor, blueprint.id);

      // The rows of one visibility have the same attributes, so one answer is enough for them.
      const canUpdate = { personal: false, shared: false };
      for (const visibility of ['personal', 'shared'] as const) {
        const row = rows.find((candidate) => visibilityOf(candidate) === visibility);
        if (row === undefined) continue;
        canUpdate[visibility] = await callerMay(
          authz,
          ctx,
          viewCheck('update', row.id, attributesOf(row)),
        );
      }
      return {
        output: {
          items: rows.map((row) => toOutput(row, definition, canUpdate[visibilityOf(row)])),
        },
      };
    },
  });

  const get = defineCatalogOperation<GetSavedViewInput, SavedViewOutput>({
    name: 'view.get',
    pool,
    authz,
    ...storedViewAuthorization('view'),
    validateInput: parseIdInput,
    handler: async ({ ctx, client, input }) => {
      const tx = drizzle(client);
      const row = await requireView(tx, ctx, input.id);
      const definition = await definitionOf(tx, ctx.tenantId, row);
      const canUpdate = await callerMay(authz, ctx, viewCheck('update', row.id, attributesOf(row)));
      return { output: toOutput(row, definition, canUpdate) };
    },
  });

  /** The owner is the actor of the trusted context, or nobody for a shared view. */
  function newViewAttributes(ctx: CatalogContext, input: CreateSavedViewInput): ViewAttributes {
    return viewAttributes(blueprintOf(input), input.visibility === 'shared' ? null : ctx.actor.id);
  }

  const create = defineCatalogOperation<CreateSavedViewInput, SavedViewOutput>({
    name: 'view.create',
    pool,
    authz,
    authorization: ({ ctx, input }) =>
      viewCheck('create', NO_VIEW_ID, newViewAttributes(ctx, input)),
    validateInput: (input) => {
      parseCreateInput(input, limits);
    },
    handler: async ({ ctx, client, input }) => {
      // Pure and already checked by `validateInput`; parsed again for its values.
      const { visibility, name, config } = parseCreateInput(input, limits);
      const tx = drizzle(client);
      const identifier = blueprintOf(input);
      recordOnSpan(identifier, visibility);
      const blueprint = await requireBlueprint(tx, ctx.tenantId, identifier);
      const definition = await loadBlueprintDefinition(tx, ctx.tenantId, blueprint);
      await assertConfigFits({ tx, authz, ctx }, config, definition);
      const id = uuidv7();
      // Asked before the lock, so no other request waits for Cerbos.
      const canUpdate = await callerMay(
        authz,
        ctx,
        viewCheck('update', id, newViewAttributes(ctx, input)),
      );

      const owner = visibility === 'shared' ? null : ctx.actor;
      const ownerKey = { tenantId: ctx.tenantId, blueprintId: blueprint.id, owner };
      await lockSavedViewOwner(tx, ownerKey);
      const limit = owner === null ? 'maxSharedPerBlueprint' : 'maxPersonalPerBlueprint';
      if ((await countSavedViewRows(tx, ownerKey)) >= limits.savedViews[limit]) {
        limitExceeded(`savedViews.${limit}`, 'The blueprint has too many saved views');
      }

      const now = new Date();
      const view = { id, name, config, version: 1 };
      await insertSavedViewRow(tx, { ...ownerKey, ...view, now, actor: ctx.actor }).catch(
        throwMappedWriteError,
      );

      const row: SavedViewRow = {
        ...view,
        blueprint_identifier: blueprint.identifier,
        owner_id: owner?.id ?? null,
        created_at: now.toISOString(),
        updated_at: now.toISOString(),
      };
      await recordShared(tx, ctx, 'created', { row });
      return { output: toOutput(row, definition, canUpdate), audit: auditOf('created', row) };
    },
  });

  const update = defineCatalogOperation<UpdateSavedViewInput, SavedViewOutput>({
    name: 'view.update',
    pool,
    authz,
    ...storedViewAuthorization('update'),
    validateInput: (input) => {
      parseUpdateInput(input, limits);
    },
    handler: async ({ ctx, client, input }) => {
      // Pure and already checked by `validateInput`; parsed again for its values.
      const { id, name, config, expectedVersion } = parseUpdateInput(input, limits);
      const tx = drizzle(client);
      const current = await requireView(tx, ctx, id, { forUpdate: true });
      if (expectedVersion !== current.version) {
        throw new CatalogError(
          'CATALOG_VERSION_CONFLICT',
          'Saved view was updated by someone else',
        );
      }
      const definition = await definitionOf(tx, ctx.tenantId, current);
      await assertConfigFits({ tx, authz, ctx }, config, definition);

      const now = new Date();
      const change = { name, config, version: current.version + 1 };
      await updateSavedViewRow(tx, {
        ...change,
        tenantId: ctx.tenantId,
        id: current.id,
        now,
        actor: ctx.actor,
      }).catch(throwMappedWriteError);

      const row: SavedViewRow = { ...current, ...change, updated_at: now.toISOString() };
      await recordShared(tx, ctx, 'updated', { row, before: current });
      // This caller was just allowed to update it.
      return { output: toOutput(row, definition, true), audit: auditOf('updated', row) };
    },
  });

  const remove = defineCatalogOperation<DeleteSavedViewInput, undefined>({
    name: 'view.delete',
    pool,
    authz,
    ...storedViewAuthorization('delete'),
    validateInput: parseIdInput,
    handler: async ({ ctx, client, input }) => {
      const tx = drizzle(client);
      const row = await requireView(tx, ctx, input.id, { forUpdate: true });
      await deleteSavedViewRow(tx, ctx.tenantId, row.id);
      await recordShared(tx, ctx, 'deleted', { row, before: row });
      return { output: undefined, audit: auditOf('deleted', row) };
    },
  });

  return { list, get, create, update, delete: remove };
}
