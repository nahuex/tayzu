/** The rows of the secrets, always encrypted (006 design D11). */
import type { CatalogContext } from '@tayzu/catalog/pipeline';

import type { LockedSecret, SecretPlace } from '../secrets/vault.js';
import type { PoolClient } from './database.js';

type Actor = Pick<CatalogContext['actor'], 'type' | 'id'>;

/** Nothing of its value, not even its size. */
export interface SecretRow {
  readonly kind: SecretPlace['kind'];
  readonly name: string;
  readonly created_at: Date;
  readonly created_by_type: Actor['type'];
  readonly created_by_id: string;
  readonly updated_at: Date;
  readonly updated_by_type: Actor['type'];
  readonly updated_by_id: string;
}

const COLUMNS = `kind, name, created_at, created_by_type, created_by_id, updated_at,
  updated_by_type, updated_by_id`;

export async function selectSecrets(
  client: PoolClient,
  tenantId: string,
): Promise<readonly SecretRow[]> {
  const { rows } = await client.query<SecretRow>(
    `select ${COLUMNS} from workflow_secret where tenant_id = $1 order by name collate "C"`,
    [tenantId],
  );
  return rows;
}

/** Of the others: replacing one does not count. */
export async function countOtherSecrets(
  client: PoolClient,
  { tenantId, kind, name }: SecretPlace,
): Promise<number> {
  const { rows } = await client.query<{ count: number }>(
    `select count(*)::int as count from workflow_secret
     where tenant_id = $1 and kind = $2 and name <> $3`,
    [tenantId, kind, name],
  );
  return rows[0]?.count ?? 0;
}

/**
 * The time is the one of the row and not the one of the transaction, which can wait before it: a
 * step that started meanwhile has the value of before (007 design D4).
 */
/** The caller holds `lockTenantWorkflows`, so nobody adds it meanwhile. */
export async function hasSecret(
  client: PoolClient,
  { tenantId, kind, name }: SecretPlace,
): Promise<boolean> {
  const { rowCount } = await client.query(
    'select 1 from workflow_secret where tenant_id = $1 and kind = $2 and name = $3',
    [tenantId, kind, name],
  );
  return rowCount === 1;
}

export async function saveSecret(
  client: PoolClient,
  { tenantId, kind, name }: SecretPlace,
  { keyId, wrappedKey, nonce, ciphertext }: LockedSecret,
  actor: Actor,
): Promise<SecretRow> {
  const { rows } = await client.query<SecretRow>(
    `insert into workflow_secret (tenant_id, kind, name, key_id, wrapped_key, nonce, ciphertext,
       created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
     select $1, $2, $3, $4, $5, $6, $7, clock.now, $8, $9, clock.now, $8, $9
     from (select clock_timestamp() as now) as clock
     on conflict (tenant_id, kind, name) do update set key_id = excluded.key_id,
       wrapped_key = excluded.wrapped_key, nonce = excluded.nonce,
       ciphertext = excluded.ciphertext, updated_at = clock_timestamp(),
       updated_by_type = excluded.updated_by_type, updated_by_id = excluded.updated_by_id
     returning ${COLUMNS}`,
    [tenantId, kind, name, keyId, wrappedKey, nonce, ciphertext, actor.type, actor.id],
  );
  const [row] = rows;
  if (row === undefined) throw new Error('The secret could not be saved');
  return row;
}

/** False when there was none. */
export async function deleteSecret(
  client: PoolClient,
  { tenantId, kind, name }: SecretPlace,
): Promise<boolean> {
  const { rowCount } = await client.query(
    'delete from workflow_secret where tenant_id = $1 and kind = $2 and name = $3',
    [tenantId, kind, name],
  );
  return rowCount === 1;
}

/** The current definitions of the workflows with a published trigger that have `text` in them. */
export async function selectPublishedWith(
  client: PoolClient,
  tenantId: string,
  text: string,
): Promise<readonly { readonly identifier: string; readonly definition: unknown }[]> {
  const { rows } = await client.query<{ identifier: string; definition: unknown }>(
    `select w.identifier, v.definition
     from workflow w
     join workflow_version v on v.tenant_id = w.tenant_id and v.workflow_id = w.id
       and v.version = w.version
     where w.tenant_id = $1 and strpos(v.definition::text, $2) > 0
       and exists (select 1 from workflow_trigger t
         where t.tenant_id = w.tenant_id and t.workflow_id = w.id and t.published)
     order by w.identifier collate "C"`,
    [tenantId, text],
  );
  return rows;
}

export interface LockedRow extends LockedSecret {
  readonly name: string;
  /** When somebody wrote its value. */
  readonly updatedAt: Date;
}

/** It waits for who is replacing one, and who replaces one waits for it. Always in one order. */
export async function selectLocked(
  client: PoolClient,
  { tenantId, kind, names }: Omit<SecretPlace, 'name'> & { readonly names: readonly string[] },
): Promise<readonly LockedRow[]> {
  const { rows } = await client.query<LockedRow>(
    `select name, key_id as "keyId", wrapped_key as "wrappedKey", nonce, ciphertext,
       updated_at as "updatedAt"
     from workflow_secret where tenant_id = $1 and kind = $2 and name = any($3::text[])
     order by name for no key update`,
    [tenantId, kind, names],
  );
  return rows;
}

/** Only while it is locked with `from`: a person may have replaced it meanwhile. */
export async function saveRelocked(
  client: PoolClient,
  { tenantId, kind, name }: SecretPlace,
  from: LockedSecret,
  to: LockedSecret,
): Promise<void> {
  await client.query(
    `update workflow_secret set key_id = $4, wrapped_key = $5
     where tenant_id = $1 and kind = $2 and name = $3 and wrapped_key = $6`,
    [tenantId, kind, name, to.keyId, to.wrappedKey, from.wrappedKey],
  );
}
