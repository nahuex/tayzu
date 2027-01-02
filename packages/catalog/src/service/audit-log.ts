/**
 * The reads of the audit log (015-platform-admin-audit-log design D3 to D5): the log of an
 * organization, only for its administrators, and the history of an entity, for whoever sees it.
 */
import { isDeepStrictEqual } from 'node:util';

import { trace } from '@opentelemetry/api';
import { SeverityNumber } from '@opentelemetry/api-logs';
import { type CerbosClient, RESOURCE_KINDS } from '@tayzu/authz';
import { withTenantTransaction } from '@tayzu/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import type { AuditAction, AuditKind } from '../domain/audit-kinds.js';
import {
  type AuditFilters,
  type AuditLogInput,
  type AuditPageInput,
  auditSearchTooSlow,
  namesOfFilters,
  parseAuditLogInput,
  parseEntityHistoryInput,
} from '../domain/audit-log.js';
import type { CatalogContext, Principal } from '../domain/context.js';
import { CatalogError } from '../domain/errors.js';
import { TEAM_BLUEPRINT_IDENTIFIER, USER_BLUEPRINT_IDENTIFIER } from '../domain/identifiers.js';
import { type CatalogLimits, defaultCatalogLimits } from '../domain/limits.js';
import { encodeCursor } from '../domain/pagination.js';
import {
  type AuditLogRow,
  findCreationSeq,
  findSeqAt,
  selectAuditLogRows,
  selectNewestBefore,
} from '../persistence/audit-log-repository.js';
import {
  type BlueprintRepositoryTx,
  selectBlueprintRow,
} from '../persistence/blueprints-repository.js';
import { selectEntityRow } from '../persistence/entities-repository.js';
import { logger } from '../telemetry/instruments.js';
import { type EntityInput, entityViewCheck } from './entity-view.js';
import { type AuthorizationDeclaration, defineCatalogOperation } from './pipeline.js';
import {
  blueprintOf,
  type NamedActor,
  type ReadMemberNames,
  readNoNames,
} from './rule-exceptions.js';
import { withinTime } from './scorecard-reads.js';

const DAY_MS = 86_400_000;
const SEARCHED_DAYS = 90;
/** How far the order of the dates can be from the one of `seq`: the longest transaction (D5). */
const MARGIN_MS = 3_600_000;
/** The largest `seq`, so before it is all of them. */
const NO_END = 2n ** 63n - 1n;
const FILTERS_ATTRIBUTE = 'tayzu.catalog.audit_log.filters';

type Values = Readonly<Record<string, unknown>>;

export interface AuditLogItem {
  readonly id: string;
  readonly occurredAt: string;
  readonly actor: NamedActor;
  readonly onBehalfOf?: NamedActor;
  readonly action: AuditAction;
  readonly kind: AuditKind;
  /** The name of a blueprint is its title by language. */
  readonly resource: {
    readonly id: string;
    readonly name: string | Record<string, string> | null;
  };
  readonly blueprint: string | null;
  readonly changedFields: readonly string[];
  /** Null when there is none, and when the values were too large to keep. */
  readonly before: Record<string, unknown> | null;
  readonly after: Record<string, unknown> | null;
}

export interface EntityHistoryOutput {
  readonly items: readonly AuditLogItem[];
  readonly cursor?: string;
}

export interface AuditLogOutput extends EntityHistoryOutput {
  /** With this, the page is not full because the search stopped here, and the cursor goes on. */
  readonly searchedUntil?: string;
}

export type EntityHistoryInput = EntityInput & AuditPageInput;

export interface AuditLogService {
  readonly list: (rawContext: unknown, input: AuditLogInput) => Promise<AuditLogOutput>;
  readonly ofEntity: (
    rawContext: unknown,
    input: EntityHistoryInput,
  ) => Promise<EntityHistoryOutput>;
}

export interface CreateAuditLogServiceOptions {
  readonly pool: Pool;
  readonly authz: CerbosClient;
  readonly readNames?: ReadMemberNames;
  readonly limits?: CatalogLimits;
  readonly statementTimeoutMs?: number;
}

const logCheck: AuthorizationDeclaration = {
  kind: RESOURCE_KINDS.auditLog,
  action: 'view',
  resourceId: RESOURCE_KINDS.auditLog,
};

const isPerson = (input: EntityInput): boolean => input.blueprint === USER_BLUEPRINT_IDENTIFIER;

const withValues = (values: Values): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(values).filter(([, value]) => value !== null && value !== undefined),
  );

/** A snapshot as the log tells it. */
function valuesOf(kind: string, snapshot: Values | null): Record<string, unknown> | null {
  if (snapshot === null) return null;
  if (kind === 'blueprint') {
    return withValues({ ...snapshot, version: undefined, identifier: undefined });
  }
  const { title, icon, spec, status } = snapshot as {
    readonly title?: unknown;
    readonly icon?: unknown;
    readonly spec?: { readonly properties?: unknown; readonly relations?: unknown } | null;
    readonly status?: unknown;
  };
  return withValues({
    title,
    icon,
    properties: spec?.properties,
    relations: spec?.relations,
    status,
  });
}

/** An upsert stores a fixed list, so the values are compared (Q15). */
const changedBetween = (before: Values | null, after: Values | null): string[] =>
  [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])]
    .filter((field) => !isDeepStrictEqual(before?.[field], after?.[field]))
    .sort();

function kindOfEntity(blueprint: string | null): AuditKind {
  if (blueprint === USER_BLUEPRINT_IDENTIFIER) return 'person';
  return blueprint === TEAM_BLUEPRINT_IDENTIFIER ? 'team' : 'entity';
}

function contentOf(
  row: AuditLogRow,
): Pick<AuditLogItem, 'resource' | 'changedFields' | 'before' | 'after'> {
  const id = row.resource_id;
  if (row.source === 'audit') {
    return {
      resource: { id, name: row.resource_name },
      changedFields: [...row.changed_fields].sort(),
      before: row.before,
      after: row.after,
    };
  }
  const before = valuesOf(row.resource_kind, row.before);
  const after = valuesOf(row.resource_kind, row.after);
  const name = (after ?? before)?.['title'] as string | Record<string, string> | undefined;
  return {
    resource: { id, name: name ?? null },
    changedFields: changedBetween(before, after),
    before,
    after,
  };
}

/** With no connection held, because the host reads the names. */
async function toItems(
  readNames: ReadMemberNames,
  ctx: CatalogContext,
  rows: readonly AuditLogRow[],
): Promise<AuditLogItem[]> {
  const authors = rows.map((row) => {
    const actor: Principal = { type: row.actor_type, id: row.actor_id };
    const { on_behalf_of_type: type, on_behalf_of_id: id } = row;
    return type === null || id === null ? [actor] : [actor, { type, id }];
  });
  const people = authors.flat().filter(({ type }) => type === 'user');
  const names =
    people.length === 0
      ? new Map<string, string>()
      : await readNames(ctx, [...new Set(people.map(({ id }) => id))]);
  const named = ({ type, id }: Principal): NamedActor => ({
    type,
    id,
    name: (type === 'user' ? names.get(id) : undefined) ?? null,
  });
  return rows.map((row, index) => {
    const [actor, onBehalfOf] = (authors[index] ?? []).map(named);
    if (actor === undefined) throw new Error('unreachable: each row has an author');
    return {
      id: row.seq,
      occurredAt: new Date(row.occurred_at).toISOString(),
      actor,
      ...(onBehalfOf && { onBehalfOf }),
      action: row.action === 'status_updated' ? 'updated' : (row.action as AuditAction),
      kind:
        row.resource_kind === 'entity'
          ? kindOfEntity(row.blueprint_identifier)
          : (row.resource_kind as AuditKind),
      blueprint: row.blueprint_identifier,
      ...contentOf(row),
    };
  });
}

/** Whoever sees an entity does not see an email of who changed it (D4). */
const withoutEmail = (author: NamedActor): NamedActor =>
  author.name !== null && /\S@\S/.test(author.name) ? { ...author, name: null } : author;

interface FoundPage {
  readonly rows: readonly AuditLogRow[];
  /** Where the next page starts: only what is before it. */
  readonly next?: bigint;
}

/** At most `pageSize` of `range`. There is one more to read when something stays out. */
async function readPage(
  tx: BlueprintRepositoryTx,
  tenantId: string,
  filters: AuditFilters,
  range: { readonly first: bigint; readonly end: bigint },
  pageSize: number,
): Promise<FoundPage> {
  const rows = (await selectAuditLogRows(tx, tenantId, filters, range, pageSize + 1)).slice(
    0,
    pageSize,
  );
  const last = rows.at(-1);
  return last !== undefined && last.found > rows.length
    ? { rows, next: BigInt(last.seq) }
    : { rows };
}

/** The newest 90 days before the cursor, or before `to`, that have something. */
async function searchLog(
  tx: BlueprintRepositoryTx,
  tenantId: string,
  filters: AuditFilters,
  { pageSize, before = NO_END }: { readonly pageSize: number; readonly before?: bigint },
): Promise<FoundPage & { readonly until?: Date }> {
  const moved = (at: Date, by: number): Date => new Date(at.getTime() + by);
  const end = filters.to
    ? await findSeqAt(tx, tenantId, moved(filters.to, MARGIN_MS), before)
    : before;
  const newest = await selectNewestBefore(tx, tenantId, end);
  if (newest === undefined) return { rows: [] };

  const until = moved(newest.at, -SEARCHED_DAYS * DAY_MS);
  const after = newest.seq + 1n;
  const first = await findSeqAt(tx, tenantId, until, after);
  const start = filters.from
    ? await findSeqAt(tx, tenantId, moved(filters.from, -MARGIN_MS), after)
    : 1n;
  const range = { first: first > start ? first : start, end: after };
  const page = await readPage(tx, tenantId, filters, range, pageSize);
  if (page.next !== undefined || first <= start) return page;
  const older = await selectNewestBefore(tx, tenantId, first);
  return older === undefined ? page : { ...page, next: first, until };
}

const recordCount = (count: number): void => {
  trace.getActiveSpan()?.setAttribute('tayzu.catalog.result.count', count);
};

export function createAuditLogService({
  pool,
  authz,
  readNames = readNoNames,
  limits = defaultCatalogLimits,
  statementTimeoutMs = 3000,
}: CreateAuditLogServiceOptions): AuditLogService {
  const list = defineCatalogOperation<AuditLogInput, AuditLogOutput>({
    name: 'audit_log.list',
    pool,
    authz,
    authorization: () => logCheck,
    validateInput: (input) => {
      parseAuditLogInput(input, limits);
    },
    compose: async ({ ctx, input }) => {
      const { page, filters } = parseAuditLogInput(input, limits);
      const { rows, next, until } = await withTenantTransaction(
        pool,
        ctx,
        (client) =>
          withinTime(
            () => searchLog(drizzle(client), ctx.tenantId, filters, page),
            auditSearchTooSlow,
          ),
        { statementTimeoutMs },
      );
      const items = await toItems(readNames, ctx, rows);
      const names = namesOfFilters(filters);
      recordCount(items.length);
      trace.getActiveSpan()?.setAttribute(FILTERS_ATTRIBUTE, names);
      logger.emit({
        eventName: 'catalog.audit.log_read',
        severityNumber: SeverityNumber.INFO,
        attributes: {
          'tayzu.tenant.id': ctx.tenantId,
          'tayzu.actor.type': ctx.actor.type,
          'tayzu.actor.id': ctx.actor.id,
          [FILTERS_ATTRIBUTE]: names,
        },
      });
      return {
        items,
        ...(next !== undefined && { cursor: encodeCursor(String(next)) }),
        ...(until && { searchedUntil: until.toISOString() }),
      };
    },
  });

  const ofEntity = defineCatalogOperation<EntityHistoryInput, EntityHistoryOutput>({
    name: 'audit_log.of_entity',
    pool,
    authz,
    // The identifier of a person is their email, so their history is of the administrators (Q5).
    loadAttributes: (params) =>
      isPerson(params.input) ? Promise.resolve(undefined) : entityViewCheck.loadAttributes(params),
    authorization: ({ input }) =>
      isPerson(input) ? logCheck : entityViewCheck.authorization({ input }),
    validateInput: (input) => {
      parseEntityHistoryInput(input, limits);
    },
    compose: async ({ ctx, input }) => {
      const { tenantId } = ctx;
      const { blueprint, entity } = input;
      trace.getActiveSpan()?.setAttribute('tayzu.catalog.blueprint.identifier', blueprintOf(input));
      const { pageSize, before = NO_END } = parseEntityHistoryInput(input, limits);
      const { rows, next } = await withTenantTransaction(
        pool,
        ctx,
        async (client) => {
          const tx = drizzle(client);
          const owner = await selectBlueprintRow(tx, tenantId, blueprint);
          const stored = owner && (await selectEntityRow(tx, tenantId, owner.id, entity));
          if (stored === undefined) throw new CatalogError('CATALOG_NOT_FOUND', 'Entity not found');
          return withinTime(async () => {
            const first = await findCreationSeq(tx, tenantId, blueprint, entity);
            const filters: AuditFilters = {
              kinds: [kindOfEntity(blueprint)],
              blueprint,
              resource: entity,
            };
            return readPage(tx, tenantId, filters, { first, end: before }, pageSize);
          }, auditSearchTooSlow);
        },
        { statementTimeoutMs },
      );
      const items = (await toItems(readNames, ctx, rows)).map((item) => ({
        ...item,
        actor: withoutEmail(item.actor),
        ...(item.onBehalfOf && { onBehalfOf: withoutEmail(item.onBehalfOf) }),
      }));
      recordCount(items.length);
      return { items, ...(next !== undefined && { cursor: encodeCursor(String(next)) }) };
    },
  });

  return { list, ofEntity };
}
