/**
 * What the live events and the worker ask of the queue (tasks 8.4 and 9.1 of
 * 004-integrations-sdk-core; design D6, D7 and D9): renewing a batch, giving a run back, a full
 * sync now, and the state of an integration.
 *
 * The file has a private database, so what is taken is always one of its own.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  after,
  before,
  type Clock,
  clockAt,
  minutes,
  openQueueDatabase,
  type QueueDatabase,
  type SeededIntegration,
} from './__fixtures__/queue-database.js';
import { createQueue, type EventBatch, type TakenRun } from './queue.js';

const NOW = new Date('2026-03-02T10:00:00.000Z');
const LEASE_MS = minutes(2);
const LEASE = { leaseMs: LEASE_MS };
const BATCH = { leaseMs: LEASE_MS, limit: 10 };

let db: QueueDatabase;
let clock: Clock;
let worker: ReturnType<typeof createQueue>;
let otherWorker: ReturnType<typeof createQueue>;

beforeAll(async () => {
  db = await openQueueDatabase();
}, 120_000);

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.empty();
  clock = clockAt(NOW);
  worker = createQueue({ pool: db.workers[0], now: clock.now });
  otherWorker = createQueue({ pool: db.workers[1], now: clock.now });
});

const pass = (ms: number): void => {
  clock.at = after(clock.at, ms);
};

describe('renewing a batch of events', () => {
  /** A batch of two events that a worker has. */
  async function held(): Promise<{ target: SeededIntegration; batch: EventBatch }> {
    const target = await db.integration();
    for (const ago of [2, 1]) {
      await db.event(target.externalId, { receivedAt: before(NOW, minutes(ago)) });
    }
    const batch = await worker.takeEvents(BATCH);
    if (batch?.events.length !== 2) throw new Error('the batch does not have two events');
    return { target, batch };
  }

  async function leasesOf({ events }: EventBatch): Promise<(Date | null)[]> {
    const { rows } = await db.owner.query<{ lease_until: Date | null }>(
      'select lease_until from integration_event where id = any($1) order by received_at',
      [events.map(({ id }) => id)],
    );
    return rows.map((row) => row.lease_until);
  }

  it('makes the lease of all its events longer, so no other worker takes them', async () => {
    const { batch } = await held();

    pass(LEASE_MS - 1);
    expect(await worker.renewEvents(batch, LEASE)).toBe(true);
    const until = after(clock.at, LEASE_MS);
    expect(await leasesOf(batch)).toEqual([until, until]);

    pass(LEASE_MS - 1);
    expect(await otherWorker.takeEvents(BATCH)).toBeNull();
    for (const event of batch.events) expect(await worker.finishEvent(event)).toBe(true);
  });

  it('renews what is left, and leaves an event that ended as it is', async () => {
    const { batch } = await held();
    const [first] = batch.events;
    if (first === undefined) throw new Error('the batch is empty');
    await worker.finishEvent(first);

    pass(minutes(1));

    expect(await worker.renewEvents(batch, LEASE)).toBe(true);
    expect(await leasesOf(batch)).toEqual([null, after(clock.at, LEASE_MS)]);
  });

  it('is false when another worker has the batch, and leaves that lease as it was', async () => {
    const { batch } = await held();
    pass(LEASE_MS + 1);
    expect(await otherWorker.takeEvents(BATCH)).not.toBeNull();
    const leases = await leasesOf(batch);

    pass(minutes(1));

    expect(await worker.renewEvents(batch, LEASE)).toBe(false);
    expect(await leasesOf(batch)).toEqual(leases);
  });

  it('is false when the organization is being deleted', async () => {
    const { target, batch } = await held();
    await db.deletionMarker(target.tenantId, 'pending');

    expect(await worker.renewEvents(batch, LEASE)).toBe(false);
  });

  it('is false when the integration was disconnected', async () => {
    const { target, batch } = await held();
    await db.deleteIntegration(target);

    expect(await worker.renewEvents(batch, LEASE)).toBe(false);
  });
});

describe('giving a run back', () => {
  async function take(queue = worker): Promise<TakenRun> {
    const run = await queue.takeRun(LEASE);
    if (run === null) throw new Error('no run was taken');
    return run;
  }

  async function ready(minutesAgo = 1): Promise<string> {
    return db.run(await db.integration(), { createdAt: before(NOW, minutes(minutesAgo)) });
  }

  it('another worker takes it at once, before a newer one', async () => {
    const runId = await ready(5);
    await ready(1);

    expect(await worker.release(await take())).toBe(true);

    expect(await db.runRow(runId)).toMatchObject({
      state: 'queued',
      lease_id: null,
      lease_until: null,
      finished_at: null,
      reason: null,
    });
    expect((await take(otherWorker)).id).toBe(runId);
  });

  it('does not use its attempts, however many times it is given back', async () => {
    const runId = await ready();
    for (let stops = 0; stops < 4; stops += 1) await worker.release(await take());

    await take();
    pass(LEASE_MS + 1);

    // Its worker died once, and that is the only attempt that counts.
    expect((await take(otherWorker)).id).toBe(runId);
    pass(LEASE_MS + 1);
    expect(await otherWorker.takeRun(LEASE)).toBeNull();
    expect(await db.runRow(runId)).toMatchObject({ state: 'failed', reason: 'worker_died' });
  });

  it('is false when another worker has it, and that run goes on', async () => {
    const runId = await ready();
    const lost = await take();
    pass(LEASE_MS + 1);
    const current = await take(otherWorker);

    expect(await worker.release(lost)).toBe(false);
    expect(await db.runRow(runId)).toMatchObject({ state: 'running', lease_id: current.leaseId });
  });

  it('is false for a run that already finished', async () => {
    const runId = await ready();
    const run = await take();
    await worker.finish(run, 'succeeded');

    expect(await worker.release(run)).toBe(false);
    expect(await db.runRow(runId)).toMatchObject({ state: 'succeeded' });
  });
});

describe('a full sync now', () => {
  it('creates a run of the system, that a worker takes', async () => {
    const target = await db.integration();

    await worker.requestSync(target);

    const [run, ...others] = await db.runsOf(target);
    expect(others).toEqual([]);
    expect(run).toMatchObject({
      tenant_id: target.tenantId,
      type: 'full',
      state: 'queued',
      accept_deletions: false,
      requested_by_type: 'system',
      created_at: NOW,
    });
    expect(await worker.takeRun(LEASE)).toMatchObject({ id: run?.id });
  });

  it.each(['queued', 'running'] as const)('creates nothing when one is %s', async (state) => {
    const target = await db.integration();
    const runId = await db.run(target, { state, createdAt: before(NOW, minutes(1)) });

    await worker.requestSync(target);

    expect((await db.runsOf(target)).map(({ id }) => id)).toEqual([runId]);
  });

  it('creates one just after another one finished', async () => {
    const target = await db.integration();
    await db.run(target, { state: 'succeeded', createdAt: NOW, finishedAt: NOW });

    await worker.requestSync(target);

    expect(await db.runsOf(target)).toHaveLength(2);
  });

  it('two workers at once create one', async () => {
    const target = await db.integration();

    await Promise.all([worker, otherWorker, worker].map((queue) => queue.requestSync(target)));

    expect(await db.runsOf(target)).toHaveLength(1);
  });

  it('creates nothing for an integration that is not there, or of another tenant', async () => {
    const target = await db.integration();
    const disconnected = await db.integration();
    await db.deleteIntegration(disconnected);

    await worker.requestSync(disconnected);
    await worker.requestSync({ ...target, tenantId: `t-${randomUUID()}` });

    const { rows } = await db.owner.query('select id from integration_run');
    expect(rows).toEqual([]);
  });
});

describe('the state of an integration', () => {
  const stateOf = async ({ integrationId }: SeededIntegration): Promise<unknown> => {
    const { rows } = await db.owner.query<Record<string, unknown>>(
      'select state, updated_at, version from integration where id = $1',
      [integrationId],
    );
    return rows[0];
  };

  it.each(['suspended', 'needs_attention', 'active'] as const)('changes to %s', async (state) => {
    const target = await db.integration({
      state: state === 'active' ? 'needs_attention' : 'active',
    });
    const other = await db.integration({ tenantId: target.tenantId, state: 'suspended' });

    await worker.setState(target, state);

    // Not the version: that one is of the mapping, for the page that edits it.
    expect(await stateOf(target)).toEqual({ state, updated_at: NOW, version: 1 });
    expect(await stateOf(other)).toMatchObject({ state: 'suspended' });
  });

  it('changes nothing of another tenant', async () => {
    const target = await db.integration();

    await worker.setState({ ...target, tenantId: `t-${randomUUID()}` }, 'suspended');

    expect(await stateOf(target)).toMatchObject({ state: 'active' });
  });
});
