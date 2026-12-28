/**
 * `entities.query` with a rule about a scorecard, and the views that have one (012 task 4.4, design D5;
 * spec catalog-query, "A filter can ask for a level"). The language is tested in
 * `../domain/filter-scorecard.test.ts` and its SQL in `../persistence/filter-scorecard-sql.int.test.ts`.
 *
 * Expected of `./scorecards.js`: `createScorecardService({ pool, authz })` with `create`, `delete` and
 * `ofEntity`, which is what the page of an entity shows. For a caller who may not view a scorecard, it
 * does not exist.
 */
import type { CerbosClient } from '@tayzu/authz';
import { runMigrations } from '@tayzu/db';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { defaultCatalogLimits } from '../domain/limits.js';
import {
  seedCatalog,
  type CatalogSeed,
  type EntitySeed,
} from '../persistence/__fixtures__/filter-seed.js';
import { catalogBlueprint } from '../persistence/schema.js';
import { authz } from './__fixtures__/authz-test-helpers.js';
import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
} from './__fixtures__/blueprint-test-helpers.js';
import {
  and,
  callerOf,
  DENIED,
  observedAuthz,
  observedPool,
  or,
  refusal,
  rule,
} from './__fixtures__/entities-query-helpers.js';
import { createEntityService, type EntityService } from './entities.js';
import { createSavedViewService } from './saved-views.js';
import { createScorecardService } from './scorecards.js';

type Json = Record<string, unknown>;
type Context = ReturnType<typeof callerOf>;

const pool = connect(databaseUrl()).$client;
const owner = connectAsOwner(databaseUrl());
const entities = createEntityService({ pool, authz });
const scorecards = createScorecardService({ pool, authz });
const views = createSavedViewService({ pool, authz });

beforeAll(async () => {
  await runMigrations(owner.$client);
}, 60_000);

afterAll(async () => {
  await endQuietly(pool);
  await endQuietly(owner.$client);
}, 60_000);

const query = (...conditions: unknown[]): Json => ({ combinator: 'and', conditions });
const scorecardRule = (identifier: string, level: string, of: Json): Json => ({
  identifier,
  title: identifier,
  level,
  query: of,
});
const LEVELS = [
  { title: 'Basic', color: 'paleBlue' },
  { title: 'Bronze', color: 'bronze' },
  { title: 'Gold', color: 'gold' },
];
const TITLES = LEVELS.map(({ title }) => title);
const HAS_REPLICAS = rule('replicas', 'isNotEmpty');

/** Bronze has a language and a team, and Gold is critical. */
const FOR_ALL = {
  title: 'Ready',
  levels: LEVELS,
  rules: [
    scorecardRule('language', 'Bronze', query(rule('language', 'isNotEmpty'))),
    scorecardRule('team', 'Bronze', query(rule('$team', 'isNotEmpty'))),
    scorecardRule('critical', 'Gold', query(rule('tier', '=', 'critical'))),
  ],
};
const READY = { ...FOR_ALL, identifier: 'ready', filter: query(rule('active', '=', true)) };

const level = (operator: string, value: unknown, scorecard = 'ready'): Json => ({
  scorecard,
  operator,
  value,
});
const passes = (name: string, value: boolean, scorecard = 'ready'): Json => ({
  scorecard,
  scorecardRule: name,
  operator: '=',
  value,
});

/** No level: out. Basic: basic and half. Bronze: bronze. Gold: gold. */
const SERVICES: Record<string, EntitySeed> = {
  basic: { spec: { active: true } },
  bronze: { spec: { active: true, language: 'go' }, relations: { ownerTeam: 'platform' } },
  gold: {
    spec: { active: true, language: 'go', tier: 'critical', replicas: 2 },
    relations: { ownerTeam: 'platform', system: 'payments' },
  },
  half: { spec: { active: true, language: 'go', tier: 'critical' } },
  out: { spec: { active: false, language: 'go', tier: 'critical', replicas: 1 } },
};

/** An administrator of a new tenant with these services and these scorecards of `service`. */
async function organization(
  definitions: readonly Json[],
  service: Record<string, EntitySeed> = SERVICES,
): Promise<Context> {
  const seed: CatalogSeed = { _team: { platform: {} }, system: { payments: {} }, service };
  const caller = callerOf((await seedCatalog(owner, seed)).tenantId);
  for (const definition of definitions) await create(caller, definition);
  return caller;
}

const create = (caller: Context, definition: Json, blueprint = 'service') =>
  scorecards.create(caller, { blueprint, ...definition });

/** The identifiers that a filter gives, in order. */
async function select(caller: Context, filter: unknown, service: EntityService = entities) {
  const page = await service.query(caller, { blueprint: 'service', query: filter, pageSize: 100 });
  expect(page.cursor).toBeUndefined();
  return page.items.map(({ identifier }) => identifier);
}

const refused = (caller: Context, filter: unknown, service: EntityService = entities) =>
  refusal(service.query(caller, { blueprint: 'service', query: filter }));

const invalidAt = (path: string) => ({ code: 'CATALOG_VALIDATION_FAILED', paths: [path] });
const NO_SCORECARD = invalidAt('/query/rules/0/scorecard');

/** The real client, but nobody may view a scorecard. */
const blind = new Proxy(authz, {
  get(target, name) {
    if (name === 'checkResources') {
      return async (request: Parameters<CerbosClient['checkResources']>[0]) => {
        const response = await target.checkResources(request);
        const results = response.results.map((result): unknown =>
          result.resource.kind === 'scorecard'
            ? Object.create(result, {
                actions: { value: { ...result.actions, view: 'EFFECT_DENY' } },
              })
            : result,
        );
        return Object.create(response, { results: { value: results } }) as unknown;
      };
    }
    const value: unknown = Reflect.get(target, name);
    return typeof value === 'function'
      ? (value as (...args: unknown[]) => unknown).bind(target)
      : value;
  },
});

describe('a filter by level', () => {
  let caller: Context;

  beforeAll(async () => {
    caller = await organization([READY]);
  }, 60_000);

  it('Those that are behind', async () => {
    const behind = await select(caller, and(level('in', ['Basic', 'Bronze'])));
    expect(behind).toEqual(['basic', 'bronze', 'half']);
    for (const entity of Object.keys(SERVICES)) {
      const { items } = await scorecards.ofEntity(caller, { blueprint: 'service', entity });
      const isBehind = ['Basic', 'Bronze'].includes(items[0]?.level ?? 'none');
      expect(behind.includes(entity), entity).toBe(isBehind);
    }
  });

  it('Those without a level', async () => {
    expect(await select(caller, and(level('!=', 'Gold')))).toEqual([
      'basic',
      'bronze',
      'half',
      'out',
    ]);
  });

  it.each([
    { what: 'a scorecard', wrong: level('=', 'Gold', 'missing'), path: '/scorecard' },
    { what: 'a level', wrong: level('=', 'Silver'), path: '/value' },
    { what: 'a level of a list', wrong: level('in', ['Gold', 'Silver']), path: '/value/1' },
    { what: 'a rule', wrong: passes('missing', true), path: '/scorecardRule' },
  ])('refuses $what that does not exist, at its place', async ({ wrong, path }) => {
    const filter = and(rule('tier', '=', 'critical'), or(wrong));
    expect(await refused(caller, filter)).toMatchObject(invalidAt(`/query/rules/1/rules/0${path}`));
  });

  it('a scorecard is of one blueprint and of one organization', async () => {
    const own = { ...READY, identifier: 'own' };
    // In the other one, `ready` has no filter and one rule.
    const other = await organization([
      { ...FOR_ALL, identifier: 'ready', rules: READY.rules.slice(0, 1) },
      own,
    ]);
    await create(
      caller,
      { ...FOR_ALL, identifier: 'of-system', rules: READY.rules.slice(1, 2) },
      'system',
    );

    expect(await select(other, and(level('=', 'Bronze')))).toEqual([
      'bronze',
      'gold',
      'half',
      'out',
    ]);
    expect(await select(caller, and(level('=', 'Bronze')))).toEqual(['bronze']);

    const missing = await refused(caller, and(level('=', 'Gold', 'missing')));
    expect(missing).toMatchObject(NO_SCORECARD);
    // The database refuses a NUL, so a name that no scorecard can have never reaches it.
    for (const name of ['own', 'of-system', 'rea\u0000dy']) {
      expect(await refused(caller, and(level('=', 'Gold', name))), name).toEqual(missing);
    }
  });

  it('for who may not view it, it does not exist', async () => {
    const service = createEntityService({ pool, authz: blind });
    for (const [own, missing] of [
      [level('=', 'Gold'), level('=', 'Gold', 'missing')],
      // Nor does it say which levels and rules it has.
      [level('=', 'Silver'), level('=', 'Silver', 'missing')],
      [passes('team', true), passes('team', true, 'missing')],
      [passes('nothing', true), passes('nothing', true, 'missing')],
    ]) {
      const answer = await refused(caller, and(own), service);
      expect(answer).toMatchObject(NO_SCORECARD);
      expect(answer).toEqual(await refused(caller, and(missing), service));
    }
    // The rest of the search is as before.
    expect(await select(caller, and(rule('$identifier', '=', 'gold')), service)).toEqual(['gold']);
  });

  it('who may list nothing gets an empty page, and no scorecard is read', async () => {
    const observed = observedPool(pool);
    const denied = createEntityService({
      pool: observed.pool,
      authz: observedAuthz(() => DENIED).client,
    });
    for (const name of ['ready', 'missing']) {
      expect(await select(caller, and(level('=', 'Gold', name)), denied), name).toEqual([]);
    }
    expect(observed.statements.filter(({ text }) => text.includes('catalog_scorecard'))).toEqual(
      [],
    );
  });
});

it('a filter gives the entities whose own page says the same, for every level and rule', async () => {
  const replicas = scorecardRule('replicas', 'Gold', query(HAS_REPLICAS));
  const caller = await organization([
    READY,
    // Of these two, one rule and one filter cannot be checked after the change below.
    { ...READY, identifier: 'broken-rule', rules: [...READY.rules, replicas] },
    { ...READY, identifier: 'broken-filter', filter: query(HAS_REPLICAS) },
    { ...FOR_ALL, identifier: 'no-filter' },
  ]);
  await owner
    .update(catalogBlueprint)
    .set({
      schema: sql`${catalogBlueprint.schema} #- '{properties,replicas}'`,
      version: sql`${catalogBlueprint.version} + 1`,
    })
    .where(eq(catalogBlueprint.tenantId, caller.tenantId));

  const pages = await Promise.all(
    Object.keys(SERVICES).map(async (entity) => ({
      entity,
      items: (await scorecards.ofEntity(caller, { blueprint: 'service', entity })).items,
    })),
  );
  const names = ['broken-filter', 'broken-rule', 'no-filter', 'ready'];
  for (const { entity, items } of pages) {
    expect(
      items.map(({ scorecard }) => scorecard),
      entity,
    ).toEqual(names);
  }
  type Item = (typeof pages)[number]['items'][number];
  const those = (name: string, matches: (item: Item) => boolean) =>
    pages
      .filter(({ items }) => items.some((item) => item.scorecard === name && matches(item)))
      .map(({ entity }) => entity);

  for (const name of names) {
    for (const title of TITLES) {
      const label = `${name} ${title}`;
      const own = those(name, (item) => item.level === title);
      const others = those(name, (item) => item.level !== title);
      expect(await select(caller, and(level('=', title, name))), label).toEqual(own);
      expect(await select(caller, and(level('in', [title], name))), label).toEqual(own);
      expect(await select(caller, and(level('!=', title, name))), label).toEqual(others);
      expect(await select(caller, and(level('notIn', [title], name))), label).toEqual(others);
    }
    const rules = name === 'broken-rule' ? [...READY.rules, replicas] : READY.rules;
    for (const identifier of rules.map((item) => String(item['identifier']))) {
      for (const passed of [true, false]) {
        const expected = those(name, (item) =>
          item.rules.some(
            (own) => own.identifier === identifier && (own.result === 'passed') === passed,
          ),
        );
        expect(
          await select(caller, and(passes(identifier, passed, name))),
          `${name} ${identifier} ${String(passed)}`,
        ).toEqual(expected);
      }
    }
  }
});

it('two scorecards at every limit of D1 work in one filter', async () => {
  const limits = defaultCatalogLimits.scorecard;
  const times = <T>(count: number, make: (index: number) => T): T[] =>
    Array.from({ length: count }, (_, index) => make(index));
  /** Every entity passes it. */
  const plain = (index: number) => rule('$identifier', '!=', `no-${String(index)}`);
  const levels = times(limits.maxLevels, (index) => ({
    title: `Level ${String(index)}`,
    color: 'blue',
  }));
  // The filter and the first rule have 10 conditions, 22 rules have 3 and 7 have 2: 100.
  const sizes = [limits.maxConditions, ...times(29, (index) => (index < 22 ? 3 : 2))];
  const rules = sizes.map((size, index) => {
    // The first rule asks for the system, the last for the tier.
    const conditions: Json[] = times(size, plain);
    if (index === 0) conditions.fill({ relation: 'system', operator: 'isNotEmpty' });
    if (index === sizes.length - 1) conditions[0] = rule('tier', '=', 'critical');
    const of = index === 0 ? 5 : index === sizes.length - 1 ? 9 : 1 + (index % 8);
    return {
      ...scorecardRule(`rule-${String(index)}`, `Level ${String(of)}`, query(...conditions)),
      description: 'd',
    };
  });
  const full = (identifier: string) => {
    const definition = {
      identifier,
      title: 'Full',
      filter: query(...times(limits.maxConditions, plain)),
      levels,
      rules: rules.map((item) => ({ ...item })),
    };
    for (const item of definition.rules) {
      const left = limits.maxBytes - Buffer.byteLength(JSON.stringify(definition));
      item.description += 'd'.repeat(Math.min(left, 4095));
    }
    expect(Buffer.byteLength(JSON.stringify(definition))).toBe(limits.maxBytes);
    return definition;
  };
  expect(rules).toHaveLength(limits.maxRules);
  expect(sizes.reduce((total, size) => total + size, limits.maxConditions)).toBe(
    limits.maxTotalConditions,
  );

  const caller = await organization([full('one'), full('two')], {
    ...SERVICES,
    system: { relations: { system: 'payments' } },
  });
  const last = level('=', 'Level 9', 'one');
  const behind = level('in', ['Level 4', 'Level 8'], 'two');

  expect(await select(caller, and(last, level('=', 'Level 9', 'two')))).toEqual(['gold']);
  expect(await select(caller, or(last, behind))).toEqual([
    'basic',
    'bronze',
    'gold',
    'half',
    'out',
    'system',
  ]);
  expect(await select(caller, and(passes('rule-0', true, 'one'), behind))).toEqual(['system']);
});

describe('a view with a rule about a scorecard', () => {
  const viewOf = (filter: unknown) => ({
    blueprint: 'service',
    visibility: 'personal' as const,
    name: 'Behind',
    config: { formatVersion: 1 as const, filter },
  });

  it.each([
    { wrong: level('=', 'Gold', 'missing'), path: '/scorecard' },
    { wrong: level('=', 'Gold', 'rea\u0000dy'), path: '/scorecard' },
    { wrong: level('=', 'Silver'), path: '/value' },
    { wrong: passes('missing', true), path: '/scorecardRule' },
  ])('is refused when it is saved with a wrong $path', async ({ wrong, path }) => {
    const caller = await organization([READY]);
    expect(await refusal(views.create(caller, viewOf(and(wrong))))).toMatchObject(
      invalidAt(`/config/filter/rules/0${path}`),
    );
  });

  it('A view of a scorecard that was deleted', async () => {
    const caller = await organization([READY]);
    const filter = and(level('=', 'Bronze'), passes('team', true));
    const { id, config } = await views.create(caller, viewOf(filter));
    expect(config).toMatchObject({ filter });
    expect(await select(caller, filter)).toEqual(['bronze']);

    await scorecards.delete(caller, { blueprint: 'service', scorecard: 'ready' });

    expect((await views.get(caller, { id })).config).toEqual(config);
    expect(await refused(caller, filter)).toMatchObject(NO_SCORECARD);
  });
});
