/**
 * The rows of a workflow for the purge tests (006 task 2.3, design D13; 055 task 2.1, design D6; 007
 * task 2.1, design D8), written and read through the owner pool.
 */
import { randomUUID } from 'node:crypto';

import { getOwnerPool } from '../../../../packages/db/src/harness.js';

export const WORKFLOW_TABLES = [
  'workflow',
  'workflow_version',
  'workflow_trigger',
  'workflow_run',
  'workflow_node_run',
  'workflow_node_log',
  'workflow_response',
  'workflow_event_cursor',
  'workflow_secret',
] as const;

export type WorkflowTable = (typeof WORKFLOW_TABLES)[number];

/** What `seedWorkflow` writes. */
export const SEEDED_WORKFLOW_ROWS: Readonly<Record<WorkflowTable, number>> = {
  workflow: 1,
  workflow_version: 2,
  workflow_trigger: 3,
  workflow_run: 2,
  workflow_node_run: 2,
  workflow_node_log: 2,
  workflow_response: 2,
  workflow_event_cursor: 1,
  workflow_secret: 2,
};

/** A workflow with an old version in use, a finished run and one that waits, an answer and a line of log in each, and two secrets. */
export async function seedWorkflow(tenantId: string): Promise<void> {
  const owner = await getOwnerPool();
  const id = randomUUID();
  await owner.query(
    `insert into workflow
       (id, tenant_id, identifier, title, version, created_at, created_by_type, created_by_id,
        updated_at, updated_by_type, updated_by_id)
     values ($1, $2, 'deploy', 'Deploy', 2, now(), 'user', 'user-1', now(), 'user', 'user-1')`,
    [id, tenantId],
  );
  await owner.query(
    `insert into workflow_version
       (tenant_id, workflow_id, version, definition, created_at, created_by_type, created_by_id)
     select $1, $2, version, '{}'::jsonb, now(), 'user', 'user-1' from generate_series(1, 2) version`,
    [tenantId, id],
  );
  await owner.query(
    `insert into workflow_trigger
       (tenant_id, workflow_id, identifier, type, published, blueprint_identifier, after_seq, next_at)
     values ($1, $2, 'by-hand', 'manual', true, null, null, null),
            ($1, $2, 'on-change', 'event', true, 'service', 0, null),
            ($1, $2, 'nightly', 'schedule', true, null, null, now())`,
    [tenantId, id],
  );
  for (const [version, state] of [
    [1, 'succeeded'],
    [2, 'waiting'],
  ] as const) {
    const runId = randomUUID();
    const nodeRunId = randomUUID();
    await owner.query(
      `insert into workflow_run
         (id, tenant_id, workflow_id, version, trigger, trigger_type, state, trigger_output, created_at)
       values ($1, $2, $3, $4, 'by-hand', 'manual', $5, '{}'::jsonb, now())`,
      [runId, tenantId, id, version, state],
    );
    await owner.query(
      `insert into workflow_node_run (id, tenant_id, run_id, node, state, started_at)
       values ($1, $2, $3, 'call', $4, now())`,
      [nodeRunId, tenantId, runId, state],
    );
    await owner.query(
      `insert into workflow_node_log (tenant_id, node_run_id, seq, received_at, content)
       values ($1, $2, 1, now(), '["line"]'::jsonb)`,
      [tenantId, nodeRunId],
    );
    await owner.query(
      `insert into workflow_response
         (tenant_id, node_run_id, responder_type, responder_id, button, inputs, responded_at)
       values ($1, $2, 'user', 'user-1', 'approve', '{}'::jsonb, now())`,
      [tenantId, nodeRunId],
    );
  }
  await owner.query(
    'insert into workflow_event_cursor (tenant_id, last_seq, updated_at) values ($1, 3, now())',
    [tenantId],
  );
  await owner.query(
    `insert into workflow_secret
       (tenant_id, kind, name, key_id, wrapped_key, nonce, ciphertext, created_at, created_by_type,
        created_by_id, updated_at, updated_by_type, updated_by_id)
     select $1, kind, 'deployer', 'key-1', '\\x01', '\\x02', '\\x03', now(), 'user', 'user-1',
            now(), 'user', 'user-1'
       from unnest(array['secret', 'signing_key']) kind`,
    [tenantId],
  );
}

/** Every row of `table` that belongs to `tenantId`, in full, in a stable order. */
export async function workflowRows(table: WorkflowTable, tenantId: string): Promise<unknown[]> {
  // `table` is a fixed literal of this file.
  const { rows } = await (
    await getOwnerPool()
  ).query<{ row: unknown }>(
    `select to_jsonb(t) as row from ${table} t where tenant_id = $1 order by to_jsonb(t)::text`,
    [tenantId],
  );
  return rows.map(({ row }) => row);
}
