/**
 * `entities.query`, the views and the scorecards with a property that Tayzu works out (011 tasks 3.4
 * and 3.5, design D3, D5 and D6; spec catalog-core, "They can be filtered and scored" and "A filter
 * that asks for it"). Each operator is tested in `../persistence/computed-filter.int.test.ts`.
 */
import { runMigrations } from '@tayzu/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { CatalogContext } from '../domain/context.js';
import { authz } from './__fixtures__/authz-test-helpers.js';
import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
} from './__fixtures__/blueprint-test-helpers.js';
import {
  and,
  createdByPlan,
  observedAuthz,
  or,
  rule,
} from './__fixtures__/entities-query-helpers.js';
import {
  ADMIN,
  as,
  computedOf,
  computedSeeds,
  EVERY_BLUEPRINT,
  MEMBER,
  moderatorOf,
  OF_WEB,
  type Seed,
} from './__fixtures__/entity-computed-helpers.js';
import { ruleOf, scorecardOf, scorecardService } from './__fixtures__/scorecard-helpers.js';
import { createEntityService } from './entities.js';
import { createSavedViewService } from './saved-views.js';

const app = connect(databaseUrl());
const pool = app.$client;
const owner = connectAsOwner(databaseUrl());
const seeds = computedSeeds(app, owner);
const entities = createEntityService({ pool, authz });

const open = (service: string, by = 'seed') => ({
  properties: { status: 'OPEN' },
  relations: { service },
  by,
});
/** The order of the titles is not the one of the identifiers. */
const SEED: Seed = {
  domain: { money: { title: 'Money' } },
  system: {
    pay: { title: 'Payments', relations: { domain: 'money' } },
    portal: { title: 'Portal' },
  },
  service: {
    alone: { title: 'D', relations: { ownerTeam: 'web' }, by: 'ana' },
    ledger: { title: 'C', relations: { system: 'pay' }, by: 'ana' },
    shop: { title: 'B', relations: { system: 'pay', ownerTeam: 'web' }, by: 'ana' },
    site: { title: 'A', relations: { system: 'portal', ownerTeam: 'web' }, by: 'ana' },
  },
  incident: {
    one: open('shop', 'ana'),
    two: open('shop'),
    three: open('ledger'),
    four: open('site', 'ana'),
    five: { properties: { status: 'CLOSED' }, relations: { service: 'alone' }, by: 'ana' },
  },
};
const ALL = ['alone', 'ledger', 'shop', 'site'];

async function organization(): Promise<string> {
  const tenantId = await seeds.organization(SEED);
  for (const [service, shown] of [
    ['shop', 'Payments'],
    ['site', 'Portal'],
  ] as const) {
    await seeds.storeCalculations(tenantId, 'service', service, {
      docs: { value: `https://docs.example.com/${service}` },
      shownTitle: { value: shown },
    });
  }
  await seeds.storeCalculations(tenantId, 'service', 'ledger', {
    docs: { problem: 'failed' },
    shownTitle: { problem: 'failed' },
  });
  await seeds.storeCalculations(tenantId, 'system', 'pay', {
    label: { value: 'system pay' },
    shownDomain: { value: 'Money' },
  });
  return tenantId;
}

let tenantId: string;
let member: CatalogContext;

beforeAll(async () => {
  await runMigrations(owner.$client);
  tenantId = await organization();
  member = as(tenantId, MEMBER);
}, 60_000);

afterAll(async () => {
  await endQuietly(pool);
  await endQuietly(owner.$client);
}, 60_000);

/** The identifiers that a filter gives, in order. */
async function select(caller: CatalogContext, query: unknown, service = entities) {
  const page = await service.query(caller, { blueprint: 'service', query, pageSize: 100 });
  expect(page.cursor).toBeUndefined();
  return page.items.map(({ identifier }) => identifier);
}

describe('a filter by a property that Tayzu works out', () => {
  it.each([
    ['a mirror =', rule('systemTitle', '=', 'Payments'), ['ledger', 'shop']],
    ['a mirror contains', rule('systemTitle', 'contains', 'port'), ['site']],
    ['a mirror of two steps', rule('domainTitle', '=', 'Money'), ['ledger', 'shop']],
    ['The services with open incidents', rule('openIncidents', '>', 0), ['ledger', 'shop', 'site']],
    ['an aggregation = 0', rule('openIncidents', '=', 0), ['alone']],
    ['a calculation =', rule('docs', '=', 'https://docs.example.com/shop'), ['shop']],
    ['a calculation contains', rule('docs', 'contains', 'example.com'), ['shop', 'site']],
    ['a calculation with no value', rule('docs', 'isEmpty'), ['alone', 'ledger']],
    ['a mirror of a calculation', rule('systemLabel', '=', 'system pay'), ['ledger', 'shop']],
  ])('%s', async (_what, condition, expected) => {
    expect(await select(member, and(condition))).toEqual(expected);
  });

  it('inside groups', async () => {
    const portal = rule('systemTitle', '=', 'Portal');
    const quiet = rule('openIncidents', '=', 0);
    const shop = rule('docs', 'contains', '/shop');
    expect(await select(member, or(portal, quiet))).toEqual(['alone', 'site']);
    expect(await select(member, and(rule('openIncidents', '>', 0), or(portal, shop)))).toEqual([
      'shop',
      'site',
    ]);
    expect(await select(member, or(quiet, and(portal, shop)))).toEqual(['alone']);
  });

  it('gives them as they are now', async () => {
    const own = as(await seeds.organization(SEED), MEMBER);
    const busy = and(rule('openIncidents', '>', 0));
    expect(await select(own, busy)).toEqual(['ledger', 'shop', 'site']);

    await seeds.change(own.tenantId, 'incident', 'three', { properties: { status: 'CLOSED' } });
    await seeds.change(own.tenantId, 'incident', 'five', { properties: { status: 'OPEN' } });
    await seeds.change(own.tenantId, 'system', 'portal', { title: 'Payments' });

    expect(await select(own, busy)).toEqual(['alone', 'shop', 'site']);
    expect(await select(own, and(rule('systemTitle', '=', 'Payments')))).toEqual([
      'ledger',
      'shop',
      'site',
    ]);
  });

  it('a second page by the title keeps the filter', async () => {
    const search = {
      blueprint: 'service',
      query: and(rule('openIncidents', '>', 0)),
      sort: 'title',
      pageSize: 2,
    } as const;
    const first = await entities.query(member, search);
    expect(first.items.map(({ identifier }) => identifier)).toEqual(['site', 'shop']);
    expect(first.cursor).toBeDefined();

    const { cursor = '' } = first;
    const second = await entities.query(member, { ...search, cursor });
    expect(second.items.map(({ identifier }) => identifier)).toEqual(['ledger']);
    expect(second.cursor).toBeUndefined();
  });

  it('another tenant with the same identifiers gets its own', async () => {
    const other = as(
      await seeds.organization({
        system: { pay: { title: 'Theirs' } },
        service: { shop: { relations: { system: 'pay' } } },
      }),
      MEMBER,
    );
    expect(await select(other, and(rule('systemTitle', '=', 'Payments')))).toEqual([]);
    expect(await select(other, and(rule('systemTitle', '=', 'Theirs')))).toEqual(['shop']);
    expect(await select(other, and(rule('openIncidents', '=', 0)))).toEqual(['shop']);
    expect(await select(member, and(rule('systemTitle', '=', 'Theirs')))).toEqual([]);
  });
});

describe('who can filter by it', () => {
  it('A filter that asks for it: a moderator who is not a member', async () => {
    const moderator = as(tenantId, moderatorOf('service'));
    expect(await select(moderator, and(rule('systemTitle', '=', 'Payments')))).toEqual([]);
    expect(await select(moderator, and(rule('systemTitle', 'isEmpty')))).toEqual(ALL);
    expect(await select(moderator, and(rule('openIncidents', '>', 0)))).toEqual([]);
    expect(await select(moderator, and(rule('openIncidents', '=', 0)))).toEqual(ALL);
  });

  it.each([
    ['the first step', ['service', 'system'], ['ledger', 'shop'], []],
    ['the end, and not the middle', ['service', 'domain'], [], []],
    ['the whole path', ['service', 'system', 'domain'], ['ledger', 'shop'], ['ledger', 'shop']],
  ])('a moderator of %s', async (_what, moderated, bySystem, byDomain) => {
    const moderator = as(tenantId, moderatorOf(...moderated));
    expect(await select(moderator, and(rule('systemTitle', '=', 'Payments')))).toEqual(bySystem);
    expect(await select(moderator, and(rule('domainTitle', '=', 'Money')))).toEqual(byDomain);
  });

  it.each(['user', 'agent'] as const)(
    'a viewer of a team that is a %s can list nothing, with any filter',
    async (type) => {
      const viewer = as(tenantId, OF_WEB, type);
      for (const condition of [
        rule('systemTitle', 'isEmpty'),
        rule('openIncidents', '=', 0),
        rule('shownTitle', 'isEmpty'),
      ]) {
        expect(await select(viewer, and(condition))).toEqual([]);
      }
    },
  );

  it('the count in a filter is the one that they read', async () => {
    // They may list what Ana created: every service, and one of the two incidents of `shop`.
    const service = createEntityService({
      pool,
      authz: observedAuthz(() => createdByPlan('ana')).client,
    });
    const { items } = await computedOf(service).computed(member, {
      blueprint: 'service',
      identifiers: ALL,
      properties: ['openIncidents'],
    });
    const counts = items.map(({ values }) => values['openIncidents']?.value);
    expect(counts).toEqual([0, 0, 1, 1]);
    for (const count of [0, 1, 2]) {
      expect(
        await select(member, and(rule('openIncidents', '=', count)), service),
        String(count),
      ).toEqual(ALL.filter((_, index) => counts[index] === count));
    }
  });

  it.each(['shownTitle', 'systemShownDomain'])(
    'a restricted one has no value for who cannot list everything: %s',
    async (name) => {
      const value = name === 'shownTitle' ? 'Payments' : 'Money';
      const has = name === 'shownTitle' ? ['shop'] : ['ledger', 'shop'];
      expect(await select(member, and(rule(name, '=', value)))).toEqual(has);

      for (const moderated of [['service'], EVERY_BLUEPRINT]) {
        const moderator = as(tenantId, moderatorOf(...moderated));
        expect(await select(moderator, and(rule(name, '=', value)))).toEqual([]);
        expect(await select(moderator, and(rule(name, 'isNotEmpty')))).toEqual([]);
        expect(await select(moderator, and(rule(name, '!=', value)))).toEqual(ALL);
        expect(await select(moderator, and(rule(name, 'isEmpty')))).toEqual(ALL);
      }
    },
  );
});

describe('where else a filter is', () => {
  it('a saved view', async () => {
    const views = createSavedViewService({ pool, authz });
    const filter = and(rule('systemTitle', '=', 'Payments'), rule('openIncidents', '>', 1));
    const { id } = await views.create(member, {
      blueprint: 'service',
      visibility: 'personal',
      name: 'Busy payments',
      config: { formatVersion: 1, filter },
    });
    const { config } = await views.get(member, { id });
    expect(config).toMatchObject({ filter });
    expect(await select(member, filter)).toEqual(['shop']);
  });

  it('the rules of a scorecard', async () => {
    const own = await organization();
    const scorecards = scorecardService({ pool });
    await scorecards.create(
      as(own, ADMIN),
      scorecardOf('ready', [
        ruleOf('quiet', 'Bronze', rule('openIncidents', '=', 0)),
        ruleOf('placed', 'Bronze', rule('systemTitle', 'isNotEmpty')),
        ruleOf('documented', 'Bronze', rule('docs', 'isNotEmpty')),
      ]),
    );

    const resultsOf = async (entity: string) => {
      const { items } = await scorecards.ofEntity(as(own, MEMBER), {
        blueprint: 'service',
        entity,
      });
      expect(items).toHaveLength(1);
      const rules = items[0]?.rules ?? [];
      return {
        level: items[0]?.level,
        ...Object.fromEntries(rules.map(({ identifier, result }) => [identifier, result])),
      };
    };
    expect(await resultsOf('shop')).toEqual({
      level: 'Basic',
      quiet: 'notPassed',
      placed: 'passed',
      documented: 'passed',
    });
    expect(await resultsOf('alone')).toEqual({
      level: 'Basic',
      quiet: 'passed',
      placed: 'notPassed',
      documented: 'notPassed',
    });

    await seeds.change(own, 'incident', 'four', { properties: { status: 'CLOSED' } });
    expect(await resultsOf('site')).toEqual({
      level: 'Bronze',
      quiet: 'passed',
      placed: 'passed',
      documented: 'passed',
    });
  });
});
