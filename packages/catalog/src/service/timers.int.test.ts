/**
 * Task 3.3 of 060-catalog-timer-and-page-properties (design D2, D3, Observability contract; spec
 * catalog-core, "A timer ends once"): the turn that ends the timers of an organization. What a write
 * keeps of them is in `entity-timers.int.test.ts`.
 */
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import type { TelemetryTestHarness } from '@tayzu/observability';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { observedPool } from './__fixtures__/entities-query-helpers.js';
import { registration } from './__fixtures__/registered-harness.js';
import { finishedSpans, onlySpan, sumDataPoints } from './__fixtures__/telemetry-assertions.js';
import {
  DAY,
  type EventRow,
  fromNow,
  HOUR,
  inTheEast,
  MINUTE,
  openTimersWorld,
  SECOND,
  type TimersTenant,
  type TimersWorld,
} from './__fixtures__/timer-helpers.js';
import { createTimers } from './timers.js';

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

/** One step at `now`. */
const endAt = (
  { tenantId }: TimersTenant,
  now: Date,
  { pool = world.app, limit }: { readonly pool?: Pool; readonly limit?: number } = {},
) =>
  createTimers({
    pool,
    now: () => now,
    ...(limit !== undefined && { limits: { timers: limit } }),
  }).end(tenantId);

const after = (date: Date, milliseconds: number): Date => new Date(date.getTime() + milliseconds);
const ended = (count: number) => ({ outcome: 'ended', ended: count });
const IDLE = { outcome: 'idle', ended: 0 };

interface EndedTimer {
  readonly property: string;
  readonly endsAt: string;
  readonly setSeq: string;
}
const timerOf = ({ snapshot }: EventRow): EndedTimer => snapshot['timer'] as EndedTimer;
const names = (events: readonly EventRow[]): string[] =>
  events.map((event) => `${event.resource_identifier}.${timerOf(event).property}`).sort();

const lockEntity = (tenantId: string, entity: string) => (holder: PoolClient) =>
  holder.query('select 1 from catalog_entity where tenant_id = $1 and identifier = $2 for update', [
    tenantId,
    entity,
  ]);

describe('the turn (3.3)', () => {
  it('The date comes: one change that says it, and the version is the same', async () => {
    const tenant = await world.tenant();
    const date = fromNow(MINUTE);
    await tenant.put('db', {});
    const setSeq = await tenant.put(
      'api',
      { trial: inTheEast(date), note: 'n' },
      {
        icon: 'Service',
        spec: {
          properties: { trial: inTheEast(date), note: 'n' },
          relations: { dependsOn: ['db'] },
        },
      },
      { ...tenant.admin, actor: { type: 'user', id: 'ana' } },
    );
    await tenant.writeStatus('api', { dependsOn: ['db'] });
    const before = await tenant.lastEvent('api');
    const entity = await tenant.get('api');
    // Not vacuous: the last change has everything of the entity.
    expect(before.snapshot).toMatchObject({
      title: 'api',
      icon: 'Service',
      spec: { relations: { dependsOn: ['db'] } },
      status: { properties: { health: 'ok' }, relations: { dependsOn: ['db'] } },
    });

    expect(await endAt(tenant, after(date, -SECOND))).toEqual(IDLE);
    expect(await tenant.ended()).toEqual([]);

    const now = after(date, 5 * SECOND);
    expect(await endAt(tenant, now)).toEqual(ended(1));

    const [event, ...others] = await tenant.ended();
    expect(others).toEqual([]);
    expect(event).toMatchObject({
      seq: String(BigInt(before.seq) + 1n),
      occurred_at: now,
      action: 'timer_expired',
      resource_kind: 'entity',
      blueprint_identifier: 'service',
      resource_identifier: 'api',
      actor_type: 'system',
      actor_id: 'timers',
      on_behalf_of_type: null,
      on_behalf_of_id: null,
      version: entity.version,
      changed_fields: [],
    });
    expect(event?.snapshot).toEqual({
      ...before.snapshot,
      timer: { property: 'trial', endsAt: expect.stringMatching(/Z$/) as string, setSeq },
    });
    expect(event && new Date(timerOf(event).endsAt)).toEqual(date);
    expect(await tenant.get('api')).toEqual(entity);
    expect(await tenant.timers()).toEqual([]);
    expect(await endAt(tenant, after(now, DAY))).toEqual(IDLE);
    expect(await tenant.ended()).toHaveLength(1);
  });

  it('it ends once with two workers at the same time', async () => {
    const tenant = await world.tenant();
    const date = fromNow(MINUTE);
    const entities = ['a', 'b', 'c', 'd', 'e'];
    for (const entity of entities) await tenant.put(entity, { trial: date.toISOString() });

    const now = after(date, SECOND);
    const steps = await Promise.all([endAt(tenant, now), endAt(tenant, now)]);

    expect(steps.reduce((total, step) => total + step.ended, 0)).toBe(5);
    expect(names(await tenant.ended())).toEqual(entities.map((entity) => `${entity}.trial`));
    expect(await tenant.timers()).toEqual([]);
  });

  it('Tayzu was stopped for 30 hours: it is written, once, at the time of the turn', async () => {
    const tenant = await world.tenant();
    const date = fromNow(MINUTE);
    await tenant.put('api', { trial: date.toISOString() });

    const now = after(date, 30 * HOUR);
    expect(await endAt(tenant, now)).toEqual(ended(1));
    expect(await endAt(tenant, now)).toEqual(IDLE);

    const events = await tenant.ended();
    expect(events.map(({ occurred_at: at }) => at)).toEqual([now]);
    expect(events.map((event) => new Date(timerOf(event).endsAt))).toEqual([date]);
  });

  it('The date changes: nothing happens at the first one', async () => {
    const tenant = await world.tenant();
    const [today, tomorrow] = [fromNow(MINUTE), fromNow(DAY)];
    await tenant.put('api', { trial: today.toISOString() });
    await tenant.put('api', { trial: tomorrow.toISOString() });

    expect(await endAt(tenant, after(today, SECOND))).toEqual(IDLE);
    expect(await tenant.ended()).toEqual([]);
    expect(await endAt(tenant, after(tomorrow, SECOND))).toEqual(ended(1));
  });

  it('A date in the past: the one of an hour ago ends, and the one of two days ago never', async () => {
    const tenant = await world.tenant();
    await tenant.put('api', {
      trial: fromNow(-HOUR).toISOString(),
      access: fromNow(-2 * DAY).toISOString(),
    });

    expect(await endAt(tenant, fromNow(0))).toEqual(ended(1));
    expect(await endAt(tenant, fromNow(30 * DAY))).toEqual(IDLE);

    expect(names(await tenant.ended())).toEqual(['api.trial']);
    expect(await tenant.timers()).toMatchObject([{ property: 'access', ends_at: null }]);
  });

  it('one that ended does not start again with the same value', async () => {
    const tenant = await world.tenant();
    const date = fromNow(-HOUR);
    await tenant.put('api', { trial: date.toISOString() });
    expect(await endAt(tenant, fromNow(0))).toEqual(ended(1));

    await tenant.put('api', { trial: date.toISOString() }, { title: 'Other' });
    await tenant.put('api', { trial: inTheEast(date) });

    expect(await tenant.timers()).toEqual([]);
    expect(await endAt(tenant, fromNow(MINUTE))).toEqual(IDLE);
    expect(await tenant.ended()).toHaveLength(1);
  });

  it('two timers of one entity are two changes, each with who set it', async () => {
    const tenant = await world.tenant();
    const [trial, access] = [fromNow(MINUTE), fromNow(2 * MINUTE)];
    const first = await tenant.put('api', { trial: trial.toISOString() });
    const second = await tenant.put('api', { access: access.toISOString() }, { mode: 'merge' });

    expect(await endAt(tenant, after(access, SECOND))).toEqual(ended(2));

    const events = await tenant.ended();
    expect(names(events)).toEqual(['api.access', 'api.trial']);
    const setBy = Object.fromEntries(
      events.map(timerOf).map(({ property, setSeq }) => [property, setSeq]),
    );
    expect(setBy).toEqual({ trial: first, access: second });
    // The numbers have no gap.
    const last = BigInt(second);
    expect(events.map(({ seq }) => BigInt(seq))).toEqual([last + 1n, last + 2n]);
  });

  it('another tenant is not touched', async () => {
    const [tenant, other] = [await world.tenant(), await world.tenant()];
    const date = fromNow(MINUTE);
    await tenant.put('api', { trial: date.toISOString() });
    await other.put('api', { trial: date.toISOString() });
    const kept = await other.timers();

    expect(await endAt(tenant, after(date, SECOND))).toEqual(ended(1));

    expect(kept).toHaveLength(1);
    expect(await other.timers()).toEqual(kept);
    expect(await other.ended()).toEqual([]);
  });
});

describe('how many in one step (3.3)', () => {
  it('up to the limit, and the others in the next ones', async () => {
    const tenant = await world.tenant();
    const date = fromNow(MINUTE);
    for (const entity of ['a', 'b', 'c']) await tenant.put(entity, { trial: date.toISOString() });
    const now = after(date, SECOND);

    expect(await endAt(tenant, now, { limit: 2 })).toEqual(ended(2));
    expect(await tenant.timers()).toHaveLength(1);
    expect(await endAt(tenant, now, { limit: 2 })).toEqual(ended(1));
    expect(await endAt(tenant, now, { limit: 2 })).toEqual(IDLE);
    expect(names(await tenant.ended())).toEqual(['a.trial', 'b.trial', 'c.trial']);
  });

  it('201 at the same time: 25 in each step, and then one', async () => {
    const tenant = await world.tenant();
    const date = fromNow(MINUTE);
    const setSeq = await tenant.put('e0', { trial: date.toISOString() });
    await world.owner.query(
      `with added as (
         insert into catalog_entity
           (id, tenant_id, blueprint_id, identifier, title, spec_properties, generation, version,
            created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
         select gen_random_uuid(), tenant_id, blueprint_id, 'e' || n, title, spec_properties, 1, 1,
            created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id
           from catalog_entity, generate_series(1, 200) n
          where tenant_id = $1 and identifier = 'e0'
         returning tenant_id, id)
       insert into catalog_timer (tenant_id, entity_id, property, ends_at, set_seq)
       select tenant_id, id, 'trial', $2, $3 from added`,
      [tenant.tenantId, date, setSeq],
    );
    const now = after(date, SECOND);

    for (let step = 0; step < 8; step += 1) {
      expect(await endAt(tenant, now)).toEqual(ended(25));
    }
    expect(await endAt(tenant, now)).toEqual(ended(1));
    expect(await endAt(tenant, now)).toEqual(IDLE);
    expect(new Set(names(await tenant.ended())).size).toBe(201);
    expect(await tenant.ended()).toHaveLength(201);
  });
});

describe('while somebody writes (3.3)', () => {
  it('an entity that is being written waits for a later step, and the others end', async () => {
    const tenant = await world.tenant();
    const date = fromNow(MINUTE);
    for (const entity of ['api', 'web']) await tenant.put(entity, { trial: date.toISOString() });
    const now = after(date, SECOND);

    await world.during(lockEntity(tenant.tenantId, 'api'), async () => {
      expect(await endAt(tenant, now)).toEqual(ended(1));
      expect(names(await tenant.ended())).toEqual(['web.trial']);
      // It is the only one left.
      expect(await endAt(tenant, now)).toMatchObject({ ended: 0 });
    });

    expect(await endAt(tenant, now)).toEqual(ended(1));
    expect(names(await tenant.ended())).toEqual(['api.trial', 'web.trial']);
  });

  it('one that is renewed by who holds the entity does not end', async () => {
    const tenant = await world.tenant();
    const [date, later] = [fromNow(MINUTE), fromNow(DAY)];
    await tenant.put('api', { trial: date.toISOString() });
    const now = after(date, SECOND);

    await world.during(lockEntity(tenant.tenantId, 'api'), async (holder) => {
      await holder.query('update catalog_timer set ends_at = $2 where tenant_id = $1', [
        tenant.tenantId,
        later,
      ]);
      expect(await endAt(tenant, now)).toMatchObject({ ended: 0 });
    });

    expect(await endAt(tenant, now)).toEqual(IDLE);
    expect(await tenant.ended()).toEqual([]);
    expect(await tenant.timers()).toMatchObject([{ property: 'trial', ends_at: later }]);
  });

  it.each(['renewed', 'deleted'] as const)(
    'one that is %s at any moment of the step ends before it or never',
    async (what) => {
      const tenant = await world.tenant();
      let hasActed = true;
      let moment = 1;

      // One more statement of the step each time, until the change comes after all of them.
      for (; hasActed; moment += 1) {
        expect(moment, 'the step ends').toBeLessThan(50);
        const entity = `s${String(moment)}`;
        const [date, later] = [fromNow(MINUTE), fromNow(DAY)];
        await tenant.put(entity, { trial: date.toISOString() });
        let statements = 0;
        let change: Promise<unknown> = Promise.resolve();
        const { pool } = observedPool(world.app, {
          statement: async () => {
            statements += 1;
            if (statements !== moment) return;
            change =
              what === 'renewed'
                ? tenant.put(entity, { trial: later.toISOString() })
                : tenant.remove(entity);
            // The change can have to wait for the step.
            await Promise.race([change, sleep(300)]);
          },
        });

        await endAt(tenant, after(date, SECOND), { pool });
        await change;
        hasActed = statements >= moment;

        const actions = (await tenant.events(entity)).map(({ action }) => action);
        const last = what === 'renewed' ? 'updated' : 'deleted';
        const wasFirst = actions.includes('timer_expired');
        const expected = ['created', ...(wasFirst ? ['timer_expired'] : [])];
        expect(actions, `statement ${String(moment)}`).toEqual(
          hasActed ? [...expected, last] : expected,
        );
        const left = (await tenant.timers()).filter((timer) => timer.entity === entity);
        expect(left.map(({ ends_at: endsAt }) => endsAt)).toEqual(
          hasActed && what === 'renewed' ? [later] : [],
        );
      }
      expect(moment, 'there was a step').toBeGreaterThan(4);
    },
    60_000,
  );

  it('it gives way when somebody has the place of the next change', async () => {
    const tenant = await world.tenant();
    const date = fromNow(MINUTE);
    await tenant.put('api', { trial: date.toISOString() });
    const kept = await tenant.timers();
    const now = after(date, SECOND);

    await world.during(
      (holder) =>
        holder.query('select 1 from catalog_tenant_sequence where tenant_id = $1 for update', [
          tenant.tenantId,
        ]),
      async () => {
        expect(await endAt(tenant, now)).toEqual({ outcome: 'lost', ended: 0 });
      },
    );

    expect(await tenant.ended()).toEqual([]);
    expect(await tenant.timers()).toEqual(kept);
    expect(await endAt(tenant, now)).toEqual(ended(1));
  });
});

describe('its telemetry (3.3)', () => {
  const SPAN = 'catalog.timers.turn';
  const LAG = 'tayzu.catalog.timers.lag';

  interface Histogram {
    readonly count: number;
    readonly sum: number;
  }
  /** Every point of the histogram of the lag. */
  async function lags() {
    await harness.forceFlush();
    return harness.metricExporter
      .getMetrics()
      .flatMap(({ scopeMetrics }) => scopeMetrics)
      .flatMap(({ metrics }) => metrics)
      .filter(({ descriptor }) => descriptor.name === LAG)
      .flatMap(({ descriptor, dataPoints }) =>
        dataPoints.map(({ attributes, value }) => {
          const { count, sum } = value as unknown as Histogram;
          return { unit: descriptor.unit, attributes, count, sum };
        }),
      );
  }

  it('a span with how many, a counter, and how late it was', async () => {
    const tenant = await world.tenant();
    const date = fromNow(MINUTE);
    for (const entity of ['a', 'b']) await tenant.put(entity, { trial: date.toISOString() });

    expect(await endAt(tenant, after(date, 5 * SECOND))).toEqual(ended(2));

    const span = onlySpan(harness.spanExporter, SPAN);
    expect(span.attributes).toEqual({
      'tayzu.tenant.id': tenant.tenantId,
      'tayzu.catalog.timers.count': 2,
    });
    expect(span.status.code).not.toBe(2 /* SpanStatusCode.ERROR */);
    const [lag, ...others] = await lags();
    expect(others).toEqual([]);
    expect(lag).toMatchObject({ unit: 's', attributes: {}, count: 2 });
    expect(lag?.sum).toBeCloseTo(10, 3);
    expect(sumDataPoints(harness.metricExporter, 'tayzu.catalog.timers')).toEqual([
      { attributes: { 'tayzu.catalog.timers.outcome': 'ended' }, value: 2 },
    ]);
  });

  it('a date that was already in the past is late from when it was written', async () => {
    const tenant = await world.tenant();
    await tenant.put('api', { trial: fromNow(-HOUR).toISOString() });
    const { occurred_at: written } = await tenant.lastEvent('api');

    expect(await endAt(tenant, after(written, 7 * SECOND))).toEqual(ended(1));

    const [lag] = await lags();
    expect(lag?.count).toBe(1);
    expect(Math.abs((lag?.sum ?? 0) - 7)).toBeLessThan(1);
  });

  it('a step that fails has its code, writes nothing and counts nothing', async () => {
    const tenant = await world.tenant();
    const date = fromNow(MINUTE);
    await tenant.put('api', { trial: date.toISOString() });
    const { pool } = observedPool(world.app, {
      statement: ({ text }, connection) =>
        /catalog_change_event/i.test(text) ? connection.query('select 1 / 0') : undefined,
    });

    await expect(endAt(tenant, after(date, SECOND), { pool })).rejects.toThrow();

    const span = onlySpan(harness.spanExporter, SPAN);
    expect(span.attributes).toMatchObject({
      'tayzu.tenant.id': tenant.tenantId,
      'error.type': '22012',
    });
    expect(span.status).toEqual({ code: 2 /* SpanStatusCode.ERROR */ });
    expect(await tenant.ended()).toEqual([]);
    expect(await tenant.timers()).toHaveLength(1);
    expect(await lags()).toEqual([]);
    expect(sumDataPoints(harness.metricExporter, 'tayzu.catalog.timers')).toEqual([]);
  });

  it('nothing of a property, a value or an entity is in it', async () => {
    const tenant = await world.tenant();
    const MARKER = `marker-${randomUUID()}`;
    const [date, old] = [fromNow(MINUTE), fromNow(-2 * DAY)];
    await tenant.put(
      MARKER,
      { trial: date.toISOString(), access: old.toISOString(), note: MARKER },
      { title: MARKER },
    );
    // Only what the turn itself tells: a write names its entity in its span.
    await harness.reset();

    expect(await endAt(tenant, after(date, SECOND))).toEqual(ended(1));

    await harness.forceFlush();
    expect(finishedSpans(harness.spanExporter, SPAN)).toHaveLength(1);
    const told = JSON.stringify([
      harness.spanExporter
        .getFinishedSpans()
        .map(({ name, attributes, events, status }) => ({ name, attributes, events, status })),
      harness.metricExporter
        .getMetrics()
        .flatMap(({ scopeMetrics }) => scopeMetrics)
        .flatMap(({ metrics }) => metrics)
        .map(({ descriptor, dataPoints }) => [
          descriptor,
          dataPoints.map(({ attributes }) => attributes),
        ]),
      [...harness.logExporter.getFinishedLogRecords()].map(({ eventName, body, attributes }) => ({
        eventName,
        body,
        attributes,
      })),
    ]);
    for (const text of [MARKER, 'trial', 'access', date.toISOString(), old.toISOString()]) {
      expect(told).not.toContain(text);
    }
  });
});
