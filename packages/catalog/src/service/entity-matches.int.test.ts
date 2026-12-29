/**
 * Which entities pass a filter that somebody wrote in a form, and the check of that filter when it is
 * saved (010 tasks 2.3 and 4.2, design D5). The language is tested in `../domain/filter*.test.ts` and
 * its SQL in `../persistence/filter-sql*.int.test.ts`.
 *
 * Expected of `./entity-matches.js`, and of `@tayzu/catalog/pipeline`:
 *
 * ```ts
 * readMatchingIdentifiers({ pool, authz, ctx }, { blueprint, filter, identifiers }):
 *   Promise<ReadonlySet<string>>;
 * readMatchingIdentifiersAsSystem({ pool, tenantId }, { blueprint, filter, identifiers }):
 *   Promise<ReadonlySet<string>>; // no plan, and a contextual value matches nothing
 * checkEntityFilter({ client, tenantId }, { blueprint, filter, computed }): Promise<void>;
 * ```
 *
 * `filter` is untrusted. `computed` has the key path of each `value` that is null because it is only
 * known later. The path of an issue starts at the filter.
 */
import { runMigrations, withTenantTransaction } from '@tayzu/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { CatalogContext } from '../domain/context.js';
import { defaultCatalogLimits } from '../domain/limits.js';
import { seedCatalog } from '../persistence/__fixtures__/filter-seed.js';
import * as pipeline from '../pipeline.js';
import { authz } from './__fixtures__/authz-test-helpers.js';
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
import {
  checkEntityFilter,
  readMatchingIdentifiers,
  readMatchingIdentifiersAsSystem,
} from './entity-matches.js';
import { createScorecardService } from './scorecards.js';

const pool = connect(databaseUrl()).$client;
const owner = connectAsOwner(databaseUrl());

const CRITICAL = and(rule('tier', '=', 'critical'));
const ME = { context: 'user', property: '$identifier' };
const MY_TEAMS = { context: 'userTeams', property: '$identifier' };
const relation = (name: string, operator: string, value: unknown) => ({
  relation: name,
  operator,
  value,
});
const relatedTo = (blueprint: string, value: unknown) => ({
  operator: 'relatedTo',
  blueprint,
  value,
});
const level = (operator: string, value: unknown) => ({ scorecard: 'ready', operator, value });

/** `foreign` is of another tenant, and `payments` is of another blueprint. */
const ASKED = ['api', 'web', 'docs', 'missing', 'payments', 'foreign'];
const MANY = Array.from({ length: 200 }, (_, index) => `many-${String(index)}`);
const isEven = (_: string, index: number) => index % 2 === 0;

let tenantId: string;
let caller: CatalogContext;

beforeAll(async () => {
  await runMigrations(owner.$client);
  const critical = { tier: 'critical' };
  const world = await seedCatalog(owner, {
    _team: { platform: {}, data: {} },
    _user: { 'ana@example.com': {}, 'bob@example.com': {} },
    system: { payments: {} },
    service: {
      api: {
        spec: critical,
        createdBy: 'ana',
        relations: { lead: 'ana@example.com', ownerTeam: 'platform', system: 'payments' },
      },
      web: {
        spec: critical,
        createdBy: 'bob',
        relations: { lead: 'bob@example.com', ownerTeam: 'data' },
      },
      docs: { spec: { tier: 'low' }, createdBy: 'ana' },
      ...Object.fromEntries(
        MANY.map((name, index) => [name, { spec: isEven(name, index) ? critical : {} }]),
      ),
    },
  });
  // In the other tenant, `docs` is critical.
  await seedCatalog(owner, { service: { foreign: { spec: critical }, docs: { spec: critical } } });
  tenantId = world.tenantId;
  caller = callerOf(tenantId, {
    id: 'ana',
    userIdentifier: 'ana@example.com',
    teams: ['platform'],
  });
  await createScorecardService({ pool, authz }).create(caller, {
    blueprint: 'service',
    identifier: 'ready',
    title: 'Ready',
    levels: [
      { title: 'Basic', color: 'paleBlue' },
      { title: 'Gold', color: 'gold' },
    ],
    rules: [
      {
        identifier: 'critical',
        title: 'Critical',
        level: 'Gold',
        query: { combinator: 'and', conditions: [rule('tier', '=', 'critical')] },
      },
    ],
  });
}, 60_000);

afterAll(async () => {
  await endQuietly(pool);
  await endQuietly(owner.$client);
}, 60_000);

const asCaller = (filter: unknown, identifiers: readonly string[] = ASKED) =>
  readMatchingIdentifiers(
    { pool, authz, ctx: caller },
    { blueprint: 'service', filter, identifiers },
  );

const asSystem = (filter: unknown, identifiers: readonly string[] = ASKED) =>
  readMatchingIdentifiersAsSystem(
    { pool, tenantId },
    { blueprint: 'service', filter, identifiers },
  );

const { maxListValues, maxRules } = defaultCatalogLimits.filter;
const FULL = and(
  rule('tier', '=', 'critical'),
  ...Array.from({ length: maxRules - 1 }, (_, index) =>
    rule('$identifier', '!=', `no-${String(index)}`),
  ),
);

/** Each one with what it gives for ana, of the team "platform". */
const CONTEXTUAL = [
  { what: 'my teams', filter: and(rule('$team', 'in', MY_TEAMS)), own: ['api'] },
  { what: 'me, in a relation', filter: and(relation('lead', '=', ME)), own: ['api'] },
];

it('@tayzu/catalog/pipeline gives the three', () => {
  expect({ ...pipeline }).toMatchObject({
    checkEntityFilter,
    readMatchingIdentifiers,
    readMatchingIdentifiersAsSystem,
  });
});

describe.each([
  { who: 'the caller', read: asCaller },
  { who: 'the system', read: asSystem },
])('the entities that pass the filter, for $who', ({ read }) => {
  it('gives those that pass, and not one that does not exist, of another blueprint or of another tenant', async () => {
    expect(await read(CRITICAL)).toEqual(new Set(['api', 'web']));
    expect(await read(EVERY_ENTITY)).toEqual(new Set(['api', 'web', 'docs']));
    expect(await read(CRITICAL, ['docs', 'missing', 'foreign'])).toEqual(new Set());
  });

  it('gives only those that were asked for', async () => {
    expect(await read(CRITICAL, ['web'])).toEqual(new Set(['web']));
  });

  it('takes more identifiers than a list of a filter does', async () => {
    expect(MANY.length).toBeGreaterThan(maxListValues);
    expect(await read(CRITICAL, MANY)).toEqual(new Set(MANY.filter(isEven)));
  });

  it('takes a filter that has as many rules as it can', async () => {
    expect(FULL.rules).toHaveLength(maxRules);
    expect(await read(FULL)).toEqual(new Set(['api', 'web']));
  });

  it.each([
    { what: 'a value of another type', filter: and(rule('replicas', '=', 'two')) },
    { what: 'an unknown property', filter: and(rule('nothing', '=', 'a')) },
    { what: 'something that is not a filter', filter: 'critical' },
  ])('refuses $what', async ({ filter }) => {
    expect(await refusal(read(filter))).toMatchObject({ code: 'CATALOG_VALIDATION_FAILED' });
  });
});

describe('readMatchingIdentifiers', () => {
  it('one that the caller cannot see is as one that does not exist', async () => {
    const { client } = observedAuthz(() => createdByPlan('ana'));
    const read = (identifiers: string[]) =>
      readMatchingIdentifiers(
        { pool, authz: client, ctx: caller },
        { blueprint: 'service', filter: CRITICAL, identifiers },
      );
    expect(await read(ASKED)).toEqual(new Set(['api']));
    expect(await read(['web'])).toEqual(await read(['missing']));
  });

  it('gives nothing to who may list nothing', async () => {
    const { client } = observedAuthz(() => DENIED);
    const found = await readMatchingIdentifiers(
      { pool, authz: client, ctx: caller },
      { blueprint: 'service', filter: CRITICAL, identifiers: ASKED },
    );
    expect(found).toEqual(new Set());
  });

  it.each([
    ...CONTEXTUAL,
    {
      what: 'me, as who created it',
      filter: and(rule('$createdBy', '=', ME)),
      own: ['api', 'docs'],
    },
  ])('$what: those of the caller', async ({ filter, own }) => {
    expect(await asCaller(filter)).toEqual(new Set(own));
  });

  it.each(CONTEXTUAL)('$what: nothing for a machine with no principal', async ({ filter }) => {
    // It may list everything, so only the contextual value leaves the entities out.
    const { client } = observedAuthz(() => ({ kind: 'KIND_ALWAYS_ALLOWED' }));
    const ctx: CatalogContext = { tenantId, actor: { type: 'agent', id: 'machine' } };
    const read = (of: unknown) =>
      readMatchingIdentifiers(
        { pool, authz: client, ctx },
        { blueprint: 'service', filter: of, identifiers: ASKED },
      );
    expect(await read(CRITICAL), 'not vacuous').toEqual(new Set(['api', 'web']));
    expect(await read(filter)).toEqual(new Set());
  });

  it('asks nothing for an empty list', async () => {
    const observed = observedPool(pool);
    const { client, plans, checks } = observedAuthz();
    const found = await readMatchingIdentifiers(
      { pool: observed.pool, authz: client, ctx: caller },
      { blueprint: 'service', filter: CRITICAL, identifiers: [] },
    );
    expect(found).toEqual(new Set());
    expect(observed.counts.connections).toBe(0);
    expect([...plans, ...checks]).toEqual([]);
  });
});

describe('readMatchingIdentifiersAsSystem', () => {
  it.each([
    ...CONTEXTUAL,
    { what: 'me, as who created it', filter: and(rule('$createdBy', '=', ME)) },
  ])('$what: nothing', async ({ filter }) => {
    expect(await asSystem(filter)).toEqual(new Set());
  });

  it('takes a rule about a scorecard', async () => {
    expect(await asSystem(and(level('=', 'Gold')))).toEqual(new Set(['api', 'web']));
    expect(await asSystem(and(level('=', 'Basic')))).toEqual(new Set(['docs']));
  });

  it('asks nothing for an empty list', async () => {
    const observed = observedPool(pool);
    const found = await readMatchingIdentifiersAsSystem(
      { pool: observed.pool, tenantId },
      { blueprint: 'service', filter: CRITICAL, identifiers: [] },
    );
    expect(found).toEqual(new Set());
    expect(observed.counts.connections).toBe(0);
  });
});

describe('checkEntityFilter', () => {
  type KeyPath = (string | number)[];
  const FIRST: KeyPath = ['rules', 0, 'value'];
  const SECOND: KeyPath = ['rules', 1, 'value'];
  const TIER = rule('tier', '=', 'critical');

  const check = (
    filter: unknown,
    computed: KeyPath[] = [],
    { blueprint = 'service', tenant = tenantId } = {},
  ): Promise<void> =>
    withTenantTransaction(pool, { tenantId: tenant }, (client) =>
      checkEntityFilter({ client, tenantId: tenant }, { blueprint, filter, computed }),
    );

  it.each([
    { what: 'a text', written: rule('language', '=', null) },
    { what: 'a list of texts', written: rule('language', 'in', null) },
    { what: 'a text with a fixed set of values', written: rule('tier', '=', null) },
    { what: 'a number', written: rule('replicas', '=', null) },
    { what: 'a list of numbers', written: rule('replicas', 'in', null) },
    { what: 'a boolean', written: rule('active', '=', null) },
    { what: 'a date', written: rule('releasedAt', '=', null) },
    { what: 'an item of a list', written: rule('tags', 'contains', null) },
    { what: 'some items of a list', written: rule('ports', 'containsAny', null) },
    { what: 'an identifier', written: rule('$identifier', 'in', null) },
    { what: 'a team', written: rule('$team', '=', null) },
    { what: 'a relation', written: relation('system', '=', null) },
    { what: 'a relation, with a list', written: relation('system', 'in', null) },
    { what: 'relatedTo', written: relatedTo('system', null) },
    { what: 'a level', written: level('=', null) },
    { what: 'a list of levels', written: level('in', null) },
  ])('takes a computed value: $what', async ({ written }) => {
    await expect(check(and(TIER, written), [SECOND])).resolves.toBeUndefined();
  });

  it('takes values as they are, and computed ones at any depth', async () => {
    await expect(check(and(TIER, level('=', 'Gold')))).resolves.toBeUndefined();
    const deep = and(rule('language', '=', null), or(TIER, relation('system', '=', null)));
    await expect(check(deep, [FIRST, ['rules', 1, 'rules', 1, 'value']])).resolves.toBeUndefined();
  });

  it.each([
    {
      what: 'an unknown property',
      filter: and(rule('nothing', '=', 'a')),
      path: '/rules/0/property',
    },
    {
      what: 'an unknown property, with a computed value',
      filter: and(rule('nothing', '=', null)),
      computed: [FIRST],
      path: '/rules/0/property',
    },
    {
      what: 'an unknown relation, with a computed value',
      filter: and(relation('nothing', '=', null)),
      computed: [FIRST],
      path: '/rules/0/relation',
    },
    {
      what: 'an operator of another type',
      filter: and(TIER, rule('replicas', 'contains', 2)),
      path: '/rules/1/operator',
    },
    {
      what: 'an operator of another type, with a computed value',
      filter: and(TIER, rule('active', 'in', null)),
      computed: [SECOND],
      path: '/rules/1/operator',
    },
    {
      what: 'a value of another type, next to a computed one',
      filter: and(rule('language', '=', null), rule('replicas', '=', 'two')),
      computed: [FIRST],
      path: '/rules/1/value',
    },
    {
      what: 'a null that is not computed',
      filter: and(rule('language', '=', null), rule('language', '=', null)),
      computed: [FIRST],
      path: '/rules/1/value',
    },
    {
      what: 'one inside a group',
      filter: and(TIER, or(TIER, rule('nothing', '=', null))),
      computed: [['rules', 1, 'rules', 1, 'value']],
      path: '/rules/1/rules/1/property',
    },
  ])('refuses $what, at its place', async ({ filter, computed, path }) => {
    expect(await refusal(check(filter, computed))).toMatchObject({
      code: 'CATALOG_VALIDATION_FAILED',
      paths: [path],
    });
  });

  it('refuses a computed value of "between"', async () => {
    const { code, paths } = await refusal(check(and(rule('releasedAt', 'between', null)), [FIRST]));
    expect(code).toBe('CATALOG_VALIDATION_FAILED');
    expect(paths).toEqual([expect.stringMatching(/^\/rules\/0\//)]);
  });

  it('a blueprint that does not exist, or that is of another tenant', async () => {
    const notFound = { code: 'CATALOG_NOT_FOUND' };
    expect(await refusal(check(CRITICAL, [], { blueprint: 'missing' }))).toMatchObject(notFound);
    expect(await refusal(check(CRITICAL, [], { tenant: randomTenantId() }))).toMatchObject(
      notFound,
    );
  });
});
