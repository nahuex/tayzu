/**
 * Integration tests for tasks 5.2, 5.4 and 5.5 of 006-workflow-engine-core (design D4, D13): the
 * queue of the runs, as `tayzu_workflows`. The scenarios are of "A run survives the server" of
 * `specs/workflows/spec.md` and of `specs/org-deletion-and-data-retention/spec.md`.
 *
 * The file has a private database, so a run that is taken is always one of its own.
 */
import { randomUUID } from 'node:crypto';

import { withTenantTransaction } from '@tayzu/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Import order is load-bearing: it registers the telemetry before the instruments are created.
import { openWorkflowWorld, person } from '../service/__fixtures__/workflow-world.js';
import {
  after,
  before,
  type Clock,
  clockAt,
  type EngineDatabase,
  minutes,
  openEngineDatabase,
  type RunSeed,
  type SeededWorkflow,
} from '../engine/__fixtures__/engine-world.js';
import { insertRun } from '../persistence/runs-repository.js';
import { WAKE_CHANNEL } from './channel.js';
import { createRunQueue, type TakenRun } from './run-queue.js';

type RunQueue = ReturnType<typeof createRunQueue>;

const NOW = new Date('2026-03-02T10:00:00.000Z');
const LEASE_MS = minutes(2);
const LEASE = { leaseMs: LEASE_MS };
const MANY = 100;

let db: EngineDatabase;
let clock: Clock;
let worker: RunQueue;
let otherWorker: RunQueue;

beforeAll(async () => {
  db = await openEngineDatabase();
}, 120_000);

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.empty();
  clock = clockAt(NOW);
  worker = createRunQueue({ pool: db.workers[0], now: clock.now });
  otherWorker = createRunQueue({ pool: db.workers[1], now: clock.now });
});

const tryTake = (queue = worker, perTenant = MANY): Promise<TakenRun | null> =>
  queue.take({ ...LEASE, perTenant });

async function take(queue = worker, perTenant = MANY): Promise<TakenRun> {
  const run = await tryTake(queue, perTenant);
  if (run === null) throw new Error('no run was taken');
  return run;
}

type Seeded = SeededWorkflow & { readonly runId: string };

/** A run of a new tenant that is ready since a minute ago. */
async function ready(seed: Partial<RunSeed> = {}): Promise<Seeded> {
  const target = await db.workflow();
  const runId = await db.run(target, { createdAt: before(NOW, minutes(1)), ...seed });
  return { ...target, runId };
}

const loseTheLease = (): void => {
  clock.at = after(clock.at, LEASE_MS + 1);
};

describe('5.2 taking a run', () => {
  it('takes a queued run with a new lease, and counts the attempt', async () => {
    const { runId, tenantId } = await ready({ triggerType: 'event' });

    const run = await take();

    expect(run).toEqual({
      id: runId,
      tenantId,
      triggerType: 'event',
      leaseId: expect.any(String) as string,
      attempts: 1,
    });
    expect(await db.runRow(runId)).toMatchObject({
      state: 'running',
      attempts: 1,
      lease_id: run.leaseId,
      lease_until: after(NOW, LEASE_MS),
      finished_at: null,
    });
  });

  it('answers null when there is no run', async () => {
    await db.workflow();

    expect(await tryTake()).toBeNull();
  });

  it('a delayed run waits until its time', async () => {
    const { runId } = await ready({ notBefore: after(NOW, minutes(5)) });

    expect(await tryTake()).toBeNull();
    expect(await db.runRow(runId)).toMatchObject({ state: 'queued', attempts: 0 });

    clock.at = after(NOW, minutes(5));
    expect((await take()).id).toBe(runId);
  });

  it('a waiting run is taken when its wait ends, and keeps when it started', async () => {
    const createdAt = before(NOW, minutes(10));
    const { runId } = await ready({
      state: 'waiting',
      createdAt,
      waitUntil: after(NOW, minutes(5)),
    });

    expect(await tryTake()).toBeNull();

    clock.at = after(NOW, minutes(5));
    const run = await take();
    expect(run).toMatchObject({ id: runId, attempts: 1 });
    expect(await db.runRow(runId)).toMatchObject({
      state: 'running',
      lease_id: run.leaseId,
      started_at: createdAt,
    });
  });

  it.each(['succeeded', 'failed'] as const)('never takes one that %s', async (state) => {
    await ready({ state });

    expect(await tryTake()).toBeNull();
  });

  it('two queues at once never take the same run', async () => {
    const seeded = await Promise.all(Array.from({ length: 12 }, () => ready()));

    const together = await Promise.all(
      seeded.map((_, index) => tryTake(index % 2 === 0 ? worker : otherWorker)),
    );
    const taken = together.filter((run) => run !== null);
    for (let run = await tryTake(); run !== null; run = await tryTake()) taken.push(run);

    expect(taken.map(({ id }) => id).sort()).toEqual(seeded.map(({ runId }) => runId).sort());
    expect(new Set(taken.map(({ leaseId }) => leaseId)).size).toBe(seeded.length);
  });

  it('only one of many takes a run, also one with a lost lease', async () => {
    const { runId } = await ready();

    for (const attempts of [1, 2]) {
      const answers = await Promise.all(
        Array.from({ length: 8 }, (_, index) => tryTake(index % 2 === 0 ? worker : otherWorker)),
      );
      const taken = answers.filter((run) => run !== null);
      expect(taken).toMatchObject([{ id: runId, attempts }]);
      expect(await db.runRow(runId)).toMatchObject({ attempts, lease_id: taken[0]?.leaseId });
      loseTheLease();
    }
  });

  it('a lost lease continues with another worker', async () => {
    const { runId } = await ready();
    const first = await take(worker);

    expect(await tryTake(otherWorker), 'the lease is still held').toBeNull();

    loseTheLease();
    const second = await take(otherWorker);

    expect(second).toMatchObject({ id: runId, attempts: 2 });
    expect(second.leaseId).not.toBe(first.leaseId);
    expect(await db.runRow(runId)).toMatchObject({
      state: 'running',
      attempts: 2,
      lease_id: second.leaseId,
      lease_until: after(clock.at, LEASE_MS),
    });
  });
});

describe('5.2 the lease', () => {
  it('is longer after a renewal, so no other worker takes the run', async () => {
    const { runId } = await ready();
    const run = await take();

    clock.at = after(NOW, minutes(1));
    expect(await worker.renew(run, LEASE)).toBe(true);
    expect(await db.runRow(runId)).toMatchObject({
      state: 'running',
      attempts: 1,
      lease_id: run.leaseId,
      lease_until: after(NOW, minutes(1) + LEASE_MS),
    });

    clock.at = after(NOW, LEASE_MS + 1);
    expect(await tryTake(otherWorker)).toBeNull();
  });

  it('is not renewed or released by the worker that lost it', async () => {
    const { runId } = await ready();
    const lost = await take(worker);
    loseTheLease();
    const current = await take(otherWorker);
    const stored = await db.runRow(runId);

    clock.at = after(clock.at, 1_000);
    expect(await worker.renew(lost, LEASE)).toBe(false);
    expect(await worker.release(lost)).toBe(false);
    expect(await db.runRow(runId)).toEqual(stored);
    expect(await otherWorker.renew(current, LEASE)).toBe(true);
  });

  it('is not renewed when the organization is being deleted', async () => {
    const { tenantId } = await ready();
    const run = await take();
    await db.deletionMarker(tenantId, 'pending');

    expect(await worker.renew(run, LEASE)).toBe(false);
  });
});

describe('5.2 giving a run back', () => {
  it('is queued again, and the attempt does not count', async () => {
    const { runId } = await ready();
    const run = await take();

    expect(await worker.release(run)).toBe(true);

    expect(await db.runRow(runId)).toMatchObject({
      state: 'queued',
      attempts: 0,
      lease_id: null,
      lease_until: null,
      reason: null,
      finished_at: null,
    });
    expect(await take(otherWorker)).toMatchObject({ id: runId, attempts: 1 });
  });

  it('keeps the attempt of a worker that died before', async () => {
    const { runId } = await ready();
    await take(worker);
    loseTheLease();

    await otherWorker.release(await take(otherWorker));

    expect(await db.runRow(runId)).toMatchObject({ state: 'queued', attempts: 1 });
  });
});

describe('5.4 turns and places', () => {
  it('takes the oldest run of a tenant first', async () => {
    const target = await db.workflow();
    const newest = await db.run(target, { createdAt: before(NOW, 1_000) });
    const oldest = await db.run(target, { createdAt: before(NOW, 3_000) });
    const middle = await db.run(target, { createdAt: before(NOW, 2_000) });

    const taken = [await take(), await take(), await take()];

    expect(taken.map(({ id }) => id)).toEqual([oldest, middle, newest]);
  });

  it('the tenants take turns', async () => {
    const many = await db.workflow();
    const seeded = await db.runs(many, 5, { createdAt: before(NOW, minutes(9)) });
    const others = [await ready(), await ready()];

    const round = [await take(), await take(), await take()];

    expect(round.map(({ tenantId }) => tenantId).sort()).toEqual(
      [many, ...others].map(({ tenantId }) => tenantId).sort(),
    );
    expect(round.find(({ tenantId }) => tenantId === many.tenantId)?.id).toBe(seeded[0]);
    expect((await take()).id).toBe(seeded[1]);
  });

  it('One organization with many runs: the run of another one starts at the next free place', async () => {
    const many = await db.workflow();
    await db.runs(many, 500, { createdAt: before(NOW, minutes(9)) });
    const first = await take(worker, 2);
    await take(worker, 2);
    worker.leave(first);

    const other = await ready({ createdAt: NOW });

    expect((await take(worker, 2)).id).toBe(other.runId);
    expect((await take(worker, 2)).tenantId).toBe(many.tenantId);
  });

  it('2 at once for a tenant: the next one waits until a place is left', async () => {
    const target = await db.workflow();
    const ids = await db.runs(target, 3, { createdAt: before(NOW, minutes(1)) });
    const first = await take(worker, 2);
    await take(worker, 2);

    expect(await tryTake(worker, 2)).toBeNull();
    expect(await db.runRow(ids[2] ?? '')).toMatchObject({ state: 'queued', attempts: 0 });

    worker.leave(first);
    expect((await take(worker, 2)).id).toBe(ids[2]);
  });

  it('a tenant with no place left does not stop another one', async () => {
    const many = await db.workflow();
    await db.runs(many, 5, { createdAt: before(NOW, minutes(9)) });
    await take(worker, 2);
    await take(worker, 2);
    const other = await ready();

    expect((await take(worker, 2)).id).toBe(other.runId);
    expect(await tryTake(worker, 2)).toBeNull();
  });

  it('a run that was given back holds its place until it leaves', async () => {
    const { runId } = await ready();
    const run = await take(worker, 1);
    await worker.release(run);

    expect(await tryTake(worker, 1)).toBeNull();

    worker.leave(run);
    expect((await take(worker, 1)).id).toBe(runId);
  });

  it('calls at the same time do not pass the places of a tenant', async () => {
    const targets = [await db.workflow(), await db.workflow()];
    for (const target of targets) await db.runs(target, 5, { createdAt: before(NOW, minutes(1)) });

    const answers = await Promise.all(Array.from({ length: 8 }, () => tryTake(worker, 2)));

    const tenants = answers.filter((run) => run !== null).map(({ tenantId }) => tenantId);
    expect(tenants.sort()).toEqual(targets.flatMap(({ tenantId }) => [tenantId, tenantId]).sort());
  });

  it('each process counts only its own places', async () => {
    const target = await db.workflow();
    await db.runs(target, 3, { createdAt: before(NOW, minutes(1)) });
    await take(worker, 1);

    expect(await tryTake(worker, 1)).toBeNull();
    expect((await take(otherWorker, 1)).tenantId).toBe(target.tenantId);
  });
});

describe('5.5 a run that ends the worker', () => {
  it('A run that ends the worker: it is failed with worker_died, and the others continue', async () => {
    const { runId, tenantId } = await ready({ triggerType: 'schedule' });
    await take(worker);
    loseTheLease();
    expect(await worker.failDied(), 'it can still continue').toEqual([]);
    await take(otherWorker);
    expect(await worker.failDied(), 'somebody has it').toEqual([]);
    loseTheLease();
    const other = await ready();

    expect((await take(worker)).id, 'nobody takes it a third time').toBe(other.runId);
    expect(await worker.failDied()).toEqual([
      { id: runId, tenantId, triggerType: 'schedule', state: 'failed' },
    ]);

    expect(await db.runRow(runId)).toMatchObject({
      state: 'failed',
      reason: 'worker_died',
      finished_at: clock.at,
    });
    expect(await db.runRow(other.runId)).toMatchObject({ state: 'running', reason: null });
    expect(await worker.failDied()).toEqual([]);
    expect(await tryTake()).toBeNull();
  });

  it('A worker that dies twice while somebody cancels: the run is cancelled and not failed', async () => {
    const { runId, tenantId } = await ready();
    await take(worker);
    await db.askToCancel(runId);
    loseTheLease();
    await take(otherWorker);
    loseTheLease();

    expect(await worker.failDied()).toEqual([
      { id: runId, tenantId, triggerType: 'manual', state: 'cancelled' },
    ]);
    expect(await db.runRow(runId)).toMatchObject({
      state: 'cancelled',
      reason: null,
      failed_node: null,
      finished_at: clock.at,
      lease_id: null,
      lease_until: null,
    });
  });
});

describe('5.5 an organization that is being deleted', () => {
  it('An organization that is being deleted: the report does not continue the run, and the schedule starts nothing', async () => {
    const target = await db.workflow();
    const createdAt = before(NOW, minutes(9));
    const waiting = await db.run(target, {
      state: 'waiting',
      createdAt,
      waitUntil: after(NOW, minutes(5)),
    });
    const node = await db.node(target, waiting, 'a', { state: 'waiting' });
    const scheduled = await db.run(target, { triggerType: 'schedule', createdAt });
    const died = await db.run(target, {
      state: 'running',
      createdAt,
      attempts: 1,
      leaseUntil: before(NOW, 1),
    });
    await db.deletionMarker(target.tenantId, 'pending');
    await db.report(node, { status: 'SUCCESS' });
    const other = await ready();

    expect((await take()).id).toBe(other.runId);
    expect(await tryTake()).toBeNull();
    clock.at = after(NOW, minutes(6));
    expect(await tryTake(otherWorker)).toMatchObject({ id: other.runId });
    expect(await tryTake(otherWorker)).toBeNull();
    for (const [id, attempts] of [
      [waiting, 0],
      [scheduled, 0],
      [died, 1],
    ] as const) {
      expect(await db.runRow(id)).toMatchObject({ attempts, finished_at: null });
    }
  });

  it('does not take a run whose wait ended', async () => {
    const { tenantId } = await ready({ state: 'waiting', waitUntil: before(NOW, 1) });
    await db.deletionMarker(tenantId, 'pending');

    expect(await tryTake()).toBeNull();
  });

  it('takes the run of an organization whose deletion was cancelled', async () => {
    const { tenantId, runId } = await ready();
    await db.deletionMarker(tenantId, 'cancelled');

    expect((await take()).id).toBe(runId);
  });
});

describe('5.2 waking the worker', () => {
  /** What the channel says from now on. */
  async function listening() {
    const client = await db.workers[0].connect();
    const heard: { readonly channel: string; readonly payload?: string | undefined }[] = [];
    client.on('notification', ({ channel, payload }) => {
      heard.push({ channel, payload });
    });
    await client.query(`listen ${WAKE_CHANNEL}`);
    return {
      heard,
      close: () => {
        client.release(true);
      },
    };
  }

  it('launching a workflow notifies the channel, with nothing in the message', async () => {
    const world = openWorkflowWorld();
    const { tenantId } = await db.workflow();
    const channel = await listening();
    try {
      const run = await world.service({ pool: db.app }).run(person(tenantId), {
        workflow: 'graph',
        trigger: 'form',
      });

      await vi.waitFor(() => {
        expect(channel.heard).toEqual([{ channel: 'tayzu_workflows_wake', payload: '' }]);
      });
      expect(await db.runRow(run.id)).toMatchObject({ state: 'queued', attempts: 0 });
    } finally {
      channel.close();
      await world.close();
    }
  });

  it('a run that was not stored notifies nothing', async () => {
    const { tenantId, workflowId } = await db.workflow();
    const channel = await listening();
    const insert = (fails: boolean) =>
      withTenantTransaction(db.app, { tenantId }, async (client) => {
        await insertRun(client, tenantId, {
          id: randomUUID(),
          workflowId,
          version: 1,
          trigger: 'form',
          triggerType: 'manual',
          triggerOutput: {},
        });
        if (fails) throw new Error('rolled back');
      });
    try {
      await expect(insert(true)).rejects.toThrow('rolled back');
      // The notifications come in the order of the commits, so one of the first would be here too.
      await insert(false);

      await vi.waitFor(() => {
        expect(channel.heard).not.toEqual([]);
      });
      expect(channel.heard).toHaveLength(1);
    } finally {
      channel.close();
    }
  });
});
