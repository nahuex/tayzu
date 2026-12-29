/**
 * Entity attributes for Cerbos (task 23.2; design Q34, D9, D10, D11).
 *
 * The pipeline calls these before the authorization check, inside a
 * tenant-scoped transaction, so the policy sees `ownerTeam`, `createdBy` and
 * `locked` of the entity itself. A missing row (or another tenant's, which
 * row-level security hides) yields no attributes: the role-only decision then
 * applies and the handler answers `CATALOG_NOT_FOUND`.
 */
import { resolveEffectiveOwnerTeam, type OwnershipConfig } from '@tayzu/authz';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';

import type { CatalogContext } from '../domain/context.js';
import { AuthorizationError } from '../domain/errors.js';
import {
  BLUEPRINT_IDENTIFIER_PATTERN,
  GUARDED_IDENTIFIER_PLACEHOLDER,
  OWNER_TEAM_RELATION,
  TEAM_BLUEPRINT_IDENTIFIER,
  guardIdentifier,
} from '../domain/identifiers.js';
import { type AuthorizationDeclaration, inputString } from './pipeline.js';

/**
 * Whether the relation definition `d` can name an owner: single, and of `_team` (053
 * design D6). The subquery depends on no row, so PostgreSQL runs it once per query.
 */
const namesOneTeamSql = (tenantId: string): SQL => sql`(
  not d.many and d.target_blueprint_id = (
    select b.id from catalog_blueprint b
    where b.tenant_id = ${tenantId} and b.identifier = ${TEAM_BLUEPRINT_IDENTIFIER}
  )
)`;

/**
 * The `ownerTeam` attribute of the stored entity `entityId`, for one check and for the
 * plan of a list: NULL without an owner, and the fixed `_`, which nobody belongs to,
 * when the owner is not one team (053 design D6).
 */
export const ownerTeamSql = (tenantId: string, entityId: SQL): SQL => sql`(
  select case when ${namesOneTeamSql(tenantId)} then t.identifier
    else ${GUARDED_IDENTIFIER_PLACEHOLDER} end
  from catalog_entity_relation r
  join catalog_relation_definition d
    on d.tenant_id = r.tenant_id and d.id = r.relation_definition_id
  join catalog_entity t on t.tenant_id = r.tenant_id and t.id = r.target_entity_id
  where r.tenant_id = ${tenantId} and r.source_entity_id = ${entityId}
    and r.scope = 'spec' and d.identifier = ${OWNER_TEAM_RELATION}
  order by r.position
  limit 1
)`;

/**
 * Whether one of `teams` owns the entity. The list goes first, so that the owner of the rest is not
 * worked out one by one.
 */
export const isOwnedBySql = (tenantId: string, entityId: SQL, teams: readonly string[]): SQL => {
  const names = sql`any(${sql.param([...teams])}::text[])`;
  return sql`(${entityId} in (
    select r.source_entity_id from catalog_entity t
    join catalog_blueprint b on b.tenant_id = t.tenant_id and b.id = t.blueprint_id
    join catalog_entity_relation r on r.tenant_id = t.tenant_id and r.target_entity_id = t.id
    where t.tenant_id = ${tenantId} and b.identifier = ${TEAM_BLUEPRINT_IDENTIFIER} and t.identifier = ${names}
  ) and ${ownerTeamSql(tenantId, entityId)} = ${names})`;
};

/**
 * Optional ownership resolution (Q137). The default is the `ownerTeam` direct
 * relation and no inherited chain, so production is unchanged until a chain can be declared.
 */
export interface EntityOwnershipOptions {
  readonly config: OwnershipConfig;
  readonly readInherited: (chain: readonly string[]) => string | undefined;
}

const DEFAULT_OWNERSHIP: EntityOwnershipOptions = {
  config: { directTeamRelation: OWNER_TEAM_RELATION },
  readInherited: () => undefined,
};

export type EntityAuthzAttributes = Readonly<Record<string, string | number | boolean>>;

interface EntityAuthzRow extends Record<string, unknown> {
  readonly id: string;
  readonly tenant_id: string;
  readonly created_by_id: string;
  readonly locked: unknown;
  readonly owner_team: string | null;
}

function toAttributes(params: {
  readonly ownerTeam: string | undefined;
  readonly createdBy: string;
  readonly locked: unknown;
  readonly tenantId?: string;
  readonly ownership: EntityOwnershipOptions | undefined;
}): EntityAuthzAttributes {
  const { config, readInherited } = params.ownership ?? DEFAULT_OWNERSHIP;
  const owner = resolveEffectiveOwnerTeam({
    config,
    entity: { relations: { [OWNER_TEAM_RELATION]: params.ownerTeam } },
    readInherited,
  });
  const attributes: Record<string, string | number | boolean> = {
    createdBy: params.createdBy,
    // Q37/Q137: an Inherited owner fails closed for non-admins through the locked deny (8.6).
    locked: params.locked === true || owner.kind === 'Inherited',
  };
  if (params.tenantId !== undefined) attributes['tenantId'] = params.tenantId;
  if (owner.kind !== 'None') attributes['ownerTeam'] = owner.teamId;
  return attributes;
}

/** The authorization rows of the entities `e`, of the blueprint `b`, that `filter` selects. */
async function selectAuthzRows(
  client: PoolClient,
  tenantId: string,
  filter: SQL,
): Promise<readonly EntityAuthzRow[]> {
  const result = await drizzle(client).execute<EntityAuthzRow>(sql`
    select e.id, e.tenant_id, e.created_by_id, e.spec_properties -> 'locked' as locked,
      ${ownerTeamSql(tenantId, sql`e.id`)} as owner_team
    from catalog_entity e
    join catalog_blueprint b on b.tenant_id = e.tenant_id and b.id = e.blueprint_id
    where e.tenant_id = ${tenantId} and ${filter}
  `);
  return result.rows;
}

function storedAttributes(
  row: EntityAuthzRow,
  ownership: EntityOwnershipOptions | undefined,
): EntityAuthzAttributes {
  return toAttributes({
    ownerTeam: row.owner_team ?? undefined,
    createdBy: row.created_by_id,
    locked: row.locked,
    tenantId: row.tenant_id,
    ownership,
  });
}

/** The stored attributes of an existing entity, or `undefined` when it is not visible. */
export async function loadEntityAuthzAttributes(params: {
  readonly ctx: CatalogContext;
  readonly client: PoolClient;
  readonly input: unknown;
  readonly ownership?: EntityOwnershipOptions;
}): Promise<EntityAuthzAttributes | undefined> {
  const { ctx, client, input, ownership } = params;
  const [row] = await selectAuthzRows(
    client,
    ctx.tenantId,
    sql`b.identifier = ${inputString(input, 'blueprint')}
      and e.identifier = ${inputString(input, 'identifier')}`,
  );
  return row && storedAttributes(row, ownership);
}

/** The same for many entities, by internal id. One that is not visible is not in the answer. */
export async function loadEntityAuthzAttributesByIds(params: {
  readonly ctx: CatalogContext;
  readonly client: PoolClient;
  readonly entityIds: readonly string[];
  readonly ownership?: EntityOwnershipOptions;
}): Promise<ReadonlyMap<string, EntityAuthzAttributes>> {
  const { ctx, client, entityIds, ownership } = params;
  const rows = await selectAuthzRows(
    client,
    ctx.tenantId,
    sql`e.id = any(${sql.param([...entityIds])}::uuid[])`,
  );
  return new Map(rows.map((row) => [row.id, storedAttributes(row, ownership)]));
}

/**
 * Task 13.6 (002 VCDM M4): called by a writing handler after its own `FOR
 * UPDATE`, so the write runs against the state the authorization decided on.
 * `ownerTeam`, `locked` and `createdBy` (or the entity's absence) must be what
 * `authorized` recorded; anything else fails closed with `AUTH_FORBIDDEN`.
 */
export async function assertAuthorizedStateUnchanged(params: {
  readonly ctx: CatalogContext;
  readonly client: PoolClient;
  readonly input: unknown;
  readonly authorized: AuthorizationDeclaration['attributes'];
  readonly ownership?: EntityOwnershipOptions;
}): Promise<void> {
  const current = await loadEntityAuthzAttributes(params);
  const { authorized } = params;
  if (current === undefined || authorized === undefined) {
    if (current !== authorized) throw new AuthorizationError();
    return;
  }
  for (const key of ['ownerTeam', 'locked', 'createdBy']) {
    if (current[key] !== authorized[key]) throw new AuthorizationError();
  }
}

/** Whether `ownerTeam` of the blueprint that `input` names is one team. No such relation: it is not. */
async function inputNamesOneTeam(
  ctx: CatalogContext,
  client: PoolClient,
  input: unknown,
): Promise<boolean> {
  // Shape-guarded: no blueprint is called `_`, so a value that is not an identifier finds nothing.
  const blueprint = guardIdentifier(inputString(input, 'blueprint'), BLUEPRINT_IDENTIFIER_PATTERN);
  const result = await drizzle(client).execute<{ names_one_team: boolean | null }>(sql`
    select ${namesOneTeamSql(ctx.tenantId)} as names_one_team
    from catalog_relation_definition d
    join catalog_blueprint source
      on source.tenant_id = d.tenant_id and source.id = d.source_blueprint_id
    where d.tenant_id = ${ctx.tenantId} and source.identifier = ${blueprint}
      and d.identifier = ${OWNER_TEAM_RELATION}
  `);
  return result.rows[0]?.names_one_team === true;
}

/**
 * The attributes of the entity a write is about to create or hand over, read
 * defensively from the untrusted input. `withClient` lends a connection of the
 * tenant, and is called only when the input names an owner.
 */
export async function newEntityAuthzAttributes(params: {
  readonly ctx: CatalogContext;
  readonly input: unknown;
  readonly withClient: (read: (client: PoolClient) => Promise<boolean>) => Promise<boolean>;
  readonly ownership?: EntityOwnershipOptions;
}): Promise<EntityAuthzAttributes> {
  const { ctx, input, withClient, ownership } = params;
  const spec = readRecord(input, 'spec');
  const properties = readRecord(spec, 'properties');
  const relations = readRecord(spec, 'relations');
  const owner =
    relations !== undefined && Object.hasOwn(relations, OWNER_TEAM_RELATION)
      ? relations[OWNER_TEAM_RELATION]
      : undefined;
  // Fail closed (design Q53): an owner that is not a single identifier is never "no owner".
  if (owner !== undefined && typeof owner !== 'string') throw new AuthorizationError();
  const counts =
    owner === undefined || (await withClient((client) => inputNamesOneTeam(ctx, client, input)));
  return toAttributes({
    ownerTeam: counts ? owner : GUARDED_IDENTIFIER_PLACEHOLDER,
    createdBy: ctx.actor.id,
    locked:
      properties !== undefined && Object.hasOwn(properties, 'locked')
        ? properties['locked']
        : false,
    tenantId: ctx.tenantId,
    ownership,
  });
}

function readRecord(source: unknown, key: string): Record<string, unknown> | undefined {
  if (typeof source !== 'object' || source === null || !Object.hasOwn(source, key))
    return undefined;
  const value = (source as Record<string, unknown>)[key];
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
