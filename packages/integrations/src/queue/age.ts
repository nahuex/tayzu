/**
 * How long the oldest work of each queue waits (004 design, "Observability contract"). It counts from
 * when the work was due, and only what a worker would take now.
 */
import { NOW, notBeingDeleted, type QueueContext, transaction } from './database.js';
import { isWaiting, MAX_ATTEMPTS } from './events.js';

/** In seconds, and 0 when nothing waits. */
export interface QueueAges {
  readonly runs: number;
  readonly events: number;
}

/** Its next try, or the end of the lease that was lost. `greatest` ignores a null. */
const secondsSinceDue = `coalesce(
  extract(epoch from ${NOW} - min(greatest(not_before, lease_until))), 0)::double precision`;

/** Both conditions are those of the partial indexes, so it reads no finished work. */
export async function readAges({ pool, time }: QueueContext): Promise<QueueAges> {
  return transaction(pool, async (client) => {
    // An export waits for it.
    await client.query(`set local statement_timeout = '5s'`);
    const { rows } = await client.query<QueueAges>(
      `select
         (select ${secondsSinceDue}
            from integration_run r
            join integration i on i.tenant_id = r.tenant_id and i.id = r.integration_id
           where r.state in ('queued', 'running') and i.state = 'active'
             and greatest(r.not_before, r.lease_until) <= ${NOW}
             and ${notBeingDeleted('r.tenant_id')}) as runs,
         (select ${secondsSinceDue}
            from integration_event e
            join integration i on i.external_id = e.external_id
           where ${isWaiting('$2')} and ${notBeingDeleted('i.tenant_id')}) as events`,
      [time(), MAX_ATTEMPTS],
    );
    return rows[0] ?? { runs: 0, events: 0 };
  });
}
