/**
 * Task 4.4 of 004-integrations-sdk-core: the hourly runs and the cleaning (design D6, D7
 * and D10; spec `integrations`, "A full sync makes the catalog match the source"; spec
 * `org-deletion-and-data-retention`, "An old event").
 *
 * The file has a private database: both functions act on every tenant.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  after,
  before,
  type Clock,
  clockAt,
  days,
  hours,
  minutes,
  openQueueDatabase,
  type QueueDatabase,
  type RunRow,
  type SeededIntegration,
} from './__fixtures__/queue-database.js';
import { createQueue } from './queue.js';

const HOUR = hours(1);
const MAX_SPREAD = minutes(10);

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

function startAt(at: Date): void {
  clock = clockAt(at);
  worker = createQueue({ pool: db.workers[0], now: clock.now });
  otherWorker = createQueue({ pool: db.workers[1], now: clock.now });
}

beforeEach(async () => {
  await db.empty();
});

describe('4.4 the hourly runs', () => {
  const NOW = new Date('2026-03-02T10:00:00.000Z');
  /** Past the hour and the largest spread. */
  const DUE = before(NOW, HOUR + MAX_SPREAD);

  beforeEach(() => {
    startAt(NOW);
  });

  const finishedRun = (target: SeededIntegration, createdAt: Date): Promise<string> =>
    db.run(target, { state: 'succeeded', createdAt, finishedAt: after(createdAt, minutes(1)) });

  const waitingRuns = async (target: SeededIntegration): Promise<RunRow[]> =>
    (await db.runsOf(target)).filter(({ state }) => state === 'queued');

  /** When a worker can take it: the spread may be in either column. */
  const readyAt = (run: RunRow): number =>
    Math.max(run.created_at.getTime(), run.not_before.getTime());

  it('creates a full run, requested by the system, that a worker can take', async () => {
    const target = await db.integration();
    await finishedRun(target, DUE);

    await worker.requestHourly();

    const [run, ...others] = await waitingRuns(target);
    expect(others).toEqual([]);
    expect(run).toMatchObject({
      tenant_id: target.tenantId,
      type: 'full',
      requested_by_type: 'system',
      accept_deletions: false,
      attempts: 0,
    });
    clock.at = after(NOW, MAX_SPREAD);
    expect((await worker.takeRun({ leaseMs: minutes(2) }))?.id).toBe(run?.id);
  });

  it('creates the run of an integration that has none, within the spread', async () => {
    const target = await db.integration();

    for (let minute = 0; minute <= 10; minute += 1) {
      clock.at = after(NOW, minutes(minute));
      await worker.requestHourly();
    }

    const runs = await waitingRuns(target);
    expect(runs).toHaveLength(1);
    expect(runs.map(readyAt)[0]).toBeLessThanOrEqual(NOW.getTime() + MAX_SPREAD);
  });

  it('creates none within the hour of the last run', async () => {
    const target = await db.integration();
    await finishedRun(target, before(NOW, hours(3)));
    await finishedRun(target, before(NOW, HOUR - minutes(1)));

    await worker.requestHourly();

    expect(await waitingRuns(target)).toEqual([]);
  });

  it.each(['queued', 'running'] as const)('creates none while one is %s', async (state) => {
    const target = await db.integration();
    await db.run(target, { state, createdAt: before(NOW, hours(3)) });

    await worker.requestHourly();

    expect(await db.runsOf(target)).toHaveLength(1);
  });

  it.each(['suspended', 'needs_attention'] as const)(
    'creates none for an integration that is %s',
    async (state) => {
      const target = await db.integration({ state });
      await finishedRun(target, DUE);

      await worker.requestHourly();

      expect(await waitingRuns(target)).toEqual([]);
    },
  );

  it('creates none for an organization that is being deleted, and one for the others', async () => {
    const deleted = await db.integration();
    await finishedRun(deleted, DUE);
    await db.deletionMarker(deleted.tenantId, 'pending');
    const other = await db.integration();
    await finishedRun(other, DUE);

    await worker.requestHourly();

    expect(await waitingRuns(deleted)).toEqual([]);
    expect(await waitingRuns(other)).toHaveLength(1);
  });

  it('two workers at once create one', async () => {
    const targets = await Promise.all(Array.from({ length: 10 }, () => db.integration()));
    await Promise.all(targets.map((target) => finishedRun(target, DUE)));

    await Promise.all([
      worker.requestHourly(),
      otherWorker.requestHourly(),
      worker.requestHourly(),
      otherWorker.requestHourly(),
    ]);

    for (const target of targets) expect(await waitingRuns(target)).toHaveLength(1);
  });

  it('spreads them over at most 10 minutes, with the same wait for an integration each time', async () => {
    const targets = await Promise.all(Array.from({ length: 24 }, () => db.integration()));

    /** The minutes past the hour of each integration, with a worker that looks every minute. */
    const waitsFrom = async (last: Date): Promise<number[]> => {
      await db.owner.query('delete from integration_run');
      await Promise.all(targets.map((target) => finishedRun(target, last)));
      startAt(after(last, HOUR - minutes(1)));
      for (let minute = 0; minute <= 11; minute += 1) {
        await worker.requestHourly();
        clock.at = after(clock.at, minutes(1));
      }
      return Promise.all(
        targets.map(async (target) => {
          const [run, ...others] = await waitingRuns(target);
          if (run === undefined || others.length > 0) throw new Error('not exactly one run');
          return (readyAt(run) - last.getTime() - HOUR) / minutes(1);
        }),
      );
    };

    const waits = await waitsFrom(NOW);

    expect(Math.min(...waits)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...waits)).toBeLessThanOrEqual(10);
    expect(new Set(waits).size, 'different waits').toBeGreaterThan(3);
    expect(await waitsFrom(after(NOW, hours(7))), 'the same waits later').toEqual(waits);
  });
});

describe('4.4 the cleaning', () => {
  /** Fixed, and the real time: the database only lets the worker delete a run by its own clock. */
  const NOW = new Date();

  beforeEach(() => {
    startAt(NOW);
  });

  const eventOf = (externalId: string, age: number, processed = false): Promise<string> => {
    const receivedAt = before(NOW, age);
    return db.event(
      externalId,
      processed ? { receivedAt, processedAt: receivedAt } : { receivedAt },
    );
  };

  const eventsLeft = async (): Promise<string[]> => {
    const { rows } = await db.owner.query<{ id: string }>('select id from integration_event');
    return rows.map(({ id }) => id).sort();
  };

  it('An old event: an event of 8 days ago and a run of 31 days ago are gone', async () => {
    const target = await db.integration();
    await eventOf(target.externalId, days(8));
    await eventOf(target.externalId, days(8), true);
    await db.run(target, {
      state: 'succeeded',
      createdAt: before(NOW, days(31)),
      finishedAt: before(NOW, days(31)),
    });

    await worker.clean();

    expect(await eventsLeft()).toEqual([]);
    expect(await db.runsOf(target)).toEqual([]);
  });

  it('keeps an event for its 7 days, also a processed one', async () => {
    const { externalId } = await db.integration();
    const kept = [
      await eventOf(externalId, days(7) - minutes(1)),
      await eventOf(externalId, days(7) - minutes(1), true),
      await eventOf(externalId, 0),
    ];

    await worker.clean();

    expect(await eventsLeft()).toEqual(kept.sort());
  });

  it('drops the events of an installation that no integration has, after an hour', async () => {
    const connected = await db.integration();
    const unknown = `installation-${randomUUID()}`;
    await eventOf(unknown, HOUR + minutes(1));
    const kept = [
      await eventOf(unknown, HOUR - minutes(1)),
      await eventOf(connected.externalId, HOUR + minutes(1)),
    ];

    await worker.clean();

    expect(await eventsLeft()).toEqual(kept.sort());
  });

  it('keeps a run that finished less than 30 days ago, and one that is active', async () => {
    const target = await db.integration();
    const recent = await db.run(target, {
      state: 'failed',
      createdAt: before(NOW, days(31)),
      finishedAt: before(NOW, days(30) - minutes(1)),
    });
    const active = await db.run(target, { state: 'running', createdAt: before(NOW, days(31)) });

    await worker.clean();

    expect((await db.runsOf(target)).map(({ id }) => id).sort()).toEqual([recent, active].sort());
  });
});
