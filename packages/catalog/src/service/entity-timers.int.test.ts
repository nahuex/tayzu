/**
 * Task 3.2 of 060-catalog-timer-and-page-properties (design D2, D9; spec catalog-core, "A timer ends
 * once"): what a write keeps of the timers of an entity. How they end is in `timers.int.test.ts`.
 */
import type { TelemetryTestHarness } from '@tayzu/observability';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { expectCatalogErrorCode } from './__fixtures__/blueprint-test-helpers.js';
import { registration } from './__fixtures__/registered-harness.js';
import { sumDataPoints } from './__fixtures__/telemetry-assertions.js';
import {
  DAY,
  fromNow,
  HOUR,
  inTheEast,
  openTimersWorld,
  PROPERTIES,
  type TimerRow,
  type TimersWorld,
} from './__fixtures__/timer-helpers.js';

let world: TimersWorld;
let harness: TelemetryTestHarness;

beforeAll(async () => {
  if ('error' in registration) throw registration.error;
  ({ harness } = registration);
  world = await openTimersWorld();
}, 60_000);

beforeEach(async () => {
  await harness.reset();
});

afterAll(async () => {
  await world.end();
}, 60_000);

const row = (property: string, endsAt: Date | null, setSeq: string, entity = 'api'): TimerRow => ({
  entity,
  property,
  ends_at: endsAt,
  set_seq: setSeq,
});

/** The points of the counter. */
async function counted() {
  await harness.forceFlush();
  return sumDataPoints(harness.metricExporter, 'tayzu.catalog.timers');
}
const TOO_OLD = { attributes: { 'tayzu.catalog.timers.outcome': 'too_old' }, value: 1 };

const ignoredOf = (entity: object): unknown =>
  'ignoredTimers' in entity ? entity.ignoredTimers : undefined;

describe('a write keeps the timers (3.2)', () => {
  it('create keeps each one, with the change that set it', async () => {
    const tenant = await world.tenant();
    const [trial, access] = [fromNow(DAY), fromNow(2 * DAY)];

    await world.entities.create(tenant.admin, {
      blueprint: 'service',
      identifier: 'api',
      title: 'API',
      spec: { properties: { trial: trial.toISOString(), access: inTheEast(access) } },
    });

    const { seq } = await tenant.lastEvent('api');
    expect(await tenant.timers()).toEqual([row('access', access, seq), row('trial', trial, seq)]);
  });

  it('an upsert that creates keeps it, and a date that is not a timer is not kept', async () => {
    const tenant = await world.tenant();
    const trial = fromNow(DAY);

    const seq = await tenant.put('api', {
      trial: trial.toISOString(),
      releasedAt: fromNow(DAY).toISOString(),
    });

    expect(await tenant.timers()).toEqual([row('trial', trial, seq)]);
  });

  it.each(['replace', 'merge'] as const)(
    'The date changes: another value starts that one again, by %s',
    async (mode) => {
      const tenant = await world.tenant();
      const [trial, access, later] = [fromNow(HOUR), fromNow(HOUR), fromNow(DAY)];
      const first = await tenant.put('api', {
        trial: trial.toISOString(),
        access: access.toISOString(),
      });

      const second = await tenant.put(
        'api',
        {
          trial: later.toISOString(),
          ...(mode === 'replace' && { access: access.toISOString() }),
        },
        { mode },
      );

      expect(second).not.toBe(first);
      expect(await tenant.timers()).toEqual([
        row('access', access, first),
        row('trial', later, second),
      ]);
    },
  );

  it('the same value again does nothing, also with another title or another offset', async () => {
    const tenant = await world.tenant();
    const trial = fromNow(DAY);
    const first = await tenant.put('api', { trial: trial.toISOString() });
    const expected = [row('trial', trial, first)];

    const second = await tenant.put('api', { trial: trial.toISOString() }, { title: 'Other' });
    expect(second).not.toBe(first);
    expect(await tenant.timers()).toEqual(expected);

    const third = await tenant.put('api', { trial: inTheEast(trial) }, { title: 'Other' });
    expect(third).not.toBe(second);
    expect(await tenant.timers()).toEqual(expected);
  });

  it('no value takes it out: a merge with null, and a replace without it', async () => {
    const tenant = await world.tenant();
    const date = fromNow(DAY);
    const both = { trial: date.toISOString(), access: date.toISOString() };
    const seq = await tenant.put('api', both);

    await tenant.put('api', { trial: null }, { mode: 'merge' });
    expect(await tenant.timers()).toEqual([row('access', date, seq)]);

    await tenant.put('api', {});
    expect(await tenant.timers()).toEqual([]);
  });

  it('an entity that is deleted takes its timers with it, and no other', async () => {
    const tenant = await world.tenant();
    const date = fromNow(DAY);
    await tenant.put('api', { trial: date.toISOString() });
    const seq = await tenant.put('web', { trial: date.toISOString() });

    await tenant.remove('api');

    expect(await tenant.timers()).toEqual([row('trial', date, seq, 'web')]);
  });

  it('the status of an entity leaves them as they are', async () => {
    const tenant = await world.tenant();
    const date = fromNow(DAY);
    const seq = await tenant.put('api', { trial: date.toISOString() });

    await tenant.writeStatus('api');

    expect((await tenant.lastEvent('api')).action).toBe('status_updated');
    expect(await tenant.timers()).toEqual([row('trial', date, seq)]);
  });

  it('a write that fails changes nothing', async () => {
    const tenant = await world.tenant();
    const date = fromNow(DAY);
    const seq = await tenant.put('api', { trial: date.toISOString() });
    const change = { trial: fromNow(2 * DAY).toISOString(), access: date.toISOString() };

    await expectCatalogErrorCode(
      tenant.put('api', change, { expectedVersion: 7 }),
      'CATALOG_VERSION_CONFLICT',
    );
    await expectCatalogErrorCode(
      tenant.put('api', change, {
        spec: { properties: change, relations: { dependsOn: ['nobody'] } },
      }),
      'CATALOG_REFERENCE_VIOLATION',
    );

    expect(await tenant.timers()).toEqual([row('trial', date, seq)]);
  });
});

describe('a save of the blueprint (3.2)', () => {
  const WITHOUT_TRIAL = Object.fromEntries(
    Object.entries(PROPERTIES).filter(([name]) => name !== 'trial'),
  );

  it('that takes the property out leaves nothing of it', async () => {
    const tenant = await world.tenant();
    const date = fromNow(DAY);
    const seq = await tenant.put('api', { trial: date.toISOString(), access: date.toISOString() });

    // An entity with a value is in the way, and keeps its timer.
    await expectCatalogErrorCode(
      tenant.setProperties(WITHOUT_TRIAL),
      'CATALOG_SCHEMA_INCOMPATIBLE',
    );
    expect(await tenant.timers()).toHaveLength(2);

    await tenant.put('api', { trial: null }, { mode: 'merge' });
    await tenant.setProperties(WITHOUT_TRIAL);
    expect(await tenant.timers()).toEqual([row('access', date, seq)]);
  });

  it('that makes it a date takes its timers out, and leaves the others', async () => {
    const tenant = await world.tenant();
    const date = fromNow(DAY);
    const seq = await tenant.put('api', { trial: date.toISOString(), access: date.toISOString() });

    await tenant.setProperties({ ...PROPERTIES, trial: PROPERTIES['releasedAt'] });

    expect(await tenant.timers()).toEqual([row('access', date, seq)]);
  });
});

describe('A date in the past (3.2)', () => {
  it.each([1, 23])('of %i hours ago is kept, and ends in the next turn', async (hours) => {
    const tenant = await world.tenant();
    const date = fromNow(-hours * HOUR);

    const seq = await tenant.put('api', { trial: date.toISOString() });

    expect(await tenant.timers()).toEqual([row('trial', date, seq)]);
    expect(ignoredOf(await tenant.get('api'))).toBeUndefined();
    expect(await counted()).toEqual([]);
  });

  it.each([25, 48])('of %i hours ago is kept without its date, and counted', async (hours) => {
    const tenant = await world.tenant();
    const date = fromNow(-hours * HOUR);

    const seq = await tenant.put('api', { trial: date.toISOString() });

    expect(await tenant.timers()).toEqual([row('trial', null, seq)]);
    expect(await counted()).toEqual([TOO_OLD]);
  });

  it('of two days ago takes the place of the one before, and is counted once', async () => {
    const tenant = await world.tenant();
    const [before, old] = [fromNow(DAY), fromNow(-2 * DAY)];
    const first = await tenant.put('api', {
      trial: before.toISOString(),
      access: before.toISOString(),
    });

    const second = await tenant.put('api', { trial: old.toISOString() }, { mode: 'merge' });
    const expected = [row('access', before, first), row('trial', null, second)];
    expect(await tenant.timers()).toEqual(expected);

    // The same value again.
    await tenant.put('api', { trial: inTheEast(old) }, { mode: 'merge', title: 'Other' });
    expect(await tenant.timers()).toEqual(expected);
    expect(await counted()).toEqual([TOO_OLD]);
  });

  it('get says which ones were ignored, until there is another date', async () => {
    const tenant = await world.tenant();
    const [old, later] = [fromNow(-2 * DAY), fromNow(DAY)];
    const written = await world.entities.upsert(tenant.admin, {
      blueprint: 'service',
      identifier: 'api',
      title: 'API',
      mode: 'replace',
      spec: { properties: { trial: old.toISOString(), access: later.toISOString() } },
    });

    expect(ignoredOf(await tenant.get('api'))).toEqual(['trial']);
    // Only `get` has it.
    const { items } = await world.entities.list(tenant.admin, { blueprint: 'service' });
    expect(items).toHaveLength(1);
    for (const other of [written, ...items]) expect(other).not.toHaveProperty('ignoredTimers');

    const seq = await tenant.put('api', { trial: later.toISOString() });
    expect(await tenant.get('api')).not.toHaveProperty('ignoredTimers');
    expect(await tenant.timers()).toEqual([row('trial', later, seq)]);
  });
});
