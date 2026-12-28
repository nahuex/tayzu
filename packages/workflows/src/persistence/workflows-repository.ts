/** The rows of the workflows, their versions and their triggers (006 design D2, D5, D13). */
import type { CatalogContext } from '@tayzu/catalog/pipeline';

import { IDENTIFIER_PATTERN } from '../definition/nodes.js';
import type { PoolClient } from './database.js';

type Actor = CatalogContext['actor'];

export const TRIGGER_TYPES = ['manual', 'event', 'schedule', 'workflow', 'run'] as const;
export type TriggerType = (typeof TRIGGER_TYPES)[number];

/** A workflow with the definition of its current version. */
export interface WorkflowRow {
  readonly id: string;
  readonly identifier: string;
  readonly title: string;
  readonly version: number;
  readonly last_problem: unknown;
  readonly skipped_events: number;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly definition: Record<string, unknown>;
}

export interface TriggerRow {
  readonly identifier: string;
  readonly type: TriggerType;
  readonly published: boolean;
  readonly blueprint_identifier: string | null;
  /** Whose end it waits for. */
  readonly source_workflow: string | null;
  /** A `bigint`, as text. */
  readonly after_seq: string | null;
  readonly next_at: Date | null;
}

export interface SavedWorkflow {
  readonly id: string;
  readonly identifier: string;
  readonly title: string;
  readonly version: number;
  readonly definition: unknown;
}

const SELECT_WORKFLOW = `select w.id, w.identifier, w.title, w.version, w.last_problem,
    w.skipped_events, w.created_at, w.updated_at, v.definition
  from workflow w
  join workflow_version v
    on v.tenant_id = w.tenant_id and v.workflow_id = w.id and v.version = w.version`;

export async function selectWorkflow(
  client: PoolClient,
  tenantId: string,
  identifier: string,
): Promise<WorkflowRow | undefined> {
  // PostgreSQL refuses some texts that are not an identifier.
  if (!IDENTIFIER_PATTERN.test(identifier)) return undefined;
  const { rows } = await client.query<WorkflowRow>(
    `${SELECT_WORKFLOW} where w.tenant_id = $1 and w.identifier = $2`,
    [tenantId, identifier],
  );
  return rows[0];
}

export interface WorkflowsPage {
  /** Only this one. */
  readonly identifier?: string;
  /** The identifier before the first one. */
  readonly after: string;
  readonly limit: number;
}

export async function selectWorkflows(
  client: PoolClient,
  tenantId: string,
  { identifier, after, limit }: WorkflowsPage,
): Promise<WorkflowRow[]> {
  const { rows } = await client.query<WorkflowRow>(
    `${SELECT_WORKFLOW}
     where w.tenant_id = $1 and ($2::text is null or w.identifier = $2)
       and w.identifier collate "C" > $3
     order by w.identifier collate "C" limit $4`,
    [tenantId, identifier ?? null, after, limit],
  );
  return rows;
}

export async function countWorkflows(client: PoolClient, tenantId: string): Promise<number> {
  const { rows } = await client.query<{ count: number }>(
    'select count(*)::int as count from workflow where tenant_id = $1',
    [tenantId],
  );
  return rows[0]?.count ?? 0;
}

/** False when the identifier is in use. */
export async function insertWorkflow(
  client: PoolClient,
  tenantId: string,
  { id, identifier, title, version }: SavedWorkflow,
  actor: Actor,
): Promise<boolean> {
  const { rowCount } = await client.query(
    `insert into workflow (id, tenant_id, identifier, title, version, created_at, created_by_type,
       created_by_id, updated_at, updated_by_type, updated_by_id)
     values ($1, $2, $3, $4, $5, now(), $6, $7, now(), $6, $7)
     on conflict (tenant_id, identifier) do nothing`,
    [id, tenantId, identifier, title, version, actor.type, actor.id],
  );
  return rowCount === 1;
}

/** Its problem was of the version before. */
export async function updateWorkflow(
  client: PoolClient,
  tenantId: string,
  { id, title, version }: SavedWorkflow,
  actor: Actor,
): Promise<void> {
  await client.query(
    `update workflow set title = $3, version = $4, last_problem = null, updated_at = now(),
       updated_by_type = $5, updated_by_id = $6
     where tenant_id = $1 and id = $2`,
    [tenantId, id, title, version, actor.type, actor.id],
  );
}

export async function insertVersion(
  client: PoolClient,
  tenantId: string,
  { id, version, definition }: SavedWorkflow,
  actor: Actor,
): Promise<void> {
  await client.query(
    `insert into workflow_version (tenant_id, workflow_id, version, definition, created_at,
       created_by_type, created_by_id)
     values ($1, $2, $3, $4, now(), $5, $6)`,
    [tenantId, id, version, JSON.stringify(definition), actor.type, actor.id],
  );
}

/** Those that are not current and that no run has. */
export async function deleteUnusedVersions(
  client: PoolClient,
  tenantId: string,
  workflowId: string,
): Promise<void> {
  await client.query(
    `delete from workflow_version v using workflow w
     where v.tenant_id = $1 and v.workflow_id = $2
       and w.tenant_id = v.tenant_id and w.id = v.workflow_id and v.version <> w.version
       and not exists (select 1 from workflow_run r
         where r.tenant_id = v.tenant_id and r.workflow_id = v.workflow_id
           and r.version = v.version)`,
    [tenantId, workflowId],
  );
}

export async function selectTriggers(
  client: PoolClient,
  tenantId: string,
  workflowId: string,
): Promise<TriggerRow[]> {
  const { rows } = await client.query<TriggerRow>(
    `select identifier, type, published, blueprint_identifier, source_workflow, after_seq, next_at
     from workflow_trigger where tenant_id = $1 and workflow_id = $2`,
    [tenantId, workflowId],
  );
  return rows;
}

export async function replaceTriggers(
  client: PoolClient,
  tenantId: string,
  workflowId: string,
  triggers: readonly TriggerRow[],
): Promise<void> {
  await client.query('delete from workflow_trigger where tenant_id = $1 and workflow_id = $2', [
    tenantId,
    workflowId,
  ]);
  await client.query(
    `insert into workflow_trigger (tenant_id, workflow_id, identifier, type, published,
       blueprint_identifier, source_workflow, after_seq, next_at)
     select $1, $2, t.identifier, t.type, t.published, t.blueprint_identifier, t.source_workflow,
       t.after_seq, t.next_at
     from jsonb_to_recordset($3::jsonb) as t(identifier text, type text, published boolean,
       blueprint_identifier text, source_workflow text, after_seq bigint, next_at timestamptz)`,
    [tenantId, workflowId, JSON.stringify(triggers)],
  );
}

/** The number of the last change in the catalog of the tenant, as text. */
export async function selectLastSeq(client: PoolClient, tenantId: string): Promise<string> {
  const { rows } = await client.query<{ last_seq: string }>(
    'select last_seq from catalog_tenant_sequence where tenant_id = $1',
    [tenantId],
  );
  return rows[0]?.last_seq ?? '0';
}

/** With its versions, triggers and runs. */
export async function deleteWorkflow(
  client: PoolClient,
  tenantId: string,
  id: string,
): Promise<void> {
  await client.query('delete from workflow where tenant_id = $1 and id = $2', [tenantId, id]);
}

/** The workflows of `names`, each with its triggers that another workflow can call. */
export async function selectCallableTriggers(
  client: PoolClient,
  tenantId: string,
  names: readonly string[],
): Promise<ReadonlyMap<string, readonly string[]>> {
  const { rows } = await client.query<{ identifier: string; triggers: string[] }>(
    `select w.identifier, array(
       select n ->> 'identifier' from jsonb_array_elements(v.definition -> 'nodes') n
       where n #>> '{config,type}' = 'WORKFLOW_TRIGGER') as triggers
     from workflow w
     join workflow_version v
       on v.tenant_id = w.tenant_id and v.workflow_id = w.id and v.version = w.version
     where w.tenant_id = $1 and w.identifier = any($2::text[])`,
    [tenantId, names],
  );
  return new Map(rows.map(({ identifier, triggers }) => [identifier, triggers]));
}

/** Whether the current version of another workflow calls `identifier`, or waits for its end. */
export async function isNamedByWorkflow(
  client: PoolClient,
  tenantId: string,
  identifier: string,
): Promise<boolean> {
  const { rows } = await client.query<{ found: boolean }>(
    `select exists (select 1 from workflow w
       join workflow_version v
         on v.tenant_id = w.tenant_id and v.workflow_id = w.id and v.version = w.version
       where w.tenant_id = $1 and jsonb_path_exists(v.definition,
         '$.nodes[*].config ? (@.workflowIdentifier == $name)',
         jsonb_build_object('name', $2::text))) as found`,
    [tenantId, identifier],
  );
  return rows[0]?.found === true;
}

/** Which of `names` are secrets of the tenant. */
export async function selectSecretNames(
  client: PoolClient,
  tenantId: string,
  names: readonly string[],
): Promise<ReadonlySet<string>> {
  const { rows } = await client.query<{ name: string }>(
    `select name from workflow_secret
     where tenant_id = $1 and kind = 'secret' and name = any($2::text[])`,
    [tenantId, names],
  );
  return new Set(rows.map(({ name }) => name));
}
