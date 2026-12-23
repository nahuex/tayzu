/**
 * "An entity of another tenant" for each kind of rule (005 task 7.1, design D3 and D6, spec
 * catalog-query), through the service and with row-level security alone. The API is in
 * `entities-query.int.test.ts`; the `tenant_id` filter of each table is tested in
 * `../persistence/filter-sql-relations.int.test.ts`.
 */
import { runMigrations, withTenantTransaction } from '@tayzu/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
} from './__fixtures__/blueprint-test-helpers.js';
import { authz } from './__fixtures__/authz-test-helpers.js';
import {
  and,
  callerOf,
  isPage,
  observedPool,
  rule,
  type Statement,
} from './__fixtures__/entities-query-helpers.js';
import {
  seedCatalog,
  type CatalogSeed,
  type World,
} from '../persistence/__fixtures__/filter-seed.js';
import { createEntityService } from './entities.js';

const pool = connect(databaseUrl()).$client;
const owner = connectAsOwner(databaseUrl());

/** One tenant has all of it. The other has the results only: every entity they point at is missing. */
const RESULTS: CatalogSeed = {
  service: { api: { spec: { tier: 'critical' } } },
  deployment: { live: {} },
  squad: { child: {} },
  system: { unused: {} },
};
const FULL: CatalogSeed = {
  domain: { retail: {} },
  system: { payments: { relations: { domain: 'retail' } }, unused: {} },
  _team: { platform: {} },
  _user: { 'ana@example.com': {} },
  service: {
    api: {
      spec: { tier: 'critical' },
      relations: { system: 'payments', ownerTeam: 'platform', lead: 'ana@example.com' },
    },
  },
  deployment: { live: { relations: { service: 'api' } } },
  squad: {
    root: {},
    middle: { relations: { parent: 'root' } },
    child: { relations: { parent: 'middle' } },
  },
};

const path = (steps: unknown[], value: unknown, fromBlueprint?: string) => ({
  property: { path: steps, ...(fromBlueprint && { fromBlueprint }) },
  operator: 'matchAny',
  value,
});

/** Kind of rule, blueprint, rule, and what it selects in the full tenant. */
const RULES: [string, string, object, string[]][] = [
  ['relation', 'service', { relation: 'system', operator: '=', value: 'payments' }, ['api']],
  ['$team', 'service', rule('$team', '=', 'platform'), ['api']],
  [
    'relatedTo',
    'service',
    { operator: 'relatedTo', blueprint: 'system', value: 'payments' },
    ['api'],
  ],
  [
    'relatedTo, upstream',
    'system',
    { operator: 'relatedTo', blueprint: 'service', value: 'api', direction: 'upstream' },
    ['payments'],
  ],
  ['path', 'deployment', path(['service', 'system', 'domain'], 'retail'), ['live']],
  [
    'path from another blueprint',
    'system',
    path(['service', 'system'], 'live', 'deployment'),
    ['payments'],
  ],
  ['maxHops', 'squad', path([{ relation: 'parent', maxHops: 3 }], 'root'), ['child', 'middle']],
  [
    '"me"',
    'service',
    { relation: 'lead', operator: '=', value: { context: 'user', property: '$identifier' } },
    ['api'],
  ],
  [
    '"my teams"',
    'service',
    rule('$team', 'in', { context: 'userTeams', property: '$identifier' }),
    ['api'],
  ],
];

describe('An entity of another tenant', () => {
  let full: World;
  let results: World;

  beforeAll(async () => {
    await runMigrations(owner.$client);
    full = await seedCatalog(owner, FULL);
    results = await seedCatalog(owner, RESULTS);
  }, 60_000);

  afterAll(async () => {
    await endQuietly(pool);
    await endQuietly(owner.$client);
  }, 60_000);

  /** The answer of the service, and the statement that read the page. */
  async function run(world: World, blueprint: string, query: object) {
    const { pool: observed, statements } = observedPool(pool);
    const caller = callerOf(world.tenantId, {
      userIdentifier: 'ana@example.com',
      teams: ['platform'],
    });
    const answer = await createEntityService({ pool: observed, authz }).query(caller, {
      blueprint,
      query,
    });
    return { answer, page: statements.find(isPage) };
  }

  const identifiers = (rows: readonly unknown[]) =>
    rows.map((row) => (row as { identifier: string }).identifier).sort();

  it('a property: each tenant gets its own entity', async () => {
    for (const world of [full, results]) {
      const { answer } = await run(world, 'service', and(rule('tier', '=', 'critical')));
      expect(identifiers(answer.items)).toEqual(['api']);
      expect(answer.items[0]?.spec.relations).toEqual(
        world === full
          ? { system: 'payments', ownerTeam: 'platform', lead: 'ana@example.com' }
          : {},
      );
    }
  });

  it.each(RULES)('%s: through the service', async (_kind, blueprint, query, expected) => {
    const own = await run(full, blueprint, and(query));
    expect(identifiers(own.answer.items), 'not vacuous').toEqual(expected);

    const foreign = await run(results, blueprint, and(query));
    expect(foreign.answer.items).toEqual([]);
    expect(foreign.answer.cursor).toBeUndefined();
  });

  it.each(RULES)('%s: with row-level security alone', async (_kind, blueprint, query, expected) => {
    const { page } = await run(full, blueprint, and(query));
    expect(page).toBeDefined();
    const { text, values } = page as Statement;
    // The statement keeps asking for the rows of the full tenant. Only the setting changes.
    const asTenant = (tenantId: string) =>
      withTenantTransaction(pool, { tenantId }, async (client) =>
        identifiers((await client.query(text, [...values])).rows),
      );

    expect(await asTenant(full.tenantId), 'not vacuous').toEqual(expected);
    expect(await asTenant(results.tenantId)).toEqual([]);
    const unset = await pool.query(text, [...values]);
    expect(unset.rows, 'no tenant is set').toEqual([]);
  });
});
