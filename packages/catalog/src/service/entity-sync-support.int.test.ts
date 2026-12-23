/**
 * Integration tests of what a full sync of an integration needs from the catalog
 * (004-integrations-sdk-core, design D5): a delete of the version that it checked, and the internal
 * ids that `integration_entity` records.
 */
import { randomUUID } from 'node:crypto';

import { readEntityIds } from '@tayzu/catalog/pipeline';
import { runMigrations, withTenantTransaction } from '@tayzu/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ADMIN_PRINCIPAL, authz } from './__fixtures__/authz-test-helpers.js';
import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  expectCatalogErrorCode,
  randomTenantId,
} from './__fixtures__/blueprint-test-helpers.js';
import { createBlueprintService } from './blueprints.js';
import { createEntityService } from './entities.js';

const pool = connect(databaseUrl()).$client;
const owner = connectAsOwner(databaseUrl()).$client;
const entities = createEntityService({ pool, authz });
const blueprints = createBlueprintService({ pool, authz });

beforeAll(() => runMigrations(owner));
afterAll(async () => {
  await endQuietly(pool);
  await endQuietly(owner);
});

const API = { blueprint: 'service', identifier: 'api' };

/** A tenant with `service` and `library`, and an entity `api` of each. */
async function newTenant() {
  const ctx = {
    tenantId: randomTenantId(),
    actor: { type: 'user', id: 'admin-1' },
    principal: ADMIN_PRINCIPAL,
  };
  for (const blueprint of ['service', 'library']) {
    await blueprints.create(ctx, {
      identifier: blueprint,
      title: { en: blueprint },
      schema: { properties: {}, required: [] },
      relations: {},
    });
    await entities.create(ctx, { blueprint, identifier: 'api', title: 'API' });
  }
  return ctx;
}

async function storedId(tenantId: string, blueprint: string, identifier: string) {
  const { rows } = await owner.query<{ id: string }>(
    `select e.id from catalog_entity e
       join catalog_blueprint b on b.tenant_id = e.tenant_id and b.id = e.blueprint_id
      where e.tenant_id = $1 and b.identifier = $2 and e.identifier = $3`,
    [tenantId, blueprint, identifier],
  );
  return rows[0]?.id;
}

describe('deleting an entity with an expected version', () => {
  it('fails with an old version, and deletes nothing', async () => {
    const ctx = await newTenant();
    const { version } = await entities.get(ctx, API);
    await entities.upsert(ctx, { ...API, title: 'Changed', mode: 'merge' });
    const before = await entities.get(ctx, API);

    await expectCatalogErrorCode(
      entities.delete(ctx, { ...API, expectedVersion: version }),
      'CATALOG_VERSION_CONFLICT',
    );

    expect(await entities.get(ctx, API)).toEqual(before);
  });

  it.each(['the current version', 'no version'])('deletes it with %s', async (given) => {
    const ctx = await newTenant();
    await entities.upsert(ctx, { ...API, title: 'Changed', mode: 'merge' });
    const { version } = await entities.get(ctx, API);

    await entities.delete(ctx, {
      ...API,
      ...(given === 'the current version' && { expectedVersion: version }),
    });

    await expectCatalogErrorCode(entities.get(ctx, API), 'CATALOG_NOT_FOUND');
  });
});

describe('readEntityIds', () => {
  // The owner is not under row-level security, so there only the filter of the query isolates.
  it.each([
    { role: 'tayzu_app', from: pool },
    { role: 'the owner', from: owner },
  ])('gives the ids of the entities of one blueprint and tenant, as $role', async ({ from }) => {
    const [ctx, other] = await Promise.all([newTenant(), newTenant()]);
    const { tenantId } = ctx;
    await entities.create(ctx, { ...API, identifier: 'web', title: 'Web' });
    await entities.create(ctx, { ...API, identifier: 'not-asked', title: 'Not asked' });
    await entities.create(other, { ...API, identifier: 'theirs', title: 'Theirs' });

    const ids = await withTenantTransaction(from, ctx, (client) =>
      readEntityIds(client, {
        tenantId,
        blueprint: 'service',
        identifiers: ['api', 'web', 'theirs', `nobodys-${randomUUID()}`],
      }),
    );

    expect(ids).toEqual(
      new Map([
        ['api', await storedId(tenantId, 'service', 'api')],
        ['web', await storedId(tenantId, 'service', 'web')],
      ]),
    );
  });
});
