/** What another package reads of an entity to decide something, never to show it (055 design D5). */
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';

import { GUARDED_IDENTIFIER_PLACEHOLDER } from '../domain/identifiers.js';
import { ownerTeamSql } from './entity-authz-attributes.js';

export interface EntityValues {
  readonly title: string;
  /** Absent when it has none, and `null` when the owner is not one team. */
  readonly team?: string | null;
  readonly properties: Readonly<Record<string, unknown>>;
}

/** Undefined when there is no such entity. It asks nobody whether the caller may read it. */
export async function readEntityValues(
  client: PoolClient,
  {
    tenantId,
    blueprint,
    identifier,
  }: { readonly tenantId: string; readonly blueprint: string; readonly identifier: string },
): Promise<EntityValues | undefined> {
  const { rows } = await drizzle(client).execute<{
    title: string;
    team: string | null;
    properties: Record<string, unknown>;
  }>(sql`
    select e.title, ${ownerTeamSql(tenantId, sql`e.id`)} as team, e.spec_properties as properties
    from catalog_entity e
    join catalog_blueprint b on b.tenant_id = e.tenant_id and b.id = e.blueprint_id
    where e.tenant_id = ${tenantId} and b.identifier = ${blueprint}
      and e.identifier = ${identifier}
  `);
  const [row] = rows;
  if (row === undefined) return undefined;
  const { title, team, properties } = row;
  if (team === null) return { title, properties };
  return { title, team: team === GUARDED_IDENTIFIER_PLACEHOLDER ? null : team, properties };
}
