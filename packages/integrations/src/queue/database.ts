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

export { NOW, notBeingDeleted, transaction } from '@tayzu/db/worker';
