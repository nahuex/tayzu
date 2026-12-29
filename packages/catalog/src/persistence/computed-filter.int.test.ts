/**
 * The SQL of task 3.4 and the filters of 3.5 of 011-catalog-advanced-properties
 * (design D3 and D5): `compileFilter` by a property that Tayzu works out.
 *
 * `filterBy` checks on every run that the filter is null on no entity.
 */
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
  filterBy,
  seedComputed,
  type ComputedSeed,
  type ComputedWorld,
  type ReadOptions,
  type Rule,
} from './__fixtures__/computed-seed.js';
import { catalogEntity } from './schema.js';

let owner: TestDb;
let app: TestDb;
let world: ComputedWorld;

const system = (tier: string, weight: number, live: boolean, releasedAt: string) => ({
  title: tier,
  spec: { tier, weight, live, releasedAt, tags: [tier, 'all'] },
});

const seed: ComputedSeed = {
  system: {
    high: system('high', 10, true, '2026-01-10T00:00:00Z'),
    secret: system('low', 2, false, '2026-03-10T00:00:00Z'),
    large: { spec: { note: 'x'.repeat(5000) } },
  },
  service: {
    api: { relations: { system: 'high', systems: ['high', 'secret'] } },
    web: { relations: { system: 'secret', systems: ['secret'] } },
    large: { relations: { system: 'large' } },
    none: {},
  },
  incident: {
    one: { relations: { service: 'api' }, spec: { status: 'OPEN' } },
    two: { relations: { service: 'api' }, spec: { status: 'OPEN' } },
    secret: { relations: { service: 'web' }, spec: { status: 'OPEN' } },
    closed: { relations: { service: 'none' }, spec: { status: 'CLOSED' } },
  },
};

const ALL = ['api', 'large', 'none', 'web'];

beforeAll(async () => {
  owner = connectAsOwner(databaseUrl());
  await runMigrations(owner.$client);
  app = connect(databaseUrl());
  world = await seedComputed(owner, seed);
}, 60_000);

afterAll(async () => {
  await Promise.all([endQuietly(app.$client), endQuietly(owner.$client)]);
}, 60_000);

const services = (rule: Rule, options?: ReadOptions) =>
  filterBy(app, world, 'service', rule, options);

describe('a filter by a property that Tayzu works out', () => {
  it.each<[string, Rule, string[]]>([
    ['text =', ['tier', '=', 'high'], ['api']],
    ['text !=, also with no value', ['tier', '!=', 'high'], ['large', 'none', 'web']],
    ['text contains', ['tier', 'contains', 'ow'], ['web']],
    ['text isEmpty', ['tier', 'isEmpty'], ['large', 'none']],
    ['text isNotEmpty', ['tier', 'isNotEmpty'], ['api', 'web']],
    ['a value that is too large, as no value', ['note', 'isEmpty'], ALL],
    ['number =', ['weight', '=', 10], ['api']],
    ['number !=, also with no value', ['weight', '!=', 10], ['large', 'none', 'web']],
    // As texts, 2 is more than 10.
    ['number >', ['weight', '>', 5], ['api']],
    ['number isEmpty', ['weight', 'isEmpty'], ['large', 'none']],
    ['boolean = false', ['live', '=', false], ['web']],
    ['boolean !=, also with no value', ['live', '!=', false], ['api', 'large', 'none']],
    ['boolean isNotEmpty', ['live', 'isNotEmpty'], ['api', 'web']],
    ['date >', ['releasedAt', '>', '2026-02-01T00:00:00Z'], ['web']],
    [
      'date between',
      ['releasedAt', 'between', { from: '2026-01-01T00:00:00Z', to: '2026-02-01T00:00:00Z' }],
      ['api'],
    ],
    ['date isEmpty', ['releasedAt', 'isEmpty'], ['large', 'none']],
    ['list contains', ['tags', 'contains', 'high'], ['api']],
    [
      'list doesNotContains, also with no value',
      ['tags', 'doesNotContains', 'high'],
      ['large', 'none', 'web'],
    ],
    ['list isEmpty', ['tags', 'isEmpty'], ['large', 'none']],
    ['list isNotEmpty', ['tags', 'isNotEmpty'], ['api', 'web']],
  ])('%s', async (_case, rule, expected) => {
    expect(await services(rule)).toEqual(expected);
  });

  it('finds the services with open incidents, and the ones with none', async () => {
    expect(await services(['open', '>', 0])).toEqual(['api', 'web']);
    expect(await services(['open', '=', 2])).toEqual(['api']);
    expect(await services(['open', '=', 0])).toEqual(['large', 'none']);
    expect(await services(['open', '!=', 0])).toEqual(['api', 'web']);
    expect(await services(['open', 'isEmpty'])).toEqual([]);
  });
});

describe('who can filter by it', () => {
  const authorizationFilter = sql`${catalogEntity.identifier} <> 'secret'`;

  it('has no value of an entity that they cannot list', async () => {
    const options = { authorizationFilter };
    expect(await services(['tier', '=', 'low'], options)).toEqual([]);
    expect(await services(['tier', '!=', 'low'], options)).toEqual(ALL);
    expect(await services(['tier', 'isEmpty'], options)).toEqual(['large', 'none', 'web']);
    expect(await services(['tags', 'contains', 'low'], options)).toEqual([]);
    expect(await services(['open', '>', 0], options)).toEqual(['api']);
    expect(await services(['open', '=', 0], options)).toEqual(['large', 'none', 'web']);
  });

  it.each<[string, Rule, string[]]>([
    ['text =', ['tier', '=', 'high'], []],
    ['text !=', ['tier', '!=', 'high'], ALL],
    ['text isEmpty', ['tier', 'isEmpty'], ALL],
    ['text isNotEmpty', ['tier', 'isNotEmpty'], []],
    ['too large isEmpty', ['note', 'isEmpty'], ALL],
    ['number >', ['weight', '>', 0], []],
    ['list contains', ['tags', 'contains', 'all'], []],
    ['list doesNotContains', ['tags', 'doesNotContains', 'all'], ALL],
    ['count = 0', ['open', '=', 0], []],
    ['count isEmpty', ['open', 'isEmpty'], ALL],
  ])('takes a restricted one as no value: %s', async (_case, rule, expected) => {
    expect(await services(rule, { restricted: true, authorizationFilter })).toEqual(expected);
  });

  it('gives a restricted one to who can list everything', async () => {
    expect(await services(['tier', '=', 'high'], { restricted: true })).toEqual(['api']);
  });

  it('never uses another tenant with the same identifiers, also without RLS', async () => {
    const other = await seedComputed(owner, {
      system: { high: system('other', 1, true, '2026-01-10T00:00:00Z') },
      service: { api: { relations: { system: 'high' } } },
    });
    for (const pool of [app, owner]) {
      expect(await filterBy(pool, other, 'service', ['tier', '=', 'high'])).toEqual([]);
      expect(await filterBy(pool, other, 'service', ['tier', '=', 'other'])).toEqual(['api']);
      expect(await filterBy(pool, other, 'service', ['open', '=', 0])).toEqual(['api']);
    }
  });
});
