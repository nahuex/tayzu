/**
 * The rows of a connected GitHub for the purge tests (004 task 2.3, design D10). They are written
 * and read through the owner pool, because no runtime role reads the four tables in full.
 */
import { randomUUID } from 'node:crypto';

import { getOwnerPool } from '../../../../packages/db/src/harness.js';

export const INTEGRATION_TENANT_TABLES = [
  'integration',
  'integration_run',
  'integration_entity',
] as const;

/** `integration_event` has no `tenant_id`: its rows are found by the installation. */
export const INTEGRATION_TABLES = [...INTEGRATION_TENANT_TABLES, 'integration_event'] as const;

export type IntegrationTable = (typeof INTEGRATION_TABLES)[number];

/** What `seedIntegration` writes, with one `integration_entity` for each entity of the tenant. */
export const SEEDED_INTEGRATION_ROWS = {
  integration: 1,
  integration_run: 2,
  integration_event: 2,
} as const;

/** Derived from the tenant, so the events are still found once the integration is gone. */
function installationOf(tenantId: string): string {
  return `installation-${tenantId}`;
}

/**
 * An integration of `tenantId` with a finished and a waiting run, a record of each entity the
 * tenant has, and a processed and a waiting event of its installation.
 */
export async function seedIntegration(tenantId: string): Promise<void> {
  const owner = await getOwnerPool();
  const integrationId = randomUUID();
  await owner.query(
    `insert into integration
       (id, tenant_id, kind, title, external_id, account_name, mapping, state, version,
        created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
     values ($1, $2, 'github', 'GitHub', $3, 'acme', '{"resources":[]}'::jsonb, 'active', 1,
             now(), 'user', 'user-1', now(), 'user', 'user-1')`,
    [integrationId, tenantId, installationOf(tenantId)],
  );
  for (const state of ['succeeded', 'queued']) {
    await owner.query(
      `insert into integration_run
         (id, tenant_id, integration_id, type, state, requested_by_type, requested_by_id, created_at)
       values ($1, $2, $3, 'full', $4, 'user', 'user-1', now())`,
      [randomUUID(), tenantId, integrationId, state],
    );
  }
  await owner.query(
    `insert into integration_entity (tenant_id, integration_id, entity_id, created, last_seen_at)
     select tenant_id, $2, id, true, now() from catalog_entity where tenant_id = $1`,
    [tenantId, integrationId],
  );
  for (const processed of [true, false]) {
    await owner.query(
      `insert into integration_event
         (id, delivery_id, kind, external_id, type, action, object, received_at, processed_at)
       values ($1, $2, 'github', $3, 'pull_request', 'opened',
               '{"repository":1,"pullRequest":2}'::jsonb, now(),
               case when $4::boolean then now() end)`,
      [randomUUID(), randomUUID(), installationOf(tenantId), processed],
    );
  }
}

/** Every row of `table` that belongs to `tenantId`, in full, in a stable order. */
export async function integrationRows(
  table: IntegrationTable,
  tenantId: string,
): Promise<unknown[]> {
  const owner = await getOwnerPool();
  const [column, value] =
    table === 'integration_event'
      ? ['external_id', installationOf(tenantId)]
      : ['tenant_id', tenantId];
  // `table` and `column` are fixed literals of this file.
  const { rows } = await owner.query<{ row: unknown }>(
    `select to_jsonb(t) as row from ${table} t where ${column} = $1 order by to_jsonb(t)::text`,
    [value],
  );
  return rows.map(({ row }) => row);
}
