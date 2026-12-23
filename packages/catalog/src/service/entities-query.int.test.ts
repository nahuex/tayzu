/**
 * `entities.query`, the filtered page of one blueprint (005 tasks 6.1 to 6.3, design D3 to D6, spec
 * catalog-query). The language and its SQL are tested in `../domain/filter*.test.ts` and
 * `../persistence/filter-sql*.int.test.ts`: here, only that the operation uses them.
 *
 * Expected of `./entities.js`:
 *
 * ```ts
 * interface QueryEntitiesInput {
 *   blueprint: string; query?: unknown; sort?: 'identifier' | 'title' | 'updatedAt';
 *   order?: 'asc' | 'desc'; pageSize?: number; cursor?: string; timeZone?: string;
 * }
 * services.entities.query(rawContext, input): Promise<ListEntitiesOutput>;
 * createEntityService({
 *   ..., query?: { statementTimeoutMs?: number; maxPerCaller?: number; maxPerTenant?: number },
 * }); // 3000, 3 and 5 by default: see `entities-query-limits.int.test.ts`
 * ```
 *
 * - The operation is `entity.query`. The shape and the limits of the filter are checked before Cerbos
 *   and the database; the filter against the blueprint, after a plan that is not a denial.
 * - The path of an issue of the filter starts with `/query`; the one of the zone is `/timeZone`.
 * - `pageSize` below 1, or not an integer, is `CATALOG_VALIDATION_FAILED` on `/pageSize`.
 */
import { runMigrations } from '@tayzu/db';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  randomTenantId,
} from './__fixtures__/blueprint-test-helpers.js';
import {
  and,
  callerOf,
  createdByPlan,
  DENIED,
  EVERY_ENTITY,
  observedAuthz,
  observedPool,
  or,
  refusal,
  rule,
} from './__fixtures__/entities-query-helpers.js';
import { countChangeEventsForTenant } from './__fixtures__/entity-b-test-helpers.js';
import { seedCatalog, type World } from '../persistence/__fixtures__/filter-seed.js';
import { catalogEntity } from '../persistence/schema.js';
import { encodeCursor, encodeSortCursor } from '../domain/pagination.js';
import { authz } from './__fixtures__/authz-test-helpers.js';
import { createEntityService, type EntityService, type QueryEntitiesInput } from './entities.js';

const CRITICAL = and(rule('tier', '=', 'critical'));
const ME = { context: 'user', property: '$identifier' };
const MY_TEAMS = { context: 'userTeams', property: '$identifier' };

const pool = connect(databaseUrl()).$client;
const owner = connectAsOwner(databaseUrl());
const entities = createEntityService({ pool, authz });

beforeAll(async () => {
  await runMigrations(owner.$client);
}, 60_000);

afterAll(async () => {
  await endQuietly(pool);
  await endQuietly(owner.$client);
}, 60_000);

type Context = ReturnType<typeof callerOf>;

/** The identifiers of one page. */
async function select(
  context: Context,
  blueprint: string,
  query?: unknown,
  rest: Partial<QueryEntitiesInput> = {},
  service: EntityService = entities,
): Promise<string[]> {
  const page = await service.query(context, { blueprint, query, ...rest });
  return page.items.map(({ identifier }) => identifier);
}

/** The identifiers of every page. */
async function readPages(context: Context, input: QueryEntitiesInput): Promise<string[][]> {
  const pages: string[][] = [];
  let cursor: string | undefined;
  do {
    const page = await entities.query(context, { ...input, ...(cursor && { cursor }) });
    pages.push(page.items.map(({ identifier }) => identifier));
    cursor = page.cursor;
  } while (cursor !== undefined && pages.length < 20);
  return pages;
}

describe('the page (6.1)', () => {
  let world: World;
  let caller: Context;

  beforeAll(async () => {
    const tier = (value: string, title: string) => ({ title, spec: { tier: value } });
    world = await seedCatalog(owner, {
      domain: { retail: {} },
      system: { payments: { relations: { domain: 'retail' } }, ledger: {} },
      _team: { platform: {}, data: {} },
      _user: { 'ana@example.com': {}, 'bob@example.com': {} },
      service: {
        // By title: d, b and c (a tie), e, a.
        a: { ...tier('critical', 'Zeta'), status: { health: 'ok' }, createdBy: 'ana' },
        b: {
          ...tier('critical', 'Beta'),
          relations: { system: 'payments', lead: 'ana@example.com' },
        },
        c: { ...tier('critical', 'Beta'), relations: { system: 'ledger', ownerTeam: 'platform' } },
        d: { ...tier('critical', 'Alpha'), relations: { ownerTeam: 'data' } },
        e: { ...tier('critical', 'Gamma'), updatedAt: '2026-12-23T01:00:00Z' },
        f: { ...tier('low', 'Aaa'), relations: { lead: 'bob@example.com' } },
        g: { ...tier('high', 'Beta'), status: { health: 'down' }, createdBy: 'bob' },
        h: { title: 'Zzz' },
      },
      deployment: {
        'deploy-b': { relations: { service: 'b' } },
        'deploy-c': { relations: { service: 'c' } },
      },
    });
    caller = callerOf(world.tenantId);
  }, 60_000);

  afterEach(() => {
    vi.useRealTimers();
  });

  it('Pages of a filtered search', async () => {
    const input = { blueprint: 'service', query: CRITICAL, sort: 'title', pageSize: 2 } as const;

    expect(await readPages(caller, input)).toEqual([['d', 'b'], ['c', 'e'], ['a']]);
    expect(await readPages(caller, { ...input, order: 'desc' })).toEqual([
      ['a', 'e'],
      ['c', 'b'],
      ['d'],
    ]);
    expect(await readPages(caller, { blueprint: 'service', query: CRITICAL, pageSize: 3 })).toEqual(
      [
        ['a', 'b', 'c'],
        ['d', 'e'],
      ],
    );
  });

  it('without a filter it is the list, page by page, and a cursor of one continues the other', async () => {
    for (const input of [
      { blueprint: 'service' },
      { blueprint: 'service', pageSize: 3 },
      { blueprint: 'service', pageSize: 3, sort: 'title', order: 'desc' },
      { blueprint: 'service', pageSize: 3, sort: 'updatedAt' },
    ] as const) {
      const listed = await entities.list(caller, input);
      const queried = await entities.query(caller, input);
      expect(queried).toEqual(listed);
      expect(queried.items.length).toBeGreaterThan(0);

      if (!('pageSize' in input)) continue;
      const { cursor } = listed;
      expect(cursor).toBeDefined();
      const second = await entities.list(caller, { ...input, cursor });
      expect(await entities.query(caller, { ...input, cursor })).toEqual(second);
      expect(second.items).toHaveLength(3);
    }
    expect(await countChangeEventsForTenant(owner, world.tenantId), 'nothing is written').toBe(0);
  });

  it('An unknown blueprint', async () => {
    const other = await seedCatalog(owner, { service: { theirs: {} } });
    const empty = callerOf(randomTenantId());
    const missing = await refusal(
      entities.query(caller, { blueprint: 'missing', query: EVERY_ENTITY }),
    );

    expect(missing.code).toBe('CATALOG_NOT_FOUND');
    // `service` is a blueprint of two other tenants.
    expect(await select(callerOf(other.tenantId), 'service', EVERY_ENTITY)).toEqual(['theirs']);
    expect(
      await refusal(entities.query(empty, { blueprint: 'service', query: EVERY_ENTITY })),
    ).toEqual(missing);
  });

  it('the page size and the sort have the limits of the list', async () => {
    const query = (rest: object) =>
      refusal(entities.query(caller, { blueprint: 'service', query: CRITICAL, ...rest }));

    for (const pageSize of [0, -1, 1.5]) {
      expect(await query({ pageSize }), String(pageSize)).toMatchObject({
        code: 'CATALOG_VALIDATION_FAILED',
        paths: ['/pageSize'],
      });
    }
    expect(await query({ pageSize: 501 })).toMatchObject({
      code: 'CATALOG_LIMIT_EXCEEDED',
      details: { limit: 'pagination.maxPageSize' },
    });
    expect(await query({ sort: 'tier' })).toMatchObject({
      code: 'CATALOG_VALIDATION_FAILED',
      paths: ['/sort'],
    });
    expect(await query({ order: 'up' })).toMatchObject({
      code: 'CATALOG_VALIDATION_FAILED',
      paths: ['/order'],
    });
    expect(await select(caller, 'service', CRITICAL, { pageSize: 500 })).toHaveLength(5);
  });

  it('A property of the observed status', async () => {
    const health = (property: string) => and(rule(property, '=', 'ok'));

    expect(await select(caller, 'service', health('status:health'))).toEqual(['a']);
    expect(
      await refusal(entities.query(caller, { blueprint: 'service', query: health('health') })),
    ).toMatchObject({ code: 'CATALOG_VALIDATION_FAILED', paths: ['/query/rules/0/property'] });
  });

  it('An operator that does not fit: the path starts at the input of the operation', async () => {
    for (const [query, path] of [
      [and(rule('replicas', 'contains', 1)), '/query/rules/0/operator'],
      [and(CRITICAL, or(rule('replicas', '=', 'two'))), '/query/rules/1/rules/0/value'],
      [and({ relation: 'owns', operator: 'isEmpty' }), '/query/rules/0/relation'],
      [{ ...CRITICAL, combinator: 'not' }, '/query/combinator'],
    ] as const) {
      expect(await refusal(entities.query(caller, { blueprint: 'service', query }))).toMatchObject({
        code: 'CATALOG_VALIDATION_FAILED',
        paths: [path],
      });
    }
  });

  it('Along a path: the blueprints that a rule reaches are read too', async () => {
    const path = (value: string, ...steps: string[]) =>
      and({ property: { path: steps }, operator: 'matchAny', value });

    expect(await select(caller, 'deployment', path('payments', 'service', 'system'))).toEqual([
      'deploy-b',
    ]);
    expect(
      await select(caller, 'deployment', path('retail', 'service', 'system', 'domain')),
    ).toEqual(['deploy-b']);
    expect(
      await select(
        caller,
        'system',
        and({ operator: 'relatedTo', blueprint: 'service', value: 'c', direction: 'upstream' }),
      ),
    ).toEqual(['ledger']);
    expect(
      await refusal(
        entities.query(caller, {
          blueprint: 'deployment',
          query: path('payments', 'service', 'domain'),
        }),
      ),
    ).toMatchObject({
      code: 'CATALOG_VALIDATION_FAILED',
      paths: ['/query/rules/0/property/path/1'],
    });
  });

  it('"me" and "my teams" are the caller of the context', async () => {
    const lead = and({ relation: 'lead', operator: '=', value: ME });
    const created = and(rule('$createdBy', '=', ME));
    const team = and(rule('$team', 'in', MY_TEAMS));
    const people = [
      ['ana', 'ana@example.com', 'platform', ['b'], ['a'], ['c']],
      ['bob', 'bob@example.com', 'data', ['f'], ['g'], ['d']],
    ] as const;
    for (const [id, userIdentifier, name, leads, creates, owns] of people) {
      const person = callerOf(world.tenantId, { id, userIdentifier, teams: [name] });
      expect(await select(person, 'service', lead), id).toEqual(leads);
      expect(await select(person, 'service', created), id).toEqual(creates);
      expect(await select(person, 'service', team), id).toEqual(owns);
    }
  });

  it('A machine asks for its own', async () => {
    const machine = callerOf(world.tenantId, { type: 'integration', id: 'ana', teams: ['data'] });

    for (const query of [
      and(rule('$team', 'notIn', MY_TEAMS)),
      and(rule('$createdBy', '=', ME)),
      and({ relation: 'lead', operator: '!=', value: ME }),
    ]) {
      expect(await select(machine, 'service', query)).toEqual([]);
    }
  });

  it('Today in another time zone', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-23T12:00:00Z') });
    const during = (preset: string) => and(rule('$updatedAt', 'between', { preset }));
    const timeZone = 'America/Montevideo';

    expect(await select(caller, 'service', during('today'), { timeZone })).toEqual([]);
    expect(await select(caller, 'service', during('yesterday'), { timeZone })).toEqual(['e']);
    expect(await select(caller, 'service', during('today')), 'UTC without one').toEqual(['e']);
    expect(await select(caller, 'service', during('yesterday'))).toEqual([]);

    const unknown = await refusal(
      entities.query(caller, {
        blueprint: 'service',
        query: during('today'),
        timeZone: 'Mars/Olympus',
      }),
    );
    expect(unknown).toMatchObject({ code: 'CATALOG_VALIDATION_FAILED', paths: ['/timeZone'] });
    expect(JSON.stringify(unknown)).not.toContain('Mars');
  });
});

describe('the cursor (6.2)', () => {
  const page = { blueprint: 'service', query: CRITICAL, sort: 'title', pageSize: 2 } as const;
  const critical = (createdBy: string) => ({ spec: { tier: 'critical' }, createdBy });

  function seed(): Promise<World> {
    return seedCatalog(owner, {
      service: {
        a: critical('ana'),
        b: critical('bob'),
        c: critical('ana'),
        d: critical('ana'),
        e: critical('ana'),
      },
      system: { payments: { createdBy: 'ana' } },
    });
  }

  it('The last row stops matching', async () => {
    const world = await seed();
    const caller = callerOf(world.tenantId);
    const first = await entities.query(caller, page);
    expect(first.items.map(({ identifier }) => identifier)).toEqual(['a', 'b']);

    await owner
      .update(catalogEntity)
      .set({ specProperties: { tier: 'low' } })
      .where(eq(catalogEntity.id, world.entityId('service', 'b')));

    expect(await select(caller, 'service', CRITICAL)).toEqual(['a', 'c', 'd', 'e']);
    expect(await select(caller, 'service', CRITICAL, { ...page, cursor: first.cursor })).toEqual([
      'c',
      'd',
    ]);
  });

  it('an anchor that the caller cannot read answers as a malformed cursor', async () => {
    const world = await seed();
    const other = await seed();
    const caller = callerOf(world.tenantId);
    const { client } = observedAuthz(() => createdByPlan('ana'));
    const restricted = createEntityService({ pool, authz: client });
    const after = (id: string) => encodeSortCursor({ sort: 'title', order: 'asc', id });
    const next = (cursor: string) => restricted.query(caller, { ...page, cursor });

    const malformed = await refusal(next('not-a-cursor'));
    expect(malformed).toMatchObject({ code: 'CATALOG_VALIDATION_FAILED', paths: ['/cursor'] });
    for (const [name, id] of [
      ['hidden by the plan', world.entityId('service', 'b')],
      ['of another blueprint', world.entityId('system', 'payments')],
      ['of another tenant', other.entityId('service', 'a')],
      ['of no row', '00000000-0000-7000-8000-000000000000'],
    ] as const) {
      expect(await refusal(next(after(id))), name).toEqual(malformed);
    }

    const readable = await next(after(world.entityId('service', 'a')));
    expect(readable.items.map(({ identifier }) => identifier)).toEqual(['c', 'd']);
  });

  it('a cursor of another sort, of the old format or too long is refused', async () => {
    const world = await seed();
    const caller = callerOf(world.tenantId);
    const { cursor } = await entities.query(caller, page);
    expect(cursor).toBeDefined();

    for (const input of [
      { ...page, cursor, sort: 'identifier' },
      { ...page, cursor, order: 'desc' },
      { ...page, cursor, sort: undefined },
      { ...page, cursor: encodeCursor('a'), sort: 'identifier' },
      { ...page, cursor: encodeCursor('a') },
    ] as const) {
      expect(await refusal(entities.query(caller, input))).toMatchObject({
        code: 'CATALOG_VALIDATION_FAILED',
        paths: ['/cursor'],
      });
    }
    expect(
      await refusal(entities.query(caller, { ...page, cursor: 'a'.repeat(513) })),
    ).toMatchObject({ code: 'CATALOG_LIMIT_EXCEEDED', details: { limit: 'cursor.maxLength' } });
  });
});

describe('authorization (6.3)', () => {
  let world: World;
  let caller: Context;

  beforeAll(async () => {
    world = await seedCatalog(owner, {
      system: { payments: { createdBy: 'ana' } },
      service: {
        mine: { createdBy: 'ana', relations: { system: 'payments' } },
        'mine-too': { createdBy: 'ana' },
        hidden: { createdBy: 'bob', relations: { system: 'payments' } },
      },
      deployment: {
        'of-mine': { createdBy: 'ana', relations: { service: 'mine' } },
        'of-hidden': { createdBy: 'ana', relations: { service: 'hidden' } },
      },
    });
    caller = callerOf(world.tenantId);
  }, 60_000);

  it('A filter does not widen what is seen', async () => {
    const cerbos = observedAuthz(() => createdByPlan('ana'));
    const restricted = createEntityService({ pool, authz: cerbos.client });

    for (const query of [
      undefined,
      EVERY_ENTITY,
      or(rule('$identifier', '=', 'hidden'), rule('$identifier', '!=', 'hidden')),
    ]) {
      cerbos.plans.length = 0;
      expect(await select(caller, 'service', query, {}, restricted)).toEqual(['mine', 'mine-too']);
      expect(cerbos.plans).toMatchObject([
        { principal: { id: 'caller' }, resource: { kind: 'catalog_entity' }, action: 'list' },
      ]);
    }
    expect(cerbos.checks, 'no check of each entity').toEqual([]);
    expect(await select(caller, 'service', EVERY_ENTITY), 'the real plan').toHaveLength(3);
  });

  it('Through a hidden entity', async () => {
    const query = and({
      property: { path: ['service', 'system'] },
      operator: 'matchAny',
      value: 'payments',
    });
    const { client } = observedAuthz(() => createdByPlan('ana'));
    const restricted = createEntityService({ pool, authz: client });

    expect(await select(caller, 'deployment', query)).toEqual(['of-hidden', 'of-mine']);
    expect(await select(caller, 'deployment', query, {}, restricted)).toEqual(['of-mine']);
  });

  it('a denied plan is an empty page, and says nothing about the names in the filter', async () => {
    const { client, plans } = observedAuthz(() => DENIED);
    const denied = createEntityService({ pool, authz: client });

    for (const query of [
      undefined,
      EVERY_ENTITY,
      and(rule('no_such_property', '=', 'x')),
      and(rule('replicas', 'contains', 'x')),
      and({ relation: 'no_such_relation', operator: 'isEmpty' }),
    ]) {
      expect(await denied.query(caller, { blueprint: 'service', query })).toEqual({ items: [] });
    }
    expect(plans).toHaveLength(5);
  });

  it('a filter of the wrong shape, or over a limit, reaches neither Cerbos nor the database', async () => {
    const cerbos = observedAuthz();
    const database = observedPool(pool);
    const observed = createEntityService({ pool: database.pool, authz: cerbos.client });
    const invalid = 'CATALOG_VALIDATION_FAILED';
    const exceeded = 'CATALOG_LIMIT_EXCEEDED';
    const rules = (count: number) => Array.from({ length: count }, () => rule('tier', '=', 'low'));

    for (const [name, query, code, limit] of [
      ['not an object', 'tier:critical', invalid],
      ['no rule', and(), invalid],
      ['an unknown key', { ...CRITICAL, limit: 5 }, invalid],
      ['an unknown operator', and(rule('tier', 'like', 'x')), invalid],
      ['An unsafe key', JSON.parse('{"combinator":"and","rules":[{"__proto__":{}}]}'), invalid],
      // Two groups and 49 rules: 51.
      ['Too many rules', and(and(...rules(24)), and(...rules(25))), exceeded, 'filter.maxRules'],
      ['too large', and(rule('tier', '=', 'x'.repeat(16 * 1024))), exceeded, 'filter.maxBytes'],
    ] as [string, unknown, string, string?][]) {
      const answer = await refusal(observed.query(caller, { blueprint: 'service', query }));
      expect(answer.code, name).toBe(code);
      if (limit !== undefined) expect(answer.details, name).toEqual({ limit });
      for (const path of answer.paths) expect(path, name).toMatch(/^\/query(\/|$)/);
    }

    expect(cerbos.plans).toEqual([]);
    expect(cerbos.checks).toEqual([]);
    expect(database.counts.connections).toBe(0);
    // Not vacuous: the same doubles see a filter that is right.
    await observed.query(caller, { blueprint: 'service', query: CRITICAL });
    expect(cerbos.plans).toHaveLength(1);
    expect(database.counts.connections).toBe(1);
  });
});
