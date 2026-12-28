/**
 * Tasks 5.1 and 5.3 of 013-scorecards-integrations-and-groups (design D2; spec workflows, "A workflow
 * starts when the result of a rule changes"): the last result of each rule, and the event of each one
 * that changes. What starts a run is of `@tayzu/workflows`.
 */
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import * as pipeline from '../pipeline.js';
import { gate } from './__fixtures__/entities-query-helpers.js';
import {
  GOOD,
  HAS_LANGUAGE,
  HAS_OWNER,
  HOUR,
  MINUTE,
  NO_OWNER,
  openResultsWorld,
  PRODUCTION,
  PROPERTIES,
  RECENT,
  START,
  type ResultsTenant,
  type ResultsWorld,
} from './__fixtures__/rule-results-helpers.js';
import {
  condition,
  PORT_LEVELS,
  query,
  ruleOf,
  scorecardOf,
} from './__fixtures__/scorecard-helpers.js';
import { closeRuleResults, createRuleResults, openRuleResults } from './rule-results.js';

let world: ResultsWorld;

beforeAll(async () => {
  world = await openResultsWorld();
}, 60_000);

afterAll(async () => {
  await world.end();
}, 60_000);

const IDLE = { outcome: 'idle', entities: 0, changed: 0 };
const BROKEN = 'has-owner:api Passed > Not passed';
const REPAIRED = 'has-owner:api Not passed > Passed';
const names = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `s${String(index)}`);
const sum = (numbers: readonly number[]): number => numbers.reduce((all, one) => all + one, 0);

/** A tenant with these services, whose results are stored. */
async function started(...input: Parameters<ResultsWorld['tenant']>): Promise<ResultsTenant> {
  const tenant = await world.tenant(...input);
  await tenant.start();
  return tenant;
}

async function expectNoGaps(tenant: ResultsTenant): Promise<void> {
  const seqs = await tenant.seqs();
  expect(seqs).toEqual(seqs.map((_, index) => index + 1));
  expect(await tenant.lastSeq()).toBe(String(seqs.length));
}

it('@tayzu/catalog/pipeline gives the three functions', () => {
  expect(pipeline).toMatchObject({ createRuleResults, openRuleResults, closeRuleResults });
});

describe('An entity that changes (5.1)', () => {
  it('A rule is broken, and passes again', async () => {
    const tenant = await started({ api: GOOD, web: GOOD });
    tenant.advance(MINUTE);
    const brokenAt = tenant.clock.now;
    const cause = await tenant.put('api', NO_OWNER);

    const [step] = await tenant.drain();

    expect(step).toEqual({ outcome: 'moved', reason: 'change', entities: 1, changed: 1 });
    const broken = await tenant.events();
    expect(broken).toEqual([
      expect.objectContaining({
        tenant_id: tenant.tenantId,
        occurred_at: brokenAt,
        actor_type: 'system',
        actor_id: 'rule-results',
        on_behalf_of_type: null,
        on_behalf_of_id: null,
        action: 'updated',
        resource_kind: 'rule_result',
        blueprint_identifier: '_rule_result',
        resource_identifier: 'production:has-owner:api',
        version: 1,
        changed_fields: ['result'],
        snapshot: {
          title: 'Rule has-owner',
          blueprint: 'service',
          entity: 'api',
          scorecard: 'production',
          rule: 'has-owner',
          level: 'Silver',
          before: { result: 'Passed', result_last_change: null, scorecard_level: 'Gold' },
          after: {
            result: 'Not passed',
            result_last_change: brokenAt.toISOString(),
            scorecard_level: 'Basic',
          },
          causes: [cause],
        },
      }),
    ]);
    expect(await tenant.stored()).toEqual({
      'production/api': { failed: { 'has-owner': brokenAt.toISOString() }, level: 0 },
      'production/web': { failed: {}, level: 3 },
    });

    tenant.advance(MINUTE);
    await tenant.put('api', GOOD);
    await tenant.drain();

    const [, repaired, ...others] = await tenant.events();
    expect(others).toEqual([]);
    expect(repaired?.snapshot).toMatchObject({
      before: {
        result: 'Not passed',
        result_last_change: brokenAt.toISOString(),
        scorecard_level: 'Basic',
      },
      after: {
        result: 'Passed',
        result_last_change: tenant.clock.now.toISOString(),
        scorecard_level: 'Gold',
      },
    });
    expect((await tenant.stored())['production/api']).toEqual({ failed: {}, level: 3 });
    await expectNoGaps(tenant);
  });

  it('each rule that changes is one event, in each scorecard', async () => {
    const cards = [PRODUCTION, scorecardOf('other', [HAS_OWNER])];
    const tenant = await started({ api: GOOD }, cards);

    await tenant.put('api', {});
    await tenant.drain();

    const changed = (await tenant.events()).map((event) => event['resource_identifier']);
    expect(changed.sort()).toEqual([
      'other:has-owner:api',
      'production:has-language:api',
      'production:has-owner:api',
    ]);
  });

  it('two changes between two readings are one, and a rule that is repaired is none', async () => {
    const tenant = await started({ api: GOOD, web: GOOD });

    await tenant.put('api', NO_OWNER);
    await tenant.put('api', GOOD);
    await tenant.put('web', NO_OWNER);
    await tenant.put('web', { ...NO_OWNER, note: 'later' });
    await tenant.drain();

    expect(await tenant.changes()).toEqual(['has-owner:web Passed > Not passed']);
  });

  it('a new entity is stored in silence, and its next change is an event', async () => {
    const tenant = await started({ api: GOOD });
    const createdAt = tenant.clock.now.toISOString();

    await tenant.put('web', NO_OWNER);
    await tenant.drain();

    expect(await tenant.changes()).toEqual([]);
    const failed = { 'has-owner': createdAt };
    expect((await tenant.stored())['production/web']).toEqual({ failed, level: 0 });

    tenant.advance(MINUTE);
    await tenant.put('web', GOOD);
    await tenant.drain();
    const [event] = await tenant.events();
    expect(event?.snapshot.before.result_last_change).toBe(createdAt);
  });

  it('an entity that enters or leaves the filter is silent, and has no row outside', async () => {
    const critical = query(condition('tier', '=', 'critical'));
    const card = scorecardOf('production', [HAS_OWNER], { filter: critical });
    const low = { owner: 'ana', tier: 'low' };
    const tenant = await started({ api: GOOD, web: low }, [card]);
    expect(Object.keys(await tenant.stored())).toEqual(['production/api']);

    // Both change the result of the rule too.
    await tenant.put('api', { tier: 'low' });
    await tenant.put('web', { tier: 'critical' });
    await tenant.drain();
    expect(Object.keys(await tenant.stored())).toEqual(['production/web']);

    await tenant.put('api', GOOD);
    await tenant.drain();
    expect(await tenant.changes()).toEqual([]);

    await tenant.put('api', NO_OWNER);
    await tenant.drain();
    expect(await tenant.changes(), 'inside, as any other').toEqual([BROKEN]);
  });
});

describe('The first time (5.1)', () => {
  it('stores how everything is, and is no event', async () => {
    const tenant = await world.tenant({ api: GOOD, bad: {}, web: NO_OWNER });
    await tenant.open();
    expect((await tenant.cursor())?.last_seq).toBe(await tenant.lastSeq());

    const steps = await tenant.drain();

    expect(new Set(steps.map(({ reason }) => reason))).toEqual(new Set(['first']));
    expect(sum(steps.map(({ entities }) => entities))).toBe(3);
    expect(sum(steps.map(({ changed }) => changed))).toBe(0);
    const since = START.toISOString();
    expect(await tenant.stored()).toEqual({
      'production/api': { failed: {}, level: 3 },
      'production/bad': { failed: { 'has-owner': since, 'has-language': since }, level: 0 },
      'production/web': { failed: { 'has-owner': since }, level: 0 },
    });
    expect(await tenant.events()).toEqual([]);
    expect(await tenant.resultsWith().refresh(tenant.tenantId)).toEqual(IDLE);
  });

  it('An organization without such a trigger: no result is stored', async () => {
    const tenant = await world.tenant({ api: GOOD });
    await tenant.put('api', NO_OWNER);
    const before = await tenant.seqs();

    expect(await tenant.resultsWith().refresh(tenant.tenantId)).toEqual(IDLE);

    expect(await tenant.counts()).toEqual({ results: 0, walks: 0, cursors: 0 });
    expect(await tenant.seqs()).toEqual(before);
  });

  it('opening again starts everything again in silence', async () => {
    const tenant = await started({ api: GOOD, web: GOOD });
    await tenant.put('api', NO_OWNER);

    await tenant.start();

    expect(await tenant.changes()).toEqual([]);
    expect((await tenant.stored())['production/api']?.level).toBe(0);
    await tenant.put('web', NO_OWNER);
    await tenant.drain();
    expect(await tenant.changes()).toEqual(['has-owner:web Passed > Not passed']);
  });

  it.each<[string, (tenant: ResultsTenant) => Promise<void>]>([
    ['the first one', (tenant) => tenant.open()],
    [
      'the one of a new definition',
      async (tenant) => {
        await tenant.start();
        await tenant.edit('production', { rules: [HAS_OWNER] });
      },
    ],
  ])('in a pass that did not end, %s, what it did not reach is silent', async (_, prepare) => {
    const tenant = await world.tenant({ a: GOOD, b: GOOD, c: GOOD });
    await prepare(tenant);
    const slow = tenant.resultsWith({ entities: 1 });

    expect(await slow.refresh(tenant.tenantId)).toMatchObject({
      outcome: 'moved',
      reason: 'first',
    });
    const reached = await tenant.reached();
    expect(reached).toHaveLength(1);
    for (const entity of ['a', 'b', 'c']) await tenant.put(entity, NO_OWNER);
    await tenant.drain(slow);

    expect(await tenant.changes()).toEqual([`has-owner:${String(reached[0])} Passed > Not passed`]);
    expect(Object.values(await tenant.stored()).map(({ level }) => level)).toEqual([0, 0, 0]);
  });
});

describe('A definition or a blueprint that changes (5.1)', () => {
  const COPPER = PORT_LEVELS.map((level) =>
    level.title === 'Bronze' ? { ...level, title: 'Copper' } : level,
  );

  // `level`: of an entity that passes both rules of before.
  it.each<[string, Record<string, unknown>, number]>([
    ['the filter', { filter: query(condition('tier', 'in', ['critical', 'low'])) }, 3],
    ['the title of a level', { levels: COPPER }, 3],
    ['the level of a rule', { rules: [HAS_OWNER, { ...HAS_LANGUAGE, level: 'Bronze' }] }, 2],
    [
      'the query of a rule',
      { rules: [HAS_OWNER, ruleOf('has-language', 'Gold', condition('language', '=', 'rust'))] },
      2,
    ],
    [
      'a new rule',
      { rules: [HAS_OWNER, HAS_LANGUAGE, ruleOf('big', 'Bronze', condition('replicas', '>', 1))] },
      0,
    ],
  ])('is a new start: %s', async (_, overrides, level) => {
    const filter = query(condition('tier', '=', 'critical'));
    const tenant = await started({ api: GOOD, web: GOOD }, [{ ...PRODUCTION, filter }]);

    await tenant.edit('production', overrides);
    await tenant.put('api', NO_OWNER);
    const steps = await tenant.drain();

    expect(steps.map(({ reason }) => reason)).toContain('first');
    expect(await tenant.changes(), 'also for who changed meanwhile').toEqual([]);
    const stored = await tenant.stored();
    expect(stored['production/web']?.level).toBe(level);
    expect(Object.keys(stored['production/api']?.failed ?? {})).toContain('has-owner');

    await tenant.put('api', GOOD);
    await tenant.drain();
    expect(await tenant.changes()).toEqual([REPAIRED]);
  });

  const { note, ...withoutNote } = PROPERTIES;
  const lime = PORT_LEVELS.map((level) =>
    level.title === 'Gold' ? { ...level, color: 'lime' } : level,
  );
  it.each<[string, (tenant: ResultsTenant) => Promise<unknown>, string]>([
    [
      'the title of the scorecard',
      (tenant) => tenant.edit('production', { title: 'New' }),
      'Rule has-owner',
    ],
    [
      'the title of a rule',
      (tenant) =>
        tenant.edit('production', { rules: [{ ...HAS_OWNER, title: 'Answers' }, HAS_LANGUAGE] }),
      'Answers',
    ],
    ['a color', (tenant) => tenant.edit('production', { levels: lime }), 'Rule has-owner'],
    [
      'a property that no condition uses goes away',
      (tenant) => tenant.setProperties(withoutNote),
      'Rule has-owner',
    ],
    [
      'the type of a property that no condition uses',
      (tenant) => tenant.setProperties({ ...PROPERTIES, note: PROPERTIES['replicas'] }),
      'Rule has-owner',
    ],
    [
      'a new property',
      (tenant) => tenant.setProperties({ ...PROPERTIES, another: note }),
      'Rule has-owner',
    ],
  ])('is no new start: %s', async (_, change, title) => {
    const tenant = await started({ api: GOOD, web: GOOD });

    await change(tenant);
    await tenant.put('api', NO_OWNER);
    await tenant.drain();

    expect(await tenant.changes()).toEqual([BROKEN]);
    expect((await tenant.events())[0]?.snapshot.title).toBe(title);
  });

  const { language, ...withoutLanguage } = PROPERTIES;
  it.each([
    ['A property is removed', withoutLanguage],
    ['A property has another type', { ...withoutLanguage, language: PROPERTIES['replicas'] }],
  ])('%s: its rule is not passed, in silence', async (_, properties) => {
    expect(language).toBeDefined();
    const noCobol = ruleOf('no-cobol', 'Bronze', condition('language', '!=', 'cobol'));
    const services = { api: { owner: 'ana' }, web: { owner: 'ana' } };
    const tenant = await started(services, [scorecardOf('production', [noCobol, HAS_OWNER])]);
    expect((await tenant.stored())['production/web']).toEqual({ failed: {}, level: 2 });

    await tenant.setProperties(properties);
    await tenant.drain();

    expect(await tenant.changes()).toEqual([]);
    for (const { failed, level } of Object.values(await tenant.stored())) {
      expect(Object.keys(failed)).toEqual(['no-cobol']);
      expect(level).toBe(0);
    }

    await tenant.put('api', {});
    await tenant.drain();
    expect(await tenant.changes()).toEqual([BROKEN]);
  });

  it('a system blueprint is never evaluated', async () => {
    const described = ruleOf('described', 'Bronze', condition('description', 'isNotEmpty'));
    const tenant = await world.tenant({}, [
      { ...scorecardOf('teams', [described]), blueprint: '_team' },
    ]);
    const system = tenant.as('system', 'seed');
    const team = (identifier: string, properties: Record<string, unknown> = {}) =>
      world.entities.upsert(system, {
        blueprint: '_team',
        identifier,
        title: identifier,
        spec: { properties },
        mode: 'replace',
      });
    await team('data');
    await team('platform', { description: 'Runs it' });
    await tenant.open();
    const steps = await tenant.drain();
    await team('platform');
    steps.push(...(await tenant.drain()));

    expect(sum(steps.map(({ entities }) => entities))).toBe(0);
    expect(await tenant.counts()).toEqual({ results: 0, walks: 0, cursors: 1 });
    expect(await tenant.events()).toEqual([]);
    expect((await tenant.cursor())?.last_seq, 'it moved on').toBe(await tenant.lastSeq());
  });
});

describe('Between the two transactions of a step (5.1)', () => {
  it('a change is seen by the next step, once', async () => {
    const tenant = await started({ api: GOOD, web: GOOD });
    await tenant.put('api', NO_OWNER);
    const { pool, state } = world.actingBetween(async () => {
      await tenant.put('api', GOOD);
      await tenant.put('web', NO_OWNER);
    });

    await tenant.resultsWith(undefined, pool).refresh(tenant.tenantId);

    expect(state.hasActed).toBe(true);
    expect(await tenant.changes()).toEqual([BROKEN]);
    await tenant.drain();
    const [first, ...others] = await tenant.changes();
    expect(first).toBe(BROKEN);
    expect(others.sort()).toEqual([REPAIRED, 'has-owner:web Passed > Not passed']);
    await expectNoGaps(tenant);
  });

  it.each<[string, (tenant: ResultsTenant) => Promise<unknown>, string[]]>([
    [
      'an entity',
      (tenant) => tenant.remove('api'),
      ['other:has-owner:web', 'production:has-owner:web'],
    ],
    [
      'a scorecard',
      (tenant) => tenant.removeCard('production'),
      ['other:has-owner:api', 'other:has-owner:web'],
    ],
  ])('%s that is deleted gives no error and no event', async (_, remove, expected) => {
    const cards = [PRODUCTION, scorecardOf('other', [HAS_OWNER])];
    const tenant = await started({ api: GOOD, web: GOOD }, cards);
    await tenant.put('api', NO_OWNER);
    await tenant.put('web', NO_OWNER);
    const { pool, state } = world.actingBetween(() => remove(tenant));

    await tenant.drain(tenant.resultsWith(undefined, pool));

    expect(state.hasActed).toBe(true);
    const changed = (await tenant.events()).map((event) => event['resource_identifier']);
    expect(changed.sort()).toEqual(expected);
    await expectNoGaps(tenant);
  });

  it('an entity that was deleted and created again is a new one', async () => {
    const tenant = await started({ api: GOOD });

    await tenant.remove('api');
    await tenant.put('api', NO_OWNER);
    await tenant.drain();

    expect(await tenant.changes()).toEqual([]);
    expect((await tenant.stored())['production/api']?.level).toBe(0);
  });
});

describe('Two workers at once (5.1)', () => {
  it('one saves what both have read, and the other one nothing', async () => {
    const tenant = await started({ api: GOOD });
    await tenant.put('api', NO_OWNER);
    const both = gate();
    let waiting = 0;
    const step = async () => {
      const { pool } = world.actingBetween(async () => {
        waiting += 1;
        if (waiting === 2) both.open();
        await both.opened;
      });
      try {
        return await tenant.resultsWith(undefined, pool).refresh(tenant.tenantId);
      } finally {
        both.open();
      }
    };

    const steps = await Promise.all([step(), step()]);

    expect(steps.map(({ outcome }) => outcome).sort()).toEqual(['lost', 'moved']);
    expect(steps.find(({ outcome }) => outcome === 'lost')?.changed).toBe(0);
    await tenant.drain();
    expect(await tenant.changes()).toEqual([BROKEN]);
  });

  it('four that work until nothing is left give each event once', async () => {
    const all = names(12);
    const tenant = await started(Object.fromEntries(all.map((name) => [name, GOOD])));
    for (const name of all) await tenant.put(name, NO_OWNER);

    const work = () => tenant.drain(tenant.resultsWith({ entities: 3 }));
    const steps = (await Promise.all([work(), work(), work(), work()])).flat();

    expect((await tenant.changes()).sort()).toEqual(
      all.map((name) => `has-owner:${name} Passed > Not passed`).sort(),
    );
    const moved = steps.filter(({ outcome }) => outcome === 'moved');
    expect(sum(moved.map(({ changed }) => changed))).toBe(all.length);
    await expectNoGaps(tenant);
  });
});

describe('The limits of a step (5.1)', () => {
  it('entities: the first time and the changes go in parts', async () => {
    const all = names(5);
    const tenant = await world.tenant(Object.fromEntries(all.map((name) => [name, GOOD])));
    const small = tenant.resultsWith({ entities: 2 });
    await tenant.open();

    const first = await tenant.drain(small);
    for (const name of all) await tenant.put(name, NO_OWNER);
    const changes = await tenant.drain(small);

    for (const steps of [first, changes]) {
      expect(Math.max(...steps.map(({ entities }) => entities))).toBeLessThanOrEqual(2);
      expect(sum(steps.map(({ entities }) => entities))).toBe(5);
    }
    expect((await tenant.changes()).sort()).toEqual(
      all.map((name) => `has-owner:${name} Passed > Not passed`),
    );
  });

  it('events: no step has more, except for one entity alone, and nothing is lost', async () => {
    const extra = ['tier', 'note'].map((name) =>
      ruleOf(`has-${name}`, 'Bronze', condition(name, 'isNotEmpty')),
    );
    const card = scorecardOf('production', [HAS_OWNER, HAS_LANGUAGE, ...extra]);
    const full = { ...GOOD, note: 'x' };
    const two = { tier: 'critical', note: 'x' };
    const tenant = await started({ a: full, b: full, c: full, d: full }, [card]);
    for (const [name, properties] of Object.entries({ a: two, b: two, c: {}, d: two })) {
      await tenant.put(name, properties);
    }

    const steps = await tenant.drain(tenant.resultsWith({ events: 3 }));

    const changed = steps.map((step) => step.changed);
    expect(
      changed.filter((count) => count > 3),
      'the four of `c`',
    ).toEqual([4]);
    expect(sum(changed)).toBe(10);
    const events = await tenant.changes();
    expect(events).toHaveLength(10);
    expect(new Set(events).size).toBe(10);
    await expectNoGaps(tenant);
  });
});

describe('Closing (5.1)', () => {
  it('deletes what is stored of this tenant, and the events stay', async () => {
    const [tenant, another] = [await started({ api: GOOD }), await started({ api: GOOD })];
    await tenant.put('api', NO_OWNER);
    await tenant.drain();

    expect(await tenant.close()).toBe(true);

    expect(await tenant.counts()).toEqual({ results: 0, walks: 0, cursors: 0 });
    expect(await tenant.changes()).toEqual([BROKEN]);
    expect(await tenant.resultsWith().refresh(tenant.tenantId)).toEqual(IDLE);
    expect(await another.counts()).toEqual({ results: 1, walks: 1, cursors: 1 });
    expect(await another.events()).toEqual([]);
  });

  it('at most 5,000 results at a time, and the cursor goes last', async () => {
    const tenant = await world.tenant();
    await world.owner.query(
      `with entity as (
         insert into catalog_entity
           (id, tenant_id, blueprint_id, identifier, title, spec_properties, generation, version,
            created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
         select gen_random_uuid(), $1, b.id, 's' || n, 's' || n, '{}', 1, 1,
                now(), 'system', 'seed', now(), 'system', 'seed'
           from catalog_blueprint b, generate_series(1, 5001) n
          where b.tenant_id = $1 and b.identifier = 'service'
         returning id)
       select count(*) from entity`,
      [tenant.tenantId],
    );
    await tenant.open();
    await world.owner.query(
      `insert into catalog_rule_result (tenant_id, scorecard_id, entity_id, failed, level, basis)
       select $1, s.id, e.id, '{}', 0, 'seed'
         from catalog_scorecard s, catalog_entity e where s.tenant_id = $1 and e.tenant_id = $1`,
      [tenant.tenantId],
    );

    expect(await tenant.close()).toBe(false);

    const left = await tenant.counts();
    expect(left?.results).toBeGreaterThanOrEqual(1);
    expect(left?.cursors).toBe(1);
    let isClosed = false;
    for (let turn = 0; turn < 3 && !isClosed; turn += 1) isClosed = await tenant.close();
    expect(isClosed).toBe(true);
    expect(await tenant.counts()).toEqual({ results: 0, walks: 0, cursors: 0 });
  });
});

describe('Time (5.3)', () => {
  /** Out of the last month half an hour after `START`. */
  const DEPLOYED = { deployedAt: '2026-02-10T12:30:00.000Z' };
  const LATE = 'recent-deploy:api Passed > Not passed';
  const DATED = scorecardOf('dated', [RECENT]);

  it('Only time passed', async () => {
    const tenant = await started({ api: DEPLOYED }, [DATED]);
    const refresh = () => tenant.resultsWith().refresh(tenant.tenantId);
    expect(await tenant.nextPasses()).toEqual({ dated: new Date(START.getTime() + HOUR) });
    const turn = (await tenant.cursor())?.next_at;
    expect(turn?.getTime(), 'its turn comes').toBeLessThanOrEqual(START.getTime() + HOUR);

    tenant.advance(HOUR - 1);
    await tenant.drain();
    expect(await tenant.changes(), 'an hour did not go by').toEqual([]);

    tenant.advance(1);
    expect(await refresh()).toEqual({ outcome: 'moved', reason: 'time', entities: 1, changed: 1 });
    await tenant.drain();

    expect(await tenant.changes()).toEqual([LATE]);
    const [event] = await tenant.events();
    expect(event?.occurred_at).toEqual(tenant.clock.now);
    expect(event?.snapshot).toMatchObject({
      after: { result: 'Not passed', result_last_change: tenant.clock.now.toISOString() },
      causes: [],
    });
    expect(event?.snapshot).not.toHaveProperty('moreCauses');
    expect(await tenant.nextPasses()).toEqual({ dated: new Date(START.getTime() + 2 * HOUR) });

    tenant.advance(HOUR);
    expect(await refresh()).toMatchObject({ reason: 'time', entities: 1, changed: 0 });
    await tenant.drain();
    expect(await tenant.changes(), 'once').toEqual([LATE]);
  });

  it('only the scorecards with dates are evaluated again', async () => {
    const plain = scorecardOf('plain', [HAS_OWNER]);
    const tenant = await started({ api: { ...DEPLOYED, owner: 'ana' } }, [DATED, plain]);
    // Behind the back of the catalog: evaluating `plain` again would be an event.
    await world.owner.query(
      `update catalog_entity set spec_properties = spec_properties - 'owner'
        where tenant_id = $1 and identifier = 'api'`,
      [tenant.tenantId],
    );

    tenant.advance(HOUR);
    const steps = await tenant.drain();

    expect(await tenant.changes()).toEqual([LATE]);
    expect(sum(steps.map(({ entities }) => entities))).toBe(1);
  });

  const preset = { preset: 'lastMonth' };
  const range = { from: '2026-01-01T00:00:00Z', to: '2026-12-31T00:00:00Z' };
  const deployed = (value: unknown) => condition('deployedAt', 'between', value);
  const NEXT = new Date(START.getTime() + HOUR);
  it.each<[string, Record<string, unknown>, Date | null]>([
    ['a preset in a rule', { rules: [HAS_OWNER, RECENT] }, NEXT],
    ['a preset in the filter', { filter: query(deployed(preset)) }, NEXT],
    [
      'a preset that is not between',
      {
        rules: [ruleOf('old', 'Gold', condition('deployedAt', 'notBetween', preset))],
      },
      NEXT,
    ],
    ['a range of two dates', { rules: [ruleOf('this-year', 'Gold', deployed(range))] }, null],
    ['no dates', {}, null],
  ])('the next pass with %s', async (_, overrides, expected) => {
    const tenant = await started({ api: { ...GOOD, ...DEPLOYED } }, [
      { ...PRODUCTION, ...overrides },
    ]);

    expect(await tenant.nextPasses()).toEqual({ production: expected });
  });

  it('an entity that leaves the filter with time is silent', async () => {
    const filter = query(deployed(preset));
    const card = scorecardOf('dated', [HAS_OWNER], { filter });
    const tenant = await started({ api: { ...DEPLOYED, owner: 'ana' } }, [card]);
    expect(Object.keys(await tenant.stored())).toEqual(['dated/api']);

    tenant.advance(HOUR);
    await tenant.drain();

    expect(await tenant.stored()).toEqual({});
    expect(await tenant.changes()).toEqual([]);
  });

  it('a pass goes in parts, and the next one is an hour later', async () => {
    const all = names(5);
    const services = Object.fromEntries(all.map((name) => [name, DEPLOYED]));
    const tenant = await started(services, [DATED]);

    tenant.advance(HOUR);
    const steps = await tenant.drain(tenant.resultsWith({ entities: 2 }));

    const passes = steps.filter(({ reason }) => reason === 'time');
    expect(Math.max(...passes.map(({ entities }) => entities))).toBeLessThanOrEqual(2);
    expect(sum(passes.map(({ entities }) => entities))).toBe(5);
    expect((await tenant.changes()).sort()).toEqual(
      all.map((name) => `recent-deploy:${name} Passed > Not passed`),
    );
    expect(await tenant.nextPasses()).toEqual({ dated: new Date(START.getTime() + 2 * HOUR) });
  });
});

describe('A step and what people do at the same time (5.1)', () => {
  /** What happens while another transaction has the row of `table`. */
  async function whileHeld(
    { tenantId }: ResultsTenant,
    table: 'catalog_tenant_sequence' | 'catalog_rule_result_cursor',
    work: (holder: PoolClient) => Promise<void>,
  ): Promise<void> {
    const holder = await world.owner.connect();
    try {
      await holder.query('begin');
      await holder.query(`select 1 from ${table} where tenant_id = $1 for update`, [tenantId]);
      await work(holder);
    } finally {
      await holder.query('rollback');
      holder.release();
    }
  }

  it('it gives way to who has the counter of the changes, and loses nothing', async () => {
    const tenant = await started({ api: GOOD });
    const cause = await tenant.put('api', NO_OWNER);

    await whileHeld(tenant, 'catalog_tenant_sequence', async () => {
      const step = await tenant.resultsWith().refresh(tenant.tenantId);
      expect(step).toEqual({ outcome: 'lost', entities: 0, changed: 0 });
    });

    await tenant.drain();
    expect(await tenant.changes()).toEqual([BROKEN]);
    expect(await tenant.causes()).toEqual({ 'has-owner:api': [cause] });
  });

  it.each(['open', 'close'] as const)('%s waits for the place, and holds nothing', async (name) => {
    const tenant = await started({ api: GOOD });
    let done: Promise<unknown> = Promise.resolve();

    await whileHeld(tenant, 'catalog_rule_result_cursor', async (holder) => {
      const { rows } = await holder.query<{ pid: number }>('select pg_backend_pid() as pid');
      done = tenant[name]();
      const blocked = async () => {
        const waiting = await world.owner.query(
          'select 1 from pg_stat_activity where $1::int = any(pg_blocking_pids(pid))',
          [rows[0]?.pid],
        );
        return waiting.rowCount;
      };
      await expect.poll(blocked).toBe(1);
      const walk = await holder.query(
        'select 1 from catalog_rule_result_walk where tenant_id = $1 for update nowait',
        [tenant.tenantId],
      );
      expect(walk.rowCount).toBe(1);
    });
    await done;
  });
});
