/**
 * What happens once after a run ends, whoever ended it (055 design D4): its open nodes are closed,
 * the node that called it has its result, and the workflows that wait for its end start.
 */
import { randomUUID } from 'node:crypto';

import { withTenantTransaction } from '@tayzu/db';
import { createTurns } from '@tayzu/db/worker';

import type { RunResult } from '../definition/composition.js';
import { lockTenantWorkflows, type Pool, type PoolClient } from '../persistence/database.js';
import { lockRun, storeNodeReport } from '../persistence/node-reports.js';
import {
  type ActorRef,
  insertRun,
  MAX_CHAIN,
  MAX_QUEUED_RUNS,
  type NewRun,
  selectRoom,
} from '../persistence/runs-repository.js';
import {
  saveNotes,
  selectRunTriggers,
  selectTenantsWithEndedRuns,
} from '../persistence/triggers-repository.js';
import type { TriggerType } from '../persistence/workflows-repository.js';
import type { RunRef } from '../queue/run-queue.js';
import { countRun, emitChainTooLong, observeConclusion } from '../telemetry/instruments.js';
import { forEachTenant, type RoundOptions } from '../triggers/triggers.js';
import { cancelCalled, type CancelledCall } from './cancel-run.js';
import { closeOpenNodes, type EndState } from './run-store.js';

const RUNS_AT_ONCE = 200;

/** `full`: a workflow waits for room to start. `idle`: there was nothing to do. */
export type ConclusionOutcome = 'concluded' | 'full' | 'idle';

export interface Conclusions {
  conclude(run: RunRef): Promise<ConclusionOutcome>;
  /** Those that nobody concluded, some of each tenant. */
  round(options: RoundOptions): Promise<void>;
}

export interface ConclusionsOptions {
  /** As `tayzu_app`. */
  readonly pool: Pool;
  /** As `tayzu_workflows`: which tenants have something to do. */
  readonly workerPool: Pool;
  readonly now?: () => Date;
}

interface EndedRun {
  readonly id: string;
  readonly workflow: string;
  readonly triggerType: TriggerType;
  readonly state: EndState;
  readonly reason: string | null;
  readonly chain: number;
  readonly causedBy: readonly ActorRef[] | null;
  readonly causeUnknown: boolean;
  readonly output: unknown;
  readonly finishedAt: Date;
}

interface Conclusion {
  readonly outcome: ConclusionOutcome;
  /** The runs that did not start because of those before them. */
  readonly tooLong: number;
}

interface ConcludedRun extends Conclusion {
  /** Those that it called, and that no worker had. */
  readonly cancelled: readonly CancelledCall[];
}

async function selectEndedRun(
  client: PoolClient,
  { tenantId, id }: RunRef,
): Promise<EndedRun | undefined> {
  const { rows } = await client.query<EndedRun>(
    `select r.id, w.identifier as workflow, r.trigger_type as "triggerType", r.state, r.reason,
       r.chain, r.caused_by as "causedBy", r.cause_unknown as "causeUnknown", r.output, r.finished_at as "finishedAt"
     from workflow_run r
     join workflow w on w.tenant_id = r.tenant_id and w.id = r.workflow_id
     where r.tenant_id = $1 and r.id = $2 and r.finished_at is not null and not r.concluded
     for update of r`,
    [tenantId, id],
  );
  return rows[0];
}

const RESULTS: Readonly<Record<EndState, RunResult>> = {
  succeeded: 'SUCCESS',
  failed: 'FAILED',
  cancelled: 'CANCELLED',
};
/** What its open steps have as their reason. */
function closedAs({ state, reason }: EndedRun): string {
  if (state === 'cancelled') return 'run_cancelled';
  return reason === 'worker_died' ? reason : 'run_ended';
}

/** The run has the id of the node that called it. One that does not wait ended already. */
async function tellCaller(
  client: PoolClient,
  tenantId: string,
  run: EndedRun,
  now: Date | undefined,
): Promise<void> {
  const { rows } = await client.query<{ run_id: string }>(
    'select run_id from workflow_node_run where tenant_id = $1 and id = $2',
    [tenantId, run.id],
  );
  const runId = rows[0]?.run_id;
  if (runId === undefined || !(await lockRun(client, tenantId, runId))) return;
  const report = { status: RESULTS[run.state], ...(run.output !== null && { output: run.output }) };
  const at = now && { now };
  await storeNodeReport(client, { tenantId, runId, nodeRunId: run.id, report, ...at });
}

async function startFollowers(
  client: PoolClient,
  tenantId: string,
  run: EndedRun,
): Promise<Conclusion> {
  const done = { outcome: 'concluded', tooLong: 0 } as const;
  // It is only stored so that somebody sees it. Without this, a loop would never end.
  if (run.reason === 'chain_too_long') return done;
  const result = RESULTS[run.state];
  const wanted = { sourceWorkflow: run.workflow, result } as const;
  const triggers = await selectRunTriggers(client, tenantId, wanted);
  if (triggers.length === 0) return done;

  const chain = run.chain + 1;
  const isTooLong = chain >= MAX_CHAIN;
  if (!isTooLong) {
    const room = await selectRoom(client, tenantId);
    if (room.waiting < triggers.length) {
      // They can wait for days for people, and one of them can wait for this.
      const at = run.finishedAt.toISOString();
      for (const { workflowId, identifier } of triggers) {
        const problem = { trigger: identifier, reason: 'queue_full', at } as const;
        await saveNotes(client, tenantId, workflowId, { problem, skipped: 0 });
      }
      return done;
    }
    // With nothing in the queue there is no more room to wait for.
    if (room.queued < triggers.length && room.queued < MAX_QUEUED_RUNS) {
      return { outcome: 'full', tooLong: 0 };
    }
  }
  const { id, workflow, causedBy, causeUnknown } = run;
  const workflowRun = { identifier: id, workflowIdentifier: workflow, status: 'COMPLETED', result };
  for (const { workflowId, version, identifier } of triggers) {
    const next: NewRun = {
      id: randomUUID(),
      workflowId,
      version,
      trigger: identifier,
      triggerType: 'run',
      triggerOutput: { workflowRun },
      causedBy,
      causeUnknown,
      chain,
      ...(isTooLong && { failure: 'chain_too_long' }),
    };
    await insertRun(client, tenantId, next);
  }
  return { outcome: 'concluded', tooLong: isTooLong ? triggers.length : 0 };
}

/**
 * The locks are always in this order: the one of the workflows, the run that ended, those that it
 * called, and the one that called it.
 */
async function concludeIn(
  client: PoolClient,
  ref: RunRef,
  now: Date | undefined,
): Promise<ConcludedRun> {
  const { tenantId, id } = ref;
  await lockTenantWorkflows(client, tenantId);
  const run = await selectEndedRun(client, ref);
  if (run === undefined) return { outcome: 'idle', tooLong: 0, cancelled: [] };
  await closeOpenNodes(client, ref, closedAs(run));
  const cancelled = run.state === 'cancelled' ? await cancelCalled(client, ref) : [];
  if (run.triggerType === 'workflow') await tellCaller(client, tenantId, run, now);
  const conclusion = await startFollowers(client, tenantId, run);
  if (conclusion.outcome === 'concluded') {
    await client.query(
      'update workflow_run set concluded = true where tenant_id = $1 and id = $2',
      [tenantId, id],
    );
  }
  return { ...conclusion, cancelled };
}

/** One for each process: it knows whose turn is next. */
export function createConclusions({ pool, workerPool, now }: ConclusionsOptions): Conclusions {
  const turns = createTurns();

  function conclude(run: RunRef): Promise<ConclusionOutcome> {
    const { tenantId } = run;
    return observeConclusion(tenantId, async (tell) => {
      const { outcome, tooLong, cancelled } = await withTenantTransaction(
        pool,
        { tenantId },
        (client) => concludeIn(client, run, now?.()),
      );
      for (const { id, createdAt } of cancelled) {
        countRun({ id, tenantId, triggerType: 'workflow' }, { state: 'cancelled', createdAt });
      }
      tell(outcome);
      if (tooLong > 0) emitChainTooLong(tenantId, tooLong);
      return outcome;
    });
  }

  async function selectEndedRuns(tenantId: string): Promise<readonly string[]> {
    const { rows } = await withTenantTransaction(pool, { tenantId }, (client) =>
      client.query<{ id: string }>(
        `select id from workflow_run
         where tenant_id = $1 and finished_at is not null and not concluded
         order by finished_at limit $2`,
        [tenantId, RUNS_AT_ONCE],
      ),
    );
    return rows.map(({ id }) => id);
  }

  return {
    conclude,
    async round(options) {
      const tenants = await selectTenantsWithEndedRuns(workerPool, turns.past());
      await forEachTenant(tenants, options, async (tenantId) => {
        turns.took(tenantId);
        for (const id of await selectEndedRuns(tenantId)) {
          if (options.signal.aborted) return;
          options.beat?.();
          // The next round tries it again. The others do not wait for it.
          try {
            await conclude({ id, tenantId });
          } catch (error: unknown) {
            options.onError(error);
          }
        }
      });
    },
  };
}
