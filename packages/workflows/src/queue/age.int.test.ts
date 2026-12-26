/**
 * Integration tests for task 10.3 of 006-workflow-engine-core (design, "Observability contract"): how
 * long the oldest work of each queue waits, as `tayzu_workflows`. The alert of "It does not advance"
 * reads it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { storeReport } from '../callbacks/store-report.js';
import {
  after,
  before,
  type Clock,
  clockAt,
  minutes,
  type RunSeed,
} from '../engine/__fixtures__/engine-world.js';
import {
  onEvent,
  onSchedule,
  openTriggerWorld,
  type TriggerWorld,
} from '../triggers/__fixtures__/trigger-world.js';
import { createQueueAge } from './age.js';
import { createRunQueue } from './run-queue.js';

const NOW = new Date('2026-03-02T10:00:00.000Z');
const NOTHING = { runs: 0, events: 0, schedules: 0 };
const DAILY = '0 8 * * *';
const ago = (count: number): Date => before(NOW, minutes(count));

let world: TriggerWorld;
let clock: Clock;
let readAges: ReturnType<typeof createQueueAge>;

beforeAll(async () => {
  world = await openTriggerWorld();
}, 120_000);
afterAll(async () => {
  await world.close();
});
beforeEach(async () => {
  await world.db.empty();
  clock = clockAt(NOW);
  readAges = createQueueAge({ pool: world.db.workers[0], now: clock.now });
});

const newRun = async (seed: RunSeed): Promise<string> =>
  world.db.run(await world.db.workflow(), seed);

it('is 0 for the three when nothing waits', async () => {
  expect(await readAges()).toEqual(NOTHING);
});

describe('the age of the runs', () => {
  it('is that of the oldest one, from when it could start', async () => {
    await newRun({ createdAt: ago(3) });
    await newRun({ createdAt: ago(60), notBefore: ago(10) });

    expect(await readAges()).toEqual({ ...NOTHING, runs: 600 });
  });

  it('counts from the end of a lease that was lost', async () => {
    await newRun({ state: 'running', createdAt: ago(60), attempts: 1, leaseUntil: ago(4) });

    expect(await readAges()).toEqual({ ...NOTHING, runs: 240 });
  });

  it('counts from the end of a wait', async () => {
    await newRun({ state: 'waiting', createdAt: ago(60), waitUntil: ago(5) });

    expect(await readAges()).toEqual({ ...NOTHING, runs: 300 });
  });

  it('counts from when a worker gave it back', async () => {
    const queue = createRunQueue({ pool: world.db.workers[0], now: clock.now });
    await newRun({ createdAt: ago(60) });
    const taken = await queue.take({ leaseMs: minutes(2), perTenant: 2 });
    if (taken === null) throw new Error('nothing was taken');
    await queue.release(taken);
    clock.at = after(NOW, minutes(1));

    expect(await readAges()).toEqual({ ...NOTHING, runs: 60 });
  });

  it('counts from the report that ended a wait, and not from the launch', async () => {
    const workflow = await world.db.workflow();
    const createdAt = before(new Date(), minutes(60));
    const waitUntil = after(new Date(), minutes(60));
    const runId = await world.db.run(workflow, { state: 'waiting', createdAt, waitUntil });
    const nodeRunId = await world.db.node(workflow, runId, 'a', { state: 'waiting' });
    const claims = { tenantId: workflow.tenantId, runId, nodeRunId, expiresAt: waitUntil };

    expect(await storeReport(world.db.app, claims, { status: 'SUCCESS' })).toBe(true);

    expect((await createQueueAge({ pool: world.db.workers[0] })()).runs).toBeLessThan(60);
  });

  it('never counts what is for later, what a worker has, or what ended', async () => {
    await newRun({ createdAt: ago(60), notBefore: ago(-1) });
    await newRun({ state: 'waiting', createdAt: ago(60), waitUntil: ago(-1) });
    await newRun({ state: 'running', createdAt: ago(60), attempts: 1, leaseUntil: ago(-1) });
    await newRun({ state: 'succeeded', createdAt: ago(60) });
    await newRun({ state: 'failed', createdAt: ago(60) });

    expect(await readAges()).toEqual(NOTHING);
  });
});

describe('the age of the schedules', () => {
  const schedule = (tenantId: string, nextAt: Date, published = true) =>
    world.publish(tenantId, [onSchedule('daily', DAILY, published)], { nextAt });

  it('is that of the one that is due since longest ago, and never of a draft', async () => {
    await schedule('t-one', ago(7));
    await schedule('t-two', ago(2));
    await schedule('t-later', ago(-1));
    await schedule('t-draft', ago(90), false);

    expect(await readAges()).toEqual({ ...NOTHING, schedules: 420 });
  });
});

describe('the age of the events', () => {
  /** With these changes that nobody read. */
  async function behind(tenantId: string, count = 1, published = true): Promise<void> {
    await world.publish(tenantId, [onEvent('changed', { published })]);
    if (count > 0) await world.seedChanges(tenantId, { count });
  }
  /** The worker read until there. */
  async function moveCursor(tenantId: string, to: string): Promise<void> {
    await world.db.owner.query(
      `insert into workflow_event_cursor (tenant_id, last_seq, updated_at) values ($1, $2, now())
       on conflict (tenant_id) do update set last_seq = excluded.last_seq`,
      [tenantId, to],
    );
  }
  const wait = (count: number): void => {
    clock.at = after(clock.at, minutes(count));
  };
  const previousSeq = (seq: string): string => String(BigInt(seq) - 1n);
  const expectEvents = async (seconds: number): Promise<void> => {
    expect(await readAges()).toEqual({ ...NOTHING, events: seconds });
  };

  it('counts since this process first saw the cursor where it is', async () => {
    await behind('t-events');
    await expectEvents(0);
    wait(10);
    await expectEvents(600);

    // A change more does not make the others newer.
    await world.seedChanges('t-events');
    wait(1);
    await expectEvents(660);
  });

  it('starts again when the cursor moves, and ends when nothing is left', async () => {
    await behind('t-moves', 3);
    await expectEvents(0);
    wait(10);
    const last = await world.lastSeq('t-moves');
    await moveCursor('t-moves', previousSeq(last));
    await expectEvents(0);
    wait(2);
    await expectEvents(120);

    await moveCursor('t-moves', last);
    await expectEvents(0);
    wait(30);
    await expectEvents(0);
  });

  it('a change after a quiet time does not count that time', async () => {
    await behind('t-quiet', 0);
    await world.seedChanges('t-quiet');
    await moveCursor('t-quiet', await world.lastSeq('t-quiet'));
    await expectEvents(0);
    wait(60);
    await expectEvents(0);

    await world.seedChanges('t-quiet');
    await expectEvents(0);
    wait(5);
    await expectEvents(300);
  });

  it('is that of the tenant that waits for longest', async () => {
    await behind('t-first');
    await expectEvents(0);
    wait(5);
    await behind('t-second');
    await expectEvents(300);
    wait(5);
    await moveCursor('t-first', await world.lastSeq('t-first'));
    await expectEvents(300);
  });

  it('never counts a tenant whose triggers are drafts, or without one', async () => {
    await behind('t-only-draft', 1, false);
    await world.seedChanges('t-without');
    await expectEvents(0);
    wait(10);
    await expectEvents(0);
  });
});

it('never counts an organization that is being deleted, and counts one that was kept', async () => {
  const triggers = [onEvent('changed'), onSchedule('daily', DAILY)];
  const fill = async (tenantId: string, minutesAgo: number): Promise<void> => {
    await world.publish(tenantId, triggers, { nextAt: ago(minutesAgo) });
    await world.seedChanges(tenantId);
    const target = await world.db.workflow({ tenantId, identifier: 'other' });
    await world.db.run(target, { createdAt: ago(minutesAgo) });
  };
  await fill('t-deleted', 50);
  await world.db.deletionMarker('t-deleted', 'pending');
  await readAges();
  clock.at = after(NOW, minutes(1));
  expect(await readAges()).toEqual(NOTHING);

  await fill('t-kept', 9);
  await world.db.deletionMarker('t-kept', 'cancelled');
  await readAges();
  clock.at = after(NOW, minutes(3));
  expect(await readAges()).toEqual({ runs: 720, events: 120, schedules: 720 });
});
