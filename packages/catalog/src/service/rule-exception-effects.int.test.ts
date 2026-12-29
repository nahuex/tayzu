/**
 * Task 4.4 of 057-scorecard-deadlines (design D4 and D3; spec scorecards, "An exception gives more
 * time"): what an approved exception does to the date of its rule and to its notices, and that it changes
 * no level, filter or number.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DAY, daysAfter, within } from './__fixtures__/rule-deadlines-helpers.js';
import {
  type ExceptionsTenant,
  type ExceptionsWorld,
  inDays,
  inTheFuture,
  MODERATOR,
  openExceptionsWorld,
} from './__fixtures__/rule-exceptions-helpers.js';
import {
  GOOD,
  HAS_LANGUAGE,
  HAS_OWNER,
  MINUTE,
  NO_OWNER,
} from './__fixtures__/rule-results-helpers.js';
import { createRuleNotices } from './rule-notices.js';

let world: ExceptionsWorld;

beforeAll(async () => {
  world = await openExceptionsWorld();
}, 60_000);

afterAll(async () => {
  await world.end();
}, 60_000);

const OWNER_API = 'production/has-owner:api';
const REMINDER = 'reminder_date';
const DUE = 'due_date';
const SERVICE = { blueprint: 'service' };

const eva = (tenant: ExceptionsTenant) => tenant.person('eva', MODERATOR);

/** Tells all that came, at the clock of the tenant. */
async function tellAll({ tenantId, clock }: ExceptionsTenant): Promise<void> {
  const notices = createRuleNotices({ pool: world.app, now: () => clock.now });
  for (let count = 0; count < 50; count += 1) {
    if ((await notices.tell(tenantId, { isTold: true })).outcome === 'idle') return;
  }
  throw new Error('it is never idle');
}

/** The property of each notice, and the end that it says. */
const notices = async (tenant: ExceptionsTenant): Promise<string[]> =>
  (await tenant.events()).map(({ snapshot }) => {
    const { timer, after } = snapshot as unknown as {
      readonly timer: { readonly property: string };
      readonly after: { readonly due_date: string };
    };
    return `${timer.property} ${after.due_date}`;
  });

/** The entities that the page of the scorecard says are late. */
const late = async (tenant: ExceptionsTenant): Promise<string[]> => {
  const input = { ...SERVICE, scorecard: 'production', late: true };
  const { items } = await world.deadlines.list(tenant.admin, input);
  return items.map(({ entity }) => entity.identifier);
};

describe('More time (4.4)', () => {
  it.each([
    ['before it is late', 10, []],
    ['when it is late', 40, ['api']],
  ])('approved %s: the date is the end of the exception', async (_when, daysAgo, before) => {
    const tenant = await world.broken({ api: NO_OWNER }, { daysAgo });
    const own = await tenant.dateOf(OWNER_API);
    expect(await late(tenant)).toEqual(before);
    const until = inDays(60);

    const id = await tenant.ask(tenant.person('ana'), { until: until.toISOString() });
    expect(await tenant.dateOf(OWNER_API), 'one that waits has no effect').toEqual(own);
    await world.exceptions.approve(eva(tenant), { exception: id });

    expect(await tenant.dateOf(OWNER_API)).toEqual({
      ...own,
      due_at: until,
      notice_at: daysAfter(until, -7),
    });
    expect(await late(tenant)).toEqual([]);
  });

  it('the date is the later one, when the rule has more days now than when it was asked', async () => {
    const tenant = await world.broken();
    const id = await tenant.ask(tenant.person('ana'), { until: inTheFuture(30) });
    await tenant.edit('production', { rules: [within(HAS_OWNER, 90, [7, 1]), HAS_LANGUAGE] });
    await tenant.settle();
    const own = daysAfter(tenant.since, 90);
    expect((await tenant.dateOf(OWNER_API)).due_at).toEqual(own);

    await world.exceptions.approve(eva(tenant), { exception: id });

    expect((await tenant.dateOf(OWNER_API)).due_at).toEqual(own);
    expect(await tenant.stateOf(id)).toBe('approved');
  });

  it('only of that rule and of that entity', async () => {
    const rules = [within(HAS_OWNER, 30), within(HAS_LANGUAGE, 30)];
    const tenant = await world.broken(
      { api: {}, web: {} },
      { cards: [{ ...SERVICE, identifier: 'production', title: 'Production', rules }] },
    );
    const before = await tenant.dates();
    expect(Object.keys(before)).toHaveLength(4);
    const until = inDays(60);

    await tenant.approved({ until: until.toISOString() });

    expect(await tenant.dates()).toEqual({
      ...before,
      [OWNER_API]: { ...before[OWNER_API], due_at: until, notice_at: until },
    });
  });

  it('the loop keeps it, when the entity, another rule or the scorecard change', async () => {
    const tenant = await world.broken();
    const until = inDays(60);
    await tenant.approved({ until: until.toISOString() });
    const approved = await tenant.dateOf(OWNER_API);

    await tenant.touch('api', NO_OWNER);
    expect(await tenant.dateOf(OWNER_API)).toEqual(approved);
    await tenant.edit('production', {
      title: 'Another title',
      rules: [within(HAS_OWNER, 30, [7, 1])],
    });
    await tenant.settle();
    expect(await tenant.dateOf(OWNER_API)).toEqual(approved);
  });

  it('it is passed and breaks again before the end: somebody approved that date', async () => {
    const tenant = await world.broken();
    const until = inDays(60);
    const id = await tenant.approved({ until: until.toISOString() });

    await tenant.write('api', GOOD);
    await tenant.settle();
    expect(await tenant.dates()).toEqual({});
    expect(await tenant.stateOf(id)).toBe('approved');
    tenant.advance(MINUTE);
    await tenant.write('api', NO_OWNER);
    await tenant.settle();

    // All its days again would end before.
    expect((await tenant.dateOf(OWNER_API)).due_at).toEqual(until);
  });

  it('the approval comes between the reading and the saving of the loop: it is not lost', async () => {
    const tenant = await world.broken();
    const until = inDays(60);
    const id = await tenant.ask(tenant.person('ana'), { until: until.toISOString() });
    await tenant.write('api', { ...NO_OWNER, note: 'changed' });
    const { pool, state } = world.actingBetween(() =>
      world.exceptions.approve(eva(tenant), { exception: id }),
    );

    await tenant.step(pool);
    expect(state.hasActed).toBe(true);
    await tenant.settle();

    expect(await tenant.stateOf(id)).toBe('approved');
    expect((await tenant.dateOf(OWNER_API)).due_at).toEqual(until);
  });

  it('the loop and the approval at the same time: both end, and the date is the new one', async () => {
    for (let round = 0; round < 3; round += 1) {
      const tenant = await world.broken();
      const until = inDays(60);
      const id = await tenant.ask(tenant.person('ana'), { until: until.toISOString() });
      await tenant.write('api', { ...NO_OWNER, note: 'changed' });

      await Promise.all([
        tenant.settle(),
        world.exceptions.approve(eva(tenant), { exception: id }),
        tenant.settle(),
      ]);
      await tenant.settle();

      expect(await tenant.stateOf(id)).toBe('approved');
      expect((await tenant.dateOf(OWNER_API)).due_at).toEqual(until);
    }
  });
});

describe('The notices (4.4)', () => {
  it('the reminders are of the new date, and nothing is told on the old one', async () => {
    const tenant = await world.broken();
    const until = inDays(60);
    const { due_at: own } = await tenant.dateOf(OWNER_API);
    await tenant.approved({ until: until.toISOString() });

    tenant.clock.now = daysAfter(own, 1);
    await tellAll(tenant);
    expect(await notices(tenant)).toEqual([]);

    tenant.clock.now = daysAfter(until, -7);
    await tellAll(tenant);
    tenant.clock.now = daysAfter(until, -1);
    await tellAll(tenant);

    const reminder = `${REMINDER} ${until.toISOString()}`;
    expect(await notices(tenant)).toEqual([reminder, reminder]);
  });

  it('It ends: the service is late, and it is told once more', async () => {
    const tenant = await world.broken({ api: NO_OWNER }, { daysAgo: 40 });
    const { due_at: own } = await tenant.dateOf(OWNER_API);
    await tellAll(tenant);
    const first = `${DUE} ${own.toISOString()}`;
    expect(await notices(tenant), 'it was late').toEqual([first]);
    // So that no reminder comes between them.
    const until = new Date(Date.now() + DAY / 2);
    await tenant.approved({ until: until.toISOString() });

    tenant.clock.now = new Date(until.getTime() - 1);
    await tellAll(tenant);
    expect(await notices(tenant)).toEqual([first]);

    tenant.clock.now = until;
    await tellAll(tenant);
    const both = [first, `${DUE} ${until.toISOString()}`];
    expect(await notices(tenant)).toEqual(both);

    // The loop looks at it again, after its end.
    tenant.advance(DAY);
    await tenant.touch('api', NO_OWNER);
    await tellAll(tenant);
    expect(await notices(tenant)).toEqual(both);
    const { due_at: due } = await tenant.dateOf(OWNER_API);
    expect(due.getTime()).toBeLessThanOrEqual(until.getTime());
  });

  it('one that is taken back puts the date of the rule back, and what was told is not told again', async () => {
    const tenant = await world.broken({ api: NO_OWNER }, { daysAgo: 40 });
    await tellAll(tenant);
    const own = await tenant.dateOf(OWNER_API);
    const told = await notices(tenant);
    expect(told).toHaveLength(1);
    const id = await tenant.approved();
    expect(await late(tenant)).toEqual([]);

    await world.exceptions.revoke(eva(tenant), { exception: id });

    expect(await tenant.dateOf(OWNER_API)).toEqual(own);
    expect(await late(tenant)).toEqual(['api']);
    await tellAll(tenant);
    expect(await notices(tenant)).toEqual(told);
  });
});

describe('One that gives no time (4.4)', () => {
  it('taken back before it is late: everything is as it was, also after the loop', async () => {
    const tenant = await world.broken();
    const own = await tenant.dateOf(OWNER_API);

    const id = await tenant.approved();
    expect(await tenant.dateOf(OWNER_API)).not.toEqual(own);
    await world.exceptions.revoke(eva(tenant), { exception: id });

    expect(await tenant.dateOf(OWNER_API)).toEqual(own);
    await tenant.touch('api', NO_OWNER);
    expect(await tenant.dateOf(OWNER_API)).toEqual(own);
  });

  it('refused, or taken back by who asked: nothing changes', async () => {
    const tenant = await world.broken();
    const before = await tenant.dates();
    const ana = tenant.person('ana');

    await world.exceptions.reject(eva(tenant), { exception: await tenant.ask(ana) });
    expect(await tenant.dates()).toEqual(before);
    await world.exceptions.withdraw(ana, { exception: await tenant.ask(ana) });
    expect(await tenant.dates()).toEqual(before);
    await tenant.touch('api', NO_OWNER);
    expect(await tenant.dates()).toEqual(before);
  });
});

describe('It does not change the level (4.4)', () => {
  it('no level, number or filter: they are the same before, while it waits, approved and after', async () => {
    const tenant = await world.broken({ api: NO_OWNER, web: GOOD, bare: {} }, { daysAgo: 40 });
    const scorecard = 'production';
    const entities = ['api', 'web', 'bare'];
    const withLevel = async (value: string) => {
      const rules = [{ scorecard, operator: '=', value }];
      const { items } = await world.entities.query(tenant.admin, {
        ...SERVICE,
        query: { combinator: 'and', rules },
      });
      return items.map(({ identifier }) => identifier);
    };
    const numbers = async (): Promise<string> =>
      JSON.stringify([
        await world.scorecards.ofEntity(tenant.admin, { ...SERVICE, entity: 'api' }),
        await world.scorecards.summary(tenant.admin, { ...SERVICE, scorecard }),
        await world.scorecards.levels(tenant.admin, { ...SERVICE, entities }),
        await withLevel('Basic'),
        await withLevel('Gold'),
      ]);
    expect([await withLevel('Basic'), await withLevel('Gold')], 'not vacuous').toEqual([
      ['api', 'bare'],
      ['web'],
    ]);
    const before = await numbers();

    const id = await tenant.ask(tenant.person('ana'));
    expect(await numbers(), 'it waits').toBe(before);
    await world.exceptions.approve(eva(tenant), { exception: id });
    expect(await numbers(), 'approved').toBe(before);
    await tenant.settle();
    expect(await numbers(), 'after the loop').toBe(before);
    await world.exceptions.revoke(eva(tenant), { exception: id });
    expect(await numbers(), 'taken back').toBe(before);
  });
});
