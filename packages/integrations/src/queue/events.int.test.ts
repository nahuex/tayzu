/**
 * Tasks 4.1 and 4.2 of 004-integrations-sdk-core, for the live events: a batch of one
 * installation at a time, the oldest first, and five attempts (design D6 and D7; spec
 * `integrations`, "The same delivery twice" and "An organization that is being deleted").
 *
 * The file has a private database, so an event that is taken is always one of its own.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  after,
  before,
  type Clock,
  clockAt,
  days,
  type EventRow,
  minutes,
  openQueueDatabase,
  type QueueDatabase,
} from './__fixtures__/queue-database.js';
import { createQueue, type EventBatch, type TakenEvent } from './queue.js';

const NOW = new Date('2026-03-02T10:00:00.000Z');
const LEASE_MS = minutes(2);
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

const received = (externalId: string, minutesAgo: number): Promise<string> =>
  db.event(externalId, { receivedAt: before(NOW, minutes(minutesAgo)) });

async function take(queue = worker, options = BATCH): Promise<EventBatch> {
  const batch = await queue.takeEvents(options);
  if (batch === null) throw new Error('no event was taken');
  return batch;
}

async function takeOne(): Promise<TakenEvent> {
  const { events } = await take();
  const [event] = events;
  if (event === undefined || events.length !== 1) throw new Error('not exactly one event');
  return event;
}

async function row(id: string): Promise<EventRow> {
  const found = await db.eventRow(id);
  if (found === undefined) throw new Error('the event does not exist');
  return found;
}

const ids = (batch: EventBatch): string[] => batch.events.map(({ id }) => id);

const loseTheLease = (): void => {
  clock.at = after(clock.at, LEASE_MS + 1);
};

describe('taking a batch of events', () => {
  it('takes the events of one installation, the oldest first, up to the limit', async () => {
    const target = await db.integration();
    const third = await received(target.externalId, 1);
    const first = await received(target.externalId, 9);
    const second = await received(target.externalId, 5);

    const batch = await take(worker, { ...BATCH, limit: 2 });

    expect(batch).toMatchObject({
      tenantId: target.tenantId,
      integrationId: target.integrationId,
      externalId: target.externalId,
    });
    expect(ids(batch)).toEqual([first, second]);
    expect(batch.events[0]).toMatchObject({
      type: 'pull_request',
      action: 'opened',
      object: { number: 7 },
      attempts: 1,
    });
    expect((await row(third)).attempts).toBe(0);
  });

  it('answers null when no event waits', async () => {
    const { externalId } = await db.integration();
    await db.event(externalId, { receivedAt: before(NOW, minutes(5)), processedAt: NOW });

    expect(await worker.takeEvents(BATCH)).toBeNull();
  });

  it('never mixes installations, and starts with the one that waits longest', async () => {
    const late = await db.integration();
    const early = await db.integration();
    const lateEvent = await received(late.externalId, 3);
    const earlyEvents = [await received(early.externalId, 8), await received(early.externalId, 1)];

    expect(ids(await take())).toEqual(earlyEvents);
    expect(ids(await take())).toEqual([lateEvent]);
  });

  it('leaves the rest of an installation while a worker holds a batch of it', async () => {
    const busy = await db.integration();
    const other = await db.integration();
    await received(busy.externalId, 9);
    const rest = await received(busy.externalId, 8);
    const otherEvent = await received(other.externalId, 1);
    const one = { ...BATCH, limit: 1 };

    const held = await take(worker, one);
    expect(ids(await take(otherWorker, one))).toEqual([otherEvent]);
    expect(await otherWorker.takeEvents(one)).toBeNull();

    for (const event of held.events) expect(await worker.finishEvent(event)).toBe(true);
    expect(ids(await take(otherWorker, one))).toEqual([rest]);
  });

  it('two workers at once never hold two batches of one installation', async () => {
    for (let round = 0; round < 10; round += 1) {
      const { externalId } = await db.integration();
      for (const minutesAgo of [4, 3, 2, 1]) await received(externalId, minutesAgo);

      const answers = await Promise.all(
        Array.from({ length: 6 }, (_, index) =>
          (index % 2 === 0 ? worker : otherWorker).takeEvents({ ...BATCH, limit: 2 }),
        ),
      );

      const batches = answers.filter((batch) => batch !== null);
      expect(batches.map((batch) => batch.events.length)).toEqual([2]);
      await db.empty();
    }
  });

  it('a lost lease continues with another worker', async () => {
    const { externalId } = await db.integration();
    const id = await received(externalId, 1);
    const lost = await takeOne();

    expect(await otherWorker.takeEvents(BATCH), 'the lease is still held').toBeNull();

    loseTheLease();
    const batch = await take(otherWorker);

    expect(ids(batch)).toEqual([id]);
    expect(batch.events[0]?.attempts).toBe(2);
    expect(await worker.finishEvent(lost)).toBe(false);
    expect(await worker.retryEvent(lost)).toBe('lost');
    expect((await row(id)).processed_at).toBeNull();
  });

  it('An organization that is being deleted: its events are not taken', async () => {
    const { tenantId, externalId } = await db.integration();
    const id = await received(externalId, 1);
    await db.deletionMarker(tenantId, 'pending');

    expect(await worker.takeEvents(BATCH)).toBeNull();
    expect(await row(id)).toMatchObject({ attempts: 0, processed_at: null });
  });

  it('does not take the events of an installation that no integration has', async () => {
    await received(`installation-${randomUUID()}`, 1);

    expect(await worker.takeEvents(BATCH)).toBeNull();
  });
});

describe('the turns of the tenants (design D7, Q15)', () => {
  it('a tenant with many old events does not take the turn of another one', async () => {
    const busy = await db.integration();
    const other = await db.integration();
    await Promise.all(
      Array.from({ length: 120 }, (_, index) => received(busy.externalId, 200 - index)),
    );
    const otherEvent = await received(other.externalId, 1);
    const options = { ...BATCH, limit: 50 };

    const first = await take(worker, options);
    expect(first).toMatchObject({ tenantId: busy.tenantId });
    expect(first.events).toHaveLength(50);
    for (const event of first.events) await worker.finishEvent(event);

    expect(ids(await take(worker, options))).toEqual([otherEvent]);
    const third = await take(worker, options);
    expect(third).toMatchObject({ tenantId: busy.tenantId });
    expect(third.events).toHaveLength(50);
  });

  it('the turn is of the tenant, not of each of its installations', async () => {
    const busy = await db.integration();
    const second = await db.integration({ tenantId: busy.tenantId });
    const other = await db.integration();
    const busyEvent = await received(busy.externalId, 9);
    const secondEvent = await received(second.externalId, 8);
    const otherEvent = await received(other.externalId, 1);

    const order = [ids(await take()), ids(await take()), ids(await take())];

    expect(order).toEqual([[busyEvent], [otherEvent], [secondEvent]]);
  });

  it('the turns of the events are not those of the runs', async () => {
    const busy = await db.integration();
    const other = await db.integration();
    const one = { ...BATCH, limit: 1 };
    for (const minutesAgo of [9, 8]) await received(busy.externalId, minutesAgo);
    await received(other.externalId, 1);
    await db.run(busy, { createdAt: before(NOW, minutes(9)) });
    await db.run(other, { createdAt: before(NOW, minutes(1)) });

    const batch = await take(worker, one);
    expect(batch.tenantId).toBe(busy.tenantId);
    for (const event of batch.events) await worker.finishEvent(event);

    expect(await worker.takeRun({ leaseMs: LEASE_MS })).toMatchObject({ tenantId: busy.tenantId });
    expect((await take(worker, one)).tenantId).toBe(other.tenantId);
  });
});

describe('ending an event', () => {
  it('The same delivery twice: a processed event stays stored and is not taken again', async () => {
    const { externalId } = await db.integration();
    const id = await received(externalId, 1);

    expect(await worker.finishEvent(await takeOne())).toBe(true);

    expect((await row(id)).processed_at).toEqual(NOW);
    clock.at = after(NOW, days(1));
    expect(await worker.takeEvents(BATCH)).toBeNull();
  });

  it('an event that fails waits longer each time, and is given up after 5 attempts', async () => {
    const { externalId } = await db.integration();
    const id = await received(externalId, 1);
    let previousWait = 0;

    for (const attempts of [1, 2, 3, 4]) {
      const event = await takeOne();
      expect(event.attempts).toBe(attempts);
      expect(await worker.retryEvent(event)).toBe('waiting');

      const { not_before: notBefore, processed_at: processedAt } = await row(id);
      const wait = notBefore.getTime() - clock.at.getTime();
      expect(processedAt).toBeNull();
      expect(wait, `the wait after attempt ${String(attempts)}`).toBeGreaterThan(previousWait);
      previousWait = wait;

      clock.at = before(notBefore, 1);
      expect(await worker.takeEvents(BATCH), 'before its time').toBeNull();
      clock.at = after(notBefore, 1);
    }

    const last = await takeOne();
    expect(last.attempts).toBe(5);
    expect(await worker.retryEvent(last)).toBe('given_up');

    expect((await row(id)).processed_at).toEqual(clock.at);
    clock.at = after(clock.at, days(1));
    expect(await worker.takeEvents(BATCH)).toBeNull();
  });

  it('an event that is postponed waits until that time, and spends no attempt', async () => {
    const { externalId } = await db.integration();
    const id = await received(externalId, 1);
    const until = after(NOW, minutes(50));

    // More times than the attempts that an event has.
    for (let times = 0; times < 6; times += 1) {
      const event = await takeOne();
      expect(event.attempts).toBe(1);
      expect(await worker.postponeEvent(event, until)).toBe(true);
      expect(await row(id)).toMatchObject({ attempts: 0, not_before: until, processed_at: null });
      if (times < 5) {
        clock.at = before(until, 1);
        expect(await worker.takeEvents(BATCH), 'before its time').toBeNull();
        await db.owner.query('update integration_event set not_before = $1', [NOW]);
      }
    }

    // It has no lease, so another worker does not wait for one to end.
    clock.at = until;
    expect(ids(await take(otherWorker))).toEqual([id]);
  });

  it('postponing keeps the attempts that failed before', async () => {
    const { externalId } = await db.integration();
    const id = await received(externalId, 1);
    await worker.retryEvent(await takeOne());
    clock.at = after(NOW, minutes(40));

    await worker.postponeEvent(await takeOne(), after(clock.at, minutes(1)));

    expect((await row(id)).attempts).toBe(1);
  });

  it('does not postpone an event whose lease was lost, or that ended', async () => {
    const { externalId } = await db.integration();
    const id = await received(externalId, 1);
    const lost = await takeOne();
    loseTheLease();
    const [current] = (await take(otherWorker)).events;
    const stored = await row(id);

    expect(await worker.postponeEvent(lost, after(NOW, minutes(50)))).toBe(false);
    expect(await row(id)).toEqual(stored);

    if (current === undefined) throw new Error('no event was taken');
    expect(await otherWorker.finishEvent(current)).toBe(true);
    expect(await otherWorker.postponeEvent(current, after(NOW, minutes(50)))).toBe(false);
    expect((await row(id)).processed_at).toEqual(clock.at);
  });

  it('an event whose worker died 5 times is not taken again', async () => {
    const { externalId } = await db.integration();
    await received(externalId, 1);
    for (const attempts of [1, 2, 3, 4, 5]) {
      expect((await takeOne()).attempts).toBe(attempts);
      loseTheLease();
    }

    expect(await worker.takeEvents(BATCH)).toBeNull();
  });
});
