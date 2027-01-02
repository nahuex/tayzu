/**
 * Saved view persistence (047 design D5). Same rules as
 * `./blueprints-repository.ts`: every query filters by `tenant_id`, and every
 * value is a bind parameter. Every read also filters by "shared or mine", so
 * another person's view is absent here for everyone.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { Principal } from '../domain/context.js';
import type { SavedViewConfig } from '../domain/saved-view.js';

/**
 * One `catalog_saved_view` row with the identifier of its blueprint. `config`
 * is untrusted: `resolveSavedViewConfig` reads it. See `BlueprintRow` for the
 * timestamps.
 */
export type SavedViewRow = {
  readonly id: string;
  readonly blueprint_identifier: string;
  /** `null` for a shared view. */
  readonly owner_id: string | null;
  readonly name: string;
  readonly config: unknown;
  readonly version: number;
  readonly created_at: string;
  readonly updated_at: string;
};

/**
 * The first key of the lock of `lockSavedViewOwner`. PostgreSQL keeps the locks
 * with two keys apart from the ones with a single key, which the migrations and
 * the identity code use.
 */
const OWNER_LOCK_NAMESPACE = 47;

const SELECT_SAVED_VIEW = sql`
  select v.id, b.identifier as blueprint_identifier, v.owner_id, v.name, v.config, v.version,
         v.created_at, v.updated_at
  from catalog_saved_view v
  join catalog_blueprint b on b.tenant_id = v.tenant_id and b.id = v.blueprint_id`;

/** Compares the owner's type too: the same id with another type is another owner. */
function sharedOrOwnedBy(viewer: Principal): SQL {
  return sql`(v.owner_id is null or (v.owner_type = ${viewer.type} and v.owner_id = ${viewer.id}))`;
}

/** The view `id`, when it is shared or belongs to `viewer`. */
export async function selectSavedViewRow(
  tx: NodePgDatabase,
  tenantId: string,
  viewer: Principal,
  id: string,
  options: { readonly forUpdate?: boolean } = {},
): Promise<SavedViewRow | undefined> {
  const lockClause = options.forUpdate === true ? sql` for update of v` : sql``;
  const result = await tx.execute<SavedViewRow>(sql`
    ${SELECT_SAVED_VIEW}
    where v.tenant_id = ${tenantId} and v.id = ${id}::uuid and ${sharedOrOwnedBy(viewer)}${lockClause}
  `);
  return result.rows[0];
}

/** The views of `viewer` on a blueprint, then the shared ones, each by name. */
export async function selectSavedViewRows(
  tx: NodePgDatabase,
  tenantId: string,
  viewer: Principal,
  blueprintId: string,
): Promise<SavedViewRow[]> {
  const result = await tx.execute<SavedViewRow>(sql`
    ${SELECT_SAVED_VIEW}
    where v.tenant_id = ${tenantId} and v.blueprint_id = ${blueprintId}
      and ${sharedOrOwnedBy(viewer)}
    order by v.owner_id is null, v.name
  `);
  return result.rows;
}

/** The shared views of a blueprint, by name. */
export async function selectSharedViewRows(
  tx: NodePgDatabase,
  tenantId: string,
  blueprintId: string,
): Promise<SavedViewRow[]> {
  const { rows } = await tx.execute<SavedViewRow>(sql`
    ${SELECT_SAVED_VIEW}
    where v.tenant_id = ${tenantId} and v.blueprint_id = ${blueprintId} and v.owner_id is null
    order by v.name
  `);
  return rows;
}

/** Whose views are counted together: one owner's, or the shared ones of the blueprint. */
export interface SavedViewOwnerKey {
  readonly tenantId: string;
  readonly blueprintId: string;
  /** `null` for the shared views. */
  readonly owner: Principal | null;
}

/**
 * Serializes the creations of one owner on one blueprint until the transaction
 * ends, so two of them cannot pass the limit together. Two owners with the same
 * hash only wait for each other.
 */
export async function lockSavedViewOwner(
  tx: NodePgDatabase,
  { tenantId, blueprintId, owner }: SavedViewOwnerKey,
): Promise<void> {
  const key = JSON.stringify([tenantId, blueprintId, owner?.type ?? null, owner?.id ?? null]);
  await tx.execute(
    sql`select pg_advisory_xact_lock(${OWNER_LOCK_NAMESPACE}::int, hashtext(${key}))`,
  );
}

/** Call it in a statement after `lockSavedViewOwner`, so it sees what the last holder committed. */
export async function countSavedViewRows(
  tx: NodePgDatabase,
  { tenantId, blueprintId, owner }: SavedViewOwnerKey,
): Promise<number> {
  const result = await tx.execute<{ count: number }>(sql`
    select count(*)::int as count from catalog_saved_view
    where tenant_id = ${tenantId} and blueprint_id = ${blueprintId}
      and owner_type is not distinct from ${owner?.type ?? null}::text
      and owner_id is not distinct from ${owner?.id ?? null}::text
  `);
  return result.rows[0]?.count ?? 0;
}

export interface InsertSavedViewRowParams extends SavedViewOwnerKey {
  readonly id: string;
  readonly name: string;
  readonly config: SavedViewConfig;
  readonly version: number;
  readonly now: Date;
  readonly actor: Principal;
}

/**
 * May reject with a unique violation on `catalog_saved_view_name_uq` or a
 * foreign-key violation on `catalog_saved_view_blueprint_fk` (the blueprint is gone).
 */
export async function insertSavedViewRow(
  tx: NodePgDatabase,
  row: InsertSavedViewRowParams,
): Promise<void> {
  await tx.execute(sql`
    insert into catalog_saved_view
      (id, tenant_id, blueprint_id, owner_type, owner_id, name, config, version,
       created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
    values
      (${row.id}, ${row.tenantId}, ${row.blueprintId}, ${row.owner?.type ?? null},
       ${row.owner?.id ?? null}, ${row.name}, ${JSON.stringify(row.config)}::jsonb, ${row.version},
       ${row.now}, ${row.actor.type}, ${row.actor.id}, ${row.now}, ${row.actor.type},
       ${row.actor.id})
  `);
}

export interface UpdateSavedViewRowParams {
  readonly tenantId: string;
  readonly id: string;
  readonly name: string;
  readonly config: SavedViewConfig;
  readonly version: number;
  readonly now: Date;
  readonly actor: Principal;
}

/**
 * Replaces the name and the config. The caller holds the row's lock. May reject
 * with a unique violation on `catalog_saved_view_name_uq`.
 */
export async function updateSavedViewRow(
  tx: NodePgDatabase,
  row: UpdateSavedViewRowParams,
): Promise<void> {
  await tx.execute(sql`
    update catalog_saved_view set
      name = ${row.name},
      config = ${JSON.stringify(row.config)}::jsonb,
      version = ${row.version},
      updated_at = ${row.now},
      updated_by_type = ${row.actor.type},
      updated_by_id = ${row.actor.id}
    where tenant_id = ${row.tenantId} and id = ${row.id}::uuid
  `);
}

/** Deletes a view. The caller holds the row's lock. */
export async function deleteSavedViewRow(
  tx: NodePgDatabase,
  tenantId: string,
  id: string,
): Promise<void> {
  await tx.execute(sql`
    delete from catalog_saved_view where tenant_id = ${tenantId} and id = ${id}::uuid
  `);
}
