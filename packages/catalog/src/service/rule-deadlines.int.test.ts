/**
 * Tasks 2.3 and 2.4 of 057-scorecard-deadlines (design D1, D2, D4 and D8; spec scorecards, "A rule has
 * a deadline"): the dates that the loop keeps, the exceptions as it sees them, and when it opens and
 * closes. The notices are of 3.1, and who asks for an exception of 4.2.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { gate } from './__fixtures__/entities-query-helpers.js';
import {
  DAY,
  daysAfter,
  openDeadlinesWorld,
  OWNER_IN_30,
  WITH_DEADLINE,
  within,
  type DeadlinesTenant,
  type DeadlinesWorld,
} from './__fixtures__/rule-deadlines-helpers.js';
import {
  GOOD,
  HAS_LANGUAGE,
  HAS_OWNER,
  HOUR,
  MINUTE,
  NO_OWNER,
  PRODUCTION,
  PROPERTIES,
  RECENT,
  START,
} from './__fixtures__/rule-results-helpers.js';
import { sharedGroup } from './__fixtures__/scorecard-group-helpers.js';
import {
  condition,
  PORT_LEVELS,
  query,
  refusal,
  ruleOf,
  scorecardOf,
} from './__fixtures__/scorecard-helpers.js';

let world: DeadlinesWorld;

beforeAll(async () => {
  world = await openDeadlinesWorld();
}, 60_000);

afterAll(async () => {
  await world.end();
}, 60_000);

const OWNER_API = 'production/has-owner:api';
const NOTHING = { dates: 0, walks: 0, cursors: 0 };
const NO_RESULTS = { results: 0, walks: 0, cursors: 0 };
const names = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `s${String(index)}`);

/** A tenant where `api` broke `has-owner` one minute after `START`. */
async function broken(cards: readonly Record<string, unknown>[] = [WITH_DEADLINE]) {
  const tenant = await world.settled({ api: GOOD, web: GOOD }, cards);
  tenant.advance(MINUTE);
  const since = tenant.clock.now;
  const cause = await tenant.put('api', NO_OWNER);
  await tenant.settle();
  expect(await tenant.names(), 'so that nothing is compared with nothing').toEqual([OWNER_API]);
  return { tenant, since, cause };
}

/** Another change of `api`, which still does not have an owner. */
async function touch(tenant: DeadlinesTenant): Promise<void> {
  await tenant.put('api', { ...NO_OWNER, note: String(tenant.clock.now.getTime()) });
  await tenant.settle();
}

describe('An entity that changes (2.3)', () => {
  it('A rule breaks: its date is that moment and the days of the rule', async () => {
    const { tenant, since, cause } = await broken();

    expect(await tenant.dates()).toEqual({
      [OWNER_API]: {
        basis: expect.any(String) as string,
        since,
        due_at: daysAfter(since, 30),
        notice_at: daysAfter(since, 23),
        told_due_at: null,
        causes: [cause],
        more_causes: false,
      },
    });
  });

  it('It is repaired: it has no date. It breaks again: it starts again', async () => {
    const { tenant } = await broken();

    tenant.advance(5 * DAY);
    await tenant.put('api', GOOD);
    await tenant.settle();
    expect(await tenant.dates()).toEqual({});

    tenant.advance(DAY);
    const again = await tenant.put('api', NO_OWNER);
    await tenant.settle();
    expect(await tenant.dateOf(OWNER_API)).toMatchObject({
      since: tenant.clock.now,
      due_at: daysAfter(tenant.clock.now, 30),
      causes: [again],
    });
  });

  it('another change of an entity that is still broken moves nothing', async () => {
    const { tenant } = await broken();
    const before = await tenant.dates();

    tenant.advance(3 * DAY);
    await touch(tenant);

    expect(await tenant.dates()).toEqual(before);
  });

  it('a new entity has all the days', async () => {
    const { tenant } = await broken();
    tenant.advance(10 * DAY);

    await tenant.put('late', NO_OWNER);
    await tenant.settle();

    expect(await tenant.dateOf('production/has-owner:late')).toMatchObject({
      since: tenant.clock.now,
      due_at: daysAfter(tenant.clock.now, 30),
    });
  });

  it('it has a date only inside the filter, with all the days each time that it enters', async () => {
    const filter = query(condition('tier', '=', 'critical'));
    const outside = { ...NO_OWNER, tier: 'low' };
    const tenant = await world.settled({ api: outside }, [{ ...WITH_DEADLINE, filter }]);
    expect(await tenant.names()).toEqual([]);

    for (let time = 0; time < 2; time += 1) {
      tenant.advance(DAY);
      await tenant.put('api', NO_OWNER);
      await tenant.settle();
      expect(await tenant.dateOf(OWNER_API)).toMatchObject({
        since: tenant.clock.now,
        due_at: daysAfter(tenant.clock.now, 30),
      });

      tenant.advance(DAY);
      await tenant.put('api', outside);
      await tenant.settle();
      expect(await tenant.names()).toEqual([]);
    }
  });

  it('a rule with no deadline has no row', async () => {
    const tenant = await world.settled({ api: {} });

    expect(await tenant.names()).toEqual([OWNER_API]);
  });
});

describe('A definition that changes (2.3)', () => {
  it('It was already broken: it has all the days from when the deadline is added, and no cause', async () => {
    const tenant = await world.tenant({ api: GOOD }, [PRODUCTION]);
    await tenant.put('api', NO_OWNER);
    tenant.advance(100 * DAY);

    await tenant.edit('production', { rules: [OWNER_IN_30, HAS_LANGUAGE] });
    await tenant.settle();

    expect(await tenant.dateOf(OWNER_API)).toMatchObject({
      since: tenant.clock.now,
      due_at: daysAfter(tenant.clock.now, 30),
      causes: [],
      more_causes: false,
    });
  });

  it('a deadline that is added to a second rule gives it all its days, and moves no other', async () => {
    const tenant = await world.settled({ api: {} });
    const before = await tenant.dateOf(OWNER_API);
    tenant.advance(10 * DAY);

    await tenant.edit('production', { rules: [OWNER_IN_30, within(HAS_LANGUAGE, 5)] });
    await tenant.settle();

    expect(await tenant.dates()).toEqual({
      [OWNER_API]: before,
      'production/has-language:api': expect.objectContaining({
        since: tenant.clock.now,
        due_at: daysAfter(tenant.clock.now, 5),
        causes: [],
      }) as unknown,
    });
  });

  it.each([
    ['less', 20],
    ['more', 60],
  ])('%s days move the date, with the same start', async (_, days) => {
    const { tenant, since } = await broken();
    const before = await tenant.dateOf(OWNER_API);

    tenant.advance(DAY);
    await tenant.edit('production', { rules: [within(HAS_OWNER, days, [7, 1]), HAS_LANGUAGE] });
    await tenant.settle();

    expect(await tenant.dates()).toEqual({
      [OWNER_API]: {
        ...before,
        due_at: daysAfter(since, days),
        notice_at: daysAfter(since, days - 7),
      },
    });
  });

  it('another query starts that rule again, and only that one', async () => {
    const rules = [OWNER_IN_30, within(HAS_LANGUAGE, 30)];
    const tenant = await world.settled({ api: {} }, [scorecardOf('production', rules)]);
    const before = await tenant.dates();
    expect(Object.keys(before)).toHaveLength(2);

    tenant.advance(DAY);
    const other = ruleOf('has-owner', 'Silver', condition('owner', '=', 'eva'));
    await tenant.edit('production', { rules: [within(other, 30, [7, 1]), rules[1]] });
    await tenant.settle();

    const after = await tenant.dates();
    expect(after['production/has-language:api']).toEqual(before['production/has-language:api']);
    expect(after[OWNER_API]).toMatchObject({
      since: tenant.clock.now,
      due_at: daysAfter(tenant.clock.now, 30),
      causes: [],
    });
  });

  const copper = PORT_LEVELS.map((level) =>
    level.title === 'Bronze' ? { ...level, title: 'Copper' } : level,
  );
  const rust = ruleOf('has-language', 'Gold', condition('language', '=', 'rust'));
  const big = ruleOf('big', 'Bronze', condition('replicas', '>', 1));
  it.each<[string, Record<string, unknown>]>([
    ['the query of another rule', { rules: [OWNER_IN_30, rust] }],
    ['a rule more', { rules: [OWNER_IN_30, HAS_LANGUAGE, big] }],
    ['a rule less', { rules: [OWNER_IN_30] }],
    ['the order of the rules', { rules: [HAS_LANGUAGE, OWNER_IN_30] }],
    ['the title of the scorecard', { title: 'New' }],
    ['the title of the rule', { rules: [{ ...OWNER_IN_30, title: 'Answers' }, HAS_LANGUAGE] }],
    ['the title of a level', { levels: copper }],
    ['the level of the rule', { rules: [{ ...OWNER_IN_30, level: 'Bronze' }, HAS_LANGUAGE] }],
  ])('%s moves nothing', async (_, overrides) => {
    const { tenant } = await broken();
    const before = await tenant.dates();
    tenant.advance(3 * DAY);

    await tenant.edit('production', overrides);
    await tenant.settle();
    await touch(tenant);

    expect(await tenant.dates()).toEqual(before);
  });

  it('a rule that loses its deadline has no row, and the other one keeps its own', async () => {
    const rules = [OWNER_IN_30, within(HAS_LANGUAGE, 30)];
    const tenant = await world.settled({ api: {} }, [scorecardOf('production', rules)]);
    const kept = await tenant.dateOf(OWNER_API);
    expect(await tenant.names()).toHaveLength(2);

    await tenant.edit('production', { rules: [OWNER_IN_30, HAS_LANGUAGE] });
    await tenant.settle();

    expect(await tenant.dates()).toEqual({ [OWNER_API]: kept });
  });

  const { language, ...withoutLanguage } = PROPERTIES;
  it.each([
    ['is deleted', withoutLanguage],
    ['has another type', { ...withoutLanguage, language: PROPERTIES['replicas'] }],
  ])(
    'a rule that cannot be checked has no date: its property %s, and comes back',
    async (_, properties) => {
      expect(language).toBeDefined();
      const isGo = within(ruleOf('is-go', 'Gold', condition('language', '=', 'go')), 30);
      const tenant = await world.settled({ api: {} }, [
        scorecardOf('production', [OWNER_IN_30, isGo]),
      ]);
      const before = await tenant.dates();
      expect(Object.keys(before)).toEqual([OWNER_API, 'production/is-go:api']);

      tenant.advance(DAY);
      await tenant.setProperties(properties);
      await tenant.settle();
      expect(await tenant.dates()).toEqual({ [OWNER_API]: before[OWNER_API] });

      tenant.advance(DAY);
      await tenant.setProperties(PROPERTIES);
      await tenant.settle();
      expect((await tenant.dates())['production/is-go:api']).toMatchObject({
        since: tenant.clock.now,
        due_at: daysAfter(tenant.clock.now, 30),
      });
    },
  );
});

describe('Time (2.3)', () => {
  it('a rule about dates breaks with the time only, within an hour, and nobody is the cause', async () => {
    // Out of the last month half an hour after `START`.
    const deployed = { deployedAt: '2026-02-10T12:30:00.000Z' };
    const tenant = await world.settled({ api: deployed }, [
      scorecardOf('dated', [within(RECENT, 30)]),
    ]);
    expect(await tenant.names()).toEqual([]);

    tenant.advance(HOUR);
    await tenant.settle();

    const first = await tenant.dates();
    expect(first).toMatchObject({
      'dated/recent-deploy:api': {
        since: tenant.clock.now,
        due_at: daysAfter(tenant.clock.now, 30),
        causes: [],
      },
    });

    tenant.advance(HOUR);
    await tenant.settle();
    expect(await tenant.dates(), 'the next pass moves nothing').toEqual(first);
  });
});

describe('The steps (2.3)', () => {
  it('a pass over more entities than the limit goes in parts, and the changes too', async () => {
    const all = names(5);
    const tenant = await world.tenant(Object.fromEntries(all.map((name) => [name, NO_OWNER])));
    const small = tenant.deadlinesWith({ entities: 2 });

    const pass = await tenant.settle(small);
    expect(await tenant.names()).toEqual(all.map((name) => `production/has-owner:${name}`));

    for (const name of all) await tenant.put(name, GOOD);
    const changes = await tenant.settle(small);
    expect(await tenant.names()).toEqual([]);

    for (const steps of [pass, changes]) {
      expect(Math.max(...steps.map(({ entities }) => entities))).toBeLessThanOrEqual(2);
    }
  });

  it('two workers at the same time: one saves, and the other one is lost', async () => {
    const tenant = await world.settled({ api: GOOD });
    tenant.advance(MINUTE);
    const cause = await tenant.put('api', NO_OWNER);
    const both = gate();
    let waiting = 0;
    const step = async () => {
      const { pool } = world.actingBetween(async () => {
        waiting += 1;
        if (waiting === 2) both.open();
        await both.opened;
      });
      try {
        return await tenant.step(pool);
      } finally {
        both.open();
      }
    };

    const steps = await Promise.all([step(), step()]);

    expect(steps.map(({ outcome }) => outcome).sort()).toEqual(['lost', 'moved']);
    const since = tenant.clock.now;
    tenant.advance(MINUTE);
    await tenant.settle();
    expect(await tenant.dates()).toMatchObject({ [OWNER_API]: { since, causes: [cause] } });
  });

  it.each<[string, (tenant: DeadlinesTenant) => Promise<unknown>, string[]]>([
    [
      'an entity',
      (tenant) => tenant.remove('api'),
      ['other/has-owner:web', 'production/has-owner:web'],
    ],
    [
      'a scorecard',
      (tenant) => tenant.removeCard('production'),
      ['other/has-owner:api', 'other/has-owner:web'],
    ],
  ])('%s that is deleted between reading and saving gives no error', async (_, remove, left) => {
    const cards = [WITH_DEADLINE, scorecardOf('other', [OWNER_IN_30])];
    const tenant = await world.settled({ api: GOOD, web: GOOD }, cards);
    await tenant.put('api', NO_OWNER);
    await tenant.put('web', NO_OWNER);
    const { pool, state } = world.actingBetween(() => remove(tenant));

    await tenant.settle(tenant.deadlinesWith(undefined, pool));

    expect(state.hasActed).toBe(true);
    expect(await tenant.names()).toEqual(left);
  });

  it('another organization is not touched', async () => {
    const { tenant: another } = await broken();
    const [before, place] = [await another.dates(), await another.place()];
    await another.put('web', NO_OWNER);

    const { tenant } = await broken();
    await tenant.edit('production', { rules: [HAS_OWNER, HAS_LANGUAGE] });
    await tenant.settle();

    expect(await tenant.sizes()).toEqual(NOTHING);
    expect(await another.dates()).toEqual(before);
    expect(await another.place()).toEqual(place);
  });
});

describe('The next notice (2.3)', () => {
  it.each<[string, Record<string, unknown>, number]>([
    ['the first reminder', within(HAS_OWNER, 30, [1, 7]), 23],
    ['the end, with no reminders', within(HAS_OWNER, 30), 30],
  ])('is %s', async (_, rule, days) => {
    const { tenant, since } = await broken([scorecardOf('production', [rule])]);

    expect((await tenant.dateOf(OWNER_API)).notice_at).toEqual(daysAfter(since, days));
  });

  it('is the first one after now, when another date leaves a reminder behind', async () => {
    const { tenant, since } = await broken();
    tenant.advance(3 * DAY);

    // The reminder of 7 days was one day after it broke.
    await tenant.edit('production', { rules: [within(HAS_OWNER, 8, [7, 1]), HAS_LANGUAGE] });
    await tenant.settle();

    expect(await tenant.dateOf(OWNER_API)).toMatchObject({
      due_at: daysAfter(since, 8),
      notice_at: daysAfter(since, 7),
    });
  });

  it('one that waits for its turn is not lost with another step of the same entity', async () => {
    const { tenant, since } = await broken();

    tenant.advance(25 * DAY);
    await touch(tenant);
    expect((await tenant.dateOf(OWNER_API)).notice_at).toEqual(daysAfter(since, 23));

    tenant.advance(10 * DAY);
    await touch(tenant);
    expect((await tenant.dateOf(OWNER_API)).notice_at).toEqual(daysAfter(since, 23));
  });

  it('is the end, when less days leave it in the past', async () => {
    const { tenant, since } = await broken();
    tenant.advance(20 * DAY);

    await tenant.edit('production', { rules: [within(HAS_OWNER, 10, [7, 1]), HAS_LANGUAGE] });
    await tenant.settle();

    const due = daysAfter(since, 10);
    expect(await tenant.dateOf(OWNER_API)).toMatchObject({ due_at: due, notice_at: due });
  });

  it('is none for an end that was told, also when it goes and comes back', async () => {
    const short = scorecardOf('production', [within(HAS_OWNER, 10), HAS_LANGUAGE]);
    const { tenant, since } = await broken([short]);
    const told = daysAfter(since, 10);
    tenant.advance(11 * DAY);
    await tenant.tell('has-owner');
    await touch(tenant);
    expect(await tenant.dateOf(OWNER_API)).toMatchObject({ notice_at: null, told_due_at: told });

    await tenant.edit('production', { rules: [within(HAS_OWNER, 30), HAS_LANGUAGE] });
    await tenant.settle();
    expect(await tenant.dateOf(OWNER_API)).toMatchObject({
      due_at: daysAfter(since, 30),
      notice_at: daysAfter(since, 30),
      told_due_at: told,
    });

    await tenant.edit('production', { rules: [within(HAS_OWNER, 10), HAS_LANGUAGE] });
    await tenant.settle();
    expect(await tenant.dateOf(OWNER_API)).toMatchObject({
      due_at: told,
      notice_at: null,
      told_due_at: told,
    });
  });
});

describe('The exceptions (2.3)', () => {
  it('an approved one that ends later gives its end, and the reminders of that date', async () => {
    const { tenant, since } = await broken();
    const until = daysAfter(since, 60);
    const exception = await tenant.except('api', 'has-owner', until, 'approved');

    await touch(tenant);

    expect(await tenant.dateOf(OWNER_API)).toMatchObject({
      since,
      due_at: until,
      notice_at: daysAfter(until, -7),
    });
    expect(await tenant.stateOf(exception)).toBe('approved');
  });

  it('the date of the rule stays when it is later than the end of the exception', async () => {
    const { tenant, since } = await broken();
    await tenant.except('api', 'has-owner', daysAfter(since, 40), 'approved');

    await tenant.edit('production', { rules: [within(HAS_OWNER, 90), HAS_LANGUAGE] });
    await tenant.settle();

    expect((await tenant.dateOf(OWNER_API)).due_at).toEqual(daysAfter(since, 90));
  });

  it('one that waits moves nothing', async () => {
    const { tenant, since } = await broken();
    const before = await tenant.dates();
    const exception = await tenant.except('api', 'has-owner', daysAfter(since, 60), 'waiting');

    await touch(tenant);

    expect(await tenant.dates()).toEqual(before);
    expect(await tenant.stateOf(exception)).toBe('waiting');
  });

  it('one that waits ends when the rule is passed', async () => {
    const { tenant, since } = await broken();
    const exception = await tenant.except('api', 'has-owner', daysAfter(since, 60), 'waiting');

    await tenant.put('api', GOOD);
    await tenant.settle();

    expect(await tenant.stateOf(exception)).toBe('ended');
  });

  it('an approved one stays when the rule is passed, and counts if it breaks again', async () => {
    const { tenant, since } = await broken();
    const until = daysAfter(since, 60);
    const exception = await tenant.except('api', 'has-owner', until, 'approved');

    await tenant.put('api', GOOD);
    await tenant.settle();
    expect(await tenant.names()).toEqual([]);
    expect(await tenant.stateOf(exception)).toBe('approved');

    tenant.advance(DAY);
    await tenant.put('api', NO_OWNER);
    await tenant.settle();
    expect(await tenant.dateOf(OWNER_API)).toMatchObject({
      since: tenant.clock.now,
      due_at: until,
    });
  });

  it('it ends, and that end was told: another change of the entity tells nothing again', async () => {
    const { tenant, since } = await broken();
    await tenant.except('api', 'has-owner', daysAfter(since, 60), 'approved');
    await touch(tenant);
    tenant.advance(61 * DAY);
    await tenant.tell('has-owner');

    await touch(tenant);

    const { due_at: due, notice_at: notice } = await tenant.dateOf(OWNER_API);
    expect(notice).toBeNull();
    expect(due.getTime(), 'it is late').toBeLessThan(tenant.clock.now.getTime());
  });

  /** `api` has one that waits, and `web` one that is approved. */
  async function withBoth() {
    const tenant = await world.settled({ api: NO_OWNER, web: NO_OWNER });
    const until = daysAfter(START, 60);
    const waiting = await tenant.except('api', 'has-owner', until, 'waiting');
    const approved = await tenant.except('web', 'has-owner', until, 'approved');
    return {
      tenant,
      states: async () => [await tenant.stateOf(waiting), await tenant.stateOf(approved)],
    };
  }

  it('both end when the query of the rule changes', async () => {
    const { tenant, states } = await withBoth();

    const other = ruleOf('has-owner', 'Silver', condition('owner', '=', 'eva'));
    await tenant.edit('production', { rules: [within(other, 30), HAS_LANGUAGE] });
    await tenant.settle();

    expect(await states()).toEqual(['ended', 'ended']);
    const due = daysAfter(tenant.clock.now, 30);
    expect(await tenant.dates()).toMatchObject({
      [OWNER_API]: { due_at: due },
      'production/has-owner:web': { due_at: due },
    });
  });

  it('no other change of the scorecard ends them', async () => {
    const { tenant, states } = await withBoth();

    const rules = [{ ...within(HAS_OWNER, 20), title: 'Answers', level: 'Bronze' }];
    await tenant.edit('production', { title: 'New', rules });
    await tenant.settle();

    expect(await states()).toEqual(['waiting', 'approved']);
  });

  it('both end with the last deadline', async () => {
    const { tenant, states } = await withBoth();

    await tenant.edit('production', { rules: [HAS_OWNER, HAS_LANGUAGE] });
    await tenant.settle();

    expect(await states()).toEqual(['ended', 'ended']);
  });
});

describe('It opens and closes (2.4)', () => {
  it('with a deadline and no trigger there are dates, and no event and no result', async () => {
    const { tenant } = await broken();
    await tenant.put('web', NO_OWNER);
    const before = await tenant.seqs();
    await tenant.settle();

    expect(await tenant.names()).toEqual([OWNER_API, 'production/has-owner:web']);
    expect(await tenant.events()).toEqual([]);
    expect(await tenant.seqs(), 'no change of any kind').toEqual(before);
    expect(await tenant.counts()).toEqual(NO_RESULTS);
  });

  it('a scorecard with no deadline opens nothing', async () => {
    const tenant = await world.tenant({ api: NO_OWNER }, [PRODUCTION]);
    await tenant.edit('production', { title: 'New' });

    expect(await tenant.step()).toMatchObject({ outcome: 'idle', entities: 0 });

    expect(await tenant.sizes()).toEqual(NOTHING);
  });

  it.each<[string, (tenant: DeadlinesTenant) => Promise<unknown>]>([
    [
      'a scorecard that is created',
      (tenant) => world.scorecards.create(tenant.admin, WITH_DEADLINE),
    ],
    [
      'a scorecard that is changed',
      async (tenant) => {
        await world.scorecards.create(tenant.admin, PRODUCTION);
        expect(await tenant.sizes()).toEqual(NOTHING);
        await tenant.edit('production', { rules: [OWNER_IN_30] });
      },
    ],
    [
      'a group that is created',
      (tenant) =>
        world.groups.create(tenant.admin, groupWith([{ ...OWNER_IN_30, level: 'Bronze' }])),
    ],
    [
      'a group that is changed',
      async (tenant) => {
        const rule = { ...HAS_OWNER, level: 'Bronze' };
        const { version } = await world.groups.create(tenant.admin, groupWith([rule]));
        expect(await tenant.sizes()).toEqual(NOTHING);
        await world.groups.update(tenant.admin, {
          group: 'readiness',
          expectedVersion: version,
          ...groupWith([within(rule, 30)]),
        });
      },
    ],
  ])('%s with a deadline opens it', async (_, save) => {
    const tenant = await world.tenant({ api: NO_OWNER, web: GOOD }, []);
    expect(await tenant.sizes()).toEqual(NOTHING);

    await save(tenant);

    expect(await tenant.sizes()).toMatchObject({ cursors: 1 });
    await tenant.settle();
    const dates = Object.entries(await tenant.dates());
    expect(dates.map(([name]) => name.split('/')[1])).toEqual(['has-owner:api']);
    expect(dates[0]?.[1]).toMatchObject({ since: tenant.clock.now, causes: [] });
  });

  const groupWith = (rules: readonly unknown[]): Record<string, unknown> =>
    sharedGroup({ blueprints: ['service'], rules });

  it.each<[string, (tenant: DeadlinesTenant) => Promise<unknown>]>([
    ['is taken out', (tenant) => tenant.edit('production', { rules: [HAS_OWNER, HAS_LANGUAGE] })],
    ['goes with its scorecard', (tenant) => tenant.removeCard('production')],
  ])('it closes when the last deadline %s', async (_, takeOut) => {
    const { tenant } = await broken();
    expect(await tenant.sizes()).toEqual({ dates: 1, walks: 1, cursors: 1 });

    await takeOut(tenant);
    await tenant.settle();

    expect(await tenant.sizes()).toEqual(NOTHING);
    expect(await tenant.step()).toMatchObject({ outcome: 'idle', entities: 0 });
  });

  it('a scorecard that is saved while it closes keeps it open', async () => {
    const withoutDeadline = async () => {
      const { tenant } = await broken();
      await tenant.edit('production', { rules: [HAS_OWNER, HAS_LANGUAGE] });
      return tenant;
    };
    // Which step closes it.
    const twin = await withoutDeadline();
    let closing = 0;
    while ((await twin.sizes())?.cursors === 1 && closing < 20) {
      await twin.step();
      closing += 1;
    }
    expect(await twin.sizes()).toEqual(NOTHING);

    const tenant = await withoutDeadline();
    for (let step = 1; step < closing; step += 1) await tenant.step();
    const { pool, state } = world.actingBetween(() =>
      world.scorecards.create(tenant.admin, scorecardOf('other', [OWNER_IN_30])),
    );
    await tenant.step(pool);

    expect(state.hasActed).toBe(true);
    expect(await tenant.sizes()).toMatchObject({ cursors: 1 });
    await tenant.settle();
    expect(await tenant.names()).toEqual(['other/has-owner:api']);
  });

  it('a step with nothing to do leaves its next turn within a minute', async () => {
    const { tenant } = await broken();
    tenant.advance(10 * MINUTE);

    expect(await tenant.step()).toMatchObject({ outcome: 'idle', entities: 0 });

    const next = (await tenant.place())?.next_at.getTime();
    expect(next).toBeGreaterThanOrEqual(tenant.clock.now.getTime());
    expect(next).toBeLessThanOrEqual(tenant.clock.now.getTime() + MINUTE);
  });

  it('a scorecard of a system blueprint cannot have a deadline', async () => {
    const tenant = await world.tenant({}, []);
    const rule = ruleOf('has-email', 'Bronze', condition('contactEmail', 'isNotEmpty'));
    const people = (own: Record<string, unknown>) => ({
      ...scorecardOf('people', [own]),
      blueprint: '_user',
    });

    const refused = await refusal(world.scorecards.create(tenant.admin, people(within(rule, 30))));

    expect(refused.paths).toEqual(['/rules/0/deadline']);
    expect(await tenant.sizes()).toEqual(NOTHING);
    // Without it, the same one is as today.
    await world.scorecards.create(tenant.admin, people(rule));
  });
});
