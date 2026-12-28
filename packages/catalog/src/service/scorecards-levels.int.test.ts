/**
 * Tasks 4.2 and 4.3 of 012-scorecards-core (design D2 to D4; spec scorecards, "The level of an entity"
 * and "The numbers of a scorecard"): `ofEntity`, `levels` and `summary`, against a real PostgreSQL and
 * the real Cerbos with the policies of the repository.
 *
 * `agreed` asks the three for the same entities: every test that uses it also says that they agree.
 */
import { runMigrations } from '@tayzu/db';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
} from './__fixtures__/blueprint-test-helpers.js';
import {
  callerOf,
  DENIED,
  gate,
  observedAuthz,
  observedPool,
  type FakePlan,
  type Statement,
} from './__fixtures__/entities-query-helpers.js';
import {
  condition,
  PORT_LEVELS,
  query,
  refusal,
  relation,
  ruleOf,
  scorecardOf,
  scorecardService,
  scorecardsHidden,
  type EntityScorecard,
  type RuleResult,
  type Scorecards,
} from './__fixtures__/scorecard-helpers.js';
import type { CatalogContext } from '../domain/context.js';
import { seedCatalog, type EntitySeed } from '../persistence/__fixtures__/filter-seed.js';
import { authz } from './__fixtures__/authz-test-helpers.js';
import { createEntityService } from './entities.js';

const pool = connect(databaseUrl()).$client;
const owner = connectAsOwner(databaseUrl());
const scorecards = scorecardService({ pool });

beforeAll(async () => {
  await runMigrations(owner.$client);
}, 60_000);

afterEach(() => {
  vi.useRealTimers();
});

afterAll(async () => {
  await endQuietly(pool);
  await endQuietly(owner.$client);
}, 60_000);

/** The administrator of a new tenant with these services. */
async function newTenant(service: Record<string, EntitySeed>): Promise<CatalogContext> {
  const { tenantId } = await seedCatalog(owner, {
    system: { payments: {}, ledger: {} },
    _team: { platform: {}, data: {} },
    service,
  });
  return callerOf(tenantId);
}

const cardOf = async (
  api: Scorecards,
  context: CatalogContext,
  entity: string,
  scorecard: string,
): Promise<EntityScorecard> => {
  const { items } = await api.ofEntity(context, { blueprint: 'service', entity });
  const card = items.find((item) => item.scorecard === scorecard);
  if (card === undefined) throw new Error(`${entity} has no ${scorecard}`);
  return card;
};

interface Result {
  readonly level: string | null;
  readonly rules: Readonly<Record<string, RuleResult>>;
}

/**
 * What `ofEntity` says of each entity, after `levels` and `summary` said the same. `entities` are all
 * the ones that the caller may list.
 */
async function agreed(
  context: CatalogContext,
  scorecard: string,
  entities: readonly string[],
  api: Scorecards = scorecards,
): Promise<Record<string, Result>> {
  const cards = new Map<string, EntityScorecard>();
  for (const entity of entities) {
    cards.set(entity, await cardOf(api, context, entity, scorecard));
  }

  const { items } = await api.levels(context, { blueprint: 'service', entities });
  expect(
    items.map(({ entity, levels }) => [
      entity,
      levels.find((item) => item.scorecard === scorecard)?.level,
    ]),
    'levels',
  ).toEqual([...cards].map(([entity, { level }]) => [entity, level]));

  const summary = await api.summary(context, { blueprint: 'service', scorecard });
  const inside = [...cards.values()].filter(({ level }) => level !== null);
  expect(summary.total, 'the total').toBe(inside.length);
  expect(summary.levels, 'the numbers of the levels').toEqual(
    [...cards.values()][0]?.levels.map((level) => ({
      ...level,
      count: inside.filter((card) => card.level === level.title).length,
    })),
  );
  const resultsOf = (identifier: string) =>
    inside.map(({ rules }) => rules.find((rule) => rule.identifier === identifier)?.result);
  expect(
    summary.rules.map(({ identifier, passed }) => [identifier, passed]),
    'the numbers of the rules',
  ).toEqual(
    summary.rules.map(({ identifier }) => [
      identifier,
      resultsOf(identifier).filter((result) => result === 'passed').length,
    ]),
  );
  for (const { identifier, canBeChecked } of summary.rules) {
    expect(resultsOf(identifier).includes('cannotBeChecked'), identifier).toBe(
      inside.length > 0 && !canBeChecked,
    );
  }

  return Object.fromEntries(
    [...cards].map(([entity, { level, rules }]) => [
      entity,
      { level, rules: Object.fromEntries(rules.map((rule) => [rule.identifier, rule.result])) },
    ]),
  );
}

const levelsIn = (results: Record<string, Result>): Record<string, string | null> =>
  Object.fromEntries(Object.entries(results).map(([entity, { level }]) => [entity, level]));

const HAS_LANGUAGE = ruleOf('has-language', 'Bronze', condition('language', 'isNotEmpty'));
const HAS_OWNER = ruleOf('has-owner', 'Bronze', condition('owner', 'isNotEmpty'));
const REPLICATED = ruleOf('replicated', 'Silver', condition('replicas', '>=', 2));
const ACTIVE = ruleOf('active', 'Gold', condition('active', '=', true));
const CRITICAL = query(condition('tier', '=', 'critical'));

describe('The level of an entity (4.2)', () => {
  const critical = (spec: object = {}): EntitySeed => ({ spec: { tier: 'critical', ...spec } });
  const bronze = { language: 'go', owner: 'ana' };
  const ENTITIES = {
    best: critical({ ...bronze, replicas: 3, active: true }),
    gap: critical({ language: 'go', replicas: 3 }),
    nothing: critical(),
    outside: { spec: { tier: 'low', ...bronze, replicas: 3, active: true } },
    third: critical({ ...bronze, replicas: 2, active: false }),
  };
  const NAMES = Object.keys(ENTITIES);
  let admin: CatalogContext;

  beforeAll(async () => {
    admin = await newTenant(ENTITIES);
    const all = [HAS_LANGUAGE, HAS_OWNER, REPLICATED, ACTIVE];
    for (const input of [
      scorecardOf('readiness', all, { filter: CRITICAL }),
      // Nothing for Silver.
      scorecardOf('no-silver', [{ ...HAS_OWNER, description: 'Somebody answers' }, ACTIVE]),
    ]) {
      await scorecards.create(admin, input);
    }
  }, 60_000);

  it('One rule is missing, Nothing passes, and The filter leaves it out', async () => {
    const results = await agreed(admin, 'readiness', NAMES);

    expect(levelsIn(results)).toEqual({
      best: 'Gold',
      gap: 'Basic',
      nothing: 'Basic',
      outside: null,
      third: 'Silver',
    });
    expect(results['gap']?.rules).toEqual({
      'has-language': 'passed',
      'has-owner': 'notPassed',
      replicated: 'passed',
      active: 'notPassed',
    });
    expect(results['outside']?.rules).toEqual({});
    const { total } = await scorecards.summary(admin, {
      blueprint: 'service',
      scorecard: 'readiness',
    });
    expect(total, 'no total counts the one that the filter leaves out').toBe(4);
  });

  it('A level with no rules', async () => {
    const levels = levelsIn(await agreed(admin, 'no-silver', NAMES));

    expect(levels).toEqual({
      best: 'Gold',
      gap: 'Basic',
      nothing: 'Basic',
      outside: 'Gold',
      third: 'Bronze',
    });
  });

  it('ofEntity has every scorecard by its identifier, with its rules', async () => {
    const { items } = await scorecards.ofEntity(admin, { blueprint: 'service', entity: 'outside' });

    expect(items).toEqual([
      {
        scorecard: 'no-silver',
        title: 'Card no-silver',
        filterCanBeChecked: true,
        level: 'Gold',
        levels: PORT_LEVELS,
        rules: [
          {
            identifier: 'has-owner',
            title: 'Rule has-owner',
            description: 'Somebody answers',
            level: 'Bronze',
            result: 'passed',
          },
          { identifier: 'active', title: 'Rule active', level: 'Gold', result: 'passed' },
        ],
      },
      {
        scorecard: 'readiness',
        title: 'Card readiness',
        filterCanBeChecked: true,
        level: null,
        levels: PORT_LEVELS,
        rules: [],
      },
    ]);
  });

  it('summary has every level and every rule, in the order of the definition', async () => {
    const input = { blueprint: 'service', scorecard: 'readiness' };
    expect(await scorecards.summary(admin, input)).toEqual({
      blueprint: 'service',
      identifier: 'readiness',
      title: 'Card readiness',
      filterCanBeChecked: true,
      total: 4,
      levels: [2, 0, 1, 1].map((count, index) => ({ ...PORT_LEVELS[index], count })),
      rules: [
        [HAS_LANGUAGE, 3],
        [HAS_OWNER, 2],
        [REPLICATED, 3],
        [ACTIVE, 1],
      ].map(([rule, passed]) => {
        const { identifier, title, level } = rule as Record<string, unknown>;
        return { identifier, title, level, canBeChecked: true, passed };
      }),
    });
  });

  it('Time passes', async () => {
    const context = await newTenant({ api: { spec: { releasedAt: '2026-12-10T12:00:00Z' } } });
    const recent = condition('releasedAt', 'between', { preset: 'lastMonth' });
    await scorecards.create(context, scorecardOf('fresh', [ruleOf('recent', 'Gold', recent)]));

    for (const [now, level] of [
      ['2027-01-10T11:00:00Z', 'Gold'],
      ['2027-01-10T13:00:00Z', 'Basic'],
    ] as const) {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) });
      expect(levelsIn(await agreed(context, 'fresh', ['api'])), now).toEqual({ api: level });
    }
  });
});

describe('each operator of a search, in a rule', () => {
  const RANGE_2026 = { from: '2026-01-01T00:00:00Z', to: '2026-12-31T00:00:00Z' };
  const RANGE_2020 = { from: '2020-01-01T00:00:00Z', to: '2020-12-31T00:00:00Z' };
  let admin: CatalogContext;

  beforeAll(async () => {
    admin = await newTenant({
      good: {
        spec: {
          tier: 'critical',
          language: 'typescript',
          owner: 'ana',
          replicas: 3,
          active: true,
          releasedAt: '2026-06-15T00:00:00Z',
          tags: ['web', 'core'],
        },
        status: { load: 1 },
        relations: { system: 'payments', ownerTeam: 'platform' },
      },
      poor: {
        spec: {
          tier: 'low',
          language: 'cobol',
          replicas: 1,
          active: false,
          releasedAt: '2020-06-15T00:00:00Z',
          tags: ['old'],
        },
        status: { load: 9, checkedAt: '2020-06-15T00:00:00Z' },
        relations: { system: 'ledger' },
      },
    });
  }, 60_000);

  afterEach(async () => {
    await owner.execute(sql`delete from catalog_scorecard where tenant_id = ${admin.tenantId}`);
  });

  it.each([
    condition('replicas', '=', 3),
    condition('tier', '!=', 'low'),
    condition('replicas', '>', 1),
    condition('replicas', '>=', 3),
    condition('status:load', '<', 9),
    condition('status:load', '<=', 1),
    condition('tier', 'in', ['critical', 'high']),
    condition('tier', 'notIn', ['low', 'high']),
    condition('language', 'contains', 'script'),
    condition('language', 'doesNotContains', 'obo'),
    condition('language', 'beginsWith', 'type'),
    condition('language', 'doesNotBeginsWith', 'cob'),
    condition('language', 'endsWith', 'script'),
    condition('language', 'doesNotEndsWith', 'bol'),
    condition('tags', 'containsAny', ['core', 'other']),
    condition('releasedAt', 'between', RANGE_2026),
    condition('releasedAt', 'notBetween', RANGE_2020),
    condition('status:checkedAt', 'isEmpty'),
    condition('owner', 'isNotEmpty'),
    condition('$identifier', '=', 'good'),
    relation('system', '=', 'payments'),
    relation('system', 'notIn', ['ledger']),
    condition('$team', '=', 'platform'),
    condition('$team', 'isNotEmpty'),
  ])('%j', async (item) => {
    await scorecards.create(admin, scorecardOf('one', [ruleOf('rule', 'Gold', item)]));

    expect(await agreed(admin, 'one', ['good', 'poor'])).toEqual({
      good: { level: 'Gold', rules: { rule: 'passed' } },
      poor: { level: 'Basic', rules: { rule: 'notPassed' } },
    });
  });

  it('a rule and a filter with "or"', async () => {
    const either = {
      combinator: 'or',
      conditions: [condition('tier', '=', 'high'), relation('system', '=', 'ledger')],
    };
    const rule = { ...ruleOf('rule', 'Gold'), query: either };
    await scorecards.create(admin, scorecardOf('rule', [rule]));
    await scorecards.create(admin, scorecardOf('filter', [rule], { filter: either }));

    expect(levelsIn(await agreed(admin, 'rule', ['good', 'poor']))).toEqual({
      good: 'Basic',
      poor: 'Gold',
    });
    expect(levelsIn(await agreed(admin, 'filter', ['good', 'poor']))).toEqual({
      good: null,
      poor: 'Gold',
    });
  });
});

describe('The property is gone', () => {
  const ofService = (tenantId: string) => sql`tenant_id = ${tenantId} and identifier = 'service'`;
  const withSchema = (column: SQL, value: SQL) => (tenantId: string) =>
    sql`update catalog_blueprint set ${column} = ${value} where ${ofService(tenantId)}`;
  const CHANGES: [string, object, (tenantId: string) => SQL][] = [
    [
      'a property',
      condition('owner', 'isNotEmpty'),
      withSchema(sql`schema`, sql`schema #- '{properties,owner}'`),
    ],
    [
      'the type of a property',
      condition('replicas', '>=', 2),
      withSchema(sql`schema`, sql`jsonb_set(schema, '{properties,replicas,type}', '"string"')`),
    ],
    [
      'a property of the status',
      condition('status:health', '=', 'ok'),
      withSchema(sql`status_schema`, sql`status_schema #- '{properties,health}'`),
    ],
    [
      'a relation',
      relation('uses', 'isEmpty'),
      (tenantId) =>
        sql`delete from catalog_relation_definition where tenant_id = ${tenantId} and identifier = 'uses'`,
    ],
  ];

  it.each(CHANGES)('%s, in a rule and in a filter', async (_what, item, change) => {
    const spec = { tier: 'critical', owner: 'ana', replicas: 3 };
    const admin = await newTenant({ api: { spec, status: { health: 'ok' } } });
    const tiered = ruleOf('tiered', 'Bronze', condition('tier', 'isNotEmpty'));
    const inRule = scorecardOf('in-rule', [tiered, ruleOf('changed', 'Gold', item)]);
    await scorecards.create(admin, inRule);
    await scorecards.create(admin, scorecardOf('in-filter', [tiered], { filter: query(item) }));
    expect(levelsIn(await agreed(admin, 'in-rule', ['api'])), 'before').toEqual({ api: 'Gold' });
    expect(levelsIn(await agreed(admin, 'in-filter', ['api'])), 'before').toEqual({
      api: 'Bronze',
    });

    await owner.execute(change(admin.tenantId));

    // Its rule is not passed, and says why. The others are as before.
    expect(await agreed(admin, 'in-rule', ['api'])).toEqual({
      api: { level: 'Bronze', rules: { tiered: 'passed', changed: 'cannotBeChecked' } },
    });
    // Nobody has a level, and it says why.
    expect(await agreed(admin, 'in-filter', ['api'])).toEqual({ api: { level: null, rules: {} } });
    const service = { blueprint: 'service' };
    for (const [scorecard, filterCanBeChecked] of [
      ['in-rule', true],
      ['in-filter', false],
    ] as const) {
      const card = await cardOf(scorecards, admin, 'api', scorecard);
      expect(card.filterCanBeChecked, scorecard).toBe(filterCanBeChecked);
      const summary = await scorecards.summary(admin, { ...service, scorecard });
      expect(summary.filterCanBeChecked, scorecard).toBe(filterCanBeChecked);
    }
    // It can be read, and not saved again.
    expect((await scorecards.get(admin, { ...service, scorecard: 'in-rule' })).version).toBe(1);
    const again = { ...inRule, scorecard: 'in-rule', expectedVersion: 1 };
    const { code, paths } = await refusal(scorecards.update(admin, again));
    expect(code).toBe('CATALOG_VALIDATION_FAILED');
    expect(paths[0]).toMatch(/^\/rules\/1\/query\/conditions\/0\//);
  });
});

describe('the entities of a page (4.3)', () => {
  let admin: CatalogContext;
  beforeAll(async () => {
    admin = await newTenant({ a: { spec: { owner: 'ana' } }, b: {} });
  }, 60_000);

  const levels = (entities: unknown) =>
    scorecards.levels(admin, { blueprint: 'service', entities });

  it('without scorecards, each one has none', async () => {
    const context = await newTenant({ a: {} });
    const input = { blueprint: 'service', entities: ['a'] };
    expect(await scorecards.levels(context, input)).toEqual({
      items: [{ entity: 'a', levels: [] }],
    });
    expect(await scorecards.ofEntity(context, { blueprint: 'service', entity: 'a' })).toEqual({
      items: [],
    });
  });

  it('they come in the order asked, once, and one that does not exist is absent', async () => {
    const many = Array.from({ length: 97 }, (_, index) => `missing-${String(index)}`);
    const { items } = await levels(['b', ...many, 'a', 'b']);
    expect(items.map(({ entity }) => entity)).toEqual(['b', 'a']);
  });

  it('an identifier that no entity can have is absent too', async () => {
    const { items } = await levels(['a\u0000', 'a', 'x'.repeat(257)]);
    expect(items.map(({ entity }) => entity)).toEqual(['a']);
  });

  it.each([[[]], [undefined], ['a'], [[1]], [['a', null]]])(
    '%j is refused at /entities',
    async (entities) => {
      expect(await refusal(levels(entities))).toMatchObject({
        code: 'CATALOG_VALIDATION_FAILED',
        paths: ['/entities'],
      });
    },
  );

  it('there are 100 at most', async () => {
    const many = Array.from({ length: 101 }, (_, index) => `e${String(index)}`);
    expect(await refusal(levels(many))).toMatchObject({
      code: 'CATALOG_LIMIT_EXCEEDED',
      details: { limit: 'scorecard.maxEntities' },
    });
    expect(await levels(many.slice(1))).toEqual({ items: [] });
  });
});

describe('what the caller may see', () => {
  const TEN = Array.from({ length: 10 }, (_, index) => `e${String(index)}`);
  /** The ones of the team. */
  const THREE = ['e1', 'e4', 'e7'];
  const ofTeam: FakePlan = {
    kind: 'KIND_CONDITIONAL',
    condition: {
      operator: 'in',
      operands: [{ name: 'request.resource.attr.ownerTeam' }, { value: ['platform'] }],
    },
  };
  const input = { blueprint: 'service', scorecard: 'readiness' };
  let admin: CatalogContext;

  beforeAll(async () => {
    const services = TEN.map((name, index): [string, EntitySeed] => [
      name,
      {
        spec: index < 5 ? { owner: 'ana' } : {},
        relations: { ownerTeam: THREE.includes(name) ? 'platform' : 'data' },
      },
    ]);
    admin = await newTenant(Object.fromEntries(services));
    await scorecards.create(admin, scorecardOf('readiness', [HAS_OWNER]));
  }, 60_000);

  const withPlan = (plan: FakePlan) =>
    scorecardService({ pool, authz: observedAuthz(() => plan).client });

  it('Not everything is theirs: a plan by team', async () => {
    const api = withPlan(ofTeam);

    expect(levelsIn(await agreed(admin, 'readiness', THREE, api))).toEqual({
      e1: 'Bronze',
      e4: 'Bronze',
      e7: 'Basic',
    });
    expect((await api.summary(admin, input)).total).toBe(3);
    const { items } = await api.levels(admin, { blueprint: 'service', entities: TEN });
    expect(items.map(({ entity }) => entity)).toEqual(THREE);
    expect((await scorecards.summary(admin, input)).total, 'and there are ten').toBe(10);
  });

  it('who may list nothing gets no entity and no number', async () => {
    const api = withPlan(DENIED);

    const { total, levels, rules } = await api.summary(admin, input);
    expect([total, levels.map(({ count }) => count), rules.map(({ passed }) => passed)]).toEqual([
      0,
      [0, 0, 0, 0],
      [0],
    ]);
    expect(await api.levels(admin, { blueprint: 'service', entities: TEN })).toEqual({ items: [] });
  });

  it('ofEntity needs `view` on the entity, as `entities.get`', async () => {
    const entities = createEntityService({ pool, authz });
    const outsider = { ...admin, principal: { roles: ['viewer'], teams: ['platform'] } };

    for (const entity of ['e0', 'missing']) {
      expect(
        await refusal(scorecards.ofEntity(outsider, { blueprint: 'service', entity })),
      ).toEqual(
        await refusal(entities.get(outsider, { blueprint: 'service', identifier: entity })),
      );
    }
  });

  it.each<[string, Scorecards, CatalogContext['principal']]>([
    [
      'one who may do the rest',
      scorecardService({ pool, authz: scorecardsHidden }),
      { roles: ['admin'] },
    ],
    // The policies give these the entities, and no scorecard.
    ['one of the team', scorecards, { roles: ['viewer'], teams: ['platform'] }],
    ['a worker', scorecards, { roles: ['integration'], moderatedBlueprints: ['service'] }],
  ])('The entity and not the scorecard: %s', async (_who, api, principal) => {
    const caller = { ...admin, principal };
    const entities = createEntityService({ pool, authz });
    const found = await entities.get(caller, { blueprint: 'service', identifier: 'e1' });
    expect(found.identifier, 'not vacuous').toBe('e1');

    expect(await api.ofEntity(caller, { blueprint: 'service', entity: 'e1' })).toEqual({
      items: [],
    });
    const { items } = await api.levels(caller, { blueprint: 'service', entities: ['e1'] });
    expect(items.flatMap(({ levels }) => levels)).toEqual([]);
    expect(await refusal(api.summary(caller, input))).toMatchObject({ code: 'AUTH_FORBIDDEN' });
  });
});

describe('the time and the places', () => {
  const SLOW = 'slow-value';
  const input = { blueprint: 'service', scorecard: 'readiness' };
  const CALLS: ['ofEntity' | 'levels' | 'summary', object, string, string][] = [
    ['ofEntity', { blueprint: 'service', entity: 'api' }, '1000', 'scorecard.duration'],
    ['levels', { blueprint: 'service', entities: ['api'] }, '1000', 'scorecard.duration'],
    ['summary', input, '3000', 'filter.duration'],
  ];
  const CONCURRENCY = {
    code: 'CATALOG_LIMIT_EXCEEDED',
    details: { limit: 'filter.concurrency' },
  };
  /** The statement that evaluates the rules, which has the value of the condition. */
  const isEvaluation = ({ values }: Statement) => JSON.stringify(values).includes(SLOW);
  let admin: CatalogContext;

  beforeAll(async () => {
    admin = await newTenant({ api: { spec: { language: SLOW } } });
    const rule = ruleOf('slow', 'Gold', condition('language', '=', SLOW));
    await scorecards.create(admin, scorecardOf('readiness', [rule]));
  }, 60_000);

  it.each(CALLS)('%s has its time', async (name, own, timeout, limit) => {
    const { pool: observed, statements } = observedPool(pool);
    await scorecardService({ pool: observed })[name](admin, own);
    const timeouts = statements.filter(({ text }) => text.includes('statement_timeout'));
    expect(timeouts.at(-1)?.values.at(-1)).toBe(timeout);
    expect(statements.some(isEvaluation), 'the value is a parameter').toBe(true);

    // The sleep ends by the timeout of the transaction.
    const { pool: slow } = observedPool(pool, {
      statement: (statement, client) =>
        isEvaluation(statement) ? client.query('select pg_sleep(30)') : undefined,
    });
    const short = scorecardService({
      pool: slow,
      ...(name === 'summary' ? { summaryTimeoutMs: 100 } : { statementTimeoutMs: 100 }),
    });
    expect(await refusal(short[name](admin, own))).toMatchObject({
      code: 'CATALOG_LIMIT_EXCEEDED',
      details: { limit },
    });
    expect(pool.idleCount, 'the connection is given back').toBe(pool.totalCount);
  });

  it('three at once for a caller and five for a tenant, and then they are free', async () => {
    const { opened, open } = gate();
    const { pool: held, counts } = observedPool(pool, { connect: () => opened });
    const api = scorecardService({ pool: held });
    const by = (id: string) => ({ ...admin, actor: { type: 'user' as const, id } });
    const running: Promise<unknown>[] = [];
    const start = async (id: string): Promise<void> => {
      const before = counts.connections;
      const call = api.summary(by(id), input);
      running.push(call);
      await Promise.race([
        call,
        vi.waitFor(() => {
          expect(counts.connections).toBe(before + 1);
        }),
      ]);
    };

    for (const id of ['ana', 'ana', 'ana']) await start(id);
    expect(await refusal(api.summary(by('ana'), input))).toMatchObject(CONCURRENCY);
    for (const id of ['bob', 'bob']) await start(id);
    expect(await refusal(api.summary(by('eve'), input))).toMatchObject(CONCURRENCY);
    expect(counts.connections, 'a refused one asks for no connection').toBe(5);

    open();
    expect(await Promise.all(running)).toHaveLength(5);
    expect((await api.summary(by('ana'), input)).total).toBe(1);
  });

  it('it takes the places that it is given, and only summary takes one', async () => {
    const full = scorecardService({ pool, places: () => undefined });
    expect(await refusal(full.summary(admin, input))).toMatchObject(CONCURRENCY);
    expect((await cardOf(full, admin, 'api', 'readiness')).level).toBe('Gold');
    const page = { blueprint: 'service', entities: ['api'] };
    expect((await full.levels(admin, page)).items).toHaveLength(1);

    const free = vi.fn();
    const one = scorecardService({ pool, places: () => free });
    await one.summary(admin, input);
    expect(free).toHaveBeenCalledTimes(1);
    await refusal(one.summary(admin, { ...input, scorecard: 'missing' }));
    expect(free, 'also after an error').toHaveBeenCalledTimes(2);
  });
});
