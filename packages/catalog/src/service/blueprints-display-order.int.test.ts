/**
 * Integration test for task 4.2 of 047-catalog-ui-customization (migration
 * `0019_blueprint_display_order`; design D1; spec `catalog-core`, "A blueprint
 * keeps its authored order"), against PostgreSQL:
 *
 * > - **The order survives a write and a read**: WHEN a blueprint is created with
 * >   the properties `tier`, `language` and `url`, in that order, THEN reading and
 * >   listing it returns `tier`, `language` and `url`, in that order
 * > - **Only the order changes**: WHEN an update sends the same definition with two
 * >   properties swapped, THEN the version increases and the new order is returned
 * > - **A blueprint without a stored order**: GIVEN a blueprint created before the
 * >   order was stored, WHEN it is read, THEN it is returned with every property and
 * >   relation, in the order it had before
 *
 * `jsonb` orders keys by length and then by bytes, and relations are read by
 * identifier, so every authored order below differs from the one the database
 * gives back on its own: `url, tier, language` for the scenario's properties.
 * `toEqual` ignores the order of keys, so each order is asserted on
 * `Object.keys`.
 */
import { ADMIN_PRINCIPAL, authz } from './__fixtures__/authz-test-helpers.js';
import { runMigrations } from '@tayzu/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  randomTenantId,
  type TestDb,
} from './__fixtures__/blueprint-test-helpers.js';
import type { CatalogContext } from '../domain/context.js';
import {
  createBlueprintService,
  type BlueprintOutput,
  type BlueprintService,
  type CreateBlueprintInput,
} from './blueprints.js';

interface Order {
  readonly schema: readonly string[];
  readonly statusSchema: readonly string[];
  readonly relations: readonly string[];
}

const AUTHORED: Order = {
  schema: ['tier', 'language', 'url'],
  statusSchema: ['replicas', 'health', 'up'],
  relations: ['runs_on', 'depends_on', 'api'],
};

/** What a row with no stored order gives: `jsonb` order, and relations by identifier. */
const UNORDERED: Order = {
  schema: ['url', 'tier', 'language'],
  statusSchema: ['up', 'health', 'replicas'],
  relations: ['api', 'depends_on', 'runs_on'],
};

function ctx(tenantId: string): CatalogContext {
  return { tenantId, actor: { type: 'user', id: 'user-1' }, principal: ADMIN_PRINCIPAL };
}

function stringProperties(keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(keys.map((key) => [key, { type: 'string', title: { en: key } }]));
}

/** The same definition for every order: only the position of the keys differs. */
function serviceInput(order: Order): CreateBlueprintInput {
  return {
    identifier: 'service',
    title: { en: 'Service' },
    schema: { properties: stringProperties(order.schema), required: [] },
    statusSchema: { properties: stringProperties(order.statusSchema), required: [] },
    relations: Object.fromEntries(
      order.relations.map((key) => [key, { title: { en: key }, target: 'service' }]),
    ),
  };
}

function orderOf(blueprint: BlueprintOutput): Order {
  return {
    schema: Object.keys(blueprint.schema.properties),
    statusSchema: Object.keys(blueprint.statusSchema?.properties ?? {}),
    relations: Object.keys(blueprint.relations),
  };
}

describe('A blueprint keeps its authored order (047 task 4.2; design D1)', () => {
  let owner: TestDb;
  let pool: TestDb['$client'];
  let service: BlueprintService;

  beforeAll(async () => {
    owner = connectAsOwner(databaseUrl());
    await runMigrations(owner.$client);
    pool = connect(databaseUrl()).$client;
    service = createBlueprintService({ pool, authz });
  }, 60_000);

  afterAll(async () => {
    await endQuietly(pool);
    await endQuietly(owner.$client);
  }, 60_000);

  async function listed(tenantId: string): Promise<BlueprintOutput> {
    const { items } = await service.list(ctx(tenantId), {});
    expect(items).toHaveLength(1);
    const [item] = items;
    if (item === undefined) throw new Error('unreachable: one item was just asserted');
    return item;
  }

  it('The order survives a write and a read', async () => {
    const tenantId = randomTenantId();

    const created = await service.create(ctx(tenantId), serviceInput(AUTHORED));
    expect(orderOf(created), 'create').toEqual(AUTHORED);

    const read = await service.get(ctx(tenantId), { identifier: 'service' });
    expect(orderOf(read), 'get').toEqual(AUTHORED);
    expect(orderOf(await listed(tenantId)), 'list').toEqual(AUTHORED);
    expect(read, 'the order is the only thing the read rebuilds').toEqual(created);
  });

  it.each<{ part: keyof Order; swapped: Order }>([
    { part: 'schema', swapped: { ...AUTHORED, schema: ['language', 'tier', 'url'] } },
    { part: 'statusSchema', swapped: { ...AUTHORED, statusSchema: ['health', 'replicas', 'up'] } },
    { part: 'relations', swapped: { ...AUTHORED, relations: ['depends_on', 'runs_on', 'api'] } },
  ])('Only the order changes ($part)', async ({ swapped }) => {
    const tenantId = randomTenantId();
    const created = await service.create(ctx(tenantId), serviceInput(AUTHORED));

    const updated = await service.update(ctx(tenantId), {
      ...serviceInput(swapped),
      expectedVersion: created.version,
    });

    expect(updated.version, 'the version increases').toBe(created.version + 1);
    expect(orderOf(updated), 'update').toEqual(swapped);
    const read = await service.get(ctx(tenantId), { identifier: 'service' });
    expect(read.version).toBe(created.version + 1);
    expect(orderOf(read), 'get').toEqual(swapped);
    expect(orderOf(await listed(tenantId)), 'list').toEqual(swapped);
  });

  it('A blueprint without a stored order', async () => {
    const tenantId = randomTenantId();
    const created = await service.create(ctx(tenantId), serviceInput(AUTHORED));
    await owner.execute(
      sql`update catalog_blueprint set display_order = null where tenant_id = ${tenantId}`,
    );

    const read = await service.get(ctx(tenantId), { identifier: 'service' });
    expect(read, 'every property and relation is returned').toEqual(created);
    expect(orderOf(read), 'get').toEqual(UNORDERED);
    expect(orderOf(await listed(tenantId)), 'list').toEqual(UNORDERED);

    // "MUST keep the order it had until its next update".
    await service.update(ctx(tenantId), serviceInput(AUTHORED));
    const afterUpdate = await service.get(ctx(tenantId), { identifier: 'service' });
    expect(orderOf(afterUpdate), 'get after the next update').toEqual(AUTHORED);
  });
});
