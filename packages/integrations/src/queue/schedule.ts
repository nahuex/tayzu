/** The hourly runs and the retention (004 design D7 and D10). */
import { NOW, notBeingDeleted, type QueueContext } from './database.js';

/**
 * Creates the runs that are due, an hour and up to 10 minutes after the last one. The minutes
 * come from the id, so they are the same each time and in every worker. The run is created when
 * it is due, not before: one that waits would hold back an administrator who asks for a sync.
 */
export async function requestHourly({ pool, time }: QueueContext): Promise<void> {
  await pool.query(
    `insert into integration_run (id, tenant_id, integration_id, type, state, not_before,
       requested_by_type, requested_by_id, created_at)
     select gen_random_uuid(), i.tenant_id, i.id, 'full', 'queued', ${NOW}, 'system', 'hourly-sync',
            ${NOW}
       from integration i
      where i.state = 'active'
        and ${notBeingDeleted('i.tenant_id')}
        and not exists (select 1 from integration_run r
          where r.tenant_id = i.tenant_id and r.integration_id = i.id
            and r.created_at > ${NOW} - interval '1 hour'
              - (hashtext(i.id::text) & 2147483647) % 600 * interval '1 second')
     on conflict (tenant_id, integration_id) where state in ('queued', 'running') do nothing`,
    [time()],
  );
}

/** Events after 7 days, or an hour when no integration has their installation; runs after 30. */
export async function clean({ pool, time }: QueueContext): Promise<void> {
  const now = time();
  await pool.query(
    `delete from integration_event e
      where e.received_at < ${NOW} - interval '7 days'
         or (e.received_at < ${NOW} - interval '1 hour'
           and not exists (select 1 from integration i where i.external_id = e.external_id))`,
    [now],
  );
  await pool.query(
    `delete from integration_run
      where state not in ('queued', 'running') and finished_at < ${NOW} - interval '30 days'`,
    [now],
  );
}
