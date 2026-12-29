/**
 * The permissions of a blueprint (014 design D8). Same rules as `./blueprints-repository.ts`: every
 * query filters by `tenant_id`, and every value is a bind parameter.
 */
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { Principal } from '../domain/context.js';

/** `permissions` is untrusted: a reader parses it. */
export type PermissionsRow = {
  readonly permissions: unknown;
  readonly version: number;
};

export async function selectPermissionsRow(
  tx: NodePgDatabase,
  tenantId: string,
  blueprintId: string,
): Promise<PermissionsRow | undefined> {
  const { rows } = await tx.execute<PermissionsRow>(sql`
    select permissions, version from catalog_blueprint_permissions
    where tenant_id = ${tenantId} and blueprint_id = ${blueprintId}
  `);
  return rows[0];
}

/** What each of `blueprints` has stored, by its identifier. One without permissions is not in the answer. */
export async function selectPermissionsByBlueprint(
  tx: NodePgDatabase,
  tenantId: string,
  blueprints: readonly string[],
): Promise<ReadonlyMap<string, unknown>> {
  if (blueprints.length === 0) return new Map();
  const { rows } = await tx.execute<{ identifier: string; permissions: unknown }>(sql`
    select b.identifier, p.permissions
    from catalog_blueprint b
    join catalog_blueprint_permissions p on p.tenant_id = b.tenant_id and p.blueprint_id = b.id
    where b.tenant_id = ${tenantId} and b.identifier = any(${sql.param([...blueprints])}::text[])
  `);
  return new Map(rows.map(({ identifier, permissions }) => [identifier, permissions]));
}

/** The caller holds the lock of the blueprint, which everybody who saves permissions takes. */
export async function writePermissionsRow(
  tx: NodePgDatabase,
  row: {
    readonly tenantId: string;
    readonly blueprintId: string;
    readonly permissions: object;
    readonly version: number;
    readonly now: Date;
    readonly actor: Principal;
  },
): Promise<void> {
  await tx.execute(sql`
    insert into catalog_blueprint_permissions
      (tenant_id, blueprint_id, permissions, version, updated_at, updated_by_type, updated_by_id)
    values
      (${row.tenantId}, ${row.blueprintId}, ${JSON.stringify(row.permissions)}::jsonb,
       ${row.version}, ${row.now}, ${row.actor.type}, ${row.actor.id})
    on conflict on constraint catalog_blueprint_permissions_pk do update set
      permissions = excluded.permissions,
      version = excluded.version,
      updated_at = excluded.updated_at,
      updated_by_type = excluded.updated_by_type,
      updated_by_id = excluded.updated_by_id
  `);
}
