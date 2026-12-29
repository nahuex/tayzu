/**
 * Tasks 2.4 and 2.5 of 011-catalog-advanced-properties (design D2, D5, D8; spec "Properties that
 * Tayzu works out" and "What a worked out property uses stays there"): a blueprint is saved and read
 * with its mirrors, calculations and aggregations, and what they use is not taken out.
 */
import { runMigrations } from '@tayzu/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ADMIN_PRINCIPAL, authz } from './__fixtures__/authz-test-helpers.js';
import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  expectCatalogErrorCode,
  randomTenantId,
  type TestDb,
} from './__fixtures__/blueprint-test-helpers.js';
import type { CatalogContext } from '../domain/context.js';
import {
  createBlueprintService,
  type BlueprintService,
  type CreateBlueprintInput,
} from './blueprints.js';
import { createEntityService } from './entities.js';

type Json = Record<string, unknown>;

const LISTS = ['mirrorProperties', 'calculationProperties', 'aggregationProperties'] as const;

const title = { en: 'Title' };
const text = { type: 'string', title };
const number = { type: 'number', title };
const to = (target: string, many = false) => ({ title, target, many });

const mirror = (path: string) => ({ title, path });
const calculation = (expression: string, rest: Json = {}) => ({
  title,
  type: 'string',
  calculation: expression,
  ...rest,
});
const count = (target: string) => ({
  title,
  target,
  calculationSpec: { calculationBy: 'entities', func: 'count' },
});
const sum = (target: string, property: string) => ({
  title,
  target,
  calculationSpec: { calculationBy: 'property', func: 'sum', property },
});

interface Parts {
  properties?: Json;
  relations?: Json;
  mirrorProperties?: Json;
  calculationProperties?: Json;
  aggregationProperties?: Json;
}

function blueprint(identifier: string, parts: Parts = {}): CreateBlueprintInput {
  const { properties = {}, ...rest } = parts;
  return {
    identifier,
    title: { en: identifier },
    schema: { properties, required: [] },
    ...rest,
  } as CreateBlueprintInput;
}

function ctx(tenantId = randomTenantId()): CatalogContext {
  return { tenantId, actor: { type: 'user', id: 'user-1' }, principal: ADMIN_PRINCIPAL };
}

const asJson = (value: object): Json => value as Json;

/** Neither the alphabetical order, nor the one of `jsonb`, which has the short names first. */
const WRITTEN = {
  mirrorProperties: {
    systemTitle: mirror('system.$title'),
    zone: mirror('systems.$title'),
    area: mirror('system.tier'),
  },
  calculationProperties: {
    shownTitle: calculation('.properties.systemTitle'),
    docs: calculation('"https://docs.example.com/" + .identifier', { format: 'url' }),
    band: calculation('.properties.tier', { colorized: true, colors: { gold: 'yellow' } }),
  },
  aggregationProperties: {
    openIncidents: {
      ...count('incident'),
      query: { combinator: 'and', rules: [{ property: 'status', operator: '=', value: 'OPEN' }] },
    },
    cost: sum('incident', 'cost'),
  },
};

const COMPUTED = {
  systemTitle: { kind: 'mirror', property: { type: 'string' }, restricted: false },
  zone: {
    kind: 'mirror',
    property: { type: 'array', items: { type: 'string' } },
    restricted: false,
  },
  area: { kind: 'mirror', property: { type: 'string' }, restricted: false },
  shownTitle: { kind: 'calculation', property: { type: 'string' }, restricted: true },
  docs: { kind: 'calculation', property: { type: 'string', format: 'url' }, restricted: false },
  band: {
    kind: 'calculation',
    property: { type: 'string', enumColors: { gold: 'yellow' } },
    restricted: false,
  },
  openIncidents: { kind: 'aggregation', property: { type: 'number' }, restricted: false },
  cost: { kind: 'aggregation', property: { type: 'number' }, restricted: false },
};

const SERVICE: Parts = {
  properties: { tier: text },
  relations: { system: to('system'), systems: to('system', true) },
};

describe('blueprints with properties that Tayzu works out (011 tasks 2.4 and 2.5)', () => {
  let db: TestDb;
  let pool: TestDb['$client'];
  let service: BlueprintService;

  beforeAll(async () => {
    db = connectAsOwner(databaseUrl());
    await runMigrations(db.$client);
    pool = connect(databaseUrl()).$client;
    service = createBlueprintService({ pool, authz });
  }, 60_000);

  afterAll(async () => {
    await endQuietly(pool);
    await endQuietly(db.$client);
  }, 60_000);

  /** `system`, `incident` (which has a service) and `service`, with nothing worked out yet. */
  async function seeded(): Promise<CatalogContext> {
    const c = ctx();
    await service.create(c, blueprint('system', { properties: { tier: text } }));
    await service.create(c, blueprint('service', SERVICE));
    await service.create(
      c,
      blueprint('incident', {
        properties: { status: text, cost: number },
        relations: { service: to('service') },
      }),
    );
    return c;
  }

  function expectWritten(output: object): void {
    const read = asJson(output);
    for (const list of LISTS) {
      expect(read[list]).toEqual(WRITTEN[list]);
      expect(Object.keys(read[list] as Json)).toEqual(Object.keys(WRITTEN[list]));
    }
    expect(read['computed']).toEqual(COMPUTED);
  }

  function expectNone(output: object): void {
    for (const key of [...LISTS, 'computed']) expect(output).not.toHaveProperty(key);
  }

  async function eventsOf({ tenantId }: CatalogContext, identifier: string) {
    const { rows } = await db.execute<{ snapshot: Json; changed_fields: string[] }>(sql`
      select snapshot, changed_fields from catalog_change_event
      where tenant_id = ${tenantId} and resource_identifier = ${identifier} order by seq
    `);
    return rows;
  }

  async function expectRefused(promise: Promise<unknown>, path: string): Promise<void> {
    const error = await expectCatalogErrorCode(promise, 'CATALOG_VALIDATION_FAILED');
    expect(error.issues?.map((issue) => issue.path)).toEqual([path]);
  }

  describe('save and read (task 2.4)', () => {
    it('update, get and list give them as they were written, and what each one is', async () => {
      const c = await seeded();

      const updated = await service.update(c, blueprint('service', { ...SERVICE, ...WRITTEN }));

      expect(updated.version).toBe(2);
      expectWritten(updated);
      expectWritten(await service.get(c, { identifier: 'service' }));
      const { items } = await service.list(c, {});
      expect(items.map((item) => item.identifier)).toEqual(['incident', 'service', 'system']);
      for (const item of items) {
        if (item.identifier === 'service') expectWritten(item);
        else expectNone(item);
      }
    });

    it('create gives them, also a mirror through its own relation to itself', async () => {
      const c = ctx();
      const own = {
        mirrorProperties: { parentTier: mirror('parent.tier'), above: mirror('parent.$title') },
      };

      const created = await service.create(
        c,
        blueprint('service', {
          properties: { tier: text },
          relations: { parent: to('service') },
          ...own,
        }),
      );

      expect(created.version).toBe(1);
      for (const output of [created, await service.get(c, { identifier: 'service' })]) {
        const read = asJson(output);
        expect(read['mirrorProperties']).toEqual(own.mirrorProperties);
        expect(Object.keys(read['mirrorProperties'] as Json)).toEqual(['parentTier', 'above']);
        expect(read['computed']).toEqual({
          parentTier: { kind: 'mirror', property: { type: 'string' }, restricted: false },
          above: { kind: 'mirror', property: { type: 'string' }, restricted: false },
        });
      }
    });

    it('a blueprint with none has no key for them, and neither does its change event', async () => {
      const c = await seeded();
      const updated = await service.update(c, blueprint('service', { ...SERVICE, properties: {} }));

      expectNone(updated);
      expectNone(await service.get(c, { identifier: 'service' }));
      const events = await eventsOf(c, 'service');
      expect(events).toHaveLength(2);
      for (const { snapshot, changed_fields } of events) {
        expectNone(snapshot);
        for (const list of LISTS) expect(changed_fields).not.toContain(list);
      }
    });

    it('an update without the lists takes them away, and the change events say it', async () => {
      const c = await seeded();
      await service.update(c, blueprint('service', { ...SERVICE, ...WRITTEN }));

      const updated = await service.update(c, blueprint('service', SERVICE));

      expect(updated.version).toBe(3);
      expectNone(updated);
      expectNone(await service.get(c, { identifier: 'service' }));
      const [, added, removed] = await eventsOf(c, 'service');
      for (const list of LISTS) expect(added?.snapshot[list]).toEqual(WRITTEN[list]);
      expect(added?.changed_fields).toEqual(expect.arrayContaining([...LISTS]));
      expect(removed?.changed_fields).toEqual(expect.arrayContaining([...LISTS]));
    });

    it('another tenant does not find it', async () => {
      const c = await seeded();
      const other = ctx();
      await service.update(c, blueprint('service', { ...SERVICE, ...WRITTEN }));

      await expectCatalogErrorCode(
        service.get(other, { identifier: 'service' }),
        'CATALOG_NOT_FOUND',
      );
      await expectCatalogErrorCode(
        service.update(other, blueprint('service', { properties: { tier: text } })),
        'CATALOG_NOT_FOUND',
      );
      expect((await service.list(other, {})).items).toEqual([]);
      expectWritten(await service.get(c, { identifier: 'service' }));
    });

    it.each([
      ['a good expression', '.identifier'],
      ['one that does not compile', '.identifier +'],
    ])('who may not write a blueprint is told only that, with %s', async (_name, expression) => {
      const c = await seeded();
      const member = { ...c, principal: { roles: ['member'] } };
      const lists = { calculationProperties: { docs: calculation(expression) } };

      const forbidden = { code: 'AUTH_FORBIDDEN' };
      await expect(service.create(member, blueprint('other', lists))).rejects.toMatchObject(
        forbidden,
      );
      await expect(
        service.update(member, blueprint('service', { ...SERVICE, ...lists })),
      ).rejects.toMatchObject(forbidden);
      expect((await service.get(c, { identifier: 'service' })).version).toBe(1);
      await expectCatalogErrorCode(service.get(c, { identifier: 'other' }), 'CATALOG_NOT_FOUND');
    });

    it.each<[string, Parts, string]>([
      [
        'an expression that does not compile',
        { calculationProperties: { docs: calculation('.identifier +') } },
        '/calculationProperties/docs/calculation',
      ],
      [
        'a function that does not exist',
        { calculationProperties: { docs: calculation('nothing_like_it(1)') } },
        '/calculationProperties/docs/calculation',
      ],
      [
        'a calculation of an unknown type',
        { calculationProperties: { docs: calculation('.identifier', { type: 'date' }) } },
        '/calculationProperties/docs/type',
      ],
      [
        'a mirror of a relation that is not there',
        { mirrorProperties: { area: mirror('nothing.$title') } },
        '/mirrorProperties/area/path',
      ],
      [
        'an aggregation of an unknown blueprint',
        { aggregationProperties: { open: count('nothing') } },
        '/aggregationProperties/open/target',
      ],
    ])('%s is refused at its place', async (_name, lists, path) => {
      const c = await seeded();

      await expectRefused(service.create(c, blueprint('other', lists)), path);
      await expectRefused(service.update(c, blueprint('service', { ...SERVICE, ...lists })), path);

      await expectCatalogErrorCode(service.get(c, { identifier: 'other' }), 'CATALOG_NOT_FOUND');
      expect((await service.get(c, { identifier: 'service' })).version).toBe(1);
    });

    it('a blueprint of the system has none', async () => {
      const c: CatalogContext = { ...(await seeded()), actor: { type: 'system', id: 'seed' } };
      const user: Parts = { relations: { system: to('system') } };
      const withMirror = blueprint('_user', {
        ...user,
        mirrorProperties: { area: mirror('system.tier') },
      });

      await expectCatalogErrorCode(service.create(c, withMirror), 'CATALOG_VALIDATION_FAILED');
      await service.create(c, blueprint('_user', user));
      await expectCatalogErrorCode(service.update(c, withMirror), 'CATALOG_VALIDATION_FAILED');
      expect((await service.get(c, { identifier: '_user' })).version).toBe(1);
    });

    it('Somebody writes one: it is refused at its place', async () => {
      const c = await seeded();
      await service.update(c, blueprint('service', { ...SERVICE, ...WRITTEN }));
      const entities = createEntityService({ pool, authz });
      const entity = { blueprint: 'service', identifier: 'web', title: 'Web' };

      for (const [name, value] of [
        ['area', 'gold'],
        ['docs', 'https://docs.example.com/web'],
        ['cost', 3],
      ] as const) {
        const spec = { properties: { tier: 'gold', [name]: value } };
        const path = `/spec/properties/${name}`;
        await expectRefused(entities.create(c, { ...entity, spec }), path);
        await expectRefused(entities.upsert(c, { ...entity, spec, mode: 'merge' }), path);
      }
      await entities.create(c, { ...entity, spec: { properties: { tier: 'gold' } } });
    });
  });

  describe('what they use stays there (task 2.5)', () => {
    /** Every blueprint in the order in which it can be created, with what uses it. */
    async function saved(...blueprints: CreateBlueprintInput[]): Promise<CatalogContext> {
      const c = ctx();
      for (const input of blueprints) await service.create(c, input);
      return c;
    }

    const TREE: Parts = {
      properties: { tier: text, cost: number },
      relations: { parent: to('service'), system: to('system') },
      mirrorProperties: { above: mirror('parent.tier'), area: mirror('system.tier') },
      aggregationProperties: { total: sum('service', 'cost') },
    };

    it.each<[string, Parts, string]>([
      [
        'a property that a mirror shows',
        { ...TREE, properties: { cost: number } },
        '/mirrorProperties/above/path',
      ],
      [
        'a relation that a mirror follows',
        { ...TREE, relations: { parent: to('service') } },
        '/mirrorProperties/area/path',
      ],
      [
        'the target of a relation that a mirror follows',
        { ...TREE, relations: { parent: to('service'), system: to('squad') } },
        '/mirrorProperties/area/path',
      ],
      [
        'a property that an aggregation adds up',
        { ...TREE, properties: { tier: text } },
        '/aggregationProperties/total/calculationSpec/property',
      ],
      [
        'the type of a property that an aggregation adds up',
        { ...TREE, properties: { tier: text, cost: text } },
        '/aggregationProperties/total/calculationSpec/property',
      ],
    ])('of the same blueprint: %s', async (_name, changed, path) => {
      const c = await saved(
        blueprint('system', { properties: { tier: text } }),
        blueprint('squad'),
        blueprint('service', TREE),
      );

      await expectRefused(service.update(c, blueprint('service', changed)), path);

      const kept = await service.get(c, { identifier: 'service' });
      expect(kept.version).toBe(1);
      expect(Object.keys(kept.schema.properties).sort()).toEqual(['cost', 'tier']);
    });

    const DOMAIN = blueprint('domain', { properties: { tier: text } });
    const SYSTEM: Parts = {
      properties: { tier: text },
      relations: { domain: to('domain') },
      calculationProperties: { docs: calculation('.identifier') },
    };
    const showing = (path: string) =>
      blueprint('service', {
        relations: { system: to('system') },
        mirrorProperties: { shown: mirror(path) },
      });

    it.each<[string, string, Parts]>([
      ['A property that another blueprint shows', 'system.tier', { ...SYSTEM, properties: {} }],
      ['a relation in the middle of its path', 'system.domain.tier', { ...SYSTEM, relations: {} }],
      [
        'the target of a relation in the middle of its path',
        'system.domain.tier',
        { ...SYSTEM, relations: { domain: to('squad') } },
      ],
      [
        'a calculation that a mirror shows',
        'system.docs',
        { ...SYSTEM, calculationProperties: {} },
      ],
    ])('of another blueprint: %s', async (_name, path, changed) => {
      const c = await saved(DOMAIN, blueprint('squad'), blueprint('system', SYSTEM), showing(path));
      const before = await service.get(c, { identifier: 'system' });

      const error = await expectCatalogErrorCode(
        service.update(c, blueprint('system', changed)),
        'CATALOG_REFERENCE_VIOLATION',
      );

      expect(error.details?.['usedBy']).toEqual([{ blueprint: 'service', property: 'shown' }]);
      expect(await service.get(c, { identifier: 'system' })).toEqual(before);
      expect(await eventsOf(c, 'system')).toHaveLength(1);
    });

    const INCIDENT: Parts = {
      properties: { cost: number, note: text },
      relations: { service: to('service') },
    };
    /** The relation goes from `incident` to `service`, so `service` gets its aggregation last. */
    async function withAggregation(): Promise<CatalogContext> {
      const c = await saved(blueprint('service'), blueprint('incident', INCIDENT));
      await service.update(
        c,
        blueprint('service', { aggregationProperties: { total: sum('incident', 'cost') } }),
      );
      return c;
    }

    it.each<[string, Parts]>([
      ['a property', { ...INCIDENT, properties: { note: text } }],
      ['the type of a property', { ...INCIDENT, properties: { cost: text, note: text } }],
      ['the relation between them', { ...INCIDENT, relations: {} }],
      ['the target of that relation', { ...INCIDENT, relations: { service: to('incident') } }],
    ])('of the target of an aggregation of another one: %s', async (_name, changed) => {
      const c = await withAggregation();

      const error = await expectCatalogErrorCode(
        service.update(c, blueprint('incident', changed)),
        'CATALOG_REFERENCE_VIOLATION',
      );

      expect(error.details?.['usedBy']).toEqual([{ blueprint: 'service', property: 'total' }]);
      expect((await service.get(c, { identifier: 'incident' })).version).toBe(1);
    });

    it('the target of an aggregation of another one is not deleted', async () => {
      const c = await withAggregation();

      const error = await expectCatalogErrorCode(
        service.delete(c, { identifier: 'incident' }),
        'CATALOG_REFERENCE_VIOLATION',
      );

      expect(error.details?.['usedBy']).toEqual([{ blueprint: 'service', property: 'total' }]);
      expect((await service.get(c, { identifier: 'incident' })).version).toBe(1);
      await service.update(c, blueprint('service'));
      await service.delete(c, { identifier: 'incident' });
      await expectCatalogErrorCode(service.get(c, { identifier: 'incident' }), 'CATALOG_NOT_FOUND');
    });

    it('a property that nobody uses can go', async () => {
      const c = await withAggregation();

      const updated = await service.update(
        c,
        blueprint('incident', { ...INCIDENT, properties: { cost: number } }),
      );

      expect(updated.version).toBe(2);
      expect(Object.keys(updated.schema.properties)).toEqual(['cost']);
    });

    it('of two updates at once, one takes a property away and the other starts to use it: one is refused', async () => {
      for (let round = 0; round < 8; round += 1) {
        const c = await saved(
          blueprint('system', { properties: { tier: text } }),
          blueprint('service', { relations: { system: to('system') } }),
        );

        const [taken, used] = await Promise.allSettled([
          service.update(c, blueprint('system')),
          service.update(c, showing('system.tier')),
        ]);

        expect([taken.status, used.status].sort()).toEqual(['fulfilled', 'rejected']);
        if (taken.status === 'rejected') {
          expect(taken.reason).toMatchObject({
            code: 'CATALOG_REFERENCE_VIOLATION',
            details: { usedBy: [{ blueprint: 'service', property: 'shown' }] },
          });
        }
        if (used.status === 'rejected') {
          expect(used.reason).toMatchObject({
            code: 'CATALOG_VALIDATION_FAILED',
            issues: [{ path: '/mirrorProperties/shown/path' }],
          });
        }
        const system = await service.get(c, { identifier: 'system' });
        const reader = await service.get(c, { identifier: 'service' });
        expect([system.version, reader.version].sort()).toEqual([1, 2]);
      }
    });
  });
});
