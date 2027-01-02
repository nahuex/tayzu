/**
 * The operations of a group of scorecards (013 design D4, D5): the same standard for several
 * blueprints. Each one gets a scorecard of its own, that only the group writes.
 */
import { isDeepStrictEqual } from 'node:util';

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
import { CatalogError, isCatalogError, withIssuePaths } from '../domain/errors.js';
import { guardIdentifier } from '../domain/identifiers.js';
import { defaultCatalogLimits, type CatalogLimits } from '../domain/limits.js';
import {
  type GroupMember,
  parseScorecardGroup,
  type ParsedScorecardGroup,
  SCORECARD_GROUP_IDENTIFIER_PATTERN,
  scorecardPathOf,
} from '../domain/scorecard-group.js';
import {
  assertScorecard,
  type ScorecardDefinition,
  type ScorecardLevel,
  type ScorecardQuery,
  type ScorecardRule,
} from '../domain/scorecard.js';
import { appendAuditEvent } from '../persistence/audit-events.js';
import { selectBlueprintRow, type BlueprintRow } from '../persistence/blueprints-repository.js';
import { isForeignKeyViolationCode, pgErrorInfo } from '../persistence/db-errors.js';
import {
  deleteScorecardGroup,
  type GroupScorecardRow,
  insertScorecardGroup,
  lockScorecardGroups,
  type ScorecardGroupRow,
  selectGroupScorecards,
  selectScorecardGroup,
  selectScorecardGroups,
  updateScorecardGroup,
} from '../persistence/scorecard-groups-repository.js';
import {
  deleteScorecardRow,
  insertScorecardRow,
  lockScorecardsOf,
  selectBlueprintScorecards,
  updateScorecardRow,
} from '../persistence/scorecards-repository.js';
import { callerMay } from './caller-may.js';
import { loadFilterBlueprint } from './filter-blueprints.js';
import {
  type AuthorizationDeclaration,
  type CatalogMutationAudit,
  defineCatalogOperation,
  inputString,
  type MutationKind,
} from './pipeline.js';
import { startDeadlines } from './rule-deadlines.js';

/** The stored results of its scorecards go with them, and can be many (D7). */
const WRITE_TIMEOUT_MS = 30_000;

export interface ScorecardGroupInput {
  readonly group: string;
}
/** The keys of the definition, untrusted. */
export type CreateScorecardGroupInput = Readonly<Record<string, unknown>>;
export interface UpdateScorecardGroupInput extends CreateScorecardGroupInput {
  readonly group: string;
  /** The version the change is based on. */
  readonly expectedVersion: number;
}

export interface ScorecardGroupOutput {
  readonly identifier: string;
  readonly title: string;
  readonly levels: readonly ScorecardLevel[];
  /** With the same rules for all of them, these three. */
  readonly blueprints?: readonly string[];
  readonly rules?: readonly ScorecardRule[];
  readonly filters?: Readonly<Record<string, ScorecardQuery>>;
  /** Otherwise, by its blueprint. */
  readonly scorecards?: Readonly<Record<string, Pick<ScorecardDefinition, 'filter' | 'rules'>>>;
  readonly members: readonly { readonly blueprint: string; readonly scorecard: string }[];
  readonly version: number;
  readonly createdAt: string;
  readonly createdBy: Pick<Principal, 'type' | 'id'>;
  readonly updatedAt: string;
  readonly updatedBy: Pick<Principal, 'type' | 'id'>;
  /** Whether the caller may change it. The write is authorized again. */
  readonly canUpdate: boolean;
}

export interface ListScorecardGroupsOutput {
  readonly items: readonly {
    readonly identifier: string;
    readonly title: string;
    readonly levels: readonly ScorecardLevel[];
    readonly blueprints: readonly string[];
    readonly version: number;
    readonly updatedAt: string;
  }[];
  readonly canCreate: boolean;
}

type Operation<Input, Output> = (rawContext: unknown, input: Input) => Promise<Output>;

export interface ScorecardGroupService {
  readonly list: Operation<object, ListScorecardGroupsOutput>;
  readonly get: Operation<ScorecardGroupInput, ScorecardGroupOutput>;
  readonly create: Operation<CreateScorecardGroupInput, ScorecardGroupOutput>;
  readonly update: Operation<UpdateScorecardGroupInput, ScorecardGroupOutput>;
  readonly delete: Operation<ScorecardGroupInput, undefined>;
}

export interface CreateScorecardGroupServiceOptions {
  readonly pool: Pool;
  readonly authz: CerbosClient;
  readonly limits?: CatalogLimits;
}

/** A malformed one becomes `_`, which no group has. */
const groupOf = (input: unknown): string =>
  guardIdentifier(inputString(input, 'group'), SCORECARD_GROUP_IDENTIFIER_PATTERN);

function groupCheck(
  action: 'list' | 'view' | 'create' | 'update' | 'delete',
  resourceId = '_',
): AuthorizationDeclaration {
  return { kind: RESOURCE_KINDS.scorecardGroup, action, resourceId };
}

function parseUpdate(input: unknown, limits: CatalogLimits) {
  if (!isRecord(input)) invalidField('', 'Value must be an object');
  const { group, expectedVersion, ...document } = input;
  if (typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion)) {
    invalidField('/expectedVersion', 'Expected version must be an integer');
  }
  const { identifier = group } = document;
  if (identifier !== group) invalidField('/identifier', 'The identifier does not change');
  return { expectedVersion, parsed: parseScorecardGroup({ ...document, identifier }, limits) };
}

/** What a group says of a blueprint: its own rules, or only its filter. */
function toOutput(
  row: ScorecardGroupRow,
  members: readonly Pick<GroupScorecardRow, 'blueprint' | 'identifier' | 'definition'>[],
  canUpdate: boolean,
): ScorecardGroupOutput {
  const { rules, ...definition } = row.definition;
  const filters = members.flatMap(({ blueprint, definition: { filter } }) =>
    filter === undefined ? [] : [[blueprint, filter] as const],
  );
  const own = members.map(({ blueprint, definition: { filter, rules: ownRules } }) => [
    blueprint,
    { ...(filter !== undefined && { filter }), rules: ownRules },
  ]);
  return {
    ...definition,
    ...(rules === undefined
      ? { scorecards: Object.fromEntries(own) as ScorecardGroupOutput['scorecards'] & object }
      : {
          blueprints: members.map(({ blueprint }) => blueprint),
          rules,
          filters: Object.fromEntries(filters),
        }),
    members: members.map(({ blueprint, identifier }) => ({ blueprint, scorecard: identifier })),
    version: row.version,
    createdAt: new Date(row.created_at).toISOString(),
    createdBy: { type: row.created_by_type, id: row.created_by_id },
    updatedAt: new Date(row.updated_at).toISOString(),
    updatedBy: { type: row.updated_by_type, id: row.updated_by_id },
    canUpdate,
  };
}

const recordOf = ({ identifier, definition }: ScorecardGroupRow) => ({
  kind: 'scorecard_group',
  id: identifier,
  name: definition.title,
});

/** A group is one document with its scorecards, which have no record of their own (015 design D2). */
const contentOf = (
  definition: ScorecardGroupRow['definition'],
  members: readonly GroupScorecardRow[],
): object => ({ ...definition, scorecards: members.map((member) => member.definition) });

const auditOfGroup = (mutation: MutationKind, row: ScorecardGroupRow): CatalogMutationAudit => ({
  mutation,
  resourceKind: 'scorecard_group',
  resourceIdentifier: row.identifier,
  version: row.version,
});

const auditOfScorecard = (
  mutation: MutationKind,
  row: Pick<GroupScorecardRow, 'blueprint' | 'identifier' | 'version'>,
): CatalogMutationAudit => ({
  mutation,
  resourceKind: 'scorecard',
  blueprintIdentifier: row.blueprint,
  resourceIdentifier: row.identifier,
  version: row.version,
});

/** A blueprint that was deleted since it was read; anything else is unchanged. */
function throwMappedInsertError(error: unknown): never {
  const { code, constraint } = pgErrorInfo(error);
  if (isForeignKeyViolationCode(code) && constraint === 'catalog_scorecard_blueprint_fk') {
    throw new CatalogError('CATALOG_NOT_FOUND', 'Blueprint not found');
  }
  throw error;
}

export function createScorecardGroupService({
  pool,
  authz,
  limits = defaultCatalogLimits,
}: CreateScorecardGroupServiceOptions): ScorecardGroupService {
  async function requireGroup(
    tx: NodePgDatabase,
    tenantId: string,
    input: unknown,
    options?: { readonly forUpdate: true },
  ): Promise<ScorecardGroupRow> {
    const row = await selectScorecardGroup(tx, tenantId, groupOf(input), options);
    if (row === undefined) throw new CatalogError('CATALOG_NOT_FOUND', 'Group not found');
    return row;
  }

  /** The blueprints of the group, each one with rules that it accepts. */
  async function checkMembers(
    tx: NodePgDatabase,
    tenantId: string,
    { definition, scorecards }: ParsedScorecardGroup,
    now: Date,
  ): Promise<ReadonlyMap<string, BlueprintRow>> {
    const isShared = definition.rules !== undefined;
    const rows = new Map<string, BlueprintRow>();
    for (const [index, { blueprint, definition: scorecard }] of scorecards.entries()) {
      const path = isShared ? `/blueprints/${String(index)}` : `/scorecards/${blueprint}`;
      const row = await selectBlueprintRow(tx, tenantId, blueprint);
      if (row === undefined) invalidField(path, 'There is no such blueprint');
      const known = await loadFilterBlueprint(tx, tenantId, row);
      try {
        withIssuePaths(scorecardPathOf(blueprint, isShared), () => {
          assertScorecard(scorecard, known, now);
        });
      } catch (error: unknown) {
        if (!isCatalogError(error)) throw error;
        const own = error.issues ?? [];
        // The path of a rule that is of all of them does not say which blueprint it is.
        const isOfAll = isShared && own.some((issue) => issue.path.startsWith('/rules'));
        const refused = { path, message: 'This blueprint does not accept it' };
        const issues = isOfAll ? [...own, refused] : own;
        throw new CatalogError(error.code, error.message, { issues, details: { blueprint } });
      }
      rows.set(blueprint, row);
    }
    return rows;
  }

  /** The scorecards of the group become the ones of `members`. */
  async function writeMembers(
    tx: NodePgDatabase,
    { tenantId, actor }: CatalogContext,
    {
      group,
      members,
      blueprints,
      now,
    }: {
      readonly group: Pick<ScorecardGroupRow, 'id'>;
      readonly members: readonly GroupMember[];
      readonly blueprints: ReadonlyMap<string, BlueprintRow>;
      readonly now: Date;
    },
  ): Promise<readonly CatalogMutationAudit[]> {
    // Always in the same order, so that two groups never wait for each other (D4).
    const inOrder = members
      .flatMap((member) => {
        const row = blueprints.get(member.blueprint);
        return row === undefined ? [] : [{ ...member, row }];
      })
      .sort((a, b) => (a.row.id < b.row.id ? -1 : 1));
    for (const { row } of inOrder) await lockScorecardsOf(tx, row.id);
    const stored = new Map(
      (await selectGroupScorecards(tx, tenantId, group.id)).map((own) => [own.blueprint, own]),
    );
    const audits: CatalogMutationAudit[] = [];
    for (const { blueprint, definition, row } of inOrder) {
      const current = stored.get(blueprint);
      stored.delete(blueprint);
      const common = { tenantId, definition, now, actor };
      if (current === undefined) {
        await assertRoom(tx, tenantId, blueprint, definition.identifier);
        const created = {
          ...common,
          id: uuidv7(),
          blueprintId: row.id,
          groupId: group.id,
          version: 1,
        };
        await insertScorecardRow(tx, created).catch(throwMappedInsertError);
        const { identifier } = definition;
        audits.push(auditOfScorecard('created', { blueprint, identifier, version: 1 }));
      } else if (!isDeepStrictEqual(toPlain(current.definition), toPlain(definition))) {
        const version = current.version + 1;
        await updateScorecardRow(tx, { ...common, id: current.id, version });
        audits.push(auditOfScorecard('updated', { ...current, version }));
      }
    }
    for (const gone of stored.values()) {
      await deleteScorecardRow(tx, tenantId, gone.id);
      audits.push(auditOfScorecard('deleted', gone));
    }
    return audits;
  }

  /** The caller holds the lock of the scorecards of the blueprint. */
  async function assertRoom(
    tx: NodePgDatabase,
    tenantId: string,
    blueprint: string,
    scorecard: string,
  ): Promise<void> {
    const others = await selectBlueprintScorecards(tx, tenantId, blueprint);
    if (others.some(({ identifier }) => identifier === scorecard)) {
      throw new CatalogError('CATALOG_ALREADY_EXISTS', 'Another scorecard has the name', {
        details: { blueprint, scorecard },
      });
    }
    if (others.length >= limits.scorecard.maxPerBlueprint) {
      const limit = 'scorecard.maxPerBlueprint';
      throw new CatalogError('CATALOG_LIMIT_EXCEEDED', 'A blueprint has too many scorecards', {
        details: { limit, blueprint },
      });
    }
  }

  const list = defineCatalogOperation<object, ListScorecardGroupsOutput>({
    name: 'scorecard_group.list',
    pool,
    authz,
    authorization: () => groupCheck('list'),
    validateInput: (input) => {
      parseObject(input, '', []);
    },
    handler: async ({ ctx, client }) => {
      const rows = await selectScorecardGroups(drizzle(client), ctx.tenantId);
      return {
        output: {
          items: rows.map(({ definition, blueprints, version, updated_at }) => ({
            identifier: definition.identifier,
            title: definition.title,
            levels: definition.levels,
            blueprints,
            version,
            updatedAt: new Date(updated_at).toISOString(),
          })),
          canCreate: await callerMay(authz, ctx, groupCheck('create')),
        },
      };
    },
  });

  const get = defineCatalogOperation<ScorecardGroupInput, ScorecardGroupOutput>({
    name: 'scorecard_group.get',
    pool,
    authz,
    authorization: ({ input }) => groupCheck('view', groupOf(input)),
    handler: async ({ ctx, client, input }) => {
      const tx = drizzle(client);
      const row = await requireGroup(tx, ctx.tenantId, input);
      const members = await selectGroupScorecards(tx, ctx.tenantId, row.id);
      const canUpdate = await callerMay(authz, ctx, groupCheck('update', row.identifier));
      return { output: toOutput(row, members, canUpdate) };
    },
  });

  const create = defineCatalogOperation<CreateScorecardGroupInput, ScorecardGroupOutput>({
    name: 'scorecard_group.create',
    pool,
    authz,
    authorization: () => groupCheck('create'),
    validateInput: (input) => {
      parseScorecardGroup(input, limits);
    },
    handler: async ({ ctx, client, input }) => {
      // Pure and already checked by `validateInput`; parsed again for its values.
      const parsed = parseScorecardGroup(input, limits);
      const { definition, scorecards } = parsed;
      const { tenantId, actor } = ctx;
      const tx = drizzle(client);
      await startDeadlines(
        tx,
        tenantId,
        scorecards.map((own) => own.definition),
      );
      await lockScorecardGroups(tx, tenantId);
      const others = await selectScorecardGroups(tx, tenantId);
      if (others.some(({ identifier }) => identifier === definition.identifier)) {
        throw new CatalogError('CATALOG_ALREADY_EXISTS', 'Group already exists');
      }
      if (others.length >= limits.scorecardGroup.maxPerTenant) {
        limitExceeded('scorecardGroup.maxPerTenant', 'The organization has too many groups');
      }
      const now = new Date();
      const blueprints = await checkMembers(tx, tenantId, parsed, now);
      const row: ScorecardGroupRow = {
        id: uuidv7(),
        identifier: definition.identifier,
        definition,
        version: 1,
        created_at: now.toISOString(),
        created_by_type: actor.type,
        created_by_id: actor.id,
        updated_at: now.toISOString(),
        updated_by_type: actor.type,
        updated_by_id: actor.id,
      };
      await insertScorecardGroup(tx, { tenantId, id: row.id, definition, version: 1, now, actor });
      const members = scorecards;
      const audits = await writeMembers(tx, ctx, { group: row, members, blueprints, now });
      const written = await selectGroupScorecards(tx, tenantId, row.id);
      await appendAuditEvent(tx, ctx, {
        ...recordOf(row),
        action: 'created',
        after: contentOf(definition, written),
      });
      // Whoever may create one may change it: the policy looks at the same things.
      const output = toOutput(row, written, true);
      return { output, audit: [auditOfGroup('created', row), ...audits] };
    },
  });

  const update = defineCatalogOperation<UpdateScorecardGroupInput, ScorecardGroupOutput>({
    name: 'scorecard_group.update',
    pool,
    authz,
    statementTimeoutMs: WRITE_TIMEOUT_MS,
    authorization: ({ input }) => groupCheck('update', groupOf(input)),
    validateInput: (input) => {
      // No group has a malformed name, and only who may change one is told so.
      if (groupOf(input) !== '_') parseUpdate(input, limits);
    },
    handler: async ({ ctx, client, input }) => {
      const { tenantId, actor } = ctx;
      const tx = drizzle(client);
      if (groupOf(input) === '_') throw new CatalogError('CATALOG_NOT_FOUND', 'Group not found');
      // Pure and already checked by `validateInput`; parsed again for its values.
      const { expectedVersion, parsed } = parseUpdate(input, limits);
      await startDeadlines(
        tx,
        tenantId,
        parsed.scorecards.map((own) => own.definition),
      );
      const current = await requireGroup(tx, tenantId, input, { forUpdate: true });
      if (expectedVersion !== current.version) {
        throw new CatalogError('CATALOG_VERSION_CONFLICT', 'Group was updated by someone else');
      }
      const now = new Date();
      const blueprints = await checkMembers(tx, tenantId, parsed, now);
      const { definition, scorecards: members } = parsed;
      const version = current.version + 1;
      await updateScorecardGroup(tx, { tenantId, id: current.id, definition, version, now, actor });
      const replaced = await selectGroupScorecards(tx, tenantId, current.id);
      const audits = await writeMembers(tx, ctx, { group: current, members, blueprints, now });
      const row: ScorecardGroupRow = {
        ...current,
        definition,
        version,
        updated_at: now.toISOString(),
        updated_by_type: actor.type,
        updated_by_id: actor.id,
      };
      const written = await selectGroupScorecards(tx, tenantId, row.id);
      await appendAuditEvent(tx, ctx, {
        ...recordOf(row),
        action: 'updated',
        before: contentOf(current.definition, replaced),
        after: contentOf(definition, written),
      });
      const output = toOutput(row, written, true);
      return { output, audit: [auditOfGroup('updated', row), ...audits] };
    },
  });

  const remove = defineCatalogOperation<ScorecardGroupInput, undefined>({
    name: 'scorecard_group.delete',
    pool,
    authz,
    statementTimeoutMs: WRITE_TIMEOUT_MS,
    authorization: ({ input }) => groupCheck('delete', groupOf(input)),
    handler: async ({ ctx, client, input }) => {
      const tx = drizzle(client);
      const row = await requireGroup(tx, ctx.tenantId, input, { forUpdate: true });
      const members = await selectGroupScorecards(tx, ctx.tenantId, row.id);
      await deleteScorecardGroup(tx, ctx.tenantId, row.id);
      await appendAuditEvent(tx, ctx, {
        ...recordOf(row),
        action: 'deleted',
        before: contentOf(row.definition, members),
      });
      const audits = members.map((member) => auditOfScorecard('deleted', member));
      return { output: undefined, audit: [auditOfGroup('deleted', row), ...audits] };
    },
  });

  return { list, get, create, update, delete: remove };
}

/** As the database gives it: with no prototype to compare, and no key that is undefined. */
const toPlain = (definition: ScorecardDefinition): unknown =>
  JSON.parse(JSON.stringify(definition));
