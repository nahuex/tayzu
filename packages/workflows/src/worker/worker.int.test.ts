/**
 * Integration tests for tasks 5.2, 5.4 and 5.5 of 006-workflow-engine-core (design D4): the worker,
 * from the queue to the end of a run. The nodes are fakes. The scenarios are of
 * `specs/workflows/spec.md`.
 *
 * It runs on the real time of the database, with short intervals. A wait is for something to happen;
 * what must not happen is checked after something later happened.
 */
import { listen } from '@tayzu/db/worker';
import { createJqRunner } from '@tayzu/expressions';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { webhook } from '../definition/__fixtures__/definition.js';
import {
  before,
  type Call,
  chain,
  type EngineDatabase,
  entity,
  type FakeExecutors,
  fakeExecutors,
  type Gate,
  gate,
  minutes,
  openEngineDatabase,
  outputOf,
} from '../engine/__fixtures__/engine-world.js';
import type { NodeResult } from '../engine/node-executor.js';
import { createRunStore } from '../engine/run-store.js';
import { WAKE_CHANNEL } from '../queue/channel.js';
import { createRunQueue } from '../queue/run-queue.js';
import { createWorkflowWorker } from './worker.js';

type WorkerOptions = Parameters<typeof createWorkflowWorker>[0];

const NEVER_MS = 3_600_000;
const INTERVALS = { lookMs: 40, leaseMs: 120_000, stalledMs: 180_000, diedMs: NEVER_MS };
const WAIT = { timeout: 15_000, interval: 20 };

let db: EngineDatabase;
const stops: (() => Promise<void>)[] = [];

beforeAll(async () => {
  db = await openEngineDatabase();
}, 120_000);

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.empty();
});

afterEach(async () => {
  await Promise.all(stops.splice(0).map((stop) => stop()));
});

const eventually = (check: () => unknown): Promise<unknown> => vi.waitFor(check, WAIT);

/** A worker that is started now, and stopped at the end of the test. */
async function startWorker(
  { executors }: FakeExecutors,
  { intervals, ...options }: Partial<WorkerOptions> = {},
) {
  const [pool] = db.workers;
  const worker = createWorkflowWorker({
    queue: createRunQueue({ pool }),
    store: createRunStore({ pool: db.app }),
    executors,
    jqFactory: createJqRunner,
    listen: (onWake) => listen({ pool, channel: WAKE_CHANNEL, onWake }),
    intervals: { ...INTERVALS, ...intervals },
    ...options,
  });
  let stopped: Promise<void> | undefined;
  const stop = () => (stopped ??= worker.stop());
  stops.push(stop);
  await worker.start();
  return { stop };
}

interface Held {
  readonly tenantId: string;
  readonly runId: string;
  readonly open: () => void;
}

/** A node that waits for the test, and counts how many are under way. */
function holding() {
  const held: Held[] = [];
  const active: string[] = [];
  const peak = { total: 0, ofTenant: 0 };
  const state = { free: false };
  const answer = async ({ context: { run } }: Call): Promise<NodeResult> => {
    const { tenantId, id: runId } = run;
    active.push(tenantId);
    peak.total = Math.max(peak.total, active.length);
    peak.ofTenant = Math.max(peak.ofTenant, active.filter((other) => other === tenantId).length);
    const one: Gate = gate();
    held.push({ tenantId, runId, open: one.open });
    if (!state.free) await one.pass();
    active.splice(active.indexOf(tenantId), 1);
    return { state: 'succeeded', output: outputOf('a') };
  };
  const openAll = (): void => {
    state.free = true;
    for (const { open } of held) open();
  };
  // A test that fails before it opens them could not stop its worker.
  stops.push(() => {
    openAll();
    return Promise.resolve();
  });
  return { answer, held, peak, openAll };
}

const aMinuteAgo = (): Date => before(new Date(), minutes(1));

async function statesOf(ids: readonly string[]): Promise<readonly string[]> {
  const rows = await Promise.all(ids.map((id) => db.runRow(id)));
  return rows.map(({ state }) => state);
}

async function succeeded(ids: readonly string[]): Promise<void> {
  await eventually(async () => {
    expect(new Set(await statesOf(ids))).toEqual(new Set(['succeeded']));
  });
}

describe('5.4 the places of the worker', () => {
  it('executes 8 runs at once, and at most 2 of the same tenant', async () => {
    const ids: string[] = [];
    for (let count = 0; count < 5; count += 1) {
      ids.push(...(await db.runs(await db.workflow(), 3, { createdAt: aMinuteAgo() })));
    }
    const { answer, held, peak, openAll } = holding();

    await startWorker(fakeExecutors({ a: answer }));
    await eventually(() => {
      expect(held).toHaveLength(8);
    });
    openAll();
    await succeeded(ids);

    expect(held.map(({ runId }) => runId).sort()).toEqual([...ids].sort());
    expect(peak).toEqual({ total: 8, ofTenant: 2 });
  });

  it('One organization with many runs: the run of another one starts at the next free place', async () => {
    const many = await db.workflow();
    await db.runs(many, 10, { createdAt: aMinuteAgo() });
    const { answer, held } = holding();
    await startWorker(fakeExecutors({ a: answer }), { places: 2, perTenant: 2 });
    await eventually(() => {
      expect(held).toHaveLength(2);
    });

    const other = await db.workflow();
    const runId = await db.run(other, { createdAt: new Date() });
    held[0]?.open();

    await eventually(() => {
      expect(held).toHaveLength(3);
    });
    expect(held[2]).toMatchObject({ tenantId: other.tenantId, runId });
  });
});

describe('5.2 waking the worker', () => {
  it('a notification starts a run without waiting for the next look', async () => {
    await startWorker(fakeExecutors(), { intervals: { lookMs: NEVER_MS } });

    // The worker looks once when it starts. The second run can only come from a notification.
    for (let round = 0; round < 2; round += 1) {
      const id = await db.run(await db.workflow(), { createdAt: aMinuteAgo() });
      await db.app.query(`select pg_notify($1, '')`, [WAKE_CHANNEL]);
      await succeeded([id]);
    }
  });

  it('finds a run that no notification told about', async () => {
    await startWorker(fakeExecutors());

    await succeeded([await db.run(await db.workflow(), { createdAt: aMinuteAgo() })]);
  });
});

describe('5.5 a run that ends the worker', () => {
  it('A run that ends the worker: it is failed with worker_died, its nodes are closed, and the others continue', async () => {
    const target = await db.workflow({ definition: chain(webhook('a'), webhook('b')) });
    const died = await db.run(target, {
      state: 'running',
      createdAt: aMinuteAgo(),
      attempts: 2,
      leaseUntil: before(new Date(), 1_000),
    });
    await db.node(target, died, 'a', { state: 'started' });
    const other = await db.run(await db.workflow(), { createdAt: aMinuteAgo() });
    const fakes = fakeExecutors();

    await startWorker(fakes, { intervals: { diedMs: 40 } });

    await succeeded([other]);
    await eventually(async () => {
      expect(await db.nodesOf(died)).toMatchObject({ a: { state: 'failed' } });
    });
    expect((await db.nodesOf(died))['a']?.finished_at).toBeInstanceOf(Date);
    expect(await db.runRow(died)).toMatchObject({ state: 'failed', reason: 'worker_died' });
    expect(fakes.calls.map(({ context }) => context.run.id)).toEqual([other]);
  });
});

describe('5.2 stopping the worker', () => {
  it('ends the node under way, gives the run back, and takes nothing more', async () => {
    const target = await db.workflow({ definition: chain(entity('a'), entity('b')) });
    const [first = '', second = ''] = await db.runs(target, 2, { createdAt: aMinuteAgo() });
    const { answer, held } = holding();
    const order: string[] = [];
    const fakes = fakeExecutors({
      a: async (call) => {
        const result = await answer(call);
        order.push('node');
        return result;
      },
    });
    const { stop } = await startWorker(fakes, { places: 1 });
    await eventually(() => {
      expect(held).toHaveLength(1);
    });

    const stopped = stop().then(() => order.push('stopped'));
    held[0]?.open();
    await stopped;

    expect(order).toEqual(['node', 'stopped']);
    expect(fakes.names()).toEqual(['a']);
    expect(await db.nodesOf(first)).toMatchObject({ a: { state: 'succeeded' } });
    expect(await db.runRow(first)).toMatchObject({ state: 'queued', attempts: 0, lease_id: null });
    expect(await db.runRow(second)).toMatchObject({ state: 'queued', attempts: 0 });
  });
});
