/**
 * The rows of `integration` and `integration_run` that the operations read and write (004 design
 * D9, D10), as `tayzu_app` in the transaction of the caller. Every query filters by tenant.
 */
import type { CatalogContext } from '@tayzu/catalog/pipeline';

import type { PoolClient } from '../queue/database.js';
import type { FinalState, RunReport } from '../queue/runs.js';

type Actor = CatalogContext['actor'];

export interface IntegrationRow {
  readonly id: string;
  readonly kind: 'github';
  readonly title: string;
  readonly account_name: string;
  readonly mapping: Readonly<Record<string, unknown>>;
  readonly state: 'active' | 'suspended' | 'needs_attention';
  readonly version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
}

export interface RunRow {
  readonly id: string;
  readonly integration_id: string;
  readonly type: 'full';
  readonly state: 'queued' | 'running' | FinalState;
  readonly accept_deletions: boolean;
  readonly counts: RunReport['counts'];
  readonly problems: RunReport['problems'];
  readonly reason: string | null;
  readonly created_at: Date;
  readonly started_at: Date | null;
  readonly finished_at: Date | null;
}

export interface NewIntegration {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly externalId: string;
  readonly accountName: string;
  readonly mapping: unknown;
}

/** The first key of the lock of `lockTenantIntegrations`: the number of this change. */
const TENANT_LOCK_NAMESPACE = 4;

const INTEGRATION_COLUMNS = `id, kind, title, account_name, mapping, state, version, created_at,
  updated_at`;
const RUN_COLUMNS = `id, integration_id, type, state, accept_deletions, counts, problems, reason,
  created_at, started_at, finished_at`;

export async function selectIntegrations(
  client: PoolClient,
  tenantId: string,
): Promise<IntegrationRow[]> {
  const { rows } = await client.query<IntegrationRow>(
    `select ${INTEGRATION_COLUMNS} from integration where tenant_id = $1 order by created_at, id`,
    [tenantId],
  );
  return rows;
}

export async function selectIntegration(
  client: PoolClient,
  tenantId: string,
  id: string,
): Promise<IntegrationRow | undefined> {
  const { rows } = await client.query<IntegrationRow>(
    `select ${INTEGRATION_COLUMNS} from integration where tenant_id = $1 and id = $2`,
    [tenantId, id],
  );
  return rows[0];
}

/** What the worker needs of an integration. */
export interface StoredIntegration extends Pick<
  IntegrationRow,
  'kind' | 'mapping' | 'state' | 'version'
> {
  readonly externalId: string;
  readonly accountName: string;
}

export async function selectStoredIntegration(
  client: PoolClient,
  tenantId: string,
  id: string,
): Promise<StoredIntegration | undefined> {
  const { rows } = await client.query<StoredIntegration>(
    `select kind, external_id as "externalId", account_name as "accountName", mapping, state, version
       from integration where tenant_id = $1 and id = $2`,
    [tenantId, id],
  );
  return rows[0];
}

/**
 * After a possible change. The lock waits for one that is not committed yet: it already found the
 * run that is ending, so it asked for no other.
 */
export async function selectMappingState(
  client: PoolClient,
  tenantId: string,
  id: string,
): Promise<Pick<IntegrationRow, 'state' | 'version'> | undefined> {
  const { rows } = await client.query<Pick<IntegrationRow, 'state' | 'version'>>(
    'select state, version from integration where tenant_id = $1 and id = $2 for share',
    [tenantId, id],
  );
  return rows[0];
}

/** Once the run is taken, nobody changes it. */
export async function selectAcceptDeletions(
  client: PoolClient,
  tenantId: string,
  runId: string,
): Promise<boolean> {
  const { rows } = await client.query<Pick<RunRow, 'accept_deletions'>>(
    'select accept_deletions from integration_run where tenant_id = $1 and id = $2',
    [tenantId, runId],
  );
  return rows[0]?.accept_deletions ?? false;
}

/** The newest run of each integration of the tenant, or only of `integrationId`. */
export async function selectLastRuns(
  client: PoolClient,
  tenantId: string,
  integrationId: string | null = null,
): Promise<RunRow[]> {
  const { rows } = await client.query<RunRow>(
    `select last_run.*
       from integration i
      cross join lateral (
        select ${RUN_COLUMNS} from integration_run r
         where r.tenant_id = i.tenant_id and r.integration_id = i.id
         order by r.created_at desc, r.id desc
         limit 1) as last_run
      where i.tenant_id = $1 and ($2::uuid is null or i.id = $2)`,
    [tenantId, integrationId],
  );
  return rows;
}

export async function selectRun(
  client: PoolClient,
  tenantId: string,
  id: string,
): Promise<RunRow | undefined> {
  const { rows } = await client.query<RunRow>(
    `select ${RUN_COLUMNS} from integration_run where tenant_id = $1 and id = $2`,
    [tenantId, id],
  );
  return rows[0];
}

export interface RunsPage {
  readonly integrationId: string;
  readonly limit: number;
  /** The last run of the page before. When the retention deleted it, the older ones are gone too. */
  readonly after: string | null;
}

/** The newest first. The database compares the times, because a `Date` loses their microseconds. */
export async function selectRuns(
  client: PoolClient,
  tenantId: string,
  { integrationId, limit, after }: RunsPage,
): Promise<RunRow[]> {
  const { rows } = await client.query<RunRow>(
    `select ${RUN_COLUMNS} from integration_run
      where tenant_id = $1 and integration_id = $2
        and ($3::uuid is null or (created_at, id) < (
          select a.created_at, a.id from integration_run a
           where a.tenant_id = $1 and a.integration_id = $2 and a.id = $3))
      order by created_at desc, id desc
      limit $4`,
    [tenantId, integrationId, after, limit],
  );
  return rows;
}

/** Two connections of a tenant at once count one after the other. It ends with the transaction. */
export async function lockTenantIntegrations(client: PoolClient, tenantId: string): Promise<void> {
  await client.query('select pg_advisory_xact_lock($1::int, hashtext($2))', [
    TENANT_LOCK_NAMESPACE,
    tenantId,
  ]);
}

/** Call it in a statement after the lock, so it sees what the last holder committed. */
export async function countIntegrations(client: PoolClient, tenantId: string): Promise<number> {
  const { rows } = await client.query<{ count: number }>(
    'select count(*)::int as count from integration where tenant_id = $1',
    [tenantId],
  );
  return rows[0]?.count ?? 0;
}

export async function insertIntegration(
  client: PoolClient,
  tenantId: string,
  { id, kind, title, externalId, accountName, mapping }: NewIntegration,
  actor: Actor,
): Promise<void> {
  await client.query(
    `insert into integration (id, tenant_id, kind, title, external_id, account_name, mapping, state,
       version, created_at, created_by_type, created_by_id, updated_at, updated_by_type,
       updated_by_id)
     values ($1, $2, $3, $4, $5, $6, $7, 'active', 1, now(), $8, $9, now(), $8, $9)`,
    [
      id,
      tenantId,
      kind,
      title,
      externalId,
      accountName,
      JSON.stringify(mapping),
      actor.type,
      actor.id,
    ],
  );
}

/** False when the integration is not there with that version. */
export async function updateMappingRow(
  client: PoolClient,
  tenantId: string,
  change: { readonly id: string; readonly version: number; readonly mapping: unknown },
  actor: Actor,
): Promise<boolean> {
  const { rowCount } = await client.query(
    `update integration
        set mapping = $4, version = version + 1, updated_at = now(), updated_by_type = $5,
            updated_by_id = $6
      where tenant_id = $1 and id = $2 and version = $3`,
    [tenantId, change.id, change.version, JSON.stringify(change.mapping), actor.type, actor.id],
  );
  return rowCount === 1;
}

/**
 * Makes it active again, with the same version: the version is only of the mapping. It also locks
 * the row, so two requests for a sync go one after the other. Gives it as it was, if it is there.
 */
export async function activateIntegration(
  client: PoolClient,
  tenantId: string,
  id: string,
  actor: Actor,
): Promise<Pick<IntegrationRow, 'state' | 'account_name'> | undefined> {
  const { rows } = await client.query<Pick<IntegrationRow, 'state' | 'account_name'>>(
    'select state, account_name from integration where tenant_id = $1 and id = $2 for no key update',
    [tenantId, id],
  );
  const [found] = rows;
  if (found !== undefined && found.state !== 'active') {
    await client.query(
      `update integration
          set state = 'active', updated_at = now(), updated_by_type = $3, updated_by_id = $4
        where tenant_id = $1 and id = $2`,
      [tenantId, id, actor.type, actor.id],
    );
  }
  return found;
}

/**
 * No run is active, and somebody asked for one less than a minute ago. The hourly runs do
 * not count: the limit is of the requested ones.
 */
export async function isSyncTooSoon(
  client: PoolClient,
  tenantId: string,
  integrationId: string,
): Promise<boolean> {
  const { rows } = await client.query<{ too_soon: boolean }>(
    `with run as (
       select state, created_at, requested_by_type from integration_run
        where tenant_id = $1 and integration_id = $2)
     select not exists (select 1 from run where state in ('queued', 'running'))
        and exists (select 1 from run
          where requested_by_type <> 'system' and created_at > now() - interval '1 minute'
        ) as too_soon`,
    [tenantId, integrationId],
  );
  return rows[0]?.too_soon === true;
}

/** What the audit log has of an integration. */
export type RecordedIntegration = Pick<
  IntegrationRow,
  'id' | 'kind' | 'title' | 'account_name' | 'mapping'
>;

/** Its runs and the record of its entities go with it, and the entities stay (Q7). */
export async function deleteIntegration(
  client: PoolClient,
  tenantId: string,
  id: string,
): Promise<RecordedIntegration | undefined> {
  const { rows } = await client.query<RecordedIntegration>(
    `delete from integration where tenant_id = $1 and id = $2
     returning id, kind, title, account_name, mapping`,
    [tenantId, id],
  );
  return rows[0];
}
