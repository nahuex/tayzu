/** Stores what a receiver says while it works (007 design D4). No operation gives it yet. */
import { parseSafeInput } from '@tayzu/catalog';
import { withTenantTransaction } from '@tayzu/db';

import { isStorable } from '../definition/read.js';
import { logsSchema, type ReceivedLogs } from '../logs/lines.js';
import type { Pool } from '../persistence/database.js';
import {
  insertLog,
  MAX_STEP_BYTES,
  MAX_STEP_LINES,
  selectLogSize,
} from '../persistence/logs-repository.js';
import { selectOpenTry } from '../persistence/node-reports.js';
import { lockLiveRun, WORKFLOW_CALLBACK_PATH } from './store-report.js';
import type { CallbackClaims } from './token.js';

export const WORKFLOW_LOGS_PATH = `${WORKFLOW_CALLBACK_PATH}/logs`;

/** `late`: the step ended. `full`: it said too much, and it goes on. */
export type StoreLogsOutcome = 'accepted' | 'late' | 'full';

/** Undefined when it is not one. */
export function readLogs(text: string): ReceivedLogs | undefined {
  try {
    const { success, data } = logsSchema.safeParse(
      parseSafeInput(JSON.parse(text), { maxDepth: 4 }),
    );
    return success && isStorable(JSON.stringify(data)) ? data : undefined;
  } catch {
    // It is not JSON, or it has a name that is not safe.
    return undefined;
  }
}

/** As `tayzu_app`, in the tenant of the token. */
export function storeLogs(
  pool: Pool,
  { tenantId, runId, nodeRunId }: CallbackClaims,
  { logs, links }: ReceivedLogs,
): Promise<StoreLogsOutcome> {
  return withTenantTransaction(pool, { tenantId }, async (client) => {
    if (!(await lockLiveRun(client, tenantId, runId))) return 'late';
    const open = await selectOpenTry(client, tenantId, runId, nodeRunId);
    if (open === undefined) return 'late';
    const content = { source: 'receiver', lines: logs, links } as const;
    const { lines, bytes } = await selectLogSize(client, tenantId, open);
    const isFull =
      lines + Math.max(logs.length, 1) > MAX_STEP_LINES ||
      bytes + Buffer.byteLength(JSON.stringify(content)) > MAX_STEP_BYTES;
    if (isFull) return 'full';
    await insertLog(client, tenantId, open, { content, shown: false });
    return 'accepted';
  });
}
