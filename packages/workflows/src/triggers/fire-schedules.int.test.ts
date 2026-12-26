/**
 * Integration tests for task 9.4 of 006-workflow-engine-core (design D5): the schedules that are
 * due, as `tayzu_app`, with the real PostgreSQL. The scenarios are of "A schedule starts a
 * workflow" of `specs/workflows/spec.md`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { after, before, minutes } from '../engine/__fixtures__/engine-world.js';
import {
  DEATHS,
  DIED,
  dyingPool,
  heldPool,
  onSchedule,
  openTriggerWorld,
  startedBy,
  type TriggerWorld,
} from './__fixtures__/trigger-world.js';
import { fireSchedules } from './fire-schedules.js';

const WORKDAYS = '0 8 * * 1-5';
const HOURLY = '0 * * * *';
const MONDAY = new Date('2026-03-02T08:00:00.000Z');
const TUESDAY = new Date('2026-03-03T08:00:00.000Z');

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

const fire = (tenantId: string, at: Date, pool = world.db.app) =>
  fireSchedules(tenantId, { pool, now: () => at });

describe('9.4 the schedule', () => {
  it('The time comes: on Monday at 8:00 UTC one run starts, and not before', async () => {
    const tenantId = await world.tenant();
    const target = await world.publish(tenantId, [onSchedule('daily', WORKDAYS)], {
      nextAt: MONDAY,
    });
    await world.db.addVersion(target, 2, startedBy(onSchedule('daily', WORKDAYS)));

    expect(await fire(tenantId, before(MONDAY, 1))).toBe(0);
    expect(await world.runsOf(tenantId)).toEqual([]);
    expect(await world.nextAtOf(target)).toEqual([MONDAY]);

    expect(await fire(tenantId, MONDAY)).toBe(1);

    const runs = await world.runsOf(tenantId);
    expect(runs).toMatchObject([
      {
        workflow_id: target.workflowId,
        version: 2,
        trigger: 'daily',
        trigger_type: 'schedule',
        state: 'queued',
        launched_by_type: null,
        launched_by_id: null,
        chain: 0,
        event_seq: null,
        scheduled_for: MONDAY,
      },
    ]);
    expect(runs[0]?.trigger_output).toEqual({ scheduledFor: MONDAY.toISOString() });
    expect(await world.nextAtOf(target)).toEqual([TUESDAY]);

    expect(await fire(tenantId, MONDAY)).toBe(0);
    expect(await world.runsOf(tenantId)).toHaveLength(1);
  });

  it('The time comes, with two workers: one run starts', async () => {
    const tenantId = await world.tenant();
    const target = await world.publish(tenantId, [onSchedule('daily', WORKDAYS)], {
      nextAt: MONDAY,
    });
    const held = heldPool(world.db.app);

    const first = fire(tenantId, MONDAY, held.pool);
    await Promise.race([held.reached, first]);
    // The second one ends, or waits for what the first one did not save yet.
    const second = fire(tenantId, MONDAY);
    const blocked = vi.waitFor(async () => {
      expect(await world.isBlocked()).toBe(true);
    });
    await Promise.race([second, blocked]);
    held.open();

    expect((await Promise.all([first, second])).sort()).toEqual([0, 1]);
    await blocked.catch(() => undefined);
    expect(await world.runsOf(tenantId)).toHaveLength(1);
    expect(await world.nextAtOf(target)).toEqual([TUESDAY]);
  });

  it('After a stop: one run for the first time that it missed, and the next is at the next hour', async () => {
    const tenantId = await world.tenant();
    const missed = new Date('2026-03-02T04:00:00.000Z');
    const back = new Date('2026-03-02T10:20:00.000Z');
    const target = await world.publish(tenantId, [onSchedule('hourly', HOURLY)], {
      nextAt: missed,
    });

    expect(await fire(tenantId, back)).toBe(1);
    expect(await fire(tenantId, after(back, minutes(1)))).toBe(0);

    const runs = await world.runsOf(tenantId);
    expect(runs).toMatchObject([{ scheduled_for: missed }]);
    expect(runs[0]?.trigger_output).toEqual({ scheduledFor: missed.toISOString() });
    expect(await world.nextAtOf(target)).toEqual([new Date('2026-03-02T11:00:00.000Z')]);
  });

  it.each(DEATHS)('a worker that dies %s: one run, and the next time is right', async (death) => {
    const tenantId = await world.tenant();
    const target = await world.publish(tenantId, [onSchedule('daily', WORKDAYS)], {
      nextAt: MONDAY,
    });

    const dead = fire(tenantId, MONDAY, dyingPool(world.db.app, death));
    await expect(dead).rejects.toThrow(DIED);
    const isSaved = death === 'after the commit';
    expect(await world.runsOf(tenantId)).toHaveLength(isSaved ? 1 : 0);
    expect(await world.nextAtOf(target)).toEqual([isSaved ? TUESDAY : MONDAY]);

    await fire(tenantId, MONDAY);
    expect(await world.runsOf(tenantId)).toHaveLength(1);
    expect(await world.nextAtOf(target)).toEqual([TUESDAY]);
  });

  it('each trigger that is due starts its run, and one that is not published does not', async () => {
    const tenantId = await world.tenant();
    const target = await world.publish(
      tenantId,
      [
        onSchedule('daily', WORKDAYS),
        onSchedule('draft', WORKDAYS, false),
        onSchedule('hourly', HOURLY),
      ],
      { nextAt: MONDAY },
    );

    expect(await fire(tenantId, MONDAY)).toBe(2);

    const runs = await world.runsOf(tenantId);
    expect(runs.map(({ trigger }) => trigger)).toEqual(['daily', 'hourly']);
    expect(await world.nextAtOf(target)).toEqual([
      TUESDAY,
      MONDAY,
      new Date('2026-03-02T09:00:00.000Z'),
    ]);
  });

  it('with a full queue nothing changes, and it starts when there is room', async () => {
    const tenantId = await world.tenant();
    const target = await world.publish(tenantId, [onSchedule('daily', WORKDAYS)], {
      nextAt: MONDAY,
    });
    await world.fillQueue(tenantId);

    expect(await fire(tenantId, MONDAY)).toBe(0);
    expect(await world.runsOf(tenantId)).toEqual([]);
    expect(await world.nextAtOf(target)).toEqual([MONDAY]);

    await world.emptyQueue(tenantId);
    expect(await fire(tenantId, after(MONDAY, minutes(30)))).toBe(1);
    expect(await world.runsOf(tenantId)).toMatchObject([{ scheduled_for: MONDAY }]);
  });

  it('starts nothing of another tenant', async () => {
    const [tenantId, other] = [await world.tenant(), await world.tenant()];
    const options = { nextAt: MONDAY };
    await world.publish(tenantId, [onSchedule('daily', WORKDAYS)], options);
    const target = await world.publish(other, [onSchedule('daily', WORKDAYS)], options);

    expect(await fire(tenantId, MONDAY)).toBe(1);

    expect(await world.runsOf(other)).toEqual([]);
    expect(await world.nextAtOf(target)).toEqual([MONDAY]);
  });
});
