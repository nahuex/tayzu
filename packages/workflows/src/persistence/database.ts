/** What the queries of this package share. */
import type { createPool, setTenantContext } from '@tayzu/db';

export type Pool = ReturnType<typeof createPool>;
export type PoolClient = Parameters<typeof setTenantContext>[0];

/** The first key of the lock of `lockTenantWorkflows`: the number of this change. */
const TENANT_LOCK_NAMESPACE = 6;

/**
 * Held until the end of the transaction by whoever saves or deletes a workflow, or creates a run. So
 * the limits of a tenant are exact, and a version is not deleted while a run of it is created.
 */
export async function lockTenantWorkflows(client: PoolClient, tenantId: string): Promise<void> {
  await client.query('select pg_advisory_xact_lock($1::int, hashtext($2))', [
    TENANT_LOCK_NAMESPACE,
    tenantId,
  ]);
}
