/**
 * Integration tests for section 9 of 006-workflow-engine-core (design D5): the turns of the triggers
 * across tenants. `tayzu_workflows` finds who has something to do, and `tayzu_app` does it.
 */
import { createJqRunner } from '@tayzu/expressions';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  failingPool,
  NO_CALCULATIONS,
  onEvent,
  onSchedule,
  openTriggerWorld,
  type TriggerWorld,
} from './__fixtures__/trigger-world.js';
import { createTriggers } from './triggers.js';

type Options = Parameters<typeof createTriggers>[0];
type Triggers = ReturnType<typeof createTriggers>;
type Round = Parameters<Triggers['readEvents']>[0];
type Read = Parameters<NonNullable<Round['onRead']>>[1];

const DAILY = '0 8 * * *';
const DUE = new Date('2026-03-02T08:00:00.000Z');
const LATER = new Date('2026-03-03T08:00:00.000Z');

let world: TriggerWorld;

beforeAll(async () => {
  world = await openTriggerWorld();
}, 120_000);

afterAll(async () => {
  await world.close();
});

beforeEach(async () => {
  await world.db.empty();
});

const triggersOf = (options: Partial<Options> = {}): Triggers =>
  createTriggers({
    pool: world.db.app,
    workerPool: world.db.workers[0],
    jqFactory: createJqRunner,
    calculations: NO_CALCULATIONS,
    now: () => new Date(),
    ...options,
  });

function round(signal = new AbortController().signal) {
  const errors: unknown[] = [];
  const reads: (readonly [tenantId: string, result: Read])[] = [];
  return {
    errors,
    /** The tenants whose turn read something, in no order. */
    tenants: () =>
      reads
        .filter(([, { outcome }]) => outcome === 'read')
        .map(([tenantId]) => tenantId)
        .sort(),
    options: {
      signal,
      onError: (error: unknown) => {
        errors.push(error);
      },
      onRead: (tenantId: string, result: Read) => {
        reads.push([tenantId, result]);
      },
    },
  };
}

/** A tenant with a change to read, and a schedule that is due. */
async function busyTenant(changes = 1): Promise<string> {
  const tenantId = await world.tenant();
  await world.publish(tenantId, [onEvent('changed'), onSchedule('daily', DAILY)], { nextAt: DUE });
  await world.seedChanges(tenantId, { count: changes });
  return tenantId;
}

const startedIn = async (tenantId: string): Promise<string[]> =>
  (await world.runsOf(tenantId)).map(({ trigger }) => trigger).sort();

describe('the turns of the triggers', () => {
  it('each tenant with changes has one turn in a round, until there is nothing to read', async () => {
    const [many, few] = [await busyTenant(60), await busyTenant()];
    const without = await world.tenant();
    const draft = await world.tenant();
    await world.publish(draft, [onEvent('changed', { published: false })]);
    await world.change(draft, { tier: 'silver' });
    const triggers = triggersOf();

    const first = round();
    expect(await triggers.readEvents(first.options)).toBe(true);
    expect(first.tenants()).toEqual([many, few].sort());
    expect(await startedIn(few)).toEqual(['changed']);

    const second = round();
    expect(await triggers.readEvents(second.options)).toBe(true);
    expect(second.tenants()).toEqual([many]);
    expect(await startedIn(many)).toHaveLength(60);

    const third = round();
    expect(await triggers.readEvents(third.options)).toBe(false);
    expect(third.tenants()).toEqual([]);

    expect([first, second, third].flatMap(({ errors }) => errors)).toEqual([]);
    for (const tenantId of [without, draft]) expect(await world.runsOf(tenantId)).toEqual([]);
  });

  it('a queue that is full has nothing to read', async () => {
    const tenantId = await busyTenant();
    await world.fillQueue(tenantId);
    const { options, errors } = round();

    expect(await triggersOf().readEvents(options)).toBe(false);

    expect(errors).toEqual([]);
    expect(await world.runsOf(tenantId)).toEqual([]);
  });

  it('fires the schedules whose time came, of every tenant', async () => {
    const due = [await busyTenant(), await busyTenant()];
    const waiting = await world.tenant();
    const target = await world.publish(waiting, [onSchedule('daily', DAILY)], { nextAt: LATER });
    const { options, errors } = round();

    await triggersOf({ now: () => DUE }).fireSchedules(options);

    expect(errors).toEqual([]);
    for (const tenantId of due) expect(await startedIn(tenantId)).toEqual(['daily']);
    expect(await world.runsOf(waiting)).toEqual([]);
    expect(await world.nextAtOf(target)).toEqual([LATER]);
  });

  it('an organization that is being deleted starts nothing, and one that was kept does', async () => {
    const [deleted, kept] = [await busyTenant(), await busyTenant()];
    await world.db.deletionMarker(deleted, 'pending');
    await world.db.deletionMarker(kept, 'cancelled');
    const triggers = triggersOf();
    const { options, errors, tenants } = round();

    await triggers.readEvents(options);
    await triggers.fireSchedules(options);

    expect(errors).toEqual([]);
    expect(tenants()).toEqual([kept]);
    expect(await startedIn(kept)).toEqual(['changed', 'daily']);
    expect(await world.runsOf(deleted)).toEqual([]);
    expect(await world.cursorOf(deleted)).toBeUndefined();
  });

  it('an error of one tenant is reported, and the others continue', async () => {
    const [first, broken, last] = [await busyTenant(), await busyTenant(), await busyTenant()];
    const error = new Error('the database is down');
    const triggers = triggersOf({ pool: failingPool(world.db.app, broken, error) });

    const events = round();
    expect(await triggers.readEvents(events.options)).toBe(true);
    expect(events.errors).toEqual([error]);
    expect(events.tenants()).toEqual([first, last].sort());

    const schedules = round();
    await triggers.fireSchedules(schedules.options);
    expect(schedules.errors).toEqual([error]);

    for (const tenantId of [first, last]) {
      expect(await startedIn(tenantId)).toEqual(['changed', 'daily']);
    }
    expect(await world.runsOf(broken)).toEqual([]);

    // The next round reads what it could not.
    await triggersOf().readEvents(round().options);
    expect(await startedIn(broken)).toEqual(['changed']);
  });

  it('a process that stops starts no turn', async () => {
    const tenantId = await busyTenant();
    const triggers = triggersOf();
    const { options } = round(AbortSignal.abort());

    await triggers.readEvents(options).catch(() => undefined);
    await triggers.fireSchedules(options).catch(() => undefined);

    expect(await world.runsOf(tenantId)).toEqual([]);
  });
});
