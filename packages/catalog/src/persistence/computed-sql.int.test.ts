/**
 * Tasks 3.1, 3.2 and the reads of 3.5 of 011-catalog-advanced-properties
 * (design D2, D3, D5 and Limits): `computedValues` of `./filter-sql.js`.
 *
 * `readValues` checks on every run that each entity has exactly one row.
 */
import { randomUUID } from 'node:crypto';

import { runMigrations } from '@tayzu/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  type TestDb,
} from '../service/__fixtures__/blueprint-test-helpers.js';
import {
  readValues,
  seedComputed,
  type ComputedSeed,
  type ReadOptions,
} from './__fixtures__/computed-seed.js';
import { catalogEntity } from './schema.js';

let owner: TestDb;
let app: TestDb;

beforeAll(async () => {
  owner = connectAsOwner(databaseUrl());
  await runMigrations(owner.$client);
  app = connect(databaseUrl());
}, 60_000);

afterAll(async () => {
  await Promise.all([endQuietly(app.$client), endQuietly(owner.$client)]);
}, 60_000);

/** Seeds, and gives the function that reads the values of a property of `blueprint`. */
async function reader(blueprint: string, seed: ComputedSeed) {
  const world = await seedComputed(owner, seed);
  return (name: string, options?: ReadOptions) => readValues(app, world, blueprint, name, options);
}

const sorted = (value: unknown): unknown[] => [...(value as unknown[])].sort();
const notSecret = sql`${catalogEntity.identifier} <> 'secret'`;
const nothing = sql`false`;
const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);
const incidentsOf = (service: string) => ({ relations: { service } });

describe('a mirror', () => {
  const createdAt = new Date('2026-02-03T04:05:06.789Z');
  const updatedAt = new Date('2026-03-04T05:06:07.890Z');
  let read: Awaited<ReturnType<typeof reader>>;

  beforeAll(async () => {
    const many = Array.from({ length: 120 }, (_, index) => `many${String(index)}`);
    read = await reader('service', {
      _team: { web: { title: 'Web' } },
      domain: {
        money: { title: 'Money', relations: { parent: 'finance' } },
        finance: { relations: { parent: 'group' } },
        group: { relations: { parent: 'world' } },
        world: { title: 'World' },
      },
      system: {
        payments: {
          title: 'Payments',
          spec: { tier: 'high', tags: ['a', 'b'], weight: 0, live: false },
          status: { health: 'up' },
          relations: { domain: 'money', ownerTeam: 'web' },
          createdAt,
          updatedAt,
        },
        copy: { title: 'Payments', spec: { tags: ['b', 'c'] } },
        ledger: { title: 'Ledger' },
        large: { spec: { note: 'x'.repeat(5000) } },
        fits: { spec: { note: 'x'.repeat(4000) } },
        ...Object.fromEntries(many.map((name) => [name, {}])),
      },
      service: {
        api: { relations: { system: 'payments', systems: ['payments', 'copy', 'ledger'] } },
        child: { relations: { parent: 'api' } },
        wide: { relations: { systems: many } },
        large: { relations: { system: 'large' } },
        fits: { relations: { system: 'fits' } },
      },
      incident: {
        first: { relations: { system: 'payments' } },
        second: { relations: { system: 'payments' } },
      },
    });
  });

  it.each([
    ['1 relation', 'systemTitle', 'Payments'],
    ['2 relations', 'domainTitle', 'Money'],
    ['5 relations', 'far', 'World'],
    ['$team, as the identifier of the team', 'team', 'web'],
    ['a status property', 'health', 'up'],
    ['a text', 'tier', 'high'],
    ['the number 0', 'weight', 0],
    ['the boolean false', 'live', false],
    ['an aggregation of another blueprint', 'systemIncidents', 2],
  ])('shows %s, and nothing without a related entity', async (_case, name, value) => {
    expect(await read(name)).toMatchObject({ api: value, child: null });
  });

  it('works out each step once in a database with no statistics, as a new one', async () => {
    const name = `scratch_computed_${randomUUID().replaceAll('-', '')}`;
    const url = new URL(databaseUrl());
    url.pathname = `/${name}`;
    await owner.execute(sql`create database ${sql.identifier(name)}`);
    const [ownerThere, appThere] = [connectAsOwner(url.href), connect(url.href)];
    try {
      await runMigrations(ownerThere.$client);
      const others = Array.from({ length: 200 }, (_, index) => `other${String(index)}`);
      const world = await seedComputed(ownerThere, {
        domain: {
          money: { relations: { parent: 'finance' } },
          finance: { relations: { parent: 'group' } },
          group: { relations: { parent: 'world' } },
          world: { title: 'World' },
        },
        system: {
          payments: { relations: { domain: 'money' } },
          ...Object.fromEntries(others.map((other) => [other, {}])),
        },
        service: { api: { relations: { system: 'payments' } } },
      });
      expect(await readValues(appThere, world, 'service', 'far')).toEqual({ api: 'World' });
    } finally {
      await Promise.all([endQuietly(ownerThere.$client), endQuietly(appThere.$client)]);
      await owner.execute(sql`drop database if exists ${sql.identifier(name)} with (force)`);
    }
  }, 60_000);

  it('shows $identifier through a relation of a blueprint to itself', async () => {
    expect(await read('parentId')).toMatchObject({ api: null, child: 'api' });
  });

  it.each([
    ['createdAt', createdAt],
    ['updatedAt', updatedAt],
  ])('shows $%s as an ISO text in UTC', async (name, expected) => {
    const { api } = await read(name);
    expect(api).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/);
    expect(new Date(api as string)).toEqual(expected);
  });

  it('has no value and no problem when the entity does not have the property', async () => {
    expect(await read('tier')).toMatchObject({ api: 'high', large: null });
    expect(await read('domainTitle')).toMatchObject({ large: null });
  });

  it('gives a list with no repeats, of at most 100, through a relation to many', async () => {
    const { api, child, wide } = await read('titles');
    expect(sorted(api)).toEqual(['Ledger', 'Payments']);
    expect(child).toBeNull();
    expect(wide).toHaveLength(100);
    expect(new Set(wide as string[]).size).toBe(100);
  });

  it('flattens a list property through a relation to many', async () => {
    const { api, child } = await read('tags');
    expect(sorted(api)).toEqual(['a', 'b', 'c']);
    expect(child).toBeNull();
  });

  it('says that a value of more than 4 KiB is too large', async () => {
    expect(await read('note')).toMatchObject({
      large: { problem: 'too_large' },
      fits: 'x'.repeat(4000),
      api: null,
    });
  });
});

describe('an aggregation', () => {
  it('works out each function, ignores a number stored as text, and has 0 or no value for none', async () => {
    const hours = (value: unknown) => ({ spec: { hours: value } });
    const read = await reader('team', {
      incident: {
        a: hours(2),
        b: hours(9),
        c: hours(4),
        d: hours('100'),
        e: hours(1),
        f: hours(2),
      },
      team: {
        odd: { relations: { incidents: ['a', 'b', 'c', 'd'] } },
        even: { relations: { incidents: ['e', 'f'] } },
        texts: { relations: { incidents: ['d'] } },
        none: {},
      },
    });
    expect(await read('count')).toEqual({ odd: 4, even: 2, texts: 1, none: 0 });
    expect(await read('sum')).toEqual({ odd: 15, even: 3, texts: 0, none: 0 });
    expect(await read('min')).toEqual({ odd: 2, even: 1, texts: null, none: null });
    expect(await read('max')).toEqual({ odd: 9, even: 2, texts: null, none: null });
    expect(await read('median')).toEqual({ odd: 4, even: 1.5, texts: null, none: null });
    expect(await read('average')).toEqual({ odd: 5, even: 1.5, texts: null, none: null });
  });

  it('divides by the periods since the oldest that counts, and never by less than one', async () => {
    const recent = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8'];
    const incident = (days: number, status = 'OPEN') => ({
      spec: { status, hours: 3, at: daysAgo(2).toISOString() },
      createdAt: daysAgo(days),
    });
    const read = await reader('period', {
      incident: {
        ...Object.fromEntries(recent.map((name, index) => [name, incident(index === 0 ? 4 : 1)])),
        new: incident(0),
        // Older, but the query leaves it out.
        closed: incident(40, 'CLOSED'),
      },
      period: {
        busy: { relations: { incidents: [...recent, 'closed'] } },
        all: { relations: { incidents: recent } },
        fresh: { relations: { incidents: ['new'] } },
        none: {},
      },
    });
    const expectValues = async (name: string, values: Record<string, number | null>) => {
      const actual = await read(name);
      for (const [entity, value] of Object.entries(values)) {
        if (value === null) expect(actual[entity], `${name} ${entity}`).toBeNull();
        else expect(actual[entity], `${name} ${entity}`).toBeCloseTo(value, 2);
      }
    };
    await expectValues('perDay', { busy: 2, fresh: 1, none: null });
    await expectValues('perHour', { busy: 8 / 96, fresh: 1, none: null });
    await expectValues('perWeek', { busy: 8, fresh: 1, none: null });
    await expectValues('perMonth', { busy: 8, fresh: 1, none: null });
    await expectValues('perDayAt', { busy: 4, fresh: 0.5, none: null });
    await expectValues('hoursPerDay', { all: 6, fresh: 3, none: null });
  });

  it('counts the open ones, by a property and by a relation of the target', async () => {
    const incident = (status: string, system: string) => ({
      spec: { status },
      relations: { service: 'api', system },
    });
    const read = await reader('service', {
      system: { ledger: {}, payments: {} },
      service: { api: {}, quiet: {} },
      incident: {
        a: incident('OPEN', 'ledger'),
        b: incident('OPEN', 'payments'),
        c: incident('CLOSED', 'payments'),
      },
    });
    expect(await read('incidents')).toEqual({ api: 3, quiet: 0 });
    expect(await read('open')).toEqual({ api: 2, quiet: 0 });
    expect(await read('ofLedger')).toEqual({ api: 1, quiet: 0 });
  });

  it('takes both directions without a path, each entity once, and only the ones of the target', async () => {
    const read = await reader('service', {
      service: {
        // `both` is related in the two directions.
        api: { relations: { mainIncident: 'both' } },
        web: { relations: { mainIncident: 'out' } },
        // Related to entities, and none is an incident.
        other: { relations: { parent: 'api' } },
      },
      incident: { both: incidentsOf('api'), in: incidentsOf('api'), out: {} },
      change: { one: incidentsOf('api'), two: incidentsOf('other') },
    });
    expect(await read('incidents')).toEqual({ api: 2, web: 1, other: 0 });
  });

  const paths: ComputedSeed = {
    domain: { money: {}, risk: {}, empty: {} },
    system: {
      payments: { relations: { domain: 'money' } },
      ledger: { relations: { domain: 'money' } },
      fraud: { relations: { domain: 'risk' } },
      loose: {},
    },
    service: {
      // Two ways to `money`.
      api: { relations: { systems: ['payments', 'ledger', 'fraud'] } },
      web: { relations: { systems: ['payments', 'loose'] } },
      none: { relations: { systems: ['loose'] } },
    },
  };

  it('follows a path from here, and counts once one that is reached by two ways', async () => {
    const read = await reader('service', paths);
    expect(await read('domains')).toEqual({ api: 2, web: 1, none: 0 });
  });

  it('follows a path from the target, and counts once one that is reached by two ways', async () => {
    const read = await reader('domain', paths);
    expect(await read('services')).toEqual({ money: 2, risk: 1, empty: 0 });
  });
});

describe('who sees a value', () => {
  const seed: ComputedSeed = {
    domain: { money: { title: 'Money' }, secret: { title: 'Secret domain' } },
    system: {
      payments: { title: 'Payments', relations: { domain: 'money' } },
      hidesDomain: { title: 'Open', relations: { domain: 'secret' } },
      secret: { title: 'Secret', relations: { domain: 'money' } },
    },
    service: {
      api: { relations: { system: 'payments', systems: ['payments', 'secret'] } },
      middle: { relations: { system: 'secret', systems: ['secret'] } },
      end: { relations: { system: 'hidesDomain', systems: ['hidesDomain'] } },
    },
    incident: {
      one: { relations: { service: 'api', system: 'payments' } },
      secret: { relations: { service: 'api', system: 'payments' } },
    },
  };
  const authorizationFilter = notSecret;

  it('has no value from a path through what they cannot list, in the middle or at its end', async () => {
    const read = await reader('service', seed);
    expect(await read('domainTitle')).toEqual({
      api: 'Money',
      middle: 'Money',
      end: 'Secret domain',
    });
    expect(await read('domainTitle', { authorizationFilter })).toEqual({
      api: 'Money',
      middle: null,
      end: null,
    });
    expect(await read('systemTitle', { authorizationFilter })).toEqual({
      api: 'Payments',
      middle: null,
      end: 'Open',
    });
    expect(await read('titles', { authorizationFilter })).toEqual({
      api: ['Payments'],
      middle: null,
      end: ['Open'],
    });
  });

  it('does not count what they cannot list, also inside of a mirror', async () => {
    const read = await reader('service', seed);
    expect(await read('incidents')).toMatchObject({ api: 2 });
    expect(await read('incidents', { authorizationFilter })).toMatchObject({ api: 1 });
    expect(await read('systemIncidents')).toMatchObject({ api: 2 });
    expect(await read('systemIncidents', { authorizationFilter })).toMatchObject({ api: 1 });
  });

  it('checks each entity of the path of an aggregation, in both ways', async () => {
    const fromHere = await reader('service', seed);
    expect(await fromHere('domains')).toEqual({ api: 1, middle: 1, end: 1 });
    expect(await fromHere('domains', { authorizationFilter })).toEqual({
      api: 1,
      middle: 0,
      end: 0,
    });
    const fromTarget = await reader('domain', seed);
    expect(await fromTarget('services')).toMatchObject({ money: 2 });
    expect(await fromTarget('services', { authorizationFilter })).toMatchObject({ money: 1 });
  });

  it('does not say in the query of an aggregation what an entity they cannot list is related to', async () => {
    const read = await reader('service', {
      system: { ledger: {} },
      service: { api: {} },
      incident: { one: { relations: { service: 'api', system: 'ledger' } } },
    });
    const noLedger = sql`${catalogEntity.identifier} <> 'ledger'`;
    expect(await read('ofLedger')).toEqual({ api: 1 });
    expect(await read('ofLedger', { authorizationFilter: noLedger })).toEqual({ api: 0 });
  });

  it('gives no mirror and a count of 0 to who can list nothing', async () => {
    const read = await reader('service', seed);
    const options = { authorizationFilter: nothing };
    const none = { api: null, middle: null, end: null };
    expect(await read('systemTitle', options)).toEqual(none);
    expect(await read('systemIncidents', options)).toEqual(none);
    expect(await read('incidents', options)).toEqual({ api: 0, middle: 0, end: 0 });
  });

  it('gives a restricted value only to who can list everything, and says so for each entity', async () => {
    const read = await reader('service', { ...seed, service: { ...seed['service'], none: {} } });
    const problem = { problem: 'not_allowed' };
    expect(await read('systemTitle', { restricted: true, authorizationFilter })).toEqual({
      api: problem,
      middle: problem,
      end: problem,
      none: problem,
    });
    expect(await read('systemTitle', { restricted: true })).toEqual({
      api: 'Payments',
      middle: 'Secret',
      end: 'Open',
      none: null,
    });
  });

  it('gives nothing of another tenant with the same identifiers, also without RLS', async () => {
    const seedOf = (title: string, incidents: string[]): ComputedSeed => ({
      system: { payments: { title } },
      service: { api: { relations: { system: 'payments' } } },
      incident: Object.fromEntries(incidents.map((name) => [name, incidentsOf('api')])),
    });
    const mine = await seedComputed(owner, seedOf('Mine', ['a']));
    const theirs = await seedComputed(owner, seedOf('Theirs', ['a', 'b']));
    for (const pool of [app, owner]) {
      expect(await readValues(pool, mine, 'service', 'systemTitle')).toEqual({ api: 'Mine' });
      expect(await readValues(pool, mine, 'service', 'incidents')).toEqual({ api: 1 });
      // The ids of the other tenant, worked out for this one.
      const crossed = { tenantId: mine.tenantId };
      expect(await readValues(pool, theirs, 'service', 'systemTitle', crossed)).toEqual({
        api: null,
      });
      expect(await readValues(pool, theirs, 'service', 'incidents', crossed)).toEqual({ api: 0 });
    }
  });
});
