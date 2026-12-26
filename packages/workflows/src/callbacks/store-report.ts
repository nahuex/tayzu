/** Stores the report of a receiver and wakes its run (006 design D10). The worker reads it. */
import { parseSafeInput } from '@tayzu/catalog';
import { withTenantTransaction } from '@tayzu/db';
import { notBeingDeleted } from '@tayzu/db/worker';
import { z } from 'zod';

import { isStorable } from '../definition/read.js';
import type { Pool } from '../persistence/database.js';
import { WAKE_CHANNEL } from '../queue/channel.js';
import type { CallbackClaims } from './token.js';

export const WORKFLOW_CALLBACK_PATH = '/v1/workflow-callbacks';

/** The nesting that the engine and jq accept. */
const MAX_DEPTH = 32;

const reportSchema = z.strictObject({
  status: z.enum(['SUCCESS', 'FAILED']),
  output: z.unknown().optional(),
});

export type CallbackReport = z.infer<typeof reportSchema>;

/** Undefined when it is not one. */
export function readReport(text: string): CallbackReport | undefined {
  try {
    const { success, data } = reportSchema.safeParse(
      parseSafeInput(JSON.parse(text), { maxDepth: MAX_DEPTH }),
    );
    // As it will be stored: the receiver can escape a good character too.
    return success && isStorable(JSON.stringify(data)) ? data : undefined;
  } catch {
    // It is not JSON, or it has a name that is not safe.
    return undefined;
  }
}

/**
 * As `tayzu_app`, in the tenant of the token. False when it is late: the node ended, somebody
 * reported before, or the organization is being deleted.
 */
export function storeReport(
  pool: Pool,
  { tenantId, runId, nodeRunId }: CallbackClaims,
  report: CallbackReport,
): Promise<boolean> {
  return withTenantTransaction(pool, { tenantId }, async (client) => {
    // First the run, as the worker does, so that one of the two always sees the other.
    const { rowCount: found } = await client.query(
      `select 1 from workflow_run r
       where r.tenant_id = $1 and r.id = $2 and ${notBeingDeleted('r.tenant_id')} for update`,
      [tenantId, runId],
    );
    if (found !== 1) return false;
    const { rowCount: stored } = await client.query(
      `update workflow_node_run set report = $4, reported_at = now()
       where tenant_id = $1 and run_id = $2 and id = $3 and state in ('started', 'waiting')
         and reported_at is null and (deadline is null or deadline > now())`,
      [tenantId, runId, nodeRunId, JSON.stringify(report)],
    );
    if (stored !== 1) return false;
    await client.query(
      `update workflow_run set state = 'queued', wait_until = null, not_before = now()
       where tenant_id = $1 and id = $2 and state = 'waiting'`,
      [tenantId, runId],
    );
    await client.query(`select pg_notify($1, '')`, [WAKE_CHANNEL]);
    return true;
  });
}
