/**
 * Page layout persistence (047 design D4). Same rules as
 * `./blueprints-repository.ts`: every query filters by `tenant_id`, and
 * every value is a bind parameter.
 */
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { Principal } from '../domain/context.js';
import type { CatalogLayout } from '../domain/layout.js';

/** One `catalog_blueprint_layout` row. `layout` is untrusted: `resolveLayout` reads it. */
export type LayoutRow = {
  readonly layout: unknown;
  readonly version: number;
};

export async function selectLayoutRow(
  tx: NodePgDatabase,
  tenantId: string,
  blueprintId: string,
  options: { readonly forUpdate?: boolean } = {},
): Promise<LayoutRow | undefined> {
  const lockClause = options.forUpdate === true ? sql` for update` : sql``;
  const result = await tx.execute<LayoutRow>(sql`
    select layout, version from catalog_blueprint_layout
    where tenant_id = ${tenantId} and blueprint_id = ${blueprintId}${lockClause}
  `);
  return result.rows[0];
}

export interface WriteLayoutRowParams {
  readonly tenantId: string;
  readonly blueprintId: string;
  readonly layout: CatalogLayout;
  readonly version: number;
  readonly now: Date;
  readonly actor: Principal;
}

/**
 * Inserts a blueprint's first layout. May reject with a unique violation on
 * `catalog_blueprint_layout_pk` (another first write) or a foreign-key
 * violation on `catalog_blueprint_layout_blueprint_fk` (the blueprint is gone).
 */
export async function insertLayoutRow(
  tx: NodePgDatabase,
  row: WriteLayoutRowParams,
): Promise<void> {
  await tx.execute(sql`
    insert into catalog_blueprint_layout
      (tenant_id, blueprint_id, layout, version, updated_at, updated_by_type, updated_by_id)
    values
      (${row.tenantId}, ${row.blueprintId}, ${JSON.stringify(row.layout)}::jsonb, ${row.version},
       ${row.now}, ${row.actor.type}, ${row.actor.id})
  `);
}

/** Replaces a layout. The caller holds the row's lock. */
export async function updateLayoutRow(
  tx: NodePgDatabase,
  row: WriteLayoutRowParams,
): Promise<void> {
  await tx.execute(sql`
    update catalog_blueprint_layout set
      layout = ${JSON.stringify(row.layout)}::jsonb,
      version = ${row.version},
      updated_at = ${row.now},
      updated_by_type = ${row.actor.type},
      updated_by_id = ${row.actor.id}
    where tenant_id = ${row.tenantId} and blueprint_id = ${row.blueprintId}
  `);
}

/** Deletes a layout and returns the version it had, or `undefined` when there was none. */
export async function deleteLayoutRow(
  tx: NodePgDatabase,
  tenantId: string,
  blueprintId: string,
): Promise<number | undefined> {
  const result = await tx.execute<{ version: number }>(sql`
    delete from catalog_blueprint_layout
    where tenant_id = ${tenantId} and blueprint_id = ${blueprintId}
    returning version
  `);
  return result.rows[0]?.version;
}
