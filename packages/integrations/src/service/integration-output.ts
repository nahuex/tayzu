/** What the operations of the integrations answer (004 design D9). */
import { CatalogError } from '@tayzu/catalog';

import {
  type IntegrationRow,
  type RunRow,
  selectIntegration,
  selectLastRuns,
  selectRun,
} from '../persistence/integrations-repository.js';
import type { PoolClient } from '../queue/database.js';

export interface RunOutput {
  readonly id: string;
  readonly type: RunRow['type'];
  readonly state: RunRow['state'];
  readonly acceptDeletions: boolean;
  /** By kind of object, and then by result. */
  readonly counts: RunRow['counts'];
  readonly problems: RunRow['problems'][number][];
  readonly reason: string | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
}

export interface IntegrationOutput {
  readonly id: string;
  readonly kind: IntegrationRow['kind'];
  readonly title: string;
  readonly accountName: string;
  readonly state: IntegrationRow['state'];
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** The newest one. A queued one that is old means that no worker takes it. */
  readonly lastRun: RunOutput | null;
}

export interface IntegrationWithMappingOutput extends IntegrationOutput {
  /** As it was saved. */
  readonly mapping: IntegrationRow['mapping'];
}

/** The same for one that does not exist and one of another tenant. */
export function integrationNotFound(): CatalogError {
  return new CatalogError('CATALOG_NOT_FOUND', 'Integration not found');
}

export function toRunOutput(row: RunRow): RunOutput {
  return {
    id: row.id,
    type: row.type,
    state: row.state,
    acceptDeletions: row.accept_deletions,
    counts: row.counts,
    problems: [...row.problems],
    reason: row.reason,
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at?.toISOString() ?? null,
    finishedAt: row.finished_at?.toISOString() ?? null,
  };
}

export function toIntegrationOutput(
  row: IntegrationRow,
  lastRun: RunRow | undefined,
): IntegrationOutput {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    accountName: row.account_name,
    state: row.state,
    version: row.version,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    lastRun: lastRun === undefined ? null : toRunOutput(lastRun),
  };
}

export async function readIntegration(
  client: PoolClient,
  tenantId: string,
  id: string,
): Promise<IntegrationWithMappingOutput> {
  const row = await selectIntegration(client, tenantId, id);
  if (row === undefined) throw integrationNotFound();
  const [lastRun] = await selectLastRuns(client, tenantId, id);
  return { ...toIntegrationOutput(row, lastRun), mapping: row.mapping };
}

export async function readRun(
  client: PoolClient,
  tenantId: string,
  id: string,
): Promise<RunOutput> {
  const row = await selectRun(client, tenantId, id);
  if (row === undefined) throw integrationNotFound();
  return toRunOutput(row);
}
