/** What the parts of the queue share. */
import type { createPool, setTenantContext } from '@tayzu/db';

export type Pool = ReturnType<typeof createPool>;
export type PoolClient = Parameters<typeof setTenantContext>[0];

export interface QueueContext {
  /** As `tayzu_integrations`. */
  readonly pool: Pool;
  /** Null is the time of the database, so the clocks of two workers never disagree. */
  readonly time: () => Date | null;
}

export interface LeaseOptions {
  readonly leaseMs: number;
}

export interface IntegrationRef {
  readonly tenantId: string;
  readonly integrationId: string;
}

/** The time of an operation, always its first parameter. */
export const NOW = 'coalesce($1::timestamptz, now())';

/** No work for an organization that is being deleted (design D7). `tenant` is a column. */
export const notBeingDeleted = (tenant: string): string =>
  `not exists (select 1 from tenant_deletion_marker m
    where m.tenant_id = ${tenant} and m.state = 'pending')`;

const ignore = (): void => {
  // The query that was running rejects with the same error.
};

/** Across all tenants, so it sets no `app.tenant_id`. */
export async function transaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  // A connection that is lost between two queries would end the process.
  client.on('error', ignore);
  const release = (broken: boolean): void => {
    // A broken one keeps it, for a late error.
    if (!broken) client.off('error', ignore);
    client.release(broken);
  };
  try {
    await client.query('begin');
    const result = await work(client);
    await client.query('commit');
    release(false);
    return result;
  } catch (error) {
    release(
      await client.query('rollback').then(
        () => false,
        () => true,
      ),
    );
    throw error;
  }
}
