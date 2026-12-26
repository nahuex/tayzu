/** Starts the runs of the schedules of one tenant whose time came (006 design D5). */
import { randomUUID } from 'node:crypto';

import { withTenantTransaction } from '@tayzu/db';

import { nextTime, parseCron } from '../definition/cron.js';
import { parseDefinition } from '../definition/parse.js';
import { lockTenantWorkflows, type Pool } from '../persistence/database.js';
import { insertRun, MAX_QUEUED_RUNS, selectQueuedCount } from '../persistence/runs-repository.js';
import {
  selectDefinitions,
  selectDueSchedules,
  setNextTime,
} from '../persistence/triggers-repository.js';

export interface FireSchedulesOptions {
  /** As `tayzu_app`. */
  readonly pool: Pool;
  readonly now?: () => Date;
}

/**
 * How many started. Each one once, also when several of its times passed. With a full queue they
 * stay as they are, and start when there is room.
 */
export function fireSchedules(
  tenantId: string,
  { pool, now }: FireSchedulesOptions,
): Promise<number> {
  return withTenantTransaction(pool, { tenantId }, async (client) => {
    // Two workers take turns, and the second one finds the next times.
    await lockTenantWorkflows(client, tenantId);
    const limit = MAX_QUEUED_RUNS - (await selectQueuedCount(client, tenantId));
    if (limit <= 0) return 0;
    const { now: moment, due } = await selectDueSchedules(client, tenantId, {
      now: now?.(),
      limit,
    });
    const ids = [...new Set(due.map(({ workflowId }) => workflowId))];
    const definitions = await selectDefinitions(client, tenantId, ids);
    for (const trigger of due) {
      const { workflowId, version, identifier, nextAt } = trigger;
      await insertRun(client, tenantId, {
        id: randomUUID(),
        workflowId,
        version,
        trigger: identifier,
        triggerType: 'schedule',
        triggerOutput: { scheduledFor: nextAt.toISOString() },
        scheduledFor: nextAt,
      });
      const next = timeAfter(definitions.get(workflowId), identifier, moment);
      await setNextTime(client, tenantId, trigger, next);
    }
    return due.length;
  });
}

function timeAfter(definition: unknown, identifier: string, moment: Date): Date {
  const node = parseDefinition(definition).nodes.find((one) => one.identifier === identifier);
  const cron = node?.config.type === 'SCHEDULE_TRIGGER' ? parseCron(node.config.cron) : undefined;
  const next = cron && nextTime(cron, moment);
  if (next === undefined) throw new Error('A schedule has no next time');
  return next;
}
