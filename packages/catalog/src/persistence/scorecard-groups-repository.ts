/** The groups of scorecards (013 design D4, D7). Same rules as `./blueprints-repository.ts`. */
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { ActorType, Principal } from '../domain/context.js';
import type { ScorecardGroupDefinition } from '../domain/scorecard-group.js';
import type { ScorecardDefinition } from '../domain/scorecard.js';

export type ScorecardGroupRow = {
  readonly id: string;
  readonly identifier: string;
  readonly definition: ScorecardGroupDefinition;
  readonly version: number;
  readonly created_at: string;
  readonly created_by_type: ActorType;
  readonly created_by_id: string;
  readonly updated_at: string;
  readonly updated_by_type: ActorType;
  readonly updated_by_id: string;
};

const SELECT_GROUP = sql`
  select id, identifier, definition, version, created_at, created_by_type, created_by_id,
         updated_at, updated_by_type, updated_by_id
  from catalog_scorecard_group`;

export async function selectScorecardGroup(
  tx: NodePgDatabase,
  tenantId: string,
  identifier: string,
  options: { readonly forUpdate?: boolean } = {},
): Promise<ScorecardGroupRow | undefined> {
  const lockClause = options.forUpdate === true ? sql` for update` : sql``;
  const { rows } = await tx.execute<ScorecardGroupRow>(sql`
    ${SELECT_GROUP} where tenant_id = ${tenantId} and identifier = ${identifier}${lockClause}
  `);
  return rows[0];
}

/** Every one, with the names of its blueprints. */
export async function selectScorecardGroups(
  tx: NodePgDatabase,
  tenantId: string,
): Promise<(ScorecardGroupRow & { readonly blueprints: readonly string[] })[]> {
  const { rows } = await tx.execute<ScorecardGroupRow & { blueprints: string[] }>(sql`
    select g.*, array(
      select b.identifier from catalog_scorecard s
      join catalog_blueprint b on b.tenant_id = s.tenant_id and b.id = s.blueprint_id
      where s.tenant_id = ${tenantId} and s.group_id = g.id order by b.identifier
    ) as blueprints
    from (${SELECT_GROUP} where tenant_id = ${tenantId}) g
    order by g.identifier
  `);
  return rows;
}

/** The scorecard that a group has in a blueprint. */
export type GroupScorecardRow = {
  readonly id: string;
  readonly blueprint: string;
  readonly identifier: string;
  readonly definition: ScorecardDefinition;
  readonly version: number;
};

export async function selectGroupScorecards(
  tx: NodePgDatabase,
  tenantId: string,
  groupId: string,
): Promise<GroupScorecardRow[]> {
  const { rows } = await tx.execute<GroupScorecardRow>(sql`
    select s.id, b.identifier as blueprint, s.identifier, s.definition, s.version
    from catalog_scorecard s
    join catalog_blueprint b on b.tenant_id = s.tenant_id and b.id = s.blueprint_id
    where s.tenant_id = ${tenantId} and s.group_id = ${groupId}
    order by b.identifier
  `);
  return rows;
}

/** The first key of the lock of `lockScorecardGroups`. See `OWNER_LOCK_NAMESPACE` of the saved views. */
const GROUPS_LOCK_NAMESPACE = 13;

/** Serializes the creations of a tenant, so two of them cannot pass the limit together. */
export async function lockScorecardGroups(tx: NodePgDatabase, tenantId: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(${GROUPS_LOCK_NAMESPACE}::int, hashtext(${tenantId}))`,
  );
}

export interface WriteScorecardGroupParams {
  readonly tenantId: string;
  readonly id: string;
  readonly definition: ScorecardGroupDefinition;
  readonly version: number;
  readonly now: Date;
  readonly actor: Principal;
}

export async function insertScorecardGroup(
  tx: NodePgDatabase,
  row: WriteScorecardGroupParams,
): Promise<void> {
  const { definition, now, actor } = row;
  await tx.execute(sql`
    insert into catalog_scorecard_group (id, tenant_id, identifier, definition, version,
      created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
    values (${row.id}, ${row.tenantId}, ${definition.identifier},
      ${JSON.stringify(definition)}::jsonb, ${row.version},
      ${now}, ${actor.type}, ${actor.id}, ${now}, ${actor.type}, ${actor.id})
  `);
}

/** The caller holds the row's lock. */
export async function updateScorecardGroup(
  tx: NodePgDatabase,
  row: WriteScorecardGroupParams,
): Promise<void> {
  await tx.execute(sql`
    update catalog_scorecard_group set definition = ${JSON.stringify(row.definition)}::jsonb,
      version = ${row.version}, updated_at = ${row.now}, updated_by_type = ${row.actor.type},
      updated_by_id = ${row.actor.id}
    where tenant_id = ${row.tenantId} and id = ${row.id}
  `);
}

/** With its scorecards. The caller holds the row's lock. */
export async function deleteScorecardGroup(
  tx: NodePgDatabase,
  tenantId: string,
  id: string,
): Promise<void> {
  await tx.execute(sql`
    delete from catalog_scorecard_group where tenant_id = ${tenantId} and id = ${id}
  `);
}
