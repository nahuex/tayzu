/**
 * Integration tests for task 5.1 of 055-workflow-approvals-and-composition (design D3, D4): what
 * depends on the end of a run is done once, whoever ended it. The scenarios are of "The end of a run
 * starts another workflow" of `specs/workflows/spec.md`.
 */
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createRunQueue } from '../queue/run-queue.js';
import {
  DEATHS,
  DIED,
  dyingPool,
  failingPool,
  heldPool,
  MAX_QUEUED,
  startedBy,
} from '../triggers/__fixtures__/trigger-world.js';
import {
  type ConclusionWorld,
  type EndedSeed,
  MAX_WAITING,
  onRunEnd,
  openConclusionWorld,
} from './__fixtures__/conclusion-world.js';
import {
  before,
  chain,
  entity,
  minutes,
  type Pool,
  type SeededWorkflow,
} from './__fixtures__/engine-world.js';
import { createConclusions } from './conclusions.js';

const WAIT = { timeout: 15_000, interval: 20 };
const NEVER_MS = 3_600_000;
const FAILED: EndedSeed = { state: 'failed', reason: 'node_failed' };

let world: ConclusionWorld;

beforeAll(async () => {
  world = await openConclusionWorld();
}, 120_000);
afterAll(async () => {
  await world.close();
});
beforeEach(async () => {
  await world.db.empty();
});
afterEach(async () => {
  await world.stopAll();
});

const conclusionsOf = (pool: Pool = world.db.app) =>
  createConclusions({ pool, workerPool: world.db.workers[0] });

const conclude = ({ tenantId }: SeededWorkflow, id: string, pool?: Pool) =>
  conclusionsOf(pool).conclude({ id, tenantId });

/** A round over every tenant. It returns the errors that it reported. */
async function round(pool?: Pool, signal = new AbortController().signal): Promise<unknown[]> {
  const errors: unknown[] = [];
  await conclusionsOf(pool).round({ signal, onError: (error: unknown) => errors.push(error) });
  return errors;
}

/** A new tenant with the workflow `deploy`, and `follower`, which starts at the end of its runs. */
async function followed(options?: Parameters<ConclusionWorld['follow']>[2]) {
  const tenantId = await world.tenant();
  const deploy = await world.db.workflow({ tenantId, identifier: 'deploy' });
  return { tenantId, deploy, follower: await world.follow(tenantId, 'deploy', options) };
}

/** What a run that starts at the end of `id` gets. */
const outputFor = (id: string, result: 'SUCCESS' | 'FAILED', workflowIdentifier = 'deploy') => ({
  workflowRun: { identifier: id, workflowIdentifier, status: 'COMPLETED', result },
});

const isConcluded = async (id: string): Promise<boolean> => (await world.runNow(id)).concluded;

/** The triggers of one workflow, of the runs of `deploy` unless they say another. */
const SEVERAL: readonly (NonNullable<Parameters<typeof onRunEnd>[1]> & {
  readonly identifier: string;
  readonly source?: string;
})[] = [
  { identifier: 'failures', results: ['FAILED'] },
  { identifier: 'successes', results: ['SUCCESS'] },
  { identifier: 'listed', results: ['SUCCESS', 'FAILED'] },
  { identifier: 'all' },
  { identifier: 'draft', published: false },
  { identifier: 'elsewhere', source: 'another' },
];

describe('the end of a run starts another workflow', () => {
  it('Only the failures', async () => {
    const { tenantId, deploy, follower } = await followed({ results: ['FAILED'] });
    const both = await world.follow(tenantId, 'deploy', { identifier: 'both' });
    const other = await world.follow(tenantId, 'another', { identifier: 'other' });
    const succeeded = await world.ended(deploy);
    const failed = await world.ended(deploy, { ...FAILED, chain: 2 });

    expect(await conclude(deploy, succeeded)).toBe('concluded');
    expect(await conclude(deploy, failed)).toBe('concluded');

    const runs = await world.runsOfWorkflow(follower);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      version: 1,
      trigger: 'ended',
      trigger_type: 'run',
      state: 'queued',
      reason: null,
      launched_by_type: null,
      launched_by_id: null,
      chain: 3,
      concluded: false,
    });
    expect(runs[0]?.trigger_output).toEqual(outputFor(failed, 'FAILED'));
    expect((await world.runsOfWorkflow(both)).map((run) => run.trigger_output)).toEqual([
      outputFor(succeeded, 'SUCCESS'),
      outputFor(failed, 'FAILED'),
    ]);
    expect(await world.runsOfWorkflow(other)).toEqual([]);
    expect(await Promise.all([succeeded, failed].map(isConcluded))).toEqual([true, true]);

    expect(await conclude(deploy, failed)).toBe('idle');
    expect(await round()).toEqual([]);
    expect(await world.runsOfWorkflow(follower)).toHaveLength(1);
  });

  it('it starts the current version, with the results of that version', async () => {
    const { deploy, follower } = await followed({ results: ['SUCCESS'] });
    const definition = {
      identifier: 'follower',
      title: 'Follower',
      nodes: [onRunEnd('deploy', { results: ['FAILED'] }), entity('write')],
      connections: [{ sourceIdentifier: 'ended', targetIdentifier: 'write' }],
    };
    await world.db.addVersion(follower, 2, definition);

    await conclude(deploy, await world.ended(deploy));
    await conclude(deploy, await world.ended(deploy, FAILED));

    expect(await world.runsOfWorkflow(follower)).toMatchObject([{ version: 2 }]);
  });

  it('a workflow with several triggers over the same one: each one that waits for that result, once', async () => {
    const { tenantId, deploy } = await followed();
    const target = await world.db.workflow({
      tenantId,
      identifier: 'several',
      definition: startedBy(
        ...SEVERAL.map(({ identifier, source = 'deploy', ...options }) => ({
          ...onRunEnd(source, options),
          identifier,
        })),
      ),
    });
    for (const { identifier, source = 'deploy', published = true } of SEVERAL) {
      await world.db.owner.query(
        `insert into workflow_trigger (tenant_id, workflow_id, identifier, type, published,
           source_workflow) values ($1, $2, $3, 'run', $4, $5)`,
        [tenantId, target.workflowId, identifier, published, source],
      );
    }
    const triggersOf = async (runId: string, result: 'SUCCESS' | 'FAILED') =>
      (await world.runsOfWorkflow(target))
        .filter((run) => isDeepStrictEqual(run.trigger_output, outputFor(runId, result)))
        .map(({ trigger }) => trigger)
        .sort();
    const succeeded = await world.ended(deploy);
    const failed = await world.ended(deploy, FAILED);

    expect(await conclude(deploy, succeeded)).toBe('concluded');
    expect(await conclude(deploy, failed)).toBe('concluded');

    expect(await triggersOf(succeeded, 'SUCCESS')).toEqual(['all', 'listed', 'successes']);
    expect(await triggersOf(failed, 'FAILED')).toEqual(['all', 'failures', 'listed']);
    expect(await world.runsOfWorkflow(target)).toHaveLength(6);
  });

  it('a trigger that is not published starts nothing, and the run is concluded', async () => {
    const { deploy, follower } = await followed({ published: false });
    const runId = await world.ended(deploy);

    expect(await conclude(deploy, runId)).toBe('concluded');

    expect(await world.runsOfWorkflow(follower)).toEqual([]);
    expect(await isConcluded(runId)).toBe(true);
  });

  it.each(['queued', 'running', 'waiting'] as const)(
    'a run that is %s has nothing to conclude',
    async (state) => {
      const { deploy, follower } = await followed();
      const runId = await world.ended(deploy, { state });

      expect(await conclude(deploy, runId)).toBe('idle');
      expect(await round()).toEqual([]);

      expect(await world.runNow(runId)).toMatchObject({ state, concluded: false });
      expect(await world.runsOfWorkflow(follower)).toEqual([]);
    },
  );

  it('a run that ended before the migration starts nothing', async () => {
    const { deploy, follower } = await followed();
    const runId = await world.ended(deploy, { concluded: true });

    expect(await conclude(deploy, runId)).toBe('idle');
    expect(await round()).toEqual([]);

    expect(await world.runsOfWorkflow(follower)).toEqual([]);
  });

  it('another organization: its run does not exist, and its triggers do not start', async () => {
    const mine = await followed();
    const theirs = await followed();
    const runId = await world.ended(theirs.deploy);

    const foreign = await conclude(mine.deploy, runId);
    const absent = await conclude(mine.deploy, randomUUID());
    expect([foreign, absent]).toEqual(['idle', 'idle']);
    expect(await isConcluded(runId)).toBe(false);

    expect(await conclude(theirs.deploy, runId)).toBe('concluded');
    expect(await world.runsOfWorkflow(theirs.follower)).toHaveLength(1);
    expect(await world.runsOfWorkflow(mine.follower)).toEqual([]);
  });
});

describe('A worker that dies at the end', () => {
  it('they start later, once', async () => {
    const [first, second] = [await followed(), await followed()];
    const ids = [
      await world.ended(first.deploy),
      await world.ended(first.deploy, FAILED),
      await world.ended(second.deploy),
    ];

    expect(await round()).toEqual([]);
    expect(await round()).toEqual([]);

    expect(await world.runsOfWorkflow(first.follower)).toHaveLength(2);
    expect(await world.runsOfWorkflow(second.follower)).toHaveLength(1);
    expect(await Promise.all(ids.map(isConcluded))).toEqual([true, true, true]);
  });

  it.each(DEATHS)('it dies %s: the next round leaves one run', async (at) => {
    const { deploy, follower } = await followed();
    const runId = await world.ended(deploy);

    await expect(conclude(deploy, runId, dyingPool(world.db.app, at))).rejects.toThrow(DIED);
    expect(await round()).toEqual([]);

    expect(await world.runsOfWorkflow(follower)).toHaveLength(1);
    expect(await isConcluded(runId)).toBe(true);
  });

  it('two at once start them once', async () => {
    const { deploy, follower } = await followed();
    const runId = await world.ended(deploy);
    const held = heldPool(world.db.app);

    const first = conclude(deploy, runId, held.pool);
    await held.reached;
    let isSettled = false;
    const second = conclude(deploy, runId).finally(() => {
      isSettled = true;
    });
    await vi.waitFor(async () => {
      expect(isSettled || (await world.isBlocked())).toBe(true);
    }, WAIT);
    held.open();

    expect(await Promise.all([first, second])).toEqual(['concluded', 'idle']);
    expect(await world.runsOfWorkflow(follower)).toHaveLength(1);
  });

  it('a run that ended two workers: its nodes are closed, its caller is told, and the others start', async () => {
    const { tenantId, deploy, follower } = await followed();
    const caller = await world.db.workflow({ tenantId, identifier: 'caller' });
    const { callerId, calledId } = await world.calling(caller, deploy, { state: 'running' });
    await world.db.node(deploy, calledId, 'done', { state: 'succeeded', output: { ok: true } });
    await world.db.node(deploy, calledId, 'started', { state: 'started' });
    await world.db.node(deploy, calledId, 'asking', { state: 'waiting' });
    await world.db.owner.query(
      'update workflow_run set attempts = 2, lease_id = $2, lease_until = $3 where id = $1',
      [calledId, randomUUID(), before(new Date(), minutes(1))],
    );
    const died = await createRunQueue({ pool: world.db.workers[0] }).failDied();
    expect(died.map(({ id }) => id)).toEqual([calledId]);

    expect(await round()).toEqual([]);

    expect(await world.runNow(calledId)).toMatchObject({ reason: 'worker_died', concluded: true });
    const closed = { state: 'failed', reason: 'worker_died' };
    const nodes = await world.db.nodesOf(calledId);
    expect(nodes).toMatchObject({
      done: { state: 'succeeded', reason: null, output: { ok: true } },
      started: closed,
      asking: closed,
    });
    expect(nodes['asking']?.finished_at).toBeInstanceOf(Date);
    expect((await world.db.nodesOf(callerId))['call']?.report).toEqual({ status: 'FAILED' });
    expect(await world.runNow(callerId)).toMatchObject({ state: 'queued', wait_until: null });
    expect((await world.runsOfWorkflow(follower)).map((run) => run.trigger_output)).toEqual([
      outputFor(calledId, 'FAILED'),
    ]);
  });

  it('a node that a run left open is closed with `run_ended`', async () => {
    const { deploy } = await followed();
    const runId = await world.ended(deploy, FAILED);
    await world.db.node(deploy, runId, 'asking', { state: 'waiting' });

    await conclude(deploy, runId);

    expect(await world.db.nodesOf(runId)).toMatchObject({
      asking: { state: 'failed', reason: 'run_ended' },
    });
  });
});

describe('the run that called it', () => {
  async function callerAndCalled() {
    const tenantId = await world.tenant();
    return {
      tenantId,
      caller: await world.db.workflow({ tenantId, identifier: 'caller' }),
      called: await world.db.workflow({ tenantId, identifier: 'called' }),
    };
  }

  it.each([
    ['succeeded', { state: 'succeeded', output: { url: 'x' } }, 'SUCCESS'],
    ['failed', { state: 'failed' }, 'FAILED'],
  ] as const)('gets the result of one that %s, once', async (_what, seed, status) => {
    const { caller, called } = await callerAndCalled();
    const { callerId, calledId } = await world.calling(caller, called, seed);

    expect(await conclude(called, calledId)).toBe('concluded');

    const { call } = await world.db.nodesOf(callerId);
    // The worker of the caller reads it and ends the node.
    expect(call).toMatchObject({ state: 'waiting' });
    expect(call?.report).toEqual({ status, ...('output' in seed && { output: seed.output }) });
    expect(call).toHaveProperty('reported_at', expect.any(Date));
    expect(await world.runNow(callerId)).toMatchObject({ state: 'queued', wait_until: null });

    expect(await conclude(called, calledId)).toBe('idle');
    expect((await world.db.nodesOf(callerId))['call']).toEqual(call);
  });

  it.each(['started', 'waiting'] as const)(
    'gets it also when it is still running and its node is %s',
    async (nodeState) => {
      const { caller, called } = await callerAndCalled();
      const { callerId, calledId } = await world.calling(caller, called, {
        callerState: 'running',
        nodeState,
        output: { url: 'x' },
      });
      const running = await world.runNow(callerId);

      expect(await conclude(called, calledId)).toBe('concluded');

      const { call } = await world.db.nodesOf(callerId);
      expect(call?.report).toEqual({ status: 'SUCCESS', output: { url: 'x' } });
      expect(call).toHaveProperty('reported_at', expect.any(Date));
      // Its worker still has it.
      expect(await world.runNow(callerId)).toEqual(running);
    },
  );

  it.each(['succeeded', 'failed'] as const)(
    'gets nothing when its node already %s',
    async (nodeState) => {
      const { caller, called } = await callerAndCalled();
      const { callerId, calledId } = await world.calling(caller, called, { nodeState });
      const nodes = await world.db.nodesOf(callerId);
      const run = await world.runNow(callerId);

      expect(await conclude(called, calledId)).toBe('concluded');

      expect(await world.db.nodesOf(callerId)).toEqual(nodes);
      expect(await world.runNow(callerId)).toEqual(run);
    },
  );
});

describe('Two that start each other', () => {
  it('it stops at the limit of the chain, and an administrator can see why', async () => {
    const tenantId = await world.tenant();
    const ping = await world.follow(tenantId, 'pong', { identifier: 'ping' });
    const pong = await world.follow(tenantId, 'ping', { identifier: 'pong' });
    await world.ended(ping);

    for (let turn = 0; turn < 9; turn += 1) {
      expect(await round()).toEqual([]);
      await world.succeedQueued(tenantId);
    }

    const ok = { state: 'succeeded', reason: null };
    expect(await world.runsOfWorkflow(ping)).toMatchObject([
      { ...ok, chain: 0 },
      { ...ok, chain: 2 },
      { ...ok, chain: 4 },
    ]);
    const last = { state: 'failed', reason: 'chain_too_long', chain: 5, started_at: null };
    expect(await world.runsOfWorkflow(pong)).toMatchObject([
      { ...ok, chain: 1 },
      { ...ok, chain: 3 },
      last,
    ]);
    const { items } = await world.workflows.listRuns(world.admin(tenantId), { workflow: 'pong' });
    expect(items.filter(({ reason }) => reason === 'chain_too_long')).toHaveLength(1);
  });
});

describe('the limits', () => {
  it('a full queue: the caller gets its result, and the others start when there is room', async () => {
    const { tenantId, deploy, follower } = await followed();
    const caller = await world.db.workflow({ tenantId, identifier: 'caller' });
    const { callerId, calledId } = await world.calling(caller, deploy, { output: { url: 'x' } });
    await world.fillQueue(tenantId);

    expect(await conclude(deploy, calledId)).toBe('full');

    const { call } = await world.db.nodesOf(callerId);
    expect(call?.report).toEqual({ status: 'SUCCESS', output: { url: 'x' } });
    expect((await world.runNow(callerId)).state).toBe('queued');
    expect(await world.runsOfWorkflow(follower)).toEqual([]);
    expect(await isConcluded(calledId)).toBe(false);

    expect(await conclude(deploy, calledId)).toBe('full');
    expect((await world.db.nodesOf(callerId))['call']).toEqual(call);

    await world.emptyQueue(tenantId);
    expect(await round()).toEqual([]);
    expect(await world.runsOfWorkflow(follower)).toHaveLength(1);
    expect(await isConcluded(calledId)).toBe(true);
  });

  it('a full queue does not matter when nothing has to start, nor with one place left', async () => {
    const { tenantId, deploy, follower } = await followed({ results: ['FAILED'] });
    await world.fillQueue(tenantId, MAX_QUEUED - 1);

    expect(await conclude(deploy, await world.ended(deploy, FAILED))).toBe('concluded');
    expect(await world.inQueue(tenantId)).toBe(MAX_QUEUED);
    expect(await conclude(deploy, await world.ended(deploy))).toBe('concluded');

    expect(await world.runsOfWorkflow(follower)).toHaveLength(1);
  });

  it('an organization with a full queue does not hold back another one', async () => {
    const [full, free] = [await followed(), await followed()];
    await world.fillQueue(full.tenantId);
    const waiting = await world.ended(full.deploy);
    await world.ended(free.deploy);

    expect(await round()).toEqual([]);

    expect(await isConcluded(waiting)).toBe(false);
    expect(await world.runsOfWorkflow(free.follower)).toHaveLength(1);
  });

  it('5,000 runs that wait: nothing starts, and the workflow says it', async () => {
    const { tenantId, deploy, follower } = await followed();
    const waiters = await world.fillWaiting(tenantId, MAX_WAITING - 1);
    expect(await conclude(deploy, await world.ended(deploy))).toBe('concluded');
    expect(await world.runsOfWorkflow(follower)).toHaveLength(1);
    expect((await world.workflowRow(follower)).last_problem).toBeNull();

    await world.ended(waiters, { state: 'waiting' });
    const runId = await world.ended(deploy);
    expect(await conclude(deploy, runId)).toBe('concluded');

    expect(await world.runsOfWorkflow(follower)).toHaveLength(1);
    expect(await isConcluded(runId)).toBe(true);
    const { last_problem: problem } = await world.workflowRow(follower);
    expect(problem).toEqual({
      trigger: 'ended',
      reason: 'queue_full',
      at: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/) as unknown,
    });
    expect((await world.workflowRow(deploy)).last_problem).toBeNull();
  });
});

describe('a round', () => {
  it('leaves an organization that is being deleted, and not one that was kept', async () => {
    const [deleted, kept] = [await followed(), await followed()];
    const ids = [await world.ended(deleted.deploy), await world.ended(kept.deploy)];
    await world.db.deletionMarker(deleted.tenantId, 'pending');
    await world.db.deletionMarker(kept.tenantId, 'cancelled');

    expect(await round()).toEqual([]);

    expect(await Promise.all(ids.map(isConcluded))).toEqual([false, true]);
    expect(await world.runsOfWorkflow(deleted.follower)).toEqual([]);
    expect(await world.runsOfWorkflow(kept.follower)).toHaveLength(1);
  });

  it('reports the error of one organization, and goes on with the others', async () => {
    const all = [await followed(), await followed(), await followed()] as const;
    for (const { deploy } of all) await world.ended(deploy);
    const [first, broken, last] = all;
    const error = new Error('the database is down');

    expect(await round(failingPool(world.db.app, broken.tenantId, error))).toEqual([error]);

    for (const { follower } of [first, last]) {
      expect(await world.runsOfWorkflow(follower)).toHaveLength(1);
    }
    expect(await world.runsOfWorkflow(broken.follower)).toEqual([]);
  });

  it('reports a run that it cannot conclude, and goes on with those of the same organization', async () => {
    const { deploy, follower } = await followed();
    const [broken, ...others] = [
      await world.ended(deploy),
      await world.ended(deploy),
      await world.ended(deploy, FAILED),
    ] as const;
    // It is the first one of the round.
    await world.db.owner.query(
      `update workflow_run set created_at = created_at - interval '1 hour',
         started_at = started_at - interval '1 hour', finished_at = finished_at - interval '1 hour'
        where id = $1`,
      [broken],
    );
    const error = new Error('it cannot be read');

    expect(await round(failingPool(world.db.app, broken, error))).toEqual([error]);

    expect(await Promise.all([broken, ...others].map(isConcluded))).toEqual([false, true, true]);
    expect(await world.runsOfWorkflow(follower)).toHaveLength(2);

    expect(await round()).toEqual([]);
    expect(await isConcluded(broken)).toBe(true);
  });

  it('does nothing in a process that stops', async () => {
    const { deploy } = await followed();
    const runId = await world.ended(deploy);

    await round(undefined, AbortSignal.abort());

    expect(await isConcluded(runId)).toBe(false);
  });
});

describe('the process', () => {
  const definition = chain(entity('write'));

  it('concludes a run right after it ends', async () => {
    const tenantId = await world.tenant();
    const deploy = await world.db.workflow({ tenantId, identifier: 'deploy', definition });
    const follower = await world.follow(tenantId, 'deploy');
    // The only round of the process, the one of its start, finds this one.
    const early = await world.ended(deploy);
    await world.start({ intervals: { conclusionsMs: NEVER_MS } });
    await vi.waitFor(async () => {
      expect(await isConcluded(early)).toBe(true);
    }, WAIT);

    const runId = await world.db.run(deploy, { createdAt: new Date() });

    await vi.waitFor(async () => {
      const runs = await world.runsOfWorkflow(follower);
      expect(runs.map((run) => run.trigger_output)).toContainEqual(outputFor(runId, 'SUCCESS'));
      expect(runs.map(({ state }) => state)).toEqual(['succeeded', 'succeeded']);
    }, WAIT);
  });

  it('finds in a round the runs that another process left', async () => {
    const { deploy, follower } = await followed();
    await world.start({ intervals: { conclusionsMs: 40 } });

    for (const count of [1, 2]) {
      const runId = await world.ended(deploy);
      await vi.waitFor(async () => {
        expect(await isConcluded(runId)).toBe(true);
      }, WAIT);
      expect(await world.runsOfWorkflow(follower)).toHaveLength(count);
    }
  });
});
