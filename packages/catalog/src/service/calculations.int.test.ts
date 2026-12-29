/**
 * Tasks 4.2 to 4.4 of 011-catalog-advanced-properties (design D4, D5, D7 and D8; spec catalog-core,
 * "Properties that Tayzu works out"): the calculations of an organization, one step at a time.
 *
 * Each test has its own organization. What one entity gives is tested in `evaluate-calculations.test.ts`.
 */
import { runMigrations } from '@tayzu/db';
import { sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { CatalogContext } from '../domain/context.js';
import { authz } from './__fixtures__/authz-test-helpers.js';
import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
} from './__fixtures__/blueprint-test-helpers.js';
import { and, observedPool, rule } from './__fixtures__/entities-query-helpers.js';
import {
  ADMIN,
  as,
  computedOf,
  computedSeeds,
  type ComputedValue,
  type EntityOfSeed,
  MEMBER,
  moderatorOf,
} from './__fixtures__/entity-computed-helpers.js';
import { teamSeeds } from './__fixtures__/team-test-helpers.js';
import { createBlueprintService, type CreateBlueprintInput } from './blueprints.js';
import { createCalculations } from './calculations.js';
import { createEntityService } from './entities.js';

type Json = Record<string, unknown>;
type Calculations = ReturnType<typeof createCalculations>;
type Step = Awaited<ReturnType<Calculations['refresh']>>;

const app = connect(databaseUrl());
const pool = app.$client;
const owner = connectAsOwner(databaseUrl());
const seeds = computedSeeds(app, owner);
const teams = teamSeeds(pool, owner);
const blueprints = createBlueprintService({ pool, authz });
const entities = createEntityService({ pool, authz });

const opened: Calculations[] = [];
function calculationsWith(options: Partial<Parameters<typeof createCalculations>[0]> = {}) {
  const calculations = createCalculations({ pool, ...options });
  opened.push(calculations);
  return calculations;
}
const calculations = calculationsWith();

beforeAll(async () => {
  await runMigrations(owner.$client);
}, 60_000);

afterAll(async () => {
  await Promise.all(opened.map((each) => each.close()));
  await endQuietly(pool);
  await endQuietly(owner.$client);
}, 60_000);

/** Every step until there is nothing to do, without the last one. */
async function drain(tenantId: string, service = calculations): Promise<Step[]> {
  const steps: Step[] = [];
  for (;;) {
    const step = await service.refresh(tenantId);
    if (step.outcome === 'idle') return steps;
    expect(step.outcome).toBe('moved');
    steps.push(step);
    expect(steps.length, 'the steps come to an end').toBeLessThan(50);
  }
}

const title = { en: 'Title' };
const NOT_READY = { problem: 'not_ready' };
const FAILED = { problem: 'failed' };
const calculation = (expression: string, rest: Json = {}): Json => ({
  title: 'C',
  type: 'string',
  calculation: expression,
  ...rest,
});
const LINK = { link: calculation('"v1 " + .title') };

/** A blueprint with a text `tier`. */
const definitionOf = (calculationProperties: Json, rest: Json = {}, identifier = 'item') =>
  ({
    identifier,
    title,
    schema: { properties: { tier: { type: 'string', title } }, required: [] },
    ...(Object.keys(calculationProperties).length > 0 && { calculationProperties }),
    ...rest,
  }) as unknown as CreateBlueprintInput;

const create = (tenantId: string, definition: CreateBlueprintInput) =>
  blueprints.create(as(tenantId, ADMIN), definition);
const save = (tenantId: string, definition: CreateBlueprintInput) =>
  blueprints.update(as(tenantId, ADMIN), definition);

async function put(
  tenantId: string,
  identifier: string,
  { title: own = identifier, properties = {}, relations = {} }: EntityOfSeed = {},
  blueprint = 'item',
): Promise<void> {
  await entities.upsert(as(tenantId, ADMIN), {
    blueprint,
    identifier,
    title: own,
    mode: 'merge',
    spec: { properties, relations },
  });
}

/** An organization with `item`, and these entities of it. */
async function organization(calculationProperties: Json, ...identifiers: string[]) {
  const tenantId = await teams.newTenant('web');
  await create(tenantId, definitionOf(calculationProperties));
  for (const identifier of identifiers) await put(tenantId, identifier);
  return tenantId;
}

/** The values of each entity, by its identifier. */
async function values(
  tenantId: string,
  identifiers: string[],
  properties: string[],
  blueprint = 'item',
): Promise<Record<string, Readonly<Record<string, ComputedValue>>>> {
  const { items } = await computedOf(entities).computed(as(tenantId, MEMBER), {
    blueprint,
    identifiers,
    properties,
  });
  return Object.fromEntries(items.map((item) => [item.identifier, item.values]));
}

async function valueOf(tenantId: string, identifier: string, property: string, blueprint?: string) {
  const all = await values(tenantId, [identifier], [property], blueprint);
  return all[identifier]?.[property];
}

type Stored = { identifier: string; entity_version: number; results: Json };
async function stored(tenantId: string): Promise<Stored[]> {
  const { rows } = await owner.execute<Stored>(sql`
    select e.identifier, c.entity_version, c.results
    from catalog_entity_calculation c
    join catalog_entity e on e.tenant_id = c.tenant_id and e.id = c.entity_id
    where c.tenant_id = ${tenantId} order by e.identifier`);
  return rows;
}
const storedNames = async (tenantId: string) =>
  (await stored(tenantId)).map(({ identifier }) => identifier);

async function cursors(tenantId: string): Promise<number> {
  const { rows } = await owner.execute(
    sql`select 1 from catalog_calculation_cursor where tenant_id = ${tenantId}`,
  );
  return rows.length;
}

const get = async (caller: CatalogContext, identifier = 'item') =>
  (await blueprints.get(caller, { identifier })).computed as unknown as Record<string, Json>;

const sum = (steps: readonly Step[], what: 'entities' | 'failed') =>
  steps.reduce((total, step) => total + step[what], 0);

describe('the turn of the changes', () => {
  it('A value from an expression: not ready, then there, and old until the next turn', async () => {
    const tenantId = await organization(LINK, 'a', 'b');
    expect(await cursors(tenantId), 'the save opens the turn').toBe(1);
    expect(await values(tenantId, ['a', 'b'], ['link'])).toEqual({
      a: { link: NOT_READY },
      b: { link: NOT_READY },
    });

    const steps = await drain(tenantId);
    expect(sum(steps, 'entities')).toBeGreaterThanOrEqual(2);
    expect(sum(steps, 'failed')).toBe(0);
    const b = { link: { value: 'v1 b' } };
    expect(await values(tenantId, ['a', 'b'], ['link'])).toEqual({
      a: { link: { value: 'v1 a' } },
      b,
    });

    await put(tenantId, 'a', { title: 'other' });
    expect(await values(tenantId, ['a', 'b'], ['link'])).toEqual({
      a: { link: { value: 'v1 a', stale: true } },
      b,
    });

    await drain(tenantId);
    expect(await values(tenantId, ['a', 'b'], ['link'])).toEqual({
      a: { link: { value: 'v1 other' } },
      b,
    });

    await put(tenantId, 'new');
    expect(await valueOf(tenantId, 'new', 'link')).toEqual(NOT_READY);
    await drain(tenantId);
    expect(await valueOf(tenantId, 'new', 'link')).toEqual({ value: 'v1 new' });
  });

  it('an organization with no calculation pays nothing', async () => {
    const tenantId = await organization({}, 'a');
    expect(await cursors(tenantId)).toBe(0);
    expect(await calculations.refresh(tenantId)).toEqual({
      outcome: 'idle',
      entities: 0,
      failed: 0,
    });
    expect([await cursors(tenantId), await stored(tenantId)]).toEqual([0, []]);
  });

  it('the team, the relations and the dates, and no `_user`', async () => {
    const tenantId = await teams.newTenant('web');
    const person = await teams.seedPerson(tenantId);
    await create(tenantId, definitionOf({}, {}, 'part'));
    const to = (target: string, many = false) => ({ title, target, many });
    const relations = {
      ownerTeam: to('_team'),
      owner: to('_user'),
      main: to('part'),
      parts: to('part', true),
    };
    const seen = calculation(
      '{identifier, title, properties, relations, team, createdAt, updatedAt}',
      {
        type: 'object',
      },
    );
    await create(tenantId, definitionOf({ seen }, { relations }));
    for (const part of ['one', 'two']) await put(tenantId, part, {}, 'part');
    const related = { ownerTeam: 'web', main: 'one', parts: ['one', 'two'] };
    await put(tenantId, 'a', {
      title: 'A',
      properties: { tier: 'gold' },
      relations: { ...related, owner: person },
    });
    await put(tenantId, 'a', { title: 'A 2' });
    await drain(tenantId);

    const entity = await entities.get(as(tenantId, ADMIN), { blueprint: 'item', identifier: 'a' });
    expect(entity.spec.relations, 'precondition').toHaveProperty('owner', person);
    const { createdAt, updatedAt, ...rest } = (await valueOf(tenantId, 'a', 'seen'))?.value as Json;
    expect(rest).toEqual({
      identifier: 'a',
      title: 'A 2',
      properties: { tier: 'gold' },
      relations: { ...related, parts: expect.arrayContaining(['one', 'two']) as unknown },
      team: 'web',
    });
    expect([createdAt, updatedAt].map((date) => new Date(date as string).getTime())).toEqual(
      [entity.createdAt, entity.updatedAt].map((date) => new Date(date).getTime()),
    );
    expect(JSON.stringify(await stored(tenantId))).not.toContain(person);
  });

  it('An expression that fails: the other ones are there', async () => {
    const tenantId = await organization(
      {
        ...LINK,
        picky: calculation('if .identifier == "b" then .title | error else "x" end'),
        // PostgreSQL has no place for this character.
        zero: calculation('if .identifier == "b" then [97, 0] | implode else "x" end'),
      },
      'a',
      'b',
    );
    const steps = await drain(tenantId);
    expect(sum(steps, 'failed')).toBeGreaterThan(0);
    const x = { value: 'x' };
    expect(await values(tenantId, ['a', 'b'], ['link', 'picky', 'zero'])).toEqual({
      a: { link: { value: 'v1 a' }, picky: x, zero: x },
      b: { link: { value: 'v1 b' }, picky: FAILED, zero: FAILED },
    });
  });

  it('a value is not a change: no event and no version', async () => {
    const tenantId = await organization(LINK, 'a');
    const state = async () => {
      const { rows } = await owner.execute(sql`
        select (select count(*)::int from catalog_change_event where tenant_id = ${tenantId}) as events,
          (select last_seq::int from catalog_tenant_sequence where tenant_id = ${tenantId}) as seq,
          (select json_agg(e order by e.id) from catalog_entity e where tenant_id = ${tenantId}) as entities`);
      return rows[0];
    };
    const before = await state();
    await drain(tenantId);
    expect(await stored(tenantId), 'it stored one').toHaveLength(1);
    expect(await state()).toEqual(before);
  });

  it('another tenant with the same identifiers has its own turn and its own values', async () => {
    const mine = await organization(LINK, 'a');
    const theirs = await organization({ link: calculation('"theirs " + .title') }, 'a');

    await drain(mine);
    expect(await valueOf(mine, 'a', 'link')).toEqual({ value: 'v1 a' });
    expect(await valueOf(theirs, 'a', 'link')).toEqual(NOT_READY);
    expect([await stored(theirs), await cursors(theirs)]).toEqual([[], 1]);

    await drain(theirs);
    expect(await valueOf(theirs, 'a', 'link')).toEqual({ value: 'theirs a' });
    expect(await valueOf(mine, 'a', 'link')).toEqual({ value: 'v1 a' });
  });
});

describe('two at the same time', () => {
  /** The pool of the service, which calls `act` once, when it takes its nth connection. */
  function interrupted(nth: number, act: () => Promise<void>): Pool {
    const { pool: own, counts } = observedPool(pool, {
      connect: async () => {
        if (counts.connections === nth) await act();
      },
    });
    return own;
  }

  it('one moves and the other does not, with no error and the right values', async () => {
    const tenantId = await organization(LINK, 'a', 'b');
    const inside: Step[] = [];
    const slow = calculationsWith({
      pool: interrupted(2, async () => {
        inside.push(await calculations.refresh(tenantId));
      }),
    });

    const step = await slow.refresh(tenantId);

    const outcomes = [step, ...inside].map(({ outcome }) => outcome);
    expect(outcomes).toHaveLength(2);
    expect(outcomes.filter((outcome) => outcome === 'moved')).toHaveLength(1);
    expect(['lost', 'idle']).toContain(outcomes.find((outcome) => outcome !== 'moved'));
    await drain(tenantId);
    expect(await values(tenantId, ['a', 'b'], ['link'])).toEqual({
      a: { link: { value: 'v1 a' } },
      b: { link: { value: 'v1 b' } },
    });
  });

  it('all the way, side by side', async () => {
    const identifiers = ['a', 'b', 'c', 'd', 'e'];
    const tenantId = await organization(LINK, ...identifiers);
    const both = [
      calculationsWith({ limits: { entities: 2 } }),
      calculationsWith({ limits: { entities: 2 } }),
    ];
    for (let turn = 0; turn < 30; turn += 1) {
      const steps = await Promise.all(both.map((each) => each.refresh(tenantId)));
      const outcomes = steps.map(({ outcome }) => outcome);
      for (const outcome of outcomes) expect(['moved', 'lost', 'idle']).toContain(outcome);
      if (outcomes.every((outcome) => outcome === 'idle')) break;
    }
    expect(await calculations.refresh(tenantId)).toMatchObject({ outcome: 'idle' });
    expect(await values(tenantId, identifiers, ['link'])).toEqual(
      Object.fromEntries(identifiers.map((name) => [name, { link: { value: `v1 ${name}` } }])),
    );
  });

  it('an older version never replaces a newer one', async () => {
    const tenantId = await organization(LINK, 'a');
    await drain(tenantId);
    await put(tenantId, 'a', { title: 'second' });
    const newer = { link: { value: 'of a newer version' } };
    const { rowCount } = await owner.execute(sql`
      update catalog_entity_calculation
      set entity_version = 99, results = ${JSON.stringify(newer)}::jsonb
      where tenant_id = ${tenantId}`);
    expect(rowCount, 'precondition').toBe(1);

    await drain(tenantId);

    expect(await stored(tenantId)).toEqual([
      { identifier: 'a', entity_version: 99, results: newer },
    ]);
  });

  it.each([2, 3, 4])(
    'an entity that is deleted, and another that changes, before connection %i of a step',
    async (nth) => {
      const tenantId = await organization(LINK, 'changed', 'gone', 'kept');
      const state = { hasActed: false };
      const act = async () => {
        state.hasActed = true;
        await entities.delete(as(tenantId, ADMIN), { blueprint: 'item', identifier: 'gone' });
        await put(tenantId, 'changed', { title: 'after' });
      };
      await drain(tenantId, calculationsWith({ pool: interrupted(nth, act) }));
      // It was done before it took so many.
      if (!state.hasActed) await act();
      await drain(tenantId);

      expect(await values(tenantId, ['changed', 'gone', 'kept'], ['link'])).toEqual({
        changed: { link: { value: 'v1 after' } },
        kept: { link: { value: 'v1 kept' } },
      });
      expect(await storedNames(tenantId)).toEqual(['changed', 'kept']);
    },
  );
});

describe('the pass over a blueprint', () => {
  const FIVE = ['a', 'b', 'c', 'd', 'e'];

  it.each([
    ['the same service', false],
    ['another service for each step', true],
  ])('goes on from where it was, with %s', async (_what, isNew) => {
    const tenantId = await organization({}, ...FIVE);
    await save(tenantId, definitionOf(LINK));
    const limited = () => calculationsWith({ limits: { entities: 2 } });
    let service = limited();

    const turn = async () => {
      const steps: Step[] = [];
      for (;;) {
        const before = await storedNames(tenantId);
        const step = await service.refresh(tenantId);
        if (step.outcome === 'idle') return steps;
        expect(step.outcome).toBe('moved');
        expect(step.entities).toBeLessThanOrEqual(2);
        const after = await storedNames(tenantId);
        expect(after).toEqual(expect.arrayContaining(before));
        expect(after.length - before.length).toBeLessThanOrEqual(2);
        steps.push(step);
        expect(steps.length).toBeLessThan(30);
        if (isNew) service = limited();
      }
    };

    // None of them twice.
    expect(sum(await turn(), 'entities')).toBe(5);
    expect(await values(tenantId, FIVE, ['link'])).toEqual(
      Object.fromEntries(FIVE.map((name) => [name, { link: { value: `v1 ${name}` } }])),
    );

    for (const name of FIVE) await put(tenantId, name, { title: `${name} 2` });
    expect(sum(await turn(), 'entities')).toBe(5);
    expect(await values(tenantId, FIVE, ['link'])).toEqual(
      Object.fromEntries(FIVE.map((name) => [name, { link: { value: `v1 ${name} 2` } }])),
    );
  });

  it('a definition that changes: never the value of before', async () => {
    const tenantId = await organization(LINK, ...FIVE);
    await drain(tenantId);

    await save(tenantId, definitionOf({ link: calculation('"v2 " + .title') }));

    const nothing = Object.fromEntries(FIVE.map((name) => [name, { link: NOT_READY }]));
    const ready = Object.fromEntries(FIVE.map((name) => [name, { link: { value: `v2 ${name}` } }]));
    expect(await values(tenantId, FIVE, ['link'])).toEqual(nothing);
    const service = calculationsWith({ limits: { entities: 2 } });
    for (let step = 0; step < 30; step += 1) {
      const { outcome } = await service.refresh(tenantId);
      if (outcome === 'idle') break;
      for (const [name, own] of Object.entries(await values(tenantId, FIVE, ['link']))) {
        expect([nothing[name], ready[name]]).toContainEqual(own);
      }
    }
    expect(await values(tenantId, FIVE, ['link'])).toEqual(ready);
  });

  it('another title: the values stay ready', async () => {
    const tenantId = await organization(LINK, 'a');
    await drain(tenantId);
    const ready = { value: 'v1 a' };

    await save(tenantId, definitionOf({ link: { ...LINK.link, title: 'Another' } }));

    expect(await valueOf(tenantId, 'a', 'link')).toEqual(ready);
    await drain(tenantId);
    expect(await valueOf(tenantId, 'a', 'link')).toEqual(ready);
  });

  it('one that uses the time, a mirror or an aggregation changes after an hour', async () => {
    const tenantId = await teams.newTenant();
    await create(tenantId, definitionOf({}, {}, 'system'));
    const relations = { system: { title, target: 'system', many: false } };
    await create(tenantId, definitionOf({}, { relations }));
    await create(
      tenantId,
      definitionOf({}, { relations: { item: { title, target: 'item', many: false } } }, 'part'),
    );
    await save(
      tenantId,
      definitionOf(
        {
          ...LINK,
          time: calculation('now', { type: 'number' }),
          shown: calculation('.properties.systemTitle'),
          count: calculation('.properties.parts', { type: 'number' }),
        },
        {
          relations,
          mirrorProperties: { systemTitle: { title: 'M', path: 'system.$title' } },
          aggregationProperties: {
            parts: {
              title: 'A',
              target: 'part',
              calculationSpec: { calculationBy: 'entities', func: 'count' },
            },
          },
        },
      ),
    );
    await put(tenantId, 'pay', { title: 'Payments' }, 'system');
    await put(tenantId, 'a', { relations: { system: 'pay' } });

    let minutes = 0;
    const start = Date.now();
    const service = calculationsWith({ now: () => new Date(start + minutes * 60_000) });
    const read = async () =>
      (await values(tenantId, ['a'], ['link', 'time', 'shown', 'count']))['a'];
    await drain(tenantId, service);
    const first = await read();
    expect(first).toEqual({
      link: { value: 'v1 a' },
      time: { value: expect.any(Number) as unknown },
      shown: { value: 'Payments' },
      count: { value: 0 },
    });

    await put(tenantId, 'pay', { title: 'Cash' }, 'system');
    await put(tenantId, 'one', { relations: { item: 'a' } }, 'part');
    await drain(tenantId, service);
    minutes = 50;
    await drain(tenantId, service);
    expect(await read(), 'no change of the entity, and no hour').toEqual(first);

    minutes = 65;
    expect((await drain(tenantId, service)).length).toBeGreaterThan(0);
    const second = await read();
    expect(second).toEqual({
      link: { value: 'v1 a' },
      time: { value: expect.any(Number) as unknown },
      shown: { value: 'Cash' },
      count: { value: 1 },
    });
    expect(second?.['time']?.value).toBeGreaterThan(first?.['time']?.value as number);

    // Once in each hour.
    minutes = 100;
    await drain(tenantId, service);
    expect(await read()).toEqual(second);
  });

  it('one that uses nothing of that has no pass every hour', async () => {
    const tenantId = await organization(LINK, 'a');
    let hours = 0;
    const start = Date.now();
    const service = calculationsWith({ now: () => new Date(start + hours * 3_600_000) });
    await drain(tenantId, service);
    hours = 3;
    expect(sum(await drain(tenantId, service), 'entities')).toBe(0);
    expect(await valueOf(tenantId, 'a', 'link')).toEqual({ value: 'v1 a' });
  });

  it('the last calculation that is taken out takes everything with it', async () => {
    const tenantId = await organization(LINK, 'a', 'b');
    await create(tenantId, definitionOf(LINK, {}, 'other'));
    await put(tenantId, 'c', {}, 'other');
    await drain(tenantId);
    expect(await storedNames(tenantId)).toEqual(['a', 'b', 'c']);

    await save(tenantId, definitionOf({}));
    await drain(tenantId);
    expect([await storedNames(tenantId), await cursors(tenantId)]).toEqual([['c'], 1]);
    expect(await valueOf(tenantId, 'c', 'link', 'other')).toEqual({ value: 'v1 c' });

    await save(tenantId, definitionOf({}, {}, 'other'));
    await drain(tenantId);
    expect([await storedNames(tenantId), await cursors(tenantId)]).toEqual([[], 0]);

    // And it can start again.
    await save(tenantId, definitionOf(LINK));
    expect(await valueOf(tenantId, 'a', 'link')).toEqual(NOT_READY);
    await drain(tenantId);
    expect(await valueOf(tenantId, 'a', 'link')).toEqual({ value: 'v1 a' });
  });
});

/** Only the entities that the caller created. */
const ONLY_MINE = {
  kind: 'KIND_CONDITIONAL',
  condition: {
    operator: 'eq',
    operands: [{ name: 'request.resource.attr.createdBy' }, { value: 'somebody' }],
  },
};

/** The real one, with this plan for every list. */
const authzWithPlan = (plan: Json) =>
  new Proxy(authz, {
    get(target, name) {
      if (name === 'planResources') {
        return () =>
          Promise.resolve({
            cerbosCallId: 'test',
            requestId: 'test',
            validationErrors: [],
            ...plan,
          });
      }
      const value: unknown = Reflect.get(target, name);
      return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
    },
  });

describe('in a read and in a filter', () => {
  /** It fails for the entities with the tier "bad". */
  const picky = (expression: string) =>
    calculation(`if .properties.tier == "bad" then error("no") else ${expression} end`);

  it('the definition says how many failed', async () => {
    const tenantId = await organization({ ...LINK, picky: picky('"x"') });
    for (const name of ['a', 'b']) await put(tenantId, name, { properties: { tier: 'bad' } });
    await put(tenantId, 'c', { properties: { tier: 'good' } });
    await drain(tenantId);
    const admin = as(tenantId, ADMIN);

    const computed = await get(admin);
    expect(computed['picky']).toMatchObject({ kind: 'calculation', restricted: false, failed: 2 });
    expect(computed['link']).not.toHaveProperty('failed');
    // It is not of what somebody reads, so it is for everybody.
    expect((await get(as(tenantId, MEMBER)))['picky']).toHaveProperty('failed', 2);

    for (const name of ['a', 'b']) await put(tenantId, name, { properties: { tier: 'good' } });
    await drain(tenantId);
    expect((await get(admin))['picky']).not.toHaveProperty('failed');
  });

  it('how many of a restricted one, only for who can list everything', async () => {
    const tenantId = await teams.newTenant('web');
    await create(tenantId, definitionOf({}, {}, 'system'));
    const shown = calculation('.properties.systemTitle | error');
    await create(
      tenantId,
      definitionOf(
        { shown },
        {
          relations: { system: { title, target: 'system', many: false } },
          mirrorProperties: { systemTitle: { title: 'M', path: 'system.$title' } },
        },
      ),
    );
    await put(tenantId, 'pay', {}, 'system');
    await put(tenantId, 'a', { relations: { system: 'pay' } });
    await drain(tenantId);

    for (const principal of [ADMIN, MEMBER]) {
      const { shown: own } = await get(as(tenantId, principal));
      expect(own).toMatchObject({ restricted: true, failed: 1 });
    }
    // The policies let nobody view a blueprint who cannot list every entity, so the plan is crafted.
    for (const plan of [ONLY_MINE, { kind: 'KIND_ALWAYS_DENIED' }]) {
      const service = createBlueprintService({ pool, authz: authzWithPlan(plan) });
      const { computed } = await service.get(as(tenantId, MEMBER), { identifier: 'item' });
      const { shown: own } = computed as unknown as Record<string, Json>;
      expect(own, plan.kind).toMatchObject({ kind: 'calculation', restricted: true });
      expect(own, plan.kind).not.toHaveProperty('failed');
    }
  });

  it('a filter over one that failed and one that is ready', async () => {
    const tenantId = await organization({ label: picky('"is " + .title') });
    await put(tenantId, 'bad', { properties: { tier: 'bad' } });
    await put(tenantId, 'one', { properties: { tier: 'good' } });
    await put(tenantId, 'two', { properties: { tier: 'good' } });
    await drain(tenantId);

    const select = async (operator: string, value?: string) => {
      const { items } = await entities.query(as(tenantId, MEMBER), {
        blueprint: 'item',
        query: and(rule('label', operator, value)),
      });
      return items.map(({ identifier }) => identifier).sort();
    };
    expect(await select('=', 'is one')).toEqual(['one']);
    expect(await select('!=', 'is one')).toEqual(['bad', 'two']);
    expect(await select('isEmpty')).toEqual(['bad']);
    expect(await select('isNotEmpty')).toEqual(['one', 'two']);
  });

  it('a mirror of a calculation of another blueprint', async () => {
    const tenantId = await seeds.organization({
      domain: { money: { title: 'Money' } },
      system: { pay: { relations: { domain: 'money' } } },
      service: { shop: { relations: { system: 'pay' } } },
    });
    const read = () =>
      values(tenantId, ['shop'], ['systemLabel', 'systemShownDomain', 'shownTitle'], 'service');
    await drain(tenantId);
    expect(await read()).toEqual({
      shop: {
        systemLabel: { value: 'system pay' },
        systemShownDomain: { value: 'Money' },
        shownTitle: { value: 'pay' },
      },
    });

    const { items } = await computedOf(entities).computed(
      as(tenantId, moderatorOf('service', 'system')),
      {
        blueprint: 'service',
        identifiers: ['shop'],
        properties: ['systemLabel', 'systemShownDomain', 'shownTitle'],
      },
    );
    expect(items[0]?.values).toEqual({
      systemLabel: { value: 'system pay' },
      systemShownDomain: { problem: 'not_allowed' },
      shownTitle: { problem: 'not_allowed' },
    });
  });
});
