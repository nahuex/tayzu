/**
 * What the tests of the end of a run and of its cause share (055 tasks 4.1 and 5.1): the world of the
 * process, with workflows that start at the end of another one, runs that ended, and callers.
 */
import type { Json } from '../../definition/__fixtures__/definition.js';
import { startedBy, type TriggeredRun } from '../../triggers/__fixtures__/trigger-world.js';
import { openProcessWorld } from '../../worker/__fixtures__/process-world.js';
import { after, minutes, type RunSeed, type SeededWorkflow } from './engine-world.js';

/** The most runs of an organization that wait for people, a report or another run. */
export const MAX_WAITING = 5000;

export interface Cause {
  readonly type: string;
  readonly id: string;
}

/** A run, with what 055 added to it. */
export interface ConcludedRun extends TriggeredRun {
  readonly caused_by: readonly Cause[] | null;
  readonly output: unknown;
  readonly concluded: boolean;
}

export interface EndedSeed extends Pick<RunSeed, 'launchedBy' | 'triggerType'> {
  readonly state?: RunSeed['state'];
  readonly reason?: string;
  readonly chain?: number;
  readonly causedBy?: readonly Cause[];
  readonly concluded?: boolean;
}

interface FollowOptions {
  /** Its identifier, and `follower` when absent. */
  readonly identifier?: string;
  /** Both when absent. */
  readonly results?: readonly ('SUCCESS' | 'FAILED' | 'CANCELLED')[];
  readonly published?: boolean;
}

/** The trigger `ended`, for the runs of the workflow `source`. */
export function onRunEnd(
  source: string,
  { results, published }: Omit<FollowOptions, 'identifier'> = {},
): Json {
  return {
    identifier: 'ended',
    config: {
      type: 'WORKFLOW_RUN_CONCLUDED_TRIGGER',
      workflowIdentifier: source,
      ...(results !== undefined && { results }),
      ...(published !== undefined && { published }),
    },
  };
}

export async function openConclusionWorld() {
  const world = await openProcessWorld();
  const { db } = world;
  const { owner } = db;

  async function patch(runId: string, seed: EndedSeed): Promise<void> {
    await owner.query(
      `update workflow_run set reason = $2, chain = $3, caused_by = $4, concluded = $5
        where id = $1`,
      [
        runId,
        seed.reason ?? null,
        seed.chain ?? 0,
        seed.causedBy === undefined ? null : JSON.stringify(seed.causedBy),
        seed.concluded ?? false,
      ],
    );
  }

  return {
    ...world,

    /** A workflow that starts at the end of the runs of `source`. */
    async follow(
      tenantId: string,
      source: string,
      { identifier = 'follower', ...options }: FollowOptions = {},
    ): Promise<SeededWorkflow> {
      const definition = { ...startedBy(onRunEnd(source, options)), identifier };
      const target = await db.workflow({ tenantId, identifier, definition });
      await owner.query(
        `insert into workflow_trigger (tenant_id, workflow_id, identifier, type, published,
           source_workflow) values ($1, $2, 'ended', 'run', $3, $4)`,
        [tenantId, target.workflowId, options.published ?? true, source],
      );
      return target;
    },

    /** A run that succeeded, unless `state` says another thing, and that nobody concluded. */
    async ended(
      target: SeededWorkflow,
      { state = 'succeeded', launchedBy, triggerType, ...seed }: EndedSeed = {},
    ): Promise<string> {
      const runId = await db.run(target, {
        state,
        createdAt: new Date(),
        ...(launchedBy && { launchedBy }),
        ...(triggerType && { triggerType }),
      });
      await patch(runId, seed);
      return runId;
    },

    /**
     * A run whose node `call` called a run of `called`, that ended. The called one has the id of the
     * node, as design D3 says.
     */
    async calling(
      caller: SeededWorkflow,
      called: SeededWorkflow,
      {
        callerState = 'waiting',
        nodeState = 'waiting',
        state = 'succeeded',
        output,
      }: {
        readonly callerState?: 'waiting' | 'running';
        readonly nodeState?: 'started' | 'waiting' | 'succeeded' | 'failed';
        readonly state?: 'succeeded' | 'failed' | 'running';
        readonly output?: unknown;
      } = {},
    ): Promise<{ readonly callerId: string; readonly calledId: string }> {
      const until = after(new Date(), minutes(60));
      const callerId = await db.run(caller, {
        state: callerState,
        createdAt: new Date(),
        ...(callerState === 'waiting' ? { waitUntil: until } : { attempts: 1, leaseUntil: until }),
      });
      const calledId = await db.node(caller, callerId, 'call', {
        state: nodeState,
        ...(nodeState === 'waiting' && { deadline: until }),
      });
      const seeded = await db.run(called, { state, createdAt: new Date() });
      await owner.query(
        `update workflow_run set id = $2, trigger = 'start', trigger_type = 'workflow', chain = 1,
           output = $3 where id = $1`,
        [seeded, calledId, output === undefined ? null : JSON.stringify(output)],
      );
      return { callerId, calledId };
    },

    /** The runs of one workflow, the oldest first. */
    async runsOfWorkflow({ workflowId }: SeededWorkflow): Promise<readonly ConcludedRun[]> {
      const { rows } = await owner.query<ConcludedRun>(
        'select * from workflow_run where workflow_id = $1 order by created_at, chain, id',
        [workflowId],
      );
      return rows;
    },

    async runNow(runId: string): Promise<ConcludedRun> {
      return (await db.runRow(runId)) as ConcludedRun;
    },

    /** How many runs of the tenant wait in the queue. */
    async inQueue(tenantId: string): Promise<number> {
      const { rows } = await owner.query<{ count: number }>(
        `select count(*)::int as count from workflow_run
          where tenant_id = $1 and state = 'queued'`,
        [tenantId],
      );
      return rows[0]?.count ?? 0;
    },

    /** As a worker does: every run that waits in the queue of the tenant succeeds. */
    async succeedQueued(tenantId: string): Promise<number> {
      const { rowCount } = await owner.query(
        `update workflow_run set state = 'succeeded', started_at = now(), finished_at = now()
          where tenant_id = $1 and state = 'queued'`,
        [tenantId],
      );
      return rowCount ?? 0;
    },

    /** Runs that wait for something, of another workflow of the tenant. */
    async fillWaiting(tenantId: string, count = MAX_WAITING): Promise<SeededWorkflow> {
      const target = await db.workflow({ tenantId, identifier: 'waiters' });
      const waitUntil = after(new Date(), minutes(24 * 60));
      // Not by hand: the launches of a minute have a limit too.
      const seed = { state: 'waiting', triggerType: 'event', createdAt: new Date() } as const;
      await db.runs(target, count, { ...seed, waitUntil });
      return target;
    },

    /** One of the runs of `fillWaiting` is gone. */
    async endOneWaiting({ workflowId }: SeededWorkflow): Promise<void> {
      await owner.query(
        `delete from workflow_run where id in (
           select id from workflow_run where workflow_id = $1 and state = 'waiting' limit 1)`,
        [workflowId],
      );
    },
  };
}

export type ConclusionWorld = Awaited<ReturnType<typeof openConclusionWorld>>;
