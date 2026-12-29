/**
 * `entities.computed` (011 tasks 3.3 and 3.5, design D3, D5 and D6; spec catalog-core, "Properties that
 * Tayzu works out" and "A worked out value shows only what its reader can see"). The SQL is tested in
 * `../persistence/computed-sql.int.test.ts`, and the filters in `entity-query-computed.int.test.ts`.
 *
 * The worker of the calculations is not here: a test stores what it would store.
 */
import { runMigrations } from '@tayzu/db';
import type { PoolClient } from 'pg';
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
  observedPool,
  refusal,
  rule,
  type Statement,
} from './__fixtures__/entities-query-helpers.js';
import {
  ADMIN,
  as,
  computedOf,
  computedSeeds,
  EVERY_BLUEPRINT,
  MEMBER,
  moderatorOf,
  NOTES,
  OF_WEB,
  type Seed,
} from './__fixtures__/entity-computed-helpers.js';
import { createBlueprintService } from './blueprints.js';
import { createEntityService } from './entities.js';
import { createQueryPlaces } from './query-places.js';

const app = connect(databaseUrl());
const pool = app.$client;
const owner = connectAsOwner(databaseUrl());
const seeds = computedSeeds(app, owner);
const entities = createEntityService({ pool, authz });

/** Under the 4 KiB of a value: four fit in the 16 KiB of an entity, and five do not. */
const LONG = 'x'.repeat(3_900);
const longNotes = Object.fromEntries(NOTES.map((name) => [name, LONG]));

const SEED: Seed = {
  domain: { money: { title: 'Money' } },
  system: {
    pay: { title: 'Payments', relations: { domain: 'money', ownerTeam: 'payments' } },
    // Of the team of the viewer, who may view it and not list it.
    portal: { title: 'Portal', relations: { ownerTeam: 'web' } },
    long: { title: 'Long', properties: longNotes },
    huge: { title: 'Huge', properties: { note1: 'x'.repeat(5_000), note2: 'short' } },
  },
  service: {
    shop: { relations: { system: 'pay', systems: ['pay', 'portal'], ownerTeam: 'web' } },
    alone: { relations: { ownerTeam: 'web' } },
    ledger: { relations: { system: 'pay', ownerTeam: 'payments' } },
    long: { relations: { system: 'long', ownerTeam: 'web' } },
    huge: { relations: { system: 'huge' } },
  },
  incident: {
    one: { properties: { status: 'OPEN' }, relations: { service: 'shop' } },
    two: { properties: { status: 'OPEN' }, relations: { service: 'shop' } },
    three: { properties: { status: 'CLOSED' }, relations: { service: 'shop' } },
    four: { properties: { status: 'OPEN' }, relations: { service: 'ledger' } },
  },
};

let tenantId: string;
let member: CatalogContext;

beforeAll(async () => {
  await runMigrations(owner.$client);
  tenantId = await seeds.organization(SEED);
  member = as(tenantId, MEMBER);
}, 60_000);

afterAll(async () => {
  await endQuietly(pool);
  await endQuietly(owner.$client);
}, 60_000);

const ask = (
  caller: CatalogContext,
  input: { identifiers?: unknown; properties?: unknown; blueprint?: string },
  service = entities,
) =>
  computedOf(service).computed(caller, {
    blueprint: 'service',
    identifiers: ['shop'],
    properties: ['systemTitle'],
    ...input,
  });

async function read(caller: CatalogContext, identifiers: string[], properties: string[]) {
  return (await ask(caller, { identifiers, properties })).items;
}

/** The values of one service, which must be there. */
async function valuesOf(caller: CatalogContext, identifier: string, properties: string[]) {
  const items = await read(caller, [identifier], properties);
  expect(items.map((item) => item.identifier)).toEqual([identifier]);
  return items[0]?.values;
}

describe('the values', () => {
  it('A value of a related entity', async () => {
    const own = await seeds.organization({
      domain: { money: { title: 'Money' } },
      system: { pay: { title: 'Payments', relations: { domain: 'money' } } },
      service: { shop: { relations: { system: 'pay' } } },
    });
    const caller = as(own, MEMBER);
    expect(await valuesOf(caller, 'shop', ['domainTitle'])).toEqual({
      domainTitle: { value: 'Money' },
    });

    await seeds.change(own, 'domain', 'money', { title: 'Cash' });

    expect(await valuesOf(caller, 'shop', ['domainTitle'])).toEqual({
      domainTitle: { value: 'Cash' },
    });
  });

  it('How many are related', async () => {
    expect(await read(member, ['shop', 'alone'], ['openIncidents'])).toEqual([
      { identifier: 'shop', values: { openIncidents: { value: 2 } } },
      { identifier: 'alone', values: { openIncidents: { value: 0 } } },
    ]);
  });

  it('gives a page in the order that was asked, with only what was asked', async () => {
    const properties = ['openIncidents', 'systemTitle', 'domainTitle'];
    const shop = {
      identifier: 'shop',
      values: {
        openIncidents: { value: 2 },
        systemTitle: { value: 'Payments' },
        domainTitle: { value: 'Money' },
      },
    };
    const ledger = {
      identifier: 'ledger',
      values: { ...shop.values, openIncidents: { value: 1 } },
    };
    // Without a related entity a mirror has no value, and that is no problem.
    const alone = { identifier: 'alone', values: { openIncidents: { value: 0 } } };

    expect(await read(member, ['shop', 'alone', 'ledger'], properties)).toEqual([
      shop,
      alone,
      ledger,
    ]);
    expect(await read(member, ['ledger', 'shop', 'alone'], properties)).toEqual([
      ledger,
      shop,
      alone,
    ]);
  });

  it('gives a list for a mirror through a relation to many', async () => {
    const values = await valuesOf(member, 'shop', ['systemTitles']);
    const { value } = values?.['systemTitles'] ?? {};
    expect([...(value as string[])].sort()).toEqual(['Payments', 'Portal']);
  });

  it('counts an identifier and a name once, however many times they are there', async () => {
    const items = await read(
      member,
      ['shop', 'alone', 'shop', 'alone'],
      ['openIncidents', 'incidents', 'openIncidents'],
    );
    expect(items).toEqual([
      { identifier: 'shop', values: { openIncidents: { value: 2 }, incidents: { value: 3 } } },
      { identifier: 'alone', values: { openIncidents: { value: 0 }, incidents: { value: 0 } } },
    ]);
  });
});

describe('an entity that is not there', () => {
  it('is the same when the caller may not view it, it does not exist or it is of another tenant', async () => {
    const other = await seeds.organization({ service: { theirs: {} } });
    expect(await read(as(other, MEMBER), ['theirs'], ['openIncidents']), 'it exists').toHaveLength(
      1,
    );
    expect(await read(member, ['ledger'], ['openIncidents']), 'it exists').toHaveLength(1);

    const viewer = as(tenantId, OF_WEB);
    for (const absent of ['ledger', 'missing', 'theirs']) {
      expect(await read(viewer, [absent], ['openIncidents']), absent).toEqual([]);
      const items = await read(viewer, ['shop', absent, 'alone'], ['openIncidents']);
      expect(
        items.map(({ identifier }) => identifier),
        absent,
      ).toEqual(['shop', 'alone']);
    }
  });

  it('with no entity that they can see, an unknown property is as a real one', async () => {
    const viewer = as(tenantId, OF_WEB);
    for (const absent of [['ledger'], ['missing'], ['ledger', 'missing']]) {
      for (const name of ['openIncidents', 'nothing', 'tier', 'constructor']) {
        const answer = await ask(viewer, { identifiers: absent, properties: [name] });
        expect(answer, `${absent.join()} ${name}`).toEqual({ items: [] });
      }
    }
  });

  it('a blueprint that does not exist is not found, as one of another tenant', async () => {
    const other = await seeds.organization({});
    await createBlueprintService({ pool, authz }).create(as(other, ADMIN), {
      identifier: 'theirs',
      title: { en: 'Theirs' },
      schema: { properties: {}, required: [] },
    });
    const missing = await refusal(ask(member, { blueprint: 'missing' }));
    expect(missing.code).toBe('CATALOG_NOT_FOUND');
    expect(await refusal(ask(member, { blueprint: 'theirs' }))).toEqual(missing);
  });
});

describe('what is refused', () => {
  it.each([
    ['an unknown name', 'nothing'],
    ['a property that somebody writes', 'tier'],
    ['a relation', 'system'],
    ['a meta-property', '$title'],
    ['a name of every object', 'constructor'],
  ])('%s, at its place', async (_what, name) => {
    const answer = await refusal(ask(member, { properties: ['systemTitle', name] }));
    expect(answer).toMatchObject({ code: 'CATALOG_VALIDATION_FAILED', paths: ['/properties/1'] });
  });

  const REFUSED = ['CATALOG_VALIDATION_FAILED', 'CATALOG_LIMIT_EXCEEDED'];
  const names = (count: number) => Array.from({ length: count }, (_, index) => `n${String(index)}`);

  it('more than 100 identifiers, and 100 are not', async () => {
    const some = ['shop', ...names(99)];
    expect((await ask(member, { identifiers: some })).items).toHaveLength(1);
    const { code } = await refusal(ask(member, { identifiers: [...some, 'one-more'] }));
    expect(REFUSED).toContain(code);
  });

  it('more than 50 properties', async () => {
    const { code } = await refusal(ask(member, { properties: names(51) }));
    expect(REFUSED).toContain(code);
  });

  it.each([
    ['a text', 'shop'],
    ['nothing', undefined],
    ['null', null],
    ['an object', { 0: 'shop', length: 1 }],
  ])('%s in place of a list', async (_what, wrong) => {
    for (const input of [{ identifiers: wrong }, { properties: wrong }]) {
      const { code } = await refusal(ask(member, input));
      expect(REFUSED).toContain(code);
    }
  });

  it('Somebody writes one', async () => {
    for (const name of ['systemTitle', 'docs', 'openIncidents']) {
      const write = entities.create(as(tenantId, ADMIN), {
        blueprint: 'service',
        identifier: 'written',
        title: 'Written',
        spec: { properties: { [name]: 'x' } },
      });
      expect(await refusal(write)).toMatchObject({
        code: 'CATALOG_VALIDATION_FAILED',
        paths: [`/spec/properties/${name}`],
      });
    }
  });
});

describe('a value that is too large', () => {
  const tooLarge = { problem: 'too_large' };

  it('says so, and the others stay', async () => {
    expect(await valuesOf(member, 'huge', ['note1', 'note2', 'systemTitle'])).toEqual({
      note1: tooLarge,
      note2: { value: 'short' },
      systemTitle: { value: 'Huge' },
    });
  });

  it('of an entity with more than 16 KiB, it is what does not fit, in the order asked', async () => {
    const long = { value: LONG };
    const expected = (last: string) =>
      Object.fromEntries(NOTES.map((name) => [name, name === last ? tooLarge : long]));

    // The one after it has its own 16 KiB.
    expect(await read(member, ['long', 'shop'], ['systemTitle', ...NOTES])).toEqual([
      { identifier: 'long', values: { systemTitle: { value: 'Long' }, ...expected('note5') } },
      { identifier: 'shop', values: { systemTitle: { value: 'Payments' } } },
    ]);
    expect(await valuesOf(member, 'long', [...NOTES].reverse())).toEqual(expected('note1'));
  });
});

describe('a calculation', () => {
  const docs = { docs: { value: 'https://docs.example.com/shop' } };

  /** Each service of the web team in another state. */
  async function calculated(): Promise<string> {
    const own = await seeds.organization({
      domain: SEED.domain ?? {},
      system: { pay: SEED.system?.['pay'] ?? {}, portal: SEED.system?.['portal'] ?? {} },
      service: {
        shop: { relations: { system: 'pay', ownerTeam: 'web' } },
        failed: { relations: { system: 'portal', ownerTeam: 'web' } },
        waiting: { relations: { ownerTeam: 'web' } },
        former: { relations: { ownerTeam: 'web' } },
      },
    });
    await seeds.storeCalculations(own, 'service', 'shop', {
      ...docs,
      shownTitle: { value: 'Payments' },
    });
    await seeds.storeCalculations(own, 'service', 'failed', {
      docs: { problem: 'failed' },
      shownTitle: { problem: 'failed' },
    });
    await seeds.storeCalculations(own, 'service', 'former', docs, 'of-another-definition');
    await seeds.storeCalculations(own, 'system', 'pay', {
      label: { value: 'system pay' },
      shownDomain: { value: 'Money' },
    });
    await seeds.storeCalculations(own, 'system', 'portal', {
      label: { problem: 'failed' },
      shownDomain: { problem: 'failed' },
    });
    return own;
  }
  const SERVICES = ['shop', 'failed', 'waiting', 'former'];

  it('A value from an expression, and until then the answer says that it is not ready', async () => {
    const own = await seeds.organization({ service: { shop: {} } });
    const caller = as(own, MEMBER);
    expect(await valuesOf(caller, 'shop', ['docs'])).toEqual({ docs: { problem: 'not_ready' } });

    await seeds.storeCalculations(own, 'service', 'shop', docs);

    expect(await valuesOf(caller, 'shop', ['docs'])).toEqual(docs);
  });

  it('An expression that fails says so, and the others are there', async () => {
    const own = await calculated();
    const items = await read(as(own, MEMBER), SERVICES, ['docs', 'openIncidents']);
    const openIncidents = { value: 0 };
    expect(items).toEqual([
      { identifier: 'shop', values: { ...docs, openIncidents } },
      { identifier: 'failed', values: { docs: { problem: 'failed' }, openIncidents } },
      { identifier: 'waiting', values: { docs: { problem: 'not_ready' }, openIncidents } },
      // Never a value of the definition before.
      { identifier: 'former', values: { docs: { problem: 'not_ready' }, openIncidents } },
    ]);
  });

  it('says that it is from before the last change, and only then', async () => {
    const own = await calculated();
    for (const identifier of ['shop', 'failed', 'waiting']) {
      await seeds.change(own, 'service', identifier, { title: 'Changed' });
    }
    const items = await read(as(own, MEMBER), SERVICES.slice(0, 3), ['docs', 'openIncidents']);
    const openIncidents = { value: 0 };
    expect(items).toEqual([
      { identifier: 'shop', values: { docs: { ...docs.docs, stale: true }, openIncidents } },
      { identifier: 'failed', values: { docs: { problem: 'failed', stale: true }, openIncidents } },
      { identifier: 'waiting', values: { docs: { problem: 'not_ready' }, openIncidents } },
    ]);
  });

  it('A calculation that uses a mirror', async () => {
    const own = await calculated();
    const restricted = ['shownTitle', 'systemShownDomain'];
    for (const [who, principal] of [
      ['member', MEMBER],
      ['admin', ADMIN],
    ] as const) {
      expect(await read(as(own, principal), SERVICES, restricted), who).toEqual([
        {
          identifier: 'shop',
          values: { shownTitle: { value: 'Payments' }, systemShownDomain: { value: 'Money' } },
        },
        {
          identifier: 'failed',
          values: { shownTitle: { problem: 'failed' }, systemShownDomain: { problem: 'failed' } },
        },
        { identifier: 'waiting', values: { shownTitle: { problem: 'not_ready' } } },
        { identifier: 'former', values: { shownTitle: { problem: 'not_ready' } } },
      ]);
    }

    const notAllowed = { problem: 'not_allowed' };
    const nobodySees = SERVICES.map((identifier) => ({
      identifier,
      values: { shownTitle: notAllowed, systemShownDomain: notAllowed },
    }));
    const others = [
      as(own, OF_WEB),
      as(own, OF_WEB, 'agent'),
      as(own, moderatorOf('service')),
      as(own, moderatorOf(...EVERY_BLUEPRINT)),
    ];
    for (const caller of others) {
      expect(await read(caller, SERVICES, restricted)).toEqual(nobodySees);
      // One that reads nothing of others is for them too.
      expect(await valuesOf(caller, 'shop', ['docs'])).toEqual(docs);
    }

    // Nor do they learn that it is old.
    await seeds.change(own, 'service', 'shop', { title: 'Changed' });
    for (const caller of others) {
      expect(await read(caller, SERVICES, restricted)).toEqual(nobodySees);
    }
  });
});

describe('who sees what', () => {
  const PROPERTIES = ['systemTitle', 'domainTitle', 'openIncidents', 'incidents'];
  const EVERYTHING = {
    systemTitle: { value: 'Payments' },
    domainTitle: { value: 'Money' },
    openIncidents: { value: 2 },
    incidents: { value: 3 },
  };
  const none = { openIncidents: { value: 0 }, incidents: { value: 0 } };
  const { systemTitle, domainTitle, openIncidents, incidents } = EVERYTHING;

  it.each([
    ['a member', MEMBER, 'user'],
    ['an administrator', ADMIN, 'user'],
    ['an agent that may list everything', MEMBER, 'agent'],
  ] as const)('%s sees everything', async (_who, principal, type) => {
    expect(await valuesOf(as(tenantId, principal, type), 'shop', PROPERTIES)).toEqual(EVERYTHING);
  });

  it.each(['user', 'agent', 'integration'] as const)(
    'A mirror of an entity of another team: a viewer of the team that is a %s',
    async (type) => {
      const viewer = as(tenantId, OF_WEB, type);
      // Also the system of their own team, which they may view and not list.
      expect(await valuesOf(viewer, 'shop', [...PROPERTIES, 'systemTitles'])).toEqual(none);
    },
  );

  it.each([
    ['A path through what they cannot list', ['service'], none],
    ['the first step', ['service', 'system'], { systemTitle, ...none }],
    ['the end, and not the middle', ['service', 'domain'], none],
    ['the whole path', ['service', 'system', 'domain'], { systemTitle, domainTitle, ...none }],
    ['what is counted', ['service', 'incident'], { openIncidents, incidents }],
    ['all of them', EVERY_BLUEPRINT, EVERYTHING],
  ])('a moderator who is not a member, of %s', async (_what, moderated, expected) => {
    const moderator = as(tenantId, moderatorOf(...moderated));
    expect(await valuesOf(moderator, 'shop', PROPERTIES)).toEqual(expected);
  });

  it('another tenant with the same identifiers has its own values', async () => {
    const other = await seeds.organization({
      system: { pay: { title: 'Theirs' } },
      service: { shop: { relations: { system: 'pay' } } },
      incident: { one: { properties: { status: 'OPEN' }, relations: { service: 'shop' } } },
    });
    expect(await valuesOf(as(other, MEMBER), 'shop', PROPERTIES)).toEqual({
      systemTitle: { value: 'Theirs' },
      openIncidents: { value: 1 },
      incidents: { value: 1 },
    });
    expect(await valuesOf(member, 'shop', PROPERTIES)).toEqual(EVERYTHING);
  });
});

describe('the share of the database', () => {
  it('takes a place of the searches, and frees it', async () => {
    const places = createQueryPlaces({ maxPerCaller: 1 });
    const service = createEntityService({ pool, authz, query: { places } });
    const free = places(member);

    expect(await refusal(ask(member, {}, service))).toMatchObject({
      code: 'CATALOG_LIMIT_EXCEEDED',
      details: { limit: 'filter.concurrency' },
    });

    free?.();
    expect((await ask(member, {}, service)).items).toHaveLength(1);
    // A refusal frees it too.
    expect((await refusal(ask(member, { properties: ['nothing'] }, service))).code).toBe(
      'CATALOG_VALIDATION_FAILED',
    );
    expect(places(member)).toBeTypeOf('function');
  });

  it('past its time, it is refused as a search is, and gives its connection back', async () => {
    // Every query of a worked out value starts from `base`. The sleep ends by the timeout.
    const sleep = ({ text }: Statement, client: PoolClient) =>
      /\bbase\b/.test(text) ? client.query('select pg_sleep(30)') : undefined;
    const service = createEntityService({
      pool: observedPool(pool, { statement: sleep }).pool,
      authz,
      query: { statementTimeoutMs: 100, places: createQueryPlaces({ maxPerCaller: 1 }) },
    });
    const search = await refusal(
      service.query(member, { blueprint: 'service', query: and(rule('openIncidents', '>', 0)) }),
    );
    expect(search).toMatchObject({
      code: 'CATALOG_LIMIT_EXCEEDED',
      details: { limit: 'filter.duration' },
    });

    // Twice, so that a place lost by the first is seen by the second.
    for (let count = 0; count < 2; count += 1) {
      expect(await refusal(ask(member, { properties: ['openIncidents'] }, service))).toEqual(
        search,
      );
    }
    expect(pool.idleCount).toBe(pool.totalCount);
  });
});

it('the entity itself does not change: no other read has these properties', async () => {
  expect(Object.keys((await valuesOf(member, 'shop', ['systemTitle'])) ?? {})).toEqual([
    'systemTitle',
  ]);
  const own = await seeds.organization({
    system: { pay: { title: 'Payments' } },
    service: { shop: { properties: { tier: 'gold' }, relations: { system: 'pay' } } },
  });
  await seeds.storeCalculations(own, 'service', 'shop', { docs: { value: 'https://docs' } });
  const caller = as(own, MEMBER);
  const { items: listed } = await entities.list(caller, { blueprint: 'service' });
  const { items: found } = await entities.query(caller, {
    blueprint: 'service',
    query: and(rule('systemTitle', '=', 'Payments')),
  });
  const got = await entities.get(caller, { blueprint: 'service', identifier: 'shop' });
  expect([listed.length, found.length]).toEqual([1, 1]);
  for (const entity of [got, ...listed, ...found]) {
    expect(entity.spec).toEqual({ properties: { tier: 'gold' }, relations: { system: 'pay' } });
    expect(JSON.stringify(entity)).not.toMatch(/systemTitle|Payments|openIncidents|docs|computed/);
  }
});
