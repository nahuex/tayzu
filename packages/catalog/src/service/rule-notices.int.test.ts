/**
 * Task 3.1 of 057-scorecard-deadlines (design D3, D8, Observability contract; spec workflows, "A
 * workflow starts with the deadline of a rule"): the turn that writes the reminders of the rules and
 * the end of their time. The dates are those of the real loop; the runs are tested with the workflows.
 */
import { randomUUID } from 'node:crypto';

import type { TelemetryTestHarness } from '@tayzu/observability';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { observedPool } from './__fixtures__/entities-query-helpers.js';
import { registration } from './__fixtures__/registered-harness.js';
import {
  DAY,
  daysAfter,
  type DeadlinesTenant,
  type DeadlinesWorld,
  openDeadlinesWorld,
  WITH_DEADLINE,
  within,
} from './__fixtures__/rule-deadlines-helpers.js';
import {
  GOOD,
  HAS_LANGUAGE,
  HAS_OWNER,
  HOUR,
  MINUTE,
  NO_OWNER,
} from './__fixtures__/rule-results-helpers.js';
import { condition, ruleOf, scorecardOf } from './__fixtures__/scorecard-helpers.js';
import {
  finishedLogRecords,
  finishedSpans,
  onlySpan,
  sumDataPoints,
} from './__fixtures__/telemetry-assertions.js';
import { createRuleNotices } from './rule-notices.js';

type Json = Record<string, unknown>;

let world: DeadlinesWorld;
let harness: TelemetryTestHarness;

beforeAll(async () => {
  if ('error' in registration) throw registration.error;
  ({ harness } = registration);
  world = await openDeadlinesWorld();
}, 60_000);

beforeEach(async () => {
  await harness.reset();
});

afterAll(async () => {
  await world.end();
}, 60_000);

const OWNER_API = 'production/has-owner:api';
const IDLE = { outcome: 'idle', told: 0 };
const told = (count: number) => ({ outcome: 'told', told: count });

interface TellOptions {
  readonly isTold?: boolean;
  readonly pool?: Pool;
}

/** One step, at the clock of the tenant. */
const tell = (
  { tenantId, clock }: DeadlinesTenant,
  { isTold = true, pool = world.app }: TellOptions = {},
) => createRuleNotices({ pool, now: () => clock.now }).tell(tenantId, { isTold });

/** Steps until there is nothing to tell. */
async function tellAll(tenant: DeadlinesTenant, options?: TellOptions): Promise<void> {
  for (let count = 0; count < 50; count += 1) {
    const { outcome } = await tell(tenant, options);
    if (outcome === 'idle') return;
    expect(outcome).toBe('told');
  }
  throw new Error('it is never idle');
}

/** `property rule:entity` of each notice, in order. */
const notices = async (tenant: DeadlinesTenant): Promise<string[]> =>
  (await tenant.events()).map(({ snapshot }) => {
    const { timer } = snapshot as unknown as { readonly timer: { readonly property: string } };
    return `${timer.property} ${snapshot.rule}:${snapshot.entity}`;
  });
const REMINDER = 'reminder_date has-owner:api';
const DUE = 'due_date has-owner:api';

/** The clock, this many days after `since`. */
const at = (tenant: DeadlinesTenant, since: Date, days: number): void => {
  tenant.clock.now = daysAfter(since, days);
};

/** A tenant where `api` broke `has-owner`: it has 30 days, with these reminders. */
async function broken(remindDays: readonly number[] = [7]) {
  const card = scorecardOf('production', [within(HAS_OWNER, 30, remindDays), HAS_LANGUAGE]);
  const tenant = await world.settled({ api: GOOD, web: GOOD }, [card]);
  tenant.advance(MINUTE);
  const since = tenant.clock.now;
  const cause = await tenant.put('api', NO_OWNER);
  await tenant.settle();
  expect(await tenant.names(), 'so that nothing is told of nothing').toEqual([OWNER_API]);
  return { tenant, since, cause };
}

/** Another change of `api`, which still does not have an owner, and the loop sees it. */
async function touch(tenant: DeadlinesTenant): Promise<void> {
  await tenant.put('api', { ...NO_OWNER, note: randomUUID() });
  await tenant.settle();
}

const revoke = (tenant: DeadlinesTenant, exception: string) =>
  world.owner.query(
    `update catalog_rule_exception set state = 'revoked' where tenant_id = $1 and id = $2`,
    [tenant.tenantId, exception],
  );

describe('What is told (3.1)', () => {
  it('A reminder, and then the end: each one once, with the result, the date and who broke it', async () => {
    const { tenant, since, cause } = await broken();
    const due = daysAfter(since, 30);
    tenant.clock.now = new Date(daysAfter(since, 23).getTime() - 1);
    expect(await tell(tenant)).toEqual(IDLE);

    // Half a day late: six days and a half are left.
    at(tenant, since, 23.5);
    const reminded = tenant.clock.now;
    expect(await tell(tenant)).toEqual(told(1));
    expect(await tell(tenant)).toEqual(IDLE);
    expect(await tenant.dateOf(OWNER_API)).toMatchObject({ due_at: due, notice_at: due });

    tenant.clock.now = due;
    expect(await tell(tenant)).toEqual(told(1));
    expect(await tell(tenant)).toEqual(IDLE);
    expect(await tenant.dateOf(OWNER_API)).toMatchObject({ notice_at: null, told_due_at: due });

    const row = {
      action: 'timer_expired',
      resource_kind: 'rule_result',
      blueprint_identifier: '_rule_result',
      resource_identifier: 'production:has-owner:api',
      actor_type: 'system',
      actor_id: 'rule-results',
    };
    const events = await tenant.events();
    expect(events).toMatchObject([
      { ...row, occurred_at: reminded },
      { ...row, occurred_at: due },
    ]);
    const snapshot = (property: string, daysLeft: number) => ({
      title: 'Rule has-owner',
      blueprint: 'service',
      entity: 'api',
      scorecard: 'production',
      rule: 'has-owner',
      level: 'Silver',
      before: null,
      after: {
        result: 'Not passed',
        result_last_change: since.toISOString(),
        due_date: due.toISOString(),
        days_left: daysLeft,
      },
      causes: [cause],
      timer: { property },
    });
    expect(events.map((event) => event.snapshot)).toEqual([
      snapshot('reminder_date', 7),
      snapshot('due_date', 0),
    ]);
  });

  it('with more authors than the ones that are kept, it says so', async () => {
    const { tenant, since } = await broken();
    await world.owner.query(
      'update catalog_rule_deadline set more_causes = true where tenant_id = $1',
      [tenant.tenantId],
    );

    at(tenant, since, 23);
    await tellAll(tenant);

    expect((await tenant.events()).map(({ snapshot }) => snapshot)).toMatchObject([
      { moreCauses: true },
    ]);
  });

  it('two workers at the same time: once', async () => {
    const tenant = await world.settled({ a: NO_OWNER, b: NO_OWNER, c: NO_OWNER });
    tenant.advance(23 * DAY);

    const steps = await Promise.all([tell(tenant), tell(tenant)]);
    await tellAll(tenant);

    expect(steps.reduce((total, step) => total + step.told, 0)).toBe(3);
    expect((await notices(tenant)).sort()).toEqual(
      ['a', 'b', 'c'].map((entity) => `reminder_date has-owner:${entity}`),
    );
  });

  it('Tayzu was stopped 3 days, and two reminders passed: one', async () => {
    const { tenant, since } = await broken([7, 6]);

    at(tenant, since, 25);
    await tellAll(tenant);

    expect(await notices(tenant)).toEqual([REMINDER]);
    expect(await tenant.events()).toMatchObject([
      { occurred_at: tenant.clock.now, snapshot: { after: { days_left: 5 } } },
    ]);
    expect((await tenant.dateOf(OWNER_API)).notice_at).toEqual(daysAfter(since, 30));
  });

  it('it was stopped until the end passed too: only the end', async () => {
    const { tenant, since } = await broken([7, 6]);

    at(tenant, since, 33);
    await tellAll(tenant);

    expect(await notices(tenant)).toEqual([DUE]);
    expect(await tenant.events()).toMatchObject([{ snapshot: { after: { days_left: 0 } } }]);
    expect((await tenant.dateOf(OWNER_API)).notice_at).toBeNull();
  });

  it('Repaired in time: nothing is told', async () => {
    const { tenant, since } = await broken();
    at(tenant, since, 22);
    await tenant.put('api', GOOD);
    await tenant.settle();

    for (const days of [23, 30]) {
      at(tenant, since, days);
      expect(await tell(tenant)).toEqual(IDLE);
    }
    expect(await tenant.events()).toEqual([]);
  });

  it('another organization is not touched', async () => {
    const { tenant, since } = await broken();
    const { tenant: other } = await broken();
    const kept = await other.dates();

    at(tenant, since, 31);
    await tellAll(tenant);

    expect(await notices(tenant)).toEqual([DUE]);
    expect(await other.dates()).toEqual(kept);
    expect(await other.events()).toEqual([]);
  });

  it('up to 25 in one step, and the others in the next ones', async () => {
    const names = Array.from({ length: 51 }, (_, index) => `s${String(index)}`);
    const tenant = await world.settled(Object.fromEntries(names.map((name) => [name, NO_OWNER])));
    tenant.advance(31 * DAY);

    for (const count of [25, 25, 1]) expect(await tell(tenant)).toEqual(told(count));
    expect(await tell(tenant)).toEqual(IDLE);

    expect((await notices(tenant)).sort()).toEqual(
      names.map((name) => `due_date has-owner:${name}`).sort(),
    );
  }, 60_000);

  it('it gives way when somebody has the place of the organization', async () => {
    const { tenant, since } = await broken();
    const kept = await tenant.dates();
    at(tenant, since, 23);
    const holder = await world.owner.connect();
    try {
      await holder.query('begin');
      await holder.query(
        'select 1 from catalog_rule_deadline_cursor where tenant_id = $1 for update',
        [tenant.tenantId],
      );
      expect(await tell(tenant)).toEqual({ outcome: 'lost', told: 0 });
    } finally {
      await holder.query('rollback');
      holder.release();
    }

    expect(await tenant.events()).toEqual([]);
    expect(await tenant.dates()).toEqual(kept);
    expect(await tell(tenant)).toEqual(told(1));
  });
});

describe('Without a workflow for them (3.1)', () => {
  it('the turn moves on and writes nothing, and later nothing of before is told', async () => {
    const { tenant, since } = await broken();
    const seqs = await tenant.seqs();

    at(tenant, since, 23);
    await tellAll(tenant, { isTold: false });
    expect((await tenant.dateOf(OWNER_API)).notice_at).toEqual(daysAfter(since, 30));
    expect(await tell(tenant)).toEqual(IDLE);
    expect(await tenant.seqs()).toEqual(seqs);

    at(tenant, since, 30);
    await tellAll(tenant);
    expect(await notices(tenant)).toEqual([DUE]);
  });

  it('an end that passed is not told later, also when the entity changes', async () => {
    const { tenant, since } = await broken();

    at(tenant, since, 31);
    await tellAll(tenant, { isTold: false });
    expect((await tenant.dateOf(OWNER_API)).notice_at).toBeNull();
    await touch(tenant);

    expect(await tell(tenant)).toEqual(IDLE);
    expect(await tenant.events()).toEqual([]);
  });
});

describe('A date that changes (3.1)', () => {
  it('less days leave it in the past: it is told at once, and only once', async () => {
    const { tenant, since } = await broken();
    at(tenant, since, 12);
    await tenant.edit('production', { rules: [within(HAS_OWNER, 10, [7]), HAS_LANGUAGE] });
    await tenant.settle();

    expect(await tell(tenant)).toEqual(told(1));
    await touch(tenant);
    tenant.advance(DAY);
    expect(await tell(tenant)).toEqual(IDLE);

    expect(await notices(tenant)).toEqual([DUE]);
    expect(await tenant.events()).toMatchObject([
      { snapshot: { after: { due_date: daysAfter(since, 10).toISOString(), days_left: 0 } } },
    ]);
  });

  it('an exception gives more time and is taken back: the end that was told is not told again', async () => {
    const { tenant, since } = await broken();
    at(tenant, since, 31);
    await tellAll(tenant);
    const until = daysAfter(since, 60);
    const exception = await tenant.except('api', 'has-owner', until, 'approved');
    await touch(tenant);
    expect(await tell(tenant)).toEqual(IDLE);

    at(tenant, since, 53);
    await tellAll(tenant);
    expect(await notices(tenant)).toEqual([DUE, REMINDER]);
    const [, reminder] = await tenant.events();
    expect(reminder?.snapshot.after).toMatchObject({ due_date: until.toISOString(), days_left: 7 });
    expect(JSON.stringify(reminder), 'nothing of the exception').not.toMatch(/It is hard|xception/);

    await revoke(tenant, exception);
    await touch(tenant);
    expect((await tenant.dateOf(OWNER_API)).due_at).toEqual(daysAfter(since, 30));
    expect(await tell(tenant)).toEqual(IDLE);
    expect(await notices(tenant)).toEqual([DUE, REMINDER]);
  });

  it('an exception that ends is told, and not again when the date goes back', async () => {
    const { tenant, since } = await broken();
    await tenant.except('api', 'has-owner', daysAfter(since, 60), 'approved');
    await touch(tenant);
    at(tenant, since, 31);
    expect(await tell(tenant), 'it is not late yet').toEqual(IDLE);

    at(tenant, since, 61);
    await tellAll(tenant);
    await touch(tenant);
    expect(await tell(tenant)).toEqual(IDLE);

    expect(await notices(tenant)).toEqual([DUE]);
  });
});

describe('What the loop has not seen yet (3.1)', () => {
  const other = ruleOf('has-owner', 'Silver', condition('owner', '=', 'eva'));
  it.each<[string, Json]>([
    ['without the deadline', HAS_OWNER],
    ['with another query', within(other, 30, [7])],
  ])(
    'a rule %s tells nothing, and does not hold back the ones behind it',
    async (_, rule) => {
      const names = Array.from({ length: 30 }, (_name, index) => `s${String(index)}`);
      const services = Object.fromEntries(names.map((name) => [name, NO_OWNER]));
      const tenant = await world.settled({ ...services, behind: { owner: 'ana' } }, [
        scorecardOf('production', [within(HAS_OWNER, 30, [7]), HAS_LANGUAGE]),
        scorecardOf('second', [within(HAS_LANGUAGE, 31, [7])]),
      ]);
      expect(await tenant.names()).toHaveLength(31);
      // All of them have something to tell, and `behind` is the last one.
      tenant.advance(25 * DAY);

      await tenant.edit('production', { rules: [rule, HAS_LANGUAGE] });
      expect(await tenant.names(), 'the loop did not look').toHaveLength(31);
      await tellAll(tenant);

      expect(await notices(tenant)).toEqual(['reminder_date has-language:behind']);
    },
    60_000,
  );

  it.each<[string, (tenant: DeadlinesTenant) => Promise<unknown>]>([
    ['entity', (tenant) => tenant.remove('api')],
    ['scorecard', (tenant) => tenant.removeCard('production')],
  ])('nothing is told of a deleted %s', async (_, remove) => {
    const { tenant, since } = await broken();
    at(tenant, since, 31);

    await remove(tenant);

    expect(await tell(tenant)).toEqual(IDLE);
    expect(await tenant.events()).toEqual([]);
  });
});

describe('Its telemetry (3.1)', () => {
  const SPAN = 'catalog.rule_deadlines.turn';
  const COUNTER = 'tayzu.catalog.rule_deadlines';
  const NOTICE = 'tayzu.catalog.rule_deadlines.notice';

  /** Every point of the histogram of the lag. */
  async function lags() {
    await harness.forceFlush();
    return harness.metricExporter
      .getMetrics()
      .flatMap(({ scopeMetrics }) => scopeMetrics)
      .flatMap(({ metrics }) => metrics)
      .filter(({ descriptor }) => descriptor.name === `${COUNTER}.lag`)
      .flatMap(({ descriptor, dataPoints }) =>
        dataPoints.map(({ attributes, value }) => {
          const { count, sum } = value as unknown as {
            readonly count: number;
            readonly sum: number;
          };
          return { unit: descriptor.unit, attributes, count, sum };
        }),
      );
  }

  it('a span with how many, a counter for each notice, and how late they were', async () => {
    // `api` has a reminder, and the rule of `web` is late, both 5 seconds ago.
    const tenant = await world.settled({ api: NO_OWNER, web: { owner: 'ana' } }, [
      scorecardOf('production', [within(HAS_OWNER, 30, [7]), within(HAS_LANGUAGE, 23)]),
    ]);
    tenant.advance(23 * DAY + 5_000);

    expect(await tell(tenant)).toEqual(told(2));

    const span = onlySpan(harness.spanExporter, SPAN);
    expect(span.attributes).toEqual({
      'tayzu.tenant.id': tenant.tenantId,
      'tayzu.catalog.rule_deadlines.count': 2,
    });
    expect(span.status.code).not.toBe(2 /* SpanStatusCode.ERROR */);
    const [lag, ...others] = await lags();
    expect(others).toEqual([]);
    expect(lag).toMatchObject({ unit: 's', attributes: {}, count: 2 });
    expect(lag?.sum).toBeCloseTo(10, 3);
    const points = sumDataPoints(harness.metricExporter, COUNTER);
    expect(points).toHaveLength(2);
    expect(points).toEqual(
      expect.arrayContaining([
        { attributes: { [NOTICE]: 'reminder' }, value: 1 },
        { attributes: { [NOTICE]: 'due' }, value: 1 },
      ]),
    );
  });

  it('a step that fails has its code, writes nothing and counts nothing', async () => {
    const { tenant, since } = await broken();
    const kept = await tenant.dates();
    at(tenant, since, 23);
    const { pool } = observedPool(world.app, {
      statement: ({ text }, connection) =>
        /insert into "?catalog_change_event/i.test(text)
          ? connection.query('select 1 / 0')
          : undefined,
    });

    await expect(tell(tenant, { pool })).rejects.toThrow();

    const failure = { 'tayzu.tenant.id': tenant.tenantId, 'error.type': '22012' };
    const span = onlySpan(harness.spanExporter, SPAN);
    expect(span.attributes).toMatchObject(failure);
    expect(span.status).toEqual({ code: 2 /* SpanStatusCode.ERROR */ });
    expect(await tenant.events()).toEqual([]);
    expect(await tenant.dates()).toEqual(kept);
    expect(await lags()).toEqual([]);
    expect(sumDataPoints(harness.metricExporter, COUNTER)).toEqual([]);
    expect(
      finishedLogRecords(harness.logExporter, 'catalog.rule_deadlines.failed').map(
        ({ attributes }) => attributes,
      ),
    ).toEqual([failure]);
  });

  it('no name of a rule, a scorecard or an entity is in it', async () => {
    const MARKER = `marker-${randomUUID()}`;
    const rule = { ...within(HAS_OWNER, 30, [7]), identifier: MARKER, title: MARKER };
    const tenant = await world.settled({ [MARKER]: { ...NO_OWNER, note: MARKER } }, [
      { ...WITH_DEADLINE, identifier: MARKER, title: MARKER, rules: [rule] },
    ]);
    tenant.advance(23 * DAY + HOUR);
    // Only what the turn itself tells: a write names its entity in its span.
    await harness.reset();

    expect(await tell(tenant)).toEqual(told(1));

    await harness.forceFlush();
    expect(finishedSpans(harness.spanExporter, SPAN)).toHaveLength(1);
    const all = JSON.stringify([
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
    expect(all).not.toContain(MARKER);
  });
});
