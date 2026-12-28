/** Stores the report of a receiver and wakes its run (006 design D10). The worker reads it. */
import { parseSafeInput } from '@tayzu/catalog';
import { withTenantTransaction } from '@tayzu/db';
import { notBeingDeleted } from '@tayzu/db/worker';
import { z } from 'zod';

import { isStorable } from '../definition/read.js';
import { linksSchema } from '../logs/lines.js';
import type { Pool, PoolClient } from '../persistence/database.js';
import { selectOpenTry, storeNodeReport } from '../persistence/node-reports.js';
import type { CallbackClaims } from './token.js';

export const WORKFLOW_CALLBACK_PATH = '/v1/workflow-callbacks';

/** The nesting that the engine and jq accept. */
const MAX_DEPTH = 32;

const reportSchema = z.strictObject({
  status: z.enum(['SUCCESS', 'FAILED']),
  output: z.unknown().optional(),
  links: linksSchema.optional(),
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
 * First the run, as the worker does, so that one of the two always sees the other. False when it is
 * gone, or its organization is being deleted.
 */
export async function lockLiveRun(
  client: PoolClient,
  tenantId: string,
  runId: string,
): Promise<boolean> {
  const { rowCount } = await client.query(
    `select 1 from workflow_run r
     where r.tenant_id = $1 and r.id = $2 and ${notBeingDeleted('r.tenant_id')} for update`,
    [tenantId, runId],
  );
  return rowCount === 1;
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
    if (!(await lockLiveRun(client, tenantId, runId))) return false;
    const open = await selectOpenTry(client, tenantId, runId, nodeRunId);
    if (open === undefined) return false;
    return storeNodeReport(client, { tenantId, runId, nodeRunId: open, report });
  });
}
