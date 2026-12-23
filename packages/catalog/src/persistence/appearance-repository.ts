/**
 * Persistence of an organization's appearance (047 design D6), one row for
 * each tenant. Same rules as `./blueprints-repository.ts`: every query filters
 * by `tenant_id`, and every value is a bind parameter.
 */
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { AppearanceBanner, OrganizationAppearance } from '../domain/appearance.js';
import type { Principal } from '../domain/context.js';

/** One `catalog_organization_appearance` row. `parseAppearance` checked it on write. */
export type AppearanceRow = {
  readonly display_name: string | null;
  readonly icon: string | null;
  readonly banner: AppearanceBanner | null;
  readonly version: number;
};

export async function selectAppearanceRow(
  tx: NodePgDatabase,
  tenantId: string,
  options: { readonly forUpdate?: boolean } = {},
): Promise<AppearanceRow | undefined> {
  const lockClause = options.forUpdate === true ? sql` for update` : sql``;
  const result = await tx.execute<AppearanceRow>(sql`
    select display_name, icon, banner, version from catalog_organization_appearance
    where tenant_id = ${tenantId}${lockClause}
  `);
  return result.rows[0];
}

export interface WriteAppearanceRowParams {
  readonly tenantId: string;
  readonly appearance: OrganizationAppearance;
  readonly version: number;
  readonly now: Date;
  readonly actor: Principal;
}

function bannerJson({ banner }: OrganizationAppearance): string | null {
  return banner === undefined ? null : JSON.stringify(banner);
}

/**
 * Inserts a tenant's first appearance. May reject with a unique violation on
 * `catalog_organization_appearance_pkey` (another first write).
 */
export async function insertAppearanceRow(
  tx: NodePgDatabase,
  row: WriteAppearanceRowParams,
): Promise<void> {
  await tx.execute(sql`
    insert into catalog_organization_appearance
      (tenant_id, display_name, icon, banner, version, updated_at, updated_by_type, updated_by_id)
    values
      (${row.tenantId}, ${row.appearance.displayName ?? null}, ${row.appearance.icon ?? null},
       ${bannerJson(row.appearance)}::jsonb, ${row.version}, ${row.now}, ${row.actor.type},
       ${row.actor.id})
  `);
}

/** Replaces the whole appearance: an absent part becomes null. The caller holds the row's lock. */
export async function updateAppearanceRow(
  tx: NodePgDatabase,
  row: WriteAppearanceRowParams,
): Promise<void> {
  await tx.execute(sql`
    update catalog_organization_appearance set
      display_name = ${row.appearance.displayName ?? null},
      icon = ${row.appearance.icon ?? null},
      banner = ${bannerJson(row.appearance)}::jsonb,
      version = ${row.version},
      updated_at = ${row.now},
      updated_by_type = ${row.actor.type},
      updated_by_id = ${row.actor.id}
    where tenant_id = ${row.tenantId}
  `);
}
