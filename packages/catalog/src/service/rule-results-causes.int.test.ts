/**
 * Task 5.2 of 013-scorecards-integrations-and-groups (design D3): the changes that the event of a rule
 * names. Who caused each of them is of `@tayzu/workflows`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  GOOD,
  HAS_OWNER,
  HOUR,
  MINUTE,
  NO_OWNER,
  openResultsWorld,
  PROPERTIES,
  RECENT,
  type ResultsTenant,
  type ResultsWorld,
} from './__fixtures__/rule-results-helpers.js';
import { condition, ruleOf, scorecardOf } from './__fixtures__/scorecard-helpers.js';
import { TIMER } from './__fixtures__/timer-helpers.js';
import { createTimers } from './timers.js';

let world: ResultsWorld;

beforeAll(async () => {
  world = await openResultsWorld();
}, 60_000);

afterAll(async () => {
  await world.end();
}, 60_000);

async function started(...input: Parameters<ResultsWorld['tenant']>): Promise<ResultsTenant> {
  const tenant = await world.tenant(...input);
  await tenant.start();
  return tenant;
}

describe('The changes that caused it (5.2)', () => {
  it('Who broke it cannot approve: two people, and nothing of anybody else', async () => {
    const tenant = await started({ api: GOOD, web: GOOD });
    // Already evaluated.
    await tenant.put('api', { ...GOOD, note: 'before' }, tenant.as('user', 'eva'));
    await tenant.drain();

    const broken = await tenant.put('api', NO_OWNER, tenant.as('user', 'ana'));
    await tenant.put('web', { ...GOOD, note: 'other' }, tenant.as('user', 'eva'));
    await tenant.setProperties({ ...PROPERTIES, another: PROPERTIES['note'] });
    const edited = await tenant.put('api', { ...NO_OWNER, note: 'x' }, tenant.as('user', 'bea'));
    await tenant.drain();

    expect(await tenant.causes()).toEqual({ 'has-owner:api': [broken, edited] });
  });

  it('a sync after a workflow: both, also when the sync writes only the status', async () => {
    const tenant = await started({ api: GOOD });
    const run = tenant.as('workflow', 'break:00000000-0000-7000-8000-000000000001');
    const sync = tenant.as('integration', 'github');

    const byRun = await tenant.put('api', NO_OWNER, run);
    const bySync = await tenant.put('api', { ...NO_OWNER, note: 'x' }, sync);
    const { generation } = await world.entities.get(tenant.admin, {
      blueprint: 'service',
      identifier: 'api',
    });
    await world.entities.writeStatus(sync, {
      blueprint: 'service',
      identifier: 'api',
      properties: { health: 'ok' },
      observedGeneration: generation,
      source: 'github',
    });
    const byStatus = await tenant.seqOf('api');
    await tenant.drain();

    expect(new Set([byRun, bySync, byStatus]).size).toBe(3);
    // The last one of each author: both of the sync have the same.
    expect(await tenant.causes()).toEqual({ 'has-owner:api': [byRun, byStatus] });
  });

  it('every rule of one change has it', async () => {
    const tenant = await started({ api: GOOD });

    const cause = await tenant.put('api', {});
    await tenant.drain();

    expect(await tenant.causes()).toEqual({
      'has-owner:api': [cause],
      'has-language:api': [cause],
    });
  });

  it('nobody hides behind many changes of their own: one for each author, the last', async () => {
    const tenant = await started({ api: GOOD });
    const agent = (person: string) => ({
      ...tenant.as('agent', 'helper'),
      actor: { type: 'agent', id: 'helper', onBehalfOf: { type: 'user', id: person } } as const,
    });
    await tenant.put('api', NO_OWNER, tenant.as('user', 'ana'));
    const ofAgent = await tenant.put('api', { ...NO_OWNER, note: 'a' }, agent('ana'));
    const ofAnother = await tenant.put('api', { ...NO_OWNER, note: 'b' }, agent('bea'));
    let last = '';
    for (let change = 0; change < 51; change += 1) {
      const note = String(change);
      last = await tenant.put('api', { ...NO_OWNER, note }, tenant.as('user', 'ana'));
    }
    await tenant.drain();

    expect(await tenant.causes()).toEqual({ 'has-owner:api': [ofAgent, ofAnother, last] });
    expect((await tenant.events())[0]?.snapshot).not.toHaveProperty('moreCauses');
  });

  it.each([
    [50, false],
    [51, true],
  ])('with %i authors, the last 50', async (count, hasMore) => {
    const tenant = await started({ api: GOOD });
    const seqs = [await tenant.put('api', NO_OWNER)];
    while (seqs.length < count) {
      const note = String(seqs.length);
      seqs.push(await tenant.put('api', { ...NO_OWNER, note }, tenant.as('user', `u-${note}`)));
    }
    await tenant.drain();

    const [event, ...others] = await tenant.events();
    expect(others).toEqual([]);
    expect(event?.snapshot.causes).toEqual(seqs.slice(-50));
    expect(event?.snapshot.moreCauses).toBe(hasMore ? true : undefined);
  });

  it('what waits for the next step keeps its causes, and nobody has those of before', async () => {
    const tenant = await started({ a: GOOD, b: GOOD, c: GOOD });
    const entities = ['a', 'b', 'c'];
    const broken: Record<string, string> = {};
    const ana = tenant.as('user', 'ana');
    for (const entity of entities) broken[entity] = await tenant.put(entity, NO_OWNER, ana);
    const slow = tenant.resultsWith({ events: 1 });

    expect(await slow.refresh(tenant.tenantId)).toMatchObject({ outcome: 'moved', changed: 1 });
    const done = (await tenant.events())[0]?.snapshot.entity;
    const later: Record<string, string> = {};
    for (const entity of entities) later[entity] = await tenant.put(entity, { tier: 'low' });
    await tenant.drain(slow);

    const expected = entities.flatMap((entity) => {
      const [first, second] = [String(broken[entity]), String(later[entity])];
      return [
        [`has-owner:${entity}`, entity === done ? [first] : [first, second]],
        [`has-language:${entity}`, entity === done ? [second] : [first, second]],
      ];
    });
    expect(await tenant.causes()).toEqual(Object.fromEntries(expected));
  });

  it('an entity that changed before and after another one keeps both changes', async () => {
    const tenant = await started({ a: GOOD, b: GOOD });
    const first = await tenant.put('b', NO_OWNER, tenant.as('user', 'ana'));
    const between = await tenant.put('a', NO_OWNER, tenant.as('user', 'eva'));
    const last = await tenant.put('b', { ...NO_OWNER, note: 'x' }, tenant.as('user', 'bea'));

    await tenant.drain(tenant.resultsWith({ entities: 1 }));

    expect(await tenant.causes()).toEqual({
      'has-owner:a': [between],
      'has-owner:b': [first, last],
    });
  });
});

describe('The state is never evaluated with a change that is not in the causes (5.2)', () => {
  it('at any moment of a step that somebody else changes the entity', async () => {
    const tenant = await started({});
    let hasActed = true;
    let moment = 1;

    // One more statement of the reading each time, until the change comes after all of them.
    for (; hasActed; moment += 1) {
      expect(moment, 'the reading ends').toBeLessThan(100);
      const entity = `s${String(moment)}`;
      await tenant.put(entity, GOOD);
      await tenant.drain();
      const first = await tenant.put(entity, NO_OWNER, tenant.as('user', 'ana'));
      let second = '';
      const { pool, state } = world.actingAt(moment, async () => {
        second = await tenant.put(entity, {}, tenant.as('user', 'bea'));
      });
      await tenant.resultsWith(undefined, pool).refresh(tenant.tenantId);
      await tenant.drain();
      hasActed = state.hasActed;

      const causes = await tenant.causes();
      const owner = causes[`has-owner:${entity}`];
      const language = causes[`has-language:${entity}`];
      if (hasActed) {
        const both = [first, second];
        const isOneReading = owner?.length === 2;
        expect([owner, language], `statement ${String(moment)}`).toEqual(
          isOneReading ? [both, both] : [[first], [second]],
        );
      } else {
        expect([owner, language]).toEqual([[first], undefined]);
      }
    }
    expect(moment, 'there was a reading').toBeGreaterThan(4);
  });

  const CARD = scorecardOf('dated', [RECENT, HAS_OWNER]);
  const DEPLOYED = { deployedAt: '2026-03-01T00:00:00.000Z' };
  const OWNED = { ...DEPLOYED, owner: 'ana' };

  it('a change that waits when the hour of a pass comes', async () => {
    const tenant = await started({ api: OWNED }, [CARD]);

    tenant.advance(HOUR);
    const cause = await tenant.put('api', DEPLOYED);
    await tenant.drain();

    expect(await tenant.causes()).toEqual({ 'has-owner:api': [cause] });
  });

  it('a change while a pass is going on', async () => {
    const tenant = await started({ a: OWNED, b: OWNED, c: OWNED }, [CARD]);
    const slow = tenant.resultsWith({ entities: 1 });

    tenant.advance(HOUR);
    expect(await slow.refresh(tenant.tenantId)).toMatchObject({ outcome: 'moved', reason: 'time' });
    const expected: Record<string, string[]> = {};
    for (const entity of ['a', 'b', 'c']) {
      expected[`has-owner:${entity}`] = [await tenant.put(entity, DEPLOYED)];
    }
    await tenant.drain(slow);

    expect(await tenant.causes()).toEqual(expected);
  });
});

describe('The end of a timer (060 task 3.6, design D3)', () => {
  /** Passes until the timer ends. */
  const notEnded = (property: string) =>
    ruleOf(
      `${property}-goes-on`,
      'Silver',
      condition(property, 'notBetween', { preset: 'lastDay' }),
    );

  /** A tenant with two timers, at the time of the machine: the entities are written with it. */
  async function withTimers(...rules: Parameters<typeof scorecardOf>[1]) {
    const tenant = await world.tenant({}, []);
    tenant.clock.now = new Date();
    await tenant.setProperties({ ...PROPERTIES, trial: TIMER, access: TIMER, old: TIMER });
    await world.scorecards.create(tenant.admin, scorecardOf('timed', rules));
    await tenant.start();
    const inTenMinutes = new Date(tenant.clock.now.getTime() + 10 * MINUTE).toISOString();
    /** Every timer ends, less than an hour later: no pass for the dates is due. */
    const endAll = () => {
      tenant.advance(11 * MINUTE);
      const timers = createTimers({ pool: world.app, now: () => tenant.clock.now });
      return timers.end(tenant.tenantId);
    };
    return { tenant, inTenMinutes, endAll };
  }

  it('who set the timer is the cause of what its end breaks, and not the time', async () => {
    const { tenant, inTenMinutes, endAll } = await withTimers(notEnded('trial'));
    const set = await tenant.put('api', { trial: inTenMinutes }, tenant.as('user', 'ana'));
    // Another change, that did not set it.
    await tenant.put('api', { trial: inTenMinutes, note: 'x' }, tenant.as('user', 'eva'));
    await tenant.drain();
    expect(await tenant.causes()).toEqual({});

    expect(await endAll()).toEqual({ outcome: 'ended', ended: 1 });
    expect(await tenant.seqOf('api'), 'the end is a change').not.toBe(set);
    await tenant.drain();

    expect(await tenant.causes()).toEqual({ 'trial-goes-on:api': [set] });
  });

  it('two timers that two people set give both', async () => {
    const { tenant, inTenMinutes, endAll } = await withTimers(notEnded('trial'));
    const both = { trial: inTenMinutes, access: inTenMinutes };
    const byAna = await tenant.put('api', { trial: inTenMinutes }, tenant.as('user', 'ana'));
    const byEva = await tenant.put('api', both, tenant.as('user', 'eva'));
    await tenant.drain();

    expect(await endAll()).toEqual({ outcome: 'ended', ended: 2 });
    await tenant.drain();

    expect(await tenant.causes()).toEqual({ 'trial-goes-on:api': [byAna, byEva] });
  });

  describe('many timers of one person count as one author', () => {
    const NAMES = ['trial', 'access', 'old', 'fourth', 'fifth'] as const;
    const TIMERS = Object.fromEntries(NAMES.map((name) => [name, TIMER]));

    async function withFive() {
      const { tenant } = await withTimers(notEnded('trial'));
      await tenant.setProperties({ ...PROPERTIES, ...TIMERS });
      /** Sets the five to `date`, each with a change of its own. Gives the properties of the last one. */
      const setAll = async (
        date: Date,
        before: Record<string, string>,
        byOf: (index: number) => Parameters<typeof tenant.put>[2],
      ): Promise<Record<string, string>> => {
        const properties = { ...before };
        for (const [index, name] of NAMES.entries()) {
          properties[name] = date.toISOString();
          await tenant.put('api', properties, byOf(index));
        }
        return properties;
      };
      /** The people of the changes that the only event names, and whether there were more. */
      const named = async () => {
        const [event, ...others] = await tenant.events();
        expect(others).toEqual([]);
        const { rows } = await world.owner.query<{ person: string }>(
          `select distinct coalesce(on_behalf_of_id, actor_id) as person from catalog_change_event
            where tenant_id = $1 and seq = any($2::bigint[])`,
          [tenant.tenantId, event?.snapshot.causes ?? []],
        );
        const people = rows.map(({ person }) => person).sort();
        return { people, moreCauses: event?.snapshot.moreCauses };
      };
      return { tenant, setAll, named };
    }

    it.each([
      ['one person', 'ana', ['ana']],
      ['two people with the same agent stay two', 'bea', ['ana', 'bea']],
    ])('55 ends that are written: %s', async (_who, first, people) => {
      const { tenant, setAll, named } = await withFive();
      const agent = (person: string) => ({
        ...tenant.as('agent', 'helper'),
        actor: { type: 'agent', id: 'helper', onBehalfOf: { type: 'user', id: person } } as const,
      });
      let properties: Record<string, string> = {};
      for (let round = 0; round < 11; round += 1) {
        const date = new Date(tenant.clock.now.getTime() + MINUTE);
        properties = await setAll(date, properties, (index) =>
          agent(round === 0 && index === 0 ? first : 'ana'),
        );
        // So only the end of the first timer is of who set it.
        if (round === 0) await tenant.drain();
        tenant.advance(2 * MINUTE);
        const timers = createTimers({ pool: world.app, now: () => tenant.clock.now });
        expect(await timers.end(tenant.tenantId)).toEqual({ outcome: 'ended', ended: 5 });
      }
      await tenant.drain();

      expect(await named()).toEqual({ people, moreCauses: undefined });
    });

    it('five that ended and are not written, of one of the 50 people that changed it', async () => {
      const { tenant, setAll, named } = await withFive();
      const ana = tenant.as('user', 'ana');
      const date = new Date(tenant.clock.now.getTime() + MINUTE);
      const properties = await setAll(date, {}, () => ana);
      await tenant.drain();
      expect(await tenant.causes()).toEqual({});

      tenant.advance(2 * MINUTE);
      await tenant.put('api', { ...properties, note: 'ana' }, ana);
      const others = Array.from({ length: 49 }, (_, index) => `u-${String(index)}`);
      for (const note of others) {
        await tenant.put('api', { ...properties, note }, tenant.as('user', note));
      }
      await tenant.drain();

      expect(await named()).toEqual({ people: ['ana', ...others].sort(), moreCauses: undefined });
    });
  });

  describe('when the rule breaks before the turn of the timer', () => {
    /** `trial` of ana comes in ten minutes. `access` of eva does not come, and `old` of bea was too old. */
    async function withThree() {
      const { tenant, inTenMinutes: trial } = await withTimers(notEnded('trial'));
      const at = (hours: number) =>
        new Date(tenant.clock.now.getTime() + hours * HOUR).toISOString();
      const all = { trial, access: at(24), old: at(-48) };
      const set = await tenant.put('api', { trial }, tenant.as('user', 'ana'));
      await tenant.put('api', { trial, access: all.access }, tenant.as('user', 'eva'));
      await tenant.put('api', all, tenant.as('user', 'bea'));
      await tenant.drain();
      expect(await tenant.causes()).toEqual({});

      /** The turn of the timer comes later, and writes nothing more for the rule. */
      const endLater = async (): Promise<void> => {
        const before = await tenant.events();
        const timers = createTimers({ pool: world.app, now: () => tenant.clock.now });
        expect(await timers.end(tenant.tenantId)).toEqual({ outcome: 'ended', ended: 1 });
        await tenant.drain();
        expect(await tenant.events()).toEqual(before);
      };
      return { tenant, all, set, endLater };
    }

    it('by the pass of the time: who set the timer that came, and no other', async () => {
      const { tenant, set, endLater } = await withThree();

      tenant.advance(HOUR);
      await tenant.drain();

      expect(await tenant.causes()).toEqual({ 'trial-goes-on:api': [set] });
      await endLater();
    });

    it('by the change of somebody else: that one, and who set the timer', async () => {
      const { tenant, all, set, endLater } = await withThree();

      tenant.advance(11 * MINUTE);
      const change = await tenant.put('api', { ...all, note: 'x' }, tenant.as('user', 'leo'));
      await tenant.drain();

      expect(await tenant.causes()).toEqual({ 'trial-goes-on:api': [set, change] });
      await endLater();
    });
  });
});
