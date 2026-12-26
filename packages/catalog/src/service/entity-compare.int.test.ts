/**
 * Integration tests of tasks 3.1 and 3.2 of 056-integration-and-expression-throughput (design D1,
 * D2): `entity.compare` says that an entity did not change only when writing it would change
 * nothing. The scenarios are of `specs/catalog-core/spec.md`. Its last part is the deadlock of D2.
 */
import {
  BlueprintNotFoundError,
  compareEntities,
  type EntityToWrite,
  type EntityWriter,
  writeEntity,
} from '@tayzu/catalog/pipeline';
import { runMigrations } from '@tayzu/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { CatalogContext } from '../domain/context.js';
import { authz } from './__fixtures__/authz-test-helpers.js';
import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  expectCatalogErrorCode,
  randomTenantId,
} from './__fixtures__/blueprint-test-helpers.js';
import { observedAuthz, observedPool } from './__fixtures__/entities-query-helpers.js';
import { createBlueprintService } from './blueprints.js';
import { createEntityService } from './entities.js';
import { bootstrapSystemBlueprints } from './system-blueprints.js';

const pool = connect(databaseUrl()).$client;
const owner = connectAsOwner(databaseUrl()).$client;
const entities = createEntityService({ pool, authz });
const blueprints = createBlueprintService({ pool, authz });

beforeAll(() => runMigrations(owner));
afterAll(async () => {
  await endQuietly(pool);
  await endQuietly(owner);
});

const UNKNOWN = { outcome: 'unknown' };
const title = (en: string) => ({ title: { en } });

const PROPERTIES = {
  stars: { type: 'number', ...title('Stars') },
  language: { type: 'string', ...title('Language') },
  tags: { type: 'array', ...title('Tags'), items: { type: 'string' } },
  locked: { type: 'boolean', ...title('Locked') },
} as const;
const RELATIONS = {
  ownerTeam: { ...title('Owner team'), target: '_team' },
  dependsOn: { ...title('Depends on'), target: 'service' },
  uses: { ...title('Uses'), target: 'service', many: true },
} as const;

type Caller = 'administrator' | 'integration';

function callerOf(
  tenantId: string,
  id: string,
  principal: CatalogContext['principal'],
  type: CatalogContext['actor']['type'] = 'user',
): CatalogContext {
  return { tenantId, actor: { type, id }, principal };
}

const adminOf = (tenantId: string) => callerOf(tenantId, 'admin-1', { roles: ['admin'] });

/** As the worker writes: all that it can do comes from the blueprints of its mapping. */
const integrationOf = (tenantId: string, blueprint = 'service') =>
  callerOf(
    tenantId,
    'integration-1',
    { roles: ['integration'], teams: [], moderatedBlueprints: [blueprint] },
    'integration',
  );

/** A tenant with the teams `platform` and `other`, and the services `target-a` and `target-b`. */
async function newTenant() {
  const tenantId = randomTenantId();
  const admin = adminOf(tenantId);
  await bootstrapSystemBlueprints({ pool, authz }, tenantId);
  for (const team of ['platform', 'other']) {
    await entities.create(
      { ...admin, actor: { type: 'system', id: 'seed' } },
      { blueprint: '_team', identifier: team, title: team },
    );
  }
  await blueprints.create(admin, {
    identifier: 'service',
    ...title('Service'),
    schema: { properties: PROPERTIES, required: [] },
    relations: RELATIONS,
  });
  for (const identifier of ['target-a', 'target-b']) {
    await entities.create(admin, { blueprint: 'service', identifier, title: identifier });
  }
  return { tenantId, admin };
}

type Parts = Partial<Omit<EntityToWrite, 'identifier'>>;

const entity = (identifier: string, parts: Parts = {}): EntityToWrite => ({
  blueprint: 'service',
  identifier,
  properties: {},
  relations: {},
  ...parts,
});

const STORED = {
  title: 'Stored',
  icon: 'rocket',
  properties: { stars: 7, language: 'go', tags: ['core', 'api'] },
  relations: { dependsOn: 'target-a', uses: ['target-a', 'target-b'] },
} satisfies Parts;

async function store(ctx: CatalogContext, identifier: string, parts: Parts = STORED) {
  const { blueprint, title: name, icon, properties, relations } = entity(identifier, parts);
  await entities.create(ctx, {
    blueprint,
    identifier,
    title: name ?? identifier,
    ...(icon !== undefined && { icon }),
    spec: { properties, relations },
  });
}

/** What the mapping gives for an entity that has `STORED`, and changes nothing. */
const SAME: Readonly<Record<string, Parts>> = {
  everything: STORED,
  nothing: {},
  'one property': { properties: { stars: 7 } },
  'a list': { properties: { tags: ['core', 'api'] } },
  'the title': { title: 'Stored' },
  'the icon': { icon: 'rocket' },
  'a relation': { relations: { dependsOn: 'target-a' } },
  'a null where there is no value': { properties: { locked: null } },
};

/** What the mapping gives for an entity that has `STORED`, and is not the same. */
const DIFFERENT: Readonly<Record<string, Parts>> = {
  'a property': { properties: { stars: 8 } },
  'a property that is new': { properties: { locked: false } },
  'a list in another order': { properties: { tags: ['api', 'core'] } },
  'the title': { title: 'Other' },
  'the icon': { icon: 'server' },
  'a relation': { relations: { dependsOn: 'target-b' } },
  'one target less': { relations: { uses: ['target-a'] } },
  'a target that does not exist': { relations: { dependsOn: 'nobody' } },
  'a null that removes a property': { properties: { language: null } },
  'a null that removes a relation': { relations: { dependsOn: null } },
  'a value that is not valid': { properties: { stars: 'many' } },
  'a property that is not in the blueprint': { properties: { nothing: 1 } },
  // `JSON.parse` makes it a key of the object.
  'a key that is not safe': {
    properties: JSON.parse('{"__proto__": {"stars": 7}}') as Record<string, unknown>,
  },
  // Always unknown, also with the same team (D1).
  'an owner team': { relations: { ownerTeam: 'platform' } },
};

const slug = (prefix: string, name: string) => `${prefix}-${name.replaceAll(' ', '-')}`;

/** What a write answers. One that throws did not say that it is unchanged. */
async function written(writer: EntityWriter, item: EntityToWrite) {
  try {
    return await writeEntity(writer, item);
  } catch (error: unknown) {
    if (error instanceof BlueprintNotFoundError || (error instanceof Error && 'code' in error)) {
      return { outcome: 'thrown' };
    }
    throw error;
  }
}

/** Compares all of them and then writes each one. */
async function compareAndWrite(writer: EntityWriter, items: readonly EntityToWrite[]) {
  const compared = await compareEntities(writer, items);
  expect(compared).toHaveLength(items.length);
  for (const [index, item] of items.entries()) {
    const answer = compared[index];
    const result = await written(writer, item);
    if (answer?.outcome === 'unchanged') {
      expect(result, item.identifier).toEqual(answer);
    } else {
      expect(answer, item.identifier).toEqual(UNKNOWN);
    }
  }
  return compared;
}

describe('comparing entities (task 3.1)', () => {
  it.each<Caller>(['administrator', 'integration'])(
    'The same answer as writing: as an %s',
    async (caller) => {
      const { tenantId, admin } = await newTenant();
      const context = caller === 'integration' ? integrationOf(tenantId) : admin;
      const same = Object.entries(SAME).map(([name, parts]) => entity(slug('same', name), parts));
      const different = Object.entries(DIFFERENT).map(([name, parts]) =>
        entity(slug('different', name), parts),
      );
      for (const { identifier } of [...same, ...different]) await store(admin, identifier);
      await store(admin, 'owned', { relations: { ownerTeam: 'platform' } });
      await store(admin, 'same-owner', { relations: { ownerTeam: 'platform' } });
      await store(admin, 'locked', { properties: { locked: true } });
      const alwaysUnknown = [
        entity('same-owner', { relations: { ownerTeam: 'platform' } }),
        entity('locked', { properties: { locked: true } }),
        entity('not-there'),
        entity('not valid'),
        // PostgreSQL refuses this one in any query.
        entity('not\u0000valid'),
        entity('__proto__'),
        entity('platform', { blueprint: '_team', title: 'platform' }),
        entity('target-a', { blueprint: 'no_such_blueprint' }),
      ];
      // One of each kind in turn, so that an answer in another place is seen.
      const items = [...alwaysUnknown, ...different].flatMap((item, index) => {
        const unchanged = [...same, entity('owned')][index];
        return unchanged === undefined ? [item] : [unchanged, item];
      });

      const compared = await compareAndWrite({ entities, context }, items);

      const own = caller === 'administrator';
      const unchanged = new Set([...same.map(({ identifier }) => identifier), 'owned']);
      expect(items.map(({ identifier }, index) => [identifier, compared[index]])).toEqual(
        items.map(({ identifier }) => [
          identifier,
          unchanged.has(identifier) ? { outcome: 'unchanged', own } : UNKNOWN,
        ]),
      );
    },
  );

  it('an entity that is twice in the list is unknown both times, and the others are not', async () => {
    const { admin } = await newTenant();
    for (const name of ['twice', 'once']) await store(admin, name);

    const compared = await compareEntities({ entities, context: admin }, [
      entity('twice', { properties: { stars: 1 } }),
      entity('once', STORED),
      entity('twice', STORED),
    ]);

    expect(compared).toEqual([UNKNOWN, { outcome: 'unchanged', own: true }, UNKNOWN]);
  });

  it('the same identifier in two blueprints is two entities', async () => {
    const { admin } = await newTenant();
    await blueprints.create(admin, {
      identifier: 'library',
      ...title('Library'),
      schema: { properties: PROPERTIES, required: [] },
      relations: {},
    });
    await store(admin, 'api', { properties: { stars: 1 } });
    await store(admin, 'api', { blueprint: 'library', properties: { stars: 2 } });

    const compared = await compareEntities({ entities, context: admin }, [
      entity('api', { properties: { stars: 1 } }),
      entity('api', { blueprint: 'library', properties: { stars: 2 } }),
    ]);

    expect(compared).toEqual([1, 2].map(() => ({ outcome: 'unchanged', own: true })));
  });

  it('a schema that changed: a write would add the new default, so it is unknown', async () => {
    const { admin } = await newTenant();
    await store(admin, 'api');
    const writer = { entities, context: admin };
    const items = [entity('api', STORED)];
    expect(await compareEntities(writer, items)).toEqual([{ outcome: 'unchanged', own: true }]);
    const { version } = await blueprints.get(admin, { identifier: 'service' });
    await blueprints.update(admin, {
      identifier: 'service',
      expectedVersion: version,
      ...title('Service'),
      schema: {
        properties: { ...PROPERTIES, tier: { type: 'string', ...title('Tier'), default: 'gold' } },
        required: [],
      },
      relations: RELATIONS,
    });

    expect(await compareEntities(writer, items)).toEqual([UNKNOWN]);

    expect(await writeEntity(writer, entity('api', STORED))).toMatchObject({ outcome: 'updated' });
    expect(await compareEntities(writer, items)).toEqual([{ outcome: 'unchanged', own: true }]);
  });

  it('writes nothing', async () => {
    const { tenantId, admin } = await newTenant();
    await store(admin, 'api');
    const read = async () => [
      await entities.get(admin, { blueprint: 'service', identifier: 'api' }),
      (
        await owner.query(
          'select count(*)::int as events from catalog_change_event where tenant_id = $1',
          [tenantId],
        )
      ).rows,
    ];
    const before = await read();

    await compareEntities({ entities, context: admin }, [
      entity('api', { properties: { stars: 8 } }),
      entity('not-there'),
    ]);

    expect(await read()).toEqual(before);
  });

  it('refuses more than 100, and compareEntities splits them and keeps their order', async () => {
    const { admin } = await newTenant();
    const names = Array.from({ length: 150 }, (_, index) => `item-${String(index)}`);
    const stored = names.filter((_name, index) => index % 50 === 0);
    for (const name of stored) await store(admin, name);
    const items = names.map((name) => entity(name));

    await expectCatalogErrorCode(
      entities.compare(admin, { entities: items.slice(0, 101) }),
      'CATALOG_LIMIT_EXCEEDED',
    );
    const { results } = await entities.compare(admin, { entities: items.slice(0, 100) });
    const compared = await compareEntities({ entities, context: admin }, items);

    const expected = names.map((name) =>
      stored.includes(name) ? { outcome: 'unchanged', own: true } : UNKNOWN,
    );
    expect(results).toEqual(expected.slice(0, 100));
    expect(compared).toEqual(expected);
    expect(await compareEntities({ entities, context: admin }, [])).toEqual([]);
  });

  it('reads 100 entities in one transaction, and holds no connection while it asks Cerbos', async () => {
    const { admin } = await newTenant();
    const names = Array.from({ length: 100 }, (_, index) => `item-${String(index)}`);
    for (const name of names) await store(admin, name);
    const ownPool = connect(databaseUrl()).$client;
    try {
      const { pool: counted, counts } = observedPool(ownPool);
      const { client, checks } = observedAuthz();
      const ask = client.checkResources.bind(client);
      const held: number[] = [];
      const observed = new Proxy(client, {
        get: (target, name) =>
          name === 'checkResources'
            ? (...args: Parameters<typeof ask>) => {
                held.push(ownPool.totalCount - ownPool.idleCount);
                return ask(...args);
              }
            : (Reflect.get(target, name) as unknown),
      });
      const service = createEntityService({ pool: counted, authz: observed });

      const { results } = await service.compare(admin, {
        entities: names.map((name) => entity(name, STORED)),
      });

      expect(results).toEqual(names.map(() => ({ outcome: 'unchanged', own: true })));
      expect(counts.connections).toBe(1);
      expect(checks.length).toBeGreaterThan(0);
      expect(checks.length).toBeLessThanOrEqual(4);
      expect(held).toEqual(held.map(() => 0));
    } finally {
      await endQuietly(ownPool);
    }
  });
});

describe('the permissions of comparing (task 3.2)', () => {
  it('An entity that the caller may not write: the answer is that of one that does not exist', async () => {
    const { tenantId, admin } = await newTenant();
    const values = { properties: { stars: 7 } };
    await store(admin, 'owned', { ...values, relations: { ownerTeam: 'platform' } });
    await store(admin, 'free', values);
    await store(admin, 'locked', { properties: { ...values.properties, locked: true } });
    const items = ['owned', 'locked', 'not-there', 'free'].map((name) => entity(name, values));
    const member = (...teams: string[]) =>
      callerOf(tenantId, 'member-1', { roles: ['member'], teams });
    const compare = (context: CatalogContext) => compareEntities({ entities, context }, items);
    const unchanged = (own: boolean) => ({ outcome: 'unchanged', own });

    // They may see it, and not update it.
    const outsider = await compare(member('other'));

    expect(outsider).toEqual([UNKNOWN, UNKNOWN, UNKNOWN, unchanged(false)]);
    expect(outsider[0]).toEqual(outsider[2]);
    expect(outsider[1]).toEqual(outsider[2]);
    expect(await compare(member('platform'))).toEqual([
      unchanged(false),
      UNKNOWN,
      UNKNOWN,
      unchanged(false),
    ]);
    expect(await compare(admin)).toEqual([unchanged(true), UNKNOWN, UNKNOWN, unchanged(true)]);
    expect(await compare(integrationOf(tenantId))).toEqual([
      unchanged(false),
      UNKNOWN,
      UNKNOWN,
      unchanged(false),
    ]);
    // They may not see any.
    for (const nobody of [
      integrationOf(tenantId, 'library'),
      callerOf(tenantId, 'nobody', { roles: [] }),
    ]) {
      expect(await compare(nobody)).toEqual(items.map(() => UNKNOWN));
    }
  });

  it('an entity whose owner is inherited follows the owner that a write sees', async () => {
    const { tenantId, admin } = await newTenant();
    await store(admin, 'api', {});
    const inherited = createEntityService({
      pool,
      authz,
      ownership: {
        config: { directTeamRelation: 'ownerTeam', inheritedChain: ['parent'] },
        readInherited: () => 'platform',
      },
    });
    const context = callerOf(tenantId, 'member-1', { roles: ['member'], teams: ['other'] });

    expect(await compareEntities({ entities, context }, [entity('api')])).toEqual([
      { outcome: 'unchanged', own: false },
    ]);
    expect(await compareAndWrite({ entities: inherited, context }, [entity('api')])).toEqual([
      UNKNOWN,
    ]);
  });

  // The owner is not under row-level security, so there only the filter of the queries isolates.
  it.each([
    { role: 'tayzu_app', from: pool },
    { role: 'the owner', from: owner },
  ])('an entity of another tenant does not exist, as $role', async ({ from }) => {
    const [ours, theirs] = await Promise.all([newTenant(), newTenant()]);
    const service = createEntityService({ pool: from, authz });
    await store(theirs.admin, 'only-theirs', { properties: { stars: 1 } });
    await store(theirs.admin, 'both', { properties: { stars: 1 } });
    await store(ours.admin, 'both', { properties: { stars: 2 } });
    const items = [
      entity('only-theirs', { properties: { stars: 1 } }),
      entity('both', { properties: { stars: 1 } }),
    ];
    const compare = (context: CatalogContext) =>
      compareEntities({ entities: service, context }, items);

    expect(await compare(ours.admin)).toEqual([UNKNOWN, UNKNOWN]);
    expect(await compare(theirs.admin)).toEqual(
      items.map(() => ({ outcome: 'unchanged', own: true })),
    );
    expect(
      await compareEntities({ entities: service, context: ours.admin }, [
        entity('both', { properties: { stars: 2 } }),
      ]),
    ).toEqual([{ outcome: 'unchanged', own: true }]);
  });

  it('says nothing when Cerbos does not answer', async () => {
    const { admin } = await newTenant();
    await store(admin, 'api');
    const items = { entities: [entity('api', STORED)] };
    expect((await entities.compare(admin, items)).results).toHaveLength(1);
    const broken = new Proxy(authz, {
      get: (target, name) =>
        name === 'checkResources'
          ? () => Promise.reject(new Error('Cerbos is down'))
          : (Reflect.get(target, name) as unknown),
    });

    await expect(
      createEntityService({ pool, authz: broken }).compare(admin, items),
    ).rejects.toBeInstanceOf(Error);
  });
});

/**
 * PostgreSQL ends the transaction whose wait reaches `deadlock_timeout` (1 s) first. That is the
 * operation, because the second connection only starts to wait once it sees it waiting.
 */
describe('a deadlock, with deadlockIsConflict (design D2)', () => {
  const API = { blueprint: 'service', identifier: 'api' };
  type Service = typeof entities;

  it.each([
    {
      name: 'create',
      write: (service: Service, ctx: CatalogContext) =>
        service.create(ctx, { ...API, identifier: 'web', title: 'Web' }),
    },
    {
      name: 'upsert',
      write: (service: Service, ctx: CatalogContext) =>
        service.upsert(ctx, { ...API, title: 'Changed', mode: 'merge' }),
    },
    {
      name: 'delete',
      write: (service: Service, ctx: CatalogContext) => service.delete(ctx, API),
    },
  ])('$name is a version conflict', async ({ write }) => {
    const { tenantId, admin } = await newTenant();
    await store(admin, 'api');
    const service = createEntityService({ pool, authz, deadlockIsConflict: true });
    const other = await owner.connect();
    try {
      await other.query('begin');
      const { rows } = await other.query<{ pid: number }>('select pg_backend_pid() as pid');
      // Each write holds its blueprint when it asks for the next number of the history.
      await other.query('select 1 from catalog_tenant_sequence where tenant_id = $1 for update', [
        tenantId,
      ]);

      const writing = expectCatalogErrorCode(write(service, admin), 'CATALOG_VERSION_CONFLICT');
      // It is awaited below: a failure before that is not an unhandled one.
      writing.catch(() => undefined);
      await expect
        .poll(
          async () => {
            const waiting = await owner.query(
              'select pid from pg_stat_activity where $1 = any(pg_blocking_pids(pid))',
              [rows[0]?.pid],
            );
            return waiting.rowCount;
          },
          { interval: 10, timeout: 10_000 },
        )
        .toBe(1);
      const blueprint = await other.query(
        'select 1 from catalog_blueprint where tenant_id = $1 and identifier = $2 for update',
        [tenantId, 'service'],
      );

      expect(blueprint.rowCount).toBe(1);
      await writing;
    } finally {
      await other.query('rollback');
      other.release();
    }
  });
});
