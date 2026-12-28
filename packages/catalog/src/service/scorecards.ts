/**
 * Scorecard operations (012 design D4). The level of an entity is calculated when it is read
 * (D2), from its own data, so it is the same for everybody who may see the entity. No change
 * event is written.
 */
import { trace } from '@opentelemetry/api';
import { type CerbosClient, RESOURCE_KINDS } from '@tayzu/authz';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';
import { uuidv7 } from 'uuidv7';

import type { CatalogContext, Principal } from '../domain/context.js';
import {
  invalidField,
  isRecord,
  limitExceeded,
  parseObject,
} from '../domain/customization-document.js';
import { CatalogError } from '../domain/errors.js';
import type { FilterBlueprint } from '../domain/filter.js';
import {
  BLUEPRINT_IDENTIFIER_PATTERN,
  ENTITY_IDENTIFIER_PATTERN,
  guardIdentifier,
} from '../domain/identifiers.js';
import { defaultCatalogLimits, type CatalogLimits } from '../domain/limits.js';
import {
  assertCursorLength,
  decodeCursor,
  encodeCursor,
  invalidCursor,
} from '../domain/pagination.js';
import {
  assertScorecard,
  levelOf,
  parseScorecard,
  resolveScorecard,
  SCORECARD_IDENTIFIER_PATTERN,
  type ResolvedScorecard,
  type ScorecardDefinition,
  type ScorecardLevel,
  type ScorecardRule,
} from '../domain/scorecard.js';
import { selectBlueprintRow, type BlueprintRow } from '../persistence/blueprints-repository.js';
import {
  isForeignKeyViolationCode,
  pgErrorInfo,
  QUERY_CANCELED_SQLSTATE,
  UNIQUE_VIOLATION_SQLSTATE,
} from '../persistence/db-errors.js';
import {
  countScorecardResults,
  deleteScorecardRow,
  insertScorecardRow,
  lockScorecardsOf,
  selectBlueprintScorecards,
  selectScorecardResults,
  selectScorecardRow,
  selectScorecardsPage,
  updateScorecardRow,
  type RuleResults,
  type ScorecardRow,
} from '../persistence/scorecards-repository.js';
import { callerMay, callerMayEach } from './caller-may.js';
import { loadEntityAuthzAttributes } from './entity-authz-attributes.js';
import { planEntityList } from './entity-list-plan.js';
import { loadFilterBlueprint } from './filter-blueprints.js';
import {
  defineCatalogOperation,
  inputString,
  maskUserIdentifier,
  PLAN_AUTHORIZED,
  type CatalogMutationAudit,
  type MutationKind,
} from './pipeline.js';
import { createQueryPlaces, type TakePlace } from './query-places.js';
import { refuseSearch } from './query-refusal.js';
import { scorecardCheck } from './scorecard-check.js';

export interface ListScorecardsInput {
  readonly blueprint?: string;
  readonly pageSize?: number;
  readonly cursor?: string;
}
export interface GetScorecardInput {
  readonly blueprint: string;
  readonly scorecard: string;
}
/** The keys of the definition, untrusted, beside the blueprint. */
export interface CreateScorecardInput {
  readonly blueprint: string;
  readonly [key: string]: unknown;
}
export interface UpdateScorecardInput extends CreateScorecardInput {
  readonly scorecard: string;
  /** The version the change is based on. */
  readonly expectedVersion: number;
}
export interface EntityScorecardsInput {
  readonly blueprint: string;
  readonly entity: string;
}
export interface EntityLevelsInput {
  readonly blueprint: string;
  readonly entities: readonly string[];
}

export interface ScorecardItem {
  readonly blueprint: string;
  readonly identifier: string;
  readonly title: string;
  readonly levels: readonly ScorecardLevel[];
  /** The group that writes it. */
  readonly group?: string;
  readonly ruleCount: number;
  readonly version: number;
  readonly updatedAt: string;
}

export interface ListScorecardsOutput {
  readonly items: readonly ScorecardItem[];
  readonly cursor?: string;
  /** Whether the caller may create one in the blueprint, or without one, in any. */
  readonly canCreate: boolean;
}

export interface ScorecardOutput extends ScorecardDefinition {
  readonly blueprint: string;
  /** The group that writes it. Then nobody changes it on its own (013 design D4). */
  readonly group?: string;
  readonly version: number;
  readonly createdAt: string;
  readonly createdBy: Pick<Principal, 'type' | 'id'>;
  readonly updatedAt: string;
  readonly updatedBy: Pick<Principal, 'type' | 'id'>;
  /** Whether the caller may change it. The write is authorized again. */
  readonly canUpdate: boolean;
}

export interface ScorecardSummaryOutput {
  readonly blueprint: string;
  readonly identifier: string;
  readonly title: string;
  readonly filterCanBeChecked: boolean;
  /** The entities with a level, among those that the caller may list. */
  readonly total: number;
  readonly levels: readonly (ScorecardLevel & { readonly count: number })[];
  readonly rules: readonly (Pick<ScorecardRule, 'identifier' | 'title' | 'level'> & {
    readonly canBeChecked: boolean;
    readonly passed: number;
  })[];
}

export type RuleResult = 'passed' | 'notPassed' | 'cannotBeChecked';

export interface EntityScorecardsOutput {
  readonly items: readonly {
    readonly scorecard: string;
    readonly title: string;
    readonly filterCanBeChecked: boolean;
    /** `null` when the scorecard leaves the entity out. Then `rules` is empty. */
    readonly level: string | null;
    readonly levels: readonly ScorecardLevel[];
    readonly rules: readonly (Pick<
      ScorecardRule,
      'identifier' | 'title' | 'description' | 'level'
    > & { readonly result: RuleResult })[];
  }[];
}

export interface EntityLevelsOutput {
  readonly items: readonly {
    readonly entity: string;
    readonly levels: readonly { readonly scorecard: string; readonly level: string | null }[];
  }[];
}

export interface CreateScorecardServiceOptions {
  readonly pool: Pool;
  readonly authz: CerbosClient;
  readonly limits?: CatalogLimits;
  /** For `summary`. */
  readonly places?: TakePlace;
  /** For `ofEntity` and `levels`. */
  readonly statementTimeoutMs?: number;
  readonly summaryTimeoutMs?: number;
}

type Operation<Input, Output> = (rawContext: unknown, input: Input) => Promise<Output>;

export interface ScorecardService {
  readonly list: Operation<ListScorecardsInput, ListScorecardsOutput>;
  readonly get: Operation<GetScorecardInput, ScorecardOutput>;
  readonly create: Operation<CreateScorecardInput, ScorecardOutput>;
  readonly update: Operation<UpdateScorecardInput, ScorecardOutput>;
  readonly delete: Operation<GetScorecardInput, undefined>;
  readonly summary: Operation<GetScorecardInput, ScorecardSummaryOutput>;
  readonly ofEntity: Operation<EntityScorecardsInput, EntityScorecardsOutput>;
  readonly levels: Operation<EntityLevelsInput, EntityLevelsOutput>;
}

/** The blueprint of the input; a malformed one becomes `_`, which no blueprint has. */
const blueprintOf = (input: unknown): string =>
  guardIdentifier(inputString(input, 'blueprint'), BLUEPRINT_IDENTIFIER_PATTERN);

/** The same: no scorecard is called `_`. */
const scorecardOf = (input: unknown): string =>
  guardIdentifier(inputString(input, 'scorecard'), SCORECARD_IDENTIFIER_PATTERN);

const notFound = (what: string): CatalogError =>
  new CatalogError('CATALOG_NOT_FOUND', `${what} not found`);

function recordOnSpan(blueprint: string, scorecard?: string): void {
  trace.getActiveSpan()?.setAttributes({
    'tayzu.catalog.blueprint.identifier': blueprint,
    ...(scorecard !== undefined && { 'tayzu.catalog.scorecard.identifier': scorecard }),
  });
}

function recordRules(definitions: readonly ScorecardDefinition[]): void {
  const count = definitions.reduce((total, { rules }) => total + rules.length, 0);
  trace.getActiveSpan()?.setAttribute('tayzu.catalog.scorecard.rule.count', count);
}

/** Separates a blueprint from a scorecard in a cursor. No blueprint has one in its identifier. */
const CURSOR_SEPARATOR = '/';

function parsePage({ pageSize = 50, cursor }: ListScorecardsInput, limits: CatalogLimits) {
  if (!Number.isInteger(pageSize) || pageSize < 1) {
    invalidField('/pageSize', 'Must be a whole number from 1');
  }
  if (pageSize > limits.scorecard.maxPageSize) {
    limitExceeded('scorecard.maxPageSize', 'Page size exceeds the limit');
  }
  if (cursor === undefined) return { limit: pageSize };
  assertCursorLength(cursor, limits);
  const [blueprint, identifier, ...rest] = decodeCursor(cursor).split(CURSOR_SEPARATOR);
  if (blueprint === undefined || identifier === undefined || rest.length > 0) invalidCursor();
  if (!SCORECARD_IDENTIFIER_PATTERN.test(identifier)) invalidCursor();
  if (!BLUEPRINT_IDENTIFIER_PATTERN.test(blueprint)) invalidCursor();
  return { limit: pageSize, after: { blueprint, identifier } };
}

function parseCreate(input: unknown, limits: CatalogLimits): ScorecardDefinition {
  if (!isRecord(input)) invalidField('', 'Value must be an object');
  const definition = { ...input };
  delete definition['blueprint'];
  return parseScorecard(definition, limits);
}

function parseUpdate(input: unknown, limits: CatalogLimits) {
  if (!isRecord(input)) invalidField('', 'Value must be an object');
  const { scorecard, expectedVersion, ...definition } = input;
  delete definition['blueprint'];
  if (typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion)) {
    invalidField('/expectedVersion', 'Expected version must be an integer');
  }
  const { identifier = scorecard } = definition;
  if (identifier !== scorecard) invalidField('/identifier', 'The identifier does not change');
  return { expectedVersion, definition: parseScorecard({ ...definition, identifier }, limits) };
}

/** The identifiers, once each. The ones that no entity can have are left out: they do not exist. */
function parseEntities(input: unknown, limits: CatalogLimits): string[] {
  const { entities } = parseObject(input, '', ['blueprint', 'entities']);
  if (!Array.isArray(entities) || entities.length === 0) {
    invalidField('/entities', 'Must be a list with at least one identifier');
  }
  if (entities.length > limits.scorecard.maxEntities) {
    limitExceeded('scorecard.maxEntities', 'Too many entities');
  }
  const names = (entities as unknown[]).filter((item) => typeof item === 'string');
  if (names.length < entities.length) invalidField('/entities', 'Must be a list of identifiers');
  return [...new Set(names)].filter((name) => ENTITY_IDENTIFIER_PATTERN.test(name));
}

function toOutput(row: ScorecardRow, canUpdate: boolean): ScorecardOutput {
  return {
    blueprint: row.blueprint,
    ...row.definition,
    ...(row.group !== null && { group: row.group }),
    version: row.version,
    createdAt: new Date(row.created_at).toISOString(),
    createdBy: { type: row.created_by_type, id: row.created_by_id },
    updatedAt: new Date(row.updated_at).toISOString(),
    updatedBy: { type: row.updated_by_type, id: row.updated_by_id },
    canUpdate,
  };
}

/** The one of a group is written only with it: it would not be the same standard (013 design D4). */
function assertOwn({ group }: ScorecardRow): void {
  if (group === null) return;
  throw new CatalogError('CATALOG_REFERENCE_VIOLATION', 'The scorecard belongs to a group', {
    details: { reason: 'scorecard_group', group },
  });
}

function auditOf(mutation: MutationKind, row: ScorecardRow): CatalogMutationAudit {
  return {
    mutation,
    resourceKind: 'scorecard',
    blueprintIdentifier: row.blueprint,
    resourceIdentifier: row.identifier,
    version: row.version,
  };
}

/** Another request created it first, or the blueprint was deleted; anything else is unchanged. */
function throwMappedInsertError(error: unknown): never {
  const { code, constraint } = pgErrorInfo(error);
  if (code === UNIQUE_VIOLATION_SQLSTATE && constraint === 'catalog_scorecard_identifier_uq') {
    throw new CatalogError('CATALOG_ALREADY_EXISTS', 'Scorecard already exists');
  }
  if (isForeignKeyViolationCode(code) && constraint === 'catalog_scorecard_blueprint_fk') {
    throw notFound('Blueprint');
  }
  throw error;
}

/** Runs the queries of a read, and `refuse` when they pass its time. */
async function withinTime<Result>(read: () => Promise<Result>, refuse: () => never) {
  try {
    return await read();
  } catch (error) {
    if (pgErrorInfo(error).code !== QUERY_CANCELED_SQLSTATE) throw error;
    return refuse();
  }
}

const tooSlow = (): never => limitExceeded('scorecard.duration', 'The scorecards took too long');

const hasPassed = (results: RuleResults, index: number): boolean => results?.[index] === true;

/** `null` for an entity that the scorecard leaves out. */
function levelFrom(definition: ScorecardDefinition, results: RuleResults): string | null {
  if (results === null) return null;
  const passed = definition.rules.filter((_, index) => hasPassed(results, index));
  return levelOf(definition, new Set(passed.map(({ identifier }) => identifier)));
}

/** What an operation about levels reads first. */
interface LoadedScorecards {
  readonly blueprintId: string;
  readonly scorecards: readonly {
    readonly definition: ScorecardDefinition;
    readonly resolved: ResolvedScorecard;
  }[];
}

export function createScorecardService({
  pool,
  authz,
  limits = defaultCatalogLimits,
  places = createQueryPlaces(),
  statementTimeoutMs = 1000,
  summaryTimeoutMs = 3000,
}: CreateScorecardServiceOptions): ScorecardService {
  async function requireBlueprint(
    tx: NodePgDatabase,
    { tenantId }: CatalogContext,
    identifier: string,
  ): Promise<{ row: BlueprintRow; blueprint: FilterBlueprint }> {
    const row = await selectBlueprintRow(tx, tenantId, identifier);
    if (row === undefined) throw notFound('Blueprint');
    return { row, blueprint: await loadFilterBlueprint(tx, tenantId, row) };
  }

  async function requireScorecard(
    tx: NodePgDatabase,
    { tenantId }: CatalogContext,
    input: GetScorecardInput,
    options?: { readonly forUpdate: true },
  ): Promise<ScorecardRow> {
    const blueprint = blueprintOf(input);
    const identifier = scorecardOf(input);
    recordOnSpan(blueprint, identifier);
    const row = await selectScorecardRow(tx, { tenantId, blueprint, identifier }, options);
    if (row === undefined) throw notFound('Scorecard');
    return row;
  }

  /** Those of the blueprint that the caller may view. */
  async function loadScorecards(
    tx: NodePgDatabase,
    ctx: CatalogContext,
    blueprintIdentifier: string,
  ): Promise<LoadedScorecards> {
    recordOnSpan(blueprintIdentifier);
    const { row, blueprint } = await requireBlueprint(tx, ctx, blueprintIdentifier);
    const all = await selectBlueprintScorecards(tx, ctx.tenantId, row.identifier);
    const allowed = await callerMayEach(
      authz,
      ctx,
      all.map(({ identifier }) => scorecardCheck('view', blueprintIdentifier, identifier)),
    );
    const now = new Date();
    const scorecards = all
      .filter((_, index) => allowed[index] === true)
      .map(({ definition }) => ({
        definition,
        resolved: resolveScorecard(definition, blueprint, now),
      }));
    recordRules(scorecards.map(({ definition }) => definition));
    return { blueprintId: row.id, scorecards };
  }

  const list = defineCatalogOperation<ListScorecardsInput, ListScorecardsOutput>({
    name: 'scorecard.list',
    pool,
    authz,
    authorization: ({ input }) =>
      scorecardCheck('list', input.blueprint === undefined ? undefined : blueprintOf(input)),
    validateInput: (input) => {
      parsePage(input, limits);
    },
    handler: async ({ ctx, client, input }) => {
      const tx = drizzle(client);
      const page = parsePage(input, limits);
      const named = input.blueprint === undefined ? undefined : blueprintOf(input);
      let blueprintId: string | undefined;
      if (named !== undefined) {
        recordOnSpan(named);
        blueprintId = (await selectBlueprintRow(tx, ctx.tenantId, named))?.id;
        if (blueprintId === undefined) throw notFound('Blueprint');
      }

      const rows = await selectScorecardsPage(tx, ctx.tenantId, {
        ...page,
        ...(blueprintId !== undefined && { blueprintId }),
      });
      const items = rows.slice(0, page.limit);
      const last = items.at(-1);
      // Without a blueprint: in all of them, or in one that the caller moderates.
      const candidates =
        named === undefined ? [undefined, ...(ctx.principal?.moderatedBlueprints ?? [])] : [named];
      const answers = await callerMayEach(
        authz,
        ctx,
        candidates.map((blueprint) => scorecardCheck('create', blueprint)),
      );
      return {
        output: {
          items: items.map(({ blueprint, identifier, definition, group, version, updated_at }) => ({
            blueprint,
            identifier,
            title: definition.title,
            levels: definition.levels,
            ...(group !== null && { group }),
            ruleCount: definition.rules.length,
            version,
            updatedAt: new Date(updated_at).toISOString(),
          })),
          ...(rows.length > items.length &&
            last !== undefined && {
              cursor: encodeCursor(`${last.blueprint}${CURSOR_SEPARATOR}${last.identifier}`),
            }),
          canCreate: answers.includes(true),
        },
      };
    },
  });

  const get = defineCatalogOperation<GetScorecardInput, ScorecardOutput>({
    name: 'scorecard.get',
    pool,
    authz,
    authorization: ({ input }) => scorecardCheck('view', blueprintOf(input), scorecardOf(input)),
    handler: async ({ ctx, client, input }) => {
      const row = await requireScorecard(drizzle(client), ctx, input);
      const canUpdate =
        row.group === null &&
        (await callerMay(authz, ctx, scorecardCheck('update', row.blueprint, row.identifier)));
      return { output: toOutput(row, canUpdate) };
    },
  });

  const create = defineCatalogOperation<CreateScorecardInput, ScorecardOutput>({
    name: 'scorecard.create',
    pool,
    authz,
    authorization: ({ input }) => scorecardCheck('create', blueprintOf(input)),
    validateInput: (input) => {
      parseCreate(input, limits);
    },
    handler: async ({ ctx, client, input }) => {
      // Pure and already checked by `validateInput`; parsed again for its values.
      const definition = parseCreate(input, limits);
      const tx = drizzle(client);
      const { identifier } = definition;
      recordOnSpan(blueprintOf(input), identifier);
      const { row: blueprintRow, blueprint } = await requireBlueprint(tx, ctx, blueprintOf(input));
      const now = new Date();
      assertScorecard(definition, blueprint, now);

      await lockScorecardsOf(tx, blueprintRow.id);
      const others = await selectBlueprintScorecards(tx, ctx.tenantId, blueprintRow.identifier);
      if (others.some((other) => other.identifier === identifier)) {
        throw new CatalogError('CATALOG_ALREADY_EXISTS', 'Scorecard already exists');
      }
      if (others.length >= limits.scorecard.maxPerBlueprint) {
        limitExceeded('scorecard.maxPerBlueprint', 'The blueprint has too many scorecards');
      }

      const { tenantId, actor } = ctx;
      const id = uuidv7();
      await insertScorecardRow(tx, {
        tenantId,
        blueprintId: blueprintRow.id,
        id,
        definition,
        version: 1,
        now,
        actor,
      }).catch(throwMappedInsertError);
      const row: ScorecardRow = {
        id,
        blueprint: blueprintRow.identifier,
        identifier,
        definition,
        group: null,
        version: 1,
        created_at: now.toISOString(),
        created_by_type: actor.type,
        created_by_id: actor.id,
        updated_at: now.toISOString(),
        updated_by_type: actor.type,
        updated_by_id: actor.id,
      };
      // Whoever may create one in a blueprint may change it: the policy looks at the same things.
      return { output: toOutput(row, true), audit: auditOf('created', row) };
    },
  });

  const update = defineCatalogOperation<UpdateScorecardInput, ScorecardOutput>({
    name: 'scorecard.update',
    pool,
    authz,
    authorization: ({ input }) => scorecardCheck('update', blueprintOf(input), scorecardOf(input)),
    validateInput: (input) => {
      parseUpdate(input, limits);
    },
    handler: async ({ ctx, client, input }) => {
      // Pure and already checked by `validateInput`; parsed again for its values.
      const { definition, expectedVersion } = parseUpdate(input, limits);
      const tx = drizzle(client);
      const current = await requireScorecard(tx, ctx, input, { forUpdate: true });
      assertOwn(current);
      if (expectedVersion !== current.version) {
        throw new CatalogError('CATALOG_VERSION_CONFLICT', 'Scorecard was updated by someone else');
      }
      const { blueprint } = await requireBlueprint(tx, ctx, current.blueprint);
      const now = new Date();
      assertScorecard(definition, blueprint, now);

      const { tenantId, actor } = ctx;
      const version = current.version + 1;
      await updateScorecardRow(tx, { tenantId, id: current.id, definition, version, now, actor });
      const row: ScorecardRow = {
        ...current,
        definition,
        version,
        updated_at: now.toISOString(),
        updated_by_type: actor.type,
        updated_by_id: actor.id,
      };
      return { output: toOutput(row, true), audit: auditOf('updated', row) };
    },
  });

  const remove = defineCatalogOperation<GetScorecardInput, undefined>({
    name: 'scorecard.delete',
    pool,
    authz,
    authorization: ({ input }) => scorecardCheck('delete', blueprintOf(input), scorecardOf(input)),
    handler: async ({ ctx, client, input }) => {
      const tx = drizzle(client);
      const row = await requireScorecard(tx, ctx, input, { forUpdate: true });
      assertOwn(row);
      await deleteScorecardRow(tx, ctx.tenantId, row.id);
      return { output: undefined, audit: auditOf('deleted', row) };
    },
  });

  const summary = defineCatalogOperation<GetScorecardInput, ScorecardSummaryOutput>({
    name: 'scorecard.summary',
    pool,
    authz,
    statementTimeoutMs: summaryTimeoutMs,
    authorization: ({ input }) => scorecardCheck('view', blueprintOf(input), scorecardOf(input)),
    takePlace: (ctx) => places(ctx) ?? refuseSearch('concurrency', 'Too many searches at once'),
    handler: async ({ ctx, client, input }) => {
      const tx = drizzle(client);
      const { blueprint: name, definition } = await requireScorecard(tx, ctx, input);
      recordRules([definition]);
      const { row, blueprint } = await requireBlueprint(tx, ctx, name);
      const resolved = resolveScorecard(definition, blueprint, new Date());
      const plan = await planEntityList(authz, ctx);
      const scope = {
        tenantId: ctx.tenantId,
        blueprintId: row.id,
        ...(plan.kind !== 'denied' &&
          plan.filter !== undefined && { authorizationFilter: plan.filter }),
      };
      const counts =
        plan.kind === 'denied' || resolved.filter === null
          ? { levels: [], rules: [] }
          : await withinTime(
              () => countScorecardResults(tx, scope, resolved, definition.levels.length),
              () => refuseSearch('duration', 'The search took too long'),
            );

      const { identifier, title, levels, rules } = definition;
      return {
        output: {
          blueprint: name,
          identifier,
          title,
          filterCanBeChecked: resolved.filter !== null,
          total: counts.levels.reduce((total, count) => total + count, 0),
          levels: levels.map((level, index) => ({ ...level, count: counts.levels[index] ?? 0 })),
          rules: rules.map((rule, index) => ({
            identifier: rule.identifier,
            title: rule.title,
            level: rule.level,
            canBeChecked: resolved.rules[index]?.query !== null,
            passed: counts.rules[index] ?? 0,
          })),
        },
      };
    },
  });

  const ofEntity = defineCatalogOperation<EntityScorecardsInput, EntityScorecardsOutput>({
    name: 'scorecard.ofEntity',
    pool,
    authz,
    statementTimeoutMs,
    loadAttributes: ({ ctx, client, input }) =>
      loadEntityAuthzAttributes({
        ctx,
        client,
        input: { blueprint: input.blueprint, identifier: input.entity },
      }),
    authorization: ({ input }) => ({
      kind: RESOURCE_KINDS.catalogEntity,
      action: 'view',
      resourceId: maskUserIdentifier(inputString(input, 'blueprint'), inputString(input, 'entity')),
      attributes: { blueprintId: inputString(input, 'blueprint') },
    }),
    handler: async ({ ctx, client, input }) => {
      const tx = drizzle(client);
      const { entity } = input;
      const { blueprintId, scorecards } = await loadScorecards(tx, ctx, blueprintOf(input));
      const found = await withinTime(
        () =>
          selectScorecardResults(
            tx,
            { tenantId: ctx.tenantId, blueprintId },
            [entity],
            scorecards.map(({ resolved }) => resolved),
          ),
        tooSlow,
      );
      const results = found.get(entity);
      if (results === undefined) throw notFound('Entity');

      const items = scorecards.map(({ definition, resolved }, position) => {
        const own = results[position] ?? null;
        const resultOf = (index: number): RuleResult => {
          if (resolved.rules[index]?.query === null) return 'cannotBeChecked';
          return hasPassed(own, index) ? 'passed' : 'notPassed';
        };
        return {
          scorecard: definition.identifier,
          title: definition.title,
          filterCanBeChecked: resolved.filter !== null,
          level: levelFrom(definition, own),
          levels: definition.levels,
          rules:
            own === null
              ? []
              : definition.rules.map(({ identifier, title, description, level }, index) => ({
                  identifier,
                  title,
                  ...(description !== undefined && { description }),
                  level,
                  result: resultOf(index),
                })),
        };
      });
      return { output: { items } };
    },
  });

  const levels = defineCatalogOperation<EntityLevelsInput, EntityLevelsOutput>({
    name: 'scorecard.levels',
    pool,
    authz,
    statementTimeoutMs,
    authorization: PLAN_AUTHORIZED,
    validateInput: (input) => {
      parseEntities(input, limits);
    },
    handler: async ({ ctx, client, input }) => {
      const tx = drizzle(client);
      const entities = parseEntities(input, limits);
      const { blueprintId, scorecards } = await loadScorecards(tx, ctx, blueprintOf(input));
      const plan = await planEntityList(authz, ctx);
      const found =
        plan.kind === 'denied'
          ? new Map<string, readonly RuleResults[]>()
          : await withinTime(
              () =>
                selectScorecardResults(
                  tx,
                  {
                    tenantId: ctx.tenantId,
                    blueprintId,
                    ...(plan.filter !== undefined && { authorizationFilter: plan.filter }),
                  },
                  entities,
                  scorecards.map(({ resolved }) => resolved),
                ),
              tooSlow,
            );
      const items = entities.flatMap((entity) => {
        const results = found.get(entity);
        if (results === undefined) return [];
        const own = scorecards.map(({ definition }, position) => ({
          scorecard: definition.identifier,
          level: levelFrom(definition, results[position] ?? null),
        }));
        return [{ entity, levels: own }];
      });
      trace.getActiveSpan()?.setAttribute('tayzu.catalog.result.count', items.length);
      return { output: { items } };
    },
  });

  return { list, get, create, update, delete: remove, summary, ofEntity, levels };
}
