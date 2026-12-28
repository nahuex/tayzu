/** Cancels a run: at once when no worker has it, or by telling its worker (007 design D1). */
import { UUID_PATTERN } from '@tayzu/catalog/pipeline';

import type { ActorRef, RunState } from '../persistence/runs-repository.js';
import type { PoolClient } from '../persistence/database.js';
import type { RunRef } from '../queue/run-queue.js';
import { type Cause, joinCause } from './cause.js';
import { closeOpenNodes } from './run-store.js';

/**
 * `cancelled`: it ended here, and no worker counts it. `told`: its worker ends it. `asked`: somebody
 * did it before.
 */
export type CancelOutcome = 'cancelled' | 'told' | 'asked' | 'ended';

export interface Cancellation {
  readonly by: ActorRef;
  /** Who does it, and for whom: they cannot approve what starts because of it. */
  readonly causes: readonly ActorRef[];
}

interface CancellableRow extends Cause {
  readonly state: RunState;
  readonly isAsked: boolean;
}

/** Undefined when there is no such run. It locks it, as its worker does. */
export async function cancelRun(
  client: PoolClient,
  { tenantId, id }: RunRef,
  { by, causes }: Cancellation,
): Promise<CancelOutcome | undefined> {
  if (!UUID_PATTERN.test(id)) return undefined;
  const { rows } = await client.query<CancellableRow>(
    `select state, cancel_requested_at is not null as "isAsked", caused_by as "causedBy",
       cause_unknown as "causeUnknown"
     from workflow_run where tenant_id = $1 and id = $2 for update`,
    [tenantId, id],
  );
  const [run] = rows;
  if (run === undefined) return undefined;
  const { state } = run;
  if (state === 'succeeded' || state === 'failed') return 'ended';
  // One that its worker gave back is in the queue, and can end now.
  if (state === 'cancelled' || (state === 'running' && run.isAsked)) return 'asked';

  const isUnderWay = state === 'running';
  const { causedBy, causeUnknown } = joinCause(run, causes);
  await client.query(
    `update workflow_run set cancel_requested_at = coalesce(cancel_requested_at, now()),
       cancelled_by_type = coalesce(cancelled_by_type, $3),
       cancelled_by_id = coalesce(cancelled_by_id, $4),
       caused_by = $5, cause_unknown = $6,
       state = case when $7 then state else 'cancelled' end,
       finished_at = case when $7 then finished_at else now() end,
       wait_until = case when $7 then wait_until end
     where tenant_id = $1 and id = $2`,
    [tenantId, id, by.type, by.id, JSON.stringify(causedBy), causeUnknown, isUnderWay],
  );
  if (isUnderWay) return 'told';
  await closeOpenNodes(client, { tenantId, id }, 'run_cancelled');
  return 'cancelled';
}

export interface CancelledCall {
  readonly id: string;
  readonly createdAt: Date;
}

interface CalledRow extends CancelledCall {
  readonly byType: ActorRef['type'];
  readonly byId: string;
  readonly causedBy: readonly ActorRef[] | null;
}

/**
 * Those that the steps of a cancelled run called and wait for. What follows the end of each one
 * cancels its own. A called run has the id of the step. It gives the ones that ended here.
 */
export async function cancelCalled(
  client: PoolClient,
  { tenantId, id }: RunRef,
): Promise<readonly CancelledCall[]> {
  const { rows } = await client.query<CalledRow>(
    `select n.id, c.created_at as "createdAt", r.cancelled_by_type as "byType", r.cancelled_by_id as "byId",
       r.caused_by as "causedBy"
     from workflow_run r
     join workflow_node_run n on n.tenant_id = r.tenant_id and n.run_id = r.id
       and n.state = 'failed' and n.reason = 'run_cancelled'
     join workflow_run c on c.tenant_id = n.tenant_id and c.id = n.id and c.finished_at is null
     join workflow_version v on v.tenant_id = r.tenant_id and v.workflow_id = r.workflow_id
       and v.version = r.version
     where r.tenant_id = $1 and r.id = $2
       -- One that it does not wait for goes on, also when its worker died before it could say so.
       and not exists (select 1 from jsonb_array_elements(v.definition -> 'nodes') as step
         where step ->> 'identifier' = n.node and step #> '{config,wait}' = 'false')
     order by n.id`,
    [tenantId, id],
  );
  const cancelled: CancelledCall[] = [];
  for (const { id: called, createdAt, byType, byId, causedBy } of rows) {
    const by = { type: byType, id: byId };
    const cancellation = { by, causes: causedBy ?? [by] };
    const outcome = await cancelRun(client, { tenantId, id: called }, cancellation);
    if (outcome === 'cancelled') cancelled.push({ id: called, createdAt });
  }
  return cancelled;
}
