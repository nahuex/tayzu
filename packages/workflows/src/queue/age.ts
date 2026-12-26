/**
 * How long the oldest work of each kind waits (006 design, "Observability contract"). It counts from
 * when the work was due, and only what a worker would do now. As `tayzu_workflows`.
 */
import { NOW, notBeingDeleted, transaction } from '@tayzu/db/worker';

import type { Pool } from '../persistence/database.js';

/** In seconds, and 0 when nothing waits. */
export interface QueueAges {
  readonly runs: number;
  /** Since the cursor of a tenant with unread changes last moved, as this process saw it. */
  readonly events: number;
  readonly schedules: number;
}

export interface QueueAgeOptions {
  readonly pool: Pool;
  readonly now?: () => Date;
}

interface AgeRow {
  readonly now: Date;
  readonly runs: number;
  readonly schedules: number;
}

interface BehindRow {
  readonly tenant: string;
  readonly cursor: string | null;
}

const secondsSince = (moment: string): string =>
  `coalesce(extract(epoch from ${NOW} - min(${moment})), 0)::double precision`;

/** `greatest` ignores a null. */
const RUN_DUE = `case when r.state = 'waiting' then r.wait_until
  else greatest(r.not_before, r.lease_until) end`;

/**
 * One for each process. Its role reads no event, only how far each tenant is, so it remembers since
 * when each cursor is where it is.
 */
export function createQueueAge({ pool, now }: QueueAgeOptions): () => Promise<QueueAges> {
  let behind = new Map<string, { readonly cursor: string | null; readonly since: number }>();

  return () =>
    transaction(pool, async (client) => {
      // An export waits for it.
      await client.query(`set local statement_timeout = '5s'`);
      const time = now?.() ?? null;
      const { rows } = await client.query<AgeRow>(
        `select ${NOW} as now,
           (select ${secondsSince(RUN_DUE)} from workflow_run r
             where r.state in ('queued', 'running', 'waiting') and ${RUN_DUE} <= ${NOW}
               and ${notBeingDeleted('r.tenant_id')}) as runs,
           (select ${secondsSince('t.next_at')} from workflow_trigger t
             where t.type = 'schedule' and t.published and t.next_at <= ${NOW}
               and ${notBeingDeleted('t.tenant_id')}) as schedules`,
        [time],
      );
      const [row] = rows;
      if (row === undefined) return { runs: 0, events: 0, schedules: 0 };
      const { rows: tenants } = await client.query<BehindRow>(
        `select s.tenant_id as tenant, c.last_seq as cursor
         from catalog_tenant_sequence s
         left join workflow_event_cursor c on c.tenant_id = s.tenant_id
         where s.last_seq > coalesce(c.last_seq, -1)
           and exists (select 1 from workflow_trigger t
             where t.tenant_id = s.tenant_id and t.type = 'event' and t.published)
           and ${notBeingDeleted('s.tenant_id')}`,
      );
      const current = row.now.getTime();
      behind = new Map(
        tenants.map(({ tenant, cursor }) => {
          const known = behind.get(tenant);
          const since = known?.cursor === cursor ? known.since : current;
          return [tenant, { cursor, since }];
        }),
      );
      const oldest = Math.min(current, ...[...behind.values()].map(({ since }) => since));
      return { runs: row.runs, events: (current - oldest) / 1000, schedules: row.schedules };
    });
}
