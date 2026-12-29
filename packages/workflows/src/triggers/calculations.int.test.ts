/**
 * Integration tests for task 4.5 of 011-catalog-advanced-properties (design D4): the turns that work
 * out the calculations of each organization. As `tayzu_app` and `tayzu_workflows`, with the real
 * services, the real PostgreSQL and the real jq.
 *
 * What one step stores is tested with the catalog. The tests of who has a turn, and for how long, give
 * a `refresh` of their own, so nothing is stored and every organization still has something to do.
 */
import { type Calculations, createCalculations } from '@tayzu/catalog/pipeline';
import { createJqRunner } from '@tayzu/expressions';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { after, type Clock, clockAt, minutes } from '../engine/__fixtures__/engine-world.js';
import { failingPool, openTriggerWorld, type TriggerWorld } from './__fixtures__/trigger-world.js';
import { createTriggers } from './triggers.js';

type Options = Parameters<typeof createTriggers>[0];
type Triggers = ReturnType<typeof createTriggers>;
type Outcome = Awaited<ReturnType<Calculations['refresh']>>['outcome'];

const NOT_READY = { problem: 'not_ready' };
const TITLE = { value: 'Api' };
const TURN_MS = 10_000;

let world: TriggerWorld;
let calculations: Calculations;
let clock: Clock;

beforeAll(async () => {
  world = await openTriggerWorld();
  calculations = createCalculations({ pool: world.db.app, now: () => clock.now() });
}, 120_000);

afterAll(async () => {
  await calculations.close();
  await world.close();
});

beforeEach(async () => {
  clock = clockAt(new Date());
  await world.db.empty();
  await world.forgetCalculations();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const triggersOf = (options: Partial<Options> = {}): Triggers =>
  createTriggers({
    pool: world.db.app,
    workerPool: world.db.workers[0],
    jqFactory: createJqRunner,
    calculations,
    now: () => clock.now(),
    ...options,
  });

function round(signal = new AbortController().signal) {
  const errors: unknown[] = [];
  const onError = (error: unknown): void => {
    errors.push(error);
  };
  return { errors, options: { signal, onError } };
}

/** Rounds until there is nothing more to do now, and none may fail. */
async function untilDone(triggers = triggersOf()): Promise<void> {
  for (let count = 0; count < 40; count += 1) {
    const { options, errors } = round();
    const hasMore = await triggers.refreshCalculations(options);
    expect(errors).toEqual([]);
    if (!hasMore) return;
  }
  throw new Error('the rounds do not end');
}

/** Steps that end like this, in order, and then like the last one. */
function stepsOf(...outcomes: readonly [Outcome, ...Outcome[]]) {
  const left = [...outcomes];
  const refresh = vi.fn<Calculations['refresh']>(() => {
    const outcome = (left.length > 1 ? left.shift() : left[0]) ?? 'idle';
    return Promise.resolve({ outcome, entities: 0, failed: 0 });
  });
  return { refresh, asked: () => refresh.mock.calls.map(([tenantId]) => tenantId) };
}

/** An organization with a calculation that nobody worked out. */
async function openTenant(): Promise<string> {
  const tenantId = await world.tenant();
  await world.calculation(tenantId);
  return tenantId;
}

describe('the values', () => {
  it('A value from an expression: it is there after the round, and again after a change', async () => {
    const tenants = [await openTenant(), await openTenant()];
    for (const tenantId of tenants) expect(await world.sizeOf(tenantId)).toEqual(NOT_READY);

    await untilDone();
    for (const tenantId of tenants) expect(await world.sizeOf(tenantId)).toEqual(TITLE);

    const [first = ''] = tenants;
    await world.change(first, {}, { blueprint: 'measured', identifier: 'two' });
    expect(await world.sizeOf(first, 'two')).toEqual(NOT_READY);
    await untilDone();
    expect(await world.sizeOf(first, 'two')).toEqual(TITLE);
  });

  it('an error of one organization is reported, and the others go on', async () => {
    const [first, broken, last] = [await openTenant(), await openTenant(), await openTenant()];
    const error = new Error('the database is down');
    const failing = createCalculations({ pool: failingPool(world.db.app, broken, error) });
    const { options, errors } = round();

    await triggersOf({ calculations: failing }).refreshCalculations(options);
    await failing.close();

    expect(errors).toEqual([error]);
    for (const tenantId of [first, last]) expect(await world.sizeOf(tenantId)).toEqual(TITLE);
    expect(await world.sizeOf(broken)).toEqual(NOT_READY);

    // The next round does what it could not.
    await untilDone();
    expect(await world.sizeOf(broken)).toEqual(TITLE);
  });
});

describe('who has a turn', () => {
  it('an organization with no calculation is never asked', async () => {
    const without = await world.tenant();
    const having = await openTenant();
    await world.change(without, { tier: 'silver' });
    const spy = stepsOf('idle');

    expect(await triggersOf({ calculations: spy }).refreshCalculations(round().options)).toBe(
      false,
    );

    expect(spy.asked()).toEqual([having]);
  });

  it('one where nothing changed is not asked until an hour later', async () => {
    const tenantId = await openTenant();
    await untilDone();
    const spy = stepsOf('idle');
    const triggers = triggersOf({ calculations: spy });

    await triggers.refreshCalculations(round().options);
    expect(spy.asked()).toEqual([]);

    clock.at = after(clock.at, minutes(61));
    await triggers.refreshCalculations(round().options);
    expect(spy.asked()).toEqual([tenantId]);
  });

  it('one that is being deleted has no turn, and one that was kept does', async () => {
    const [deleted, kept] = [await openTenant(), await openTenant()];
    await world.db.deletionMarker(deleted, 'pending');
    await world.db.deletionMarker(kept, 'cancelled');

    await untilDone();

    expect(await world.sizeOf(kept)).toEqual(TITLE);
    const spy = stepsOf('idle');
    clock.at = after(clock.at, minutes(61));
    await triggersOf({ calculations: spy }).refreshCalculations(round().options);
    expect(spy.asked()).toEqual([kept]);
  });

  it('the turns rotate: who had one goes to the end of the line', async () => {
    const tenants = [await world.tenant(), await world.tenant(), await world.tenant()].sort();
    const [first = '', second = '', last = ''] = tenants;
    for (const tenantId of [first, second]) await world.calculation(tenantId);
    const spy = stepsOf('idle');
    const triggers = triggersOf({ calculations: spy });

    await triggers.refreshCalculations(round().options);
    expect(spy.asked().sort()).toEqual([first, second]);
    const before = spy.asked();
    spy.refresh.mockClear();

    await world.calculation(last);
    await triggers.refreshCalculations(round().options);
    expect(spy.asked()).toEqual([last, ...before]);
  });

  it('a process that stops starts no turn', async () => {
    await openTenant();
    const spy = stepsOf('idle');
    const { options } = round(AbortSignal.abort());

    await triggersOf({ calculations: spy }).refreshCalculations(options);

    expect(spy.asked()).toEqual([]);
  });
});

describe('how long a turn is', () => {
  it('it goes on while the steps move, and all of them have the same 10 seconds', async () => {
    await openTenant();
    const spy = stepsOf('moved', 'moved', 'idle');
    const startedAt = performance.now();

    expect(await triggersOf({ calculations: spy }).refreshCalculations(round().options)).toBe(
      false,
    );

    const ends = spy.refresh.mock.calls.map(([, options]) => options?.endBy ?? 0);
    expect(ends).toHaveLength(3);
    expect(new Set(ends).size).toBe(1);
    const [endBy = 0] = ends;
    expect(endBy).toBeGreaterThanOrEqual(startedAt + TURN_MS);
    expect(endBy).toBeLessThanOrEqual(performance.now() + TURN_MS);
  });

  it.each(['lost', 'late'] as const)(
    'a step that is %s ends the turn, and the others have theirs',
    async (outcome) => {
      const tenants = [await openTenant(), await openTenant()];
      const spy = stepsOf(outcome);

      await triggersOf({ calculations: spy }).refreshCalculations(round().options);

      expect(spy.asked().sort()).toEqual(tenants.sort());
    },
  );

  it('it ends after 10 seconds, and there can be more', async () => {
    const tenants = [await openTenant(), await openTenant()];
    const real = performance.now.bind(performance);
    let passed = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => real() + passed);
    const spy = stepsOf('moved');
    spy.refresh.mockImplementation(() => {
      passed += 4_000;
      return Promise.resolve({ outcome: 'moved', entities: 200, failed: 0 });
    });

    expect(await triggersOf({ calculations: spy }).refreshCalculations(round().options)).toBe(true);

    // At 0, 4 and 8 seconds of each one.
    const asked = spy.asked();
    for (const tenantId of tenants) {
      expect(asked.filter((each) => each === tenantId)).toHaveLength(3);
    }
  });
});
