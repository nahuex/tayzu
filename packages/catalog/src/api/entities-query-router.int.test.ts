/**
 * `entities.query` through the router (005 task 6.5, design D5): every input field reaches the
 * service, and its answer and its errors come back. Its rules are in
 * `../service/entities-query*.int.test.ts`, and the route is in `./routes.test.ts`.
 *
 * Assumed API: `client.entities.query({ blueprint, query, sort, order, pageSize, cursor, timeZone })`.
 */
import { createRouterClient } from '@orpc/server';
import { runMigrations } from '@tayzu/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { authz } from '../service/__fixtures__/authz-test-helpers.js';
import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  expectCatalogErrorCode,
} from '../service/__fixtures__/blueprint-test-helpers.js';
import { customizationServices } from '../service/__fixtures__/customization-services.js';
import { and, callerOf, rule } from '../service/__fixtures__/entities-query-helpers.js';
import { seedCatalog } from '../persistence/__fixtures__/filter-seed.js';
import { createBlueprintService } from '../service/blueprints.js';
import { createEntityService } from '../service/entities.js';
import { createCatalogRouter } from './router.js';

describe('entities.query through the router (005 task 6.5)', () => {
  const pool = connect(databaseUrl()).$client;
  const owner = connectAsOwner(databaseUrl());
  const client = createRouterClient(
    createCatalogRouter({
      blueprints: createBlueprintService({ pool, authz }),
      entities: createEntityService({ pool, authz }),
      ...customizationServices({ pool, authz }),
    }),
    { context: (raw: Record<string, unknown>) => raw },
  );

  beforeAll(async () => {
    await runMigrations(owner.$client);
  }, 60_000);

  afterAll(async () => {
    await endQuietly(pool);
    await endQuietly(owner.$client);
  }, 60_000);

  async function seeded() {
    const { tenantId } = await seedCatalog(owner, {
      squad: { a: { title: 'Two' }, b: { title: 'One' }, c: { title: 'Three' }, search: {} },
    });
    return { context: { ...callerOf(tenantId) } };
  }

  const input = {
    blueprint: 'squad',
    query: and(rule('$identifier', '!=', 'search')),
    sort: 'title',
    order: 'desc',
    pageSize: 2,
  } as const;

  it('a round trip: each field reaches the service, and the pages come back', async () => {
    const options = await seeded();

    const first = await client.entities.query(input, options);
    expect(first.items.map(({ identifier }) => identifier)).toEqual(['a', 'c']);
    const second = await client.entities.query({ ...input, cursor: first.cursor }, options);
    expect(second.items.map(({ identifier }) => identifier)).toEqual(['b']);
    expect(second.cursor).toBeUndefined();

    expect(await client.entities.query({ blueprint: 'squad' }, options)).toEqual(
      await client.entities.list({ blueprint: 'squad' }, options),
    );
  });

  it('the errors come back with their path', async () => {
    const options = await seeded();
    const refused = async (change: object) => {
      const error = await expectCatalogErrorCode(
        client.entities.query({ ...input, ...change }, options),
        'CATALOG_VALIDATION_FAILED',
      );
      return error.issues?.map(({ path }) => path);
    };

    expect(await refused({ query: and(rule('unknown', '=', 'x')) })).toEqual([
      '/query/rules/0/property',
    ]);
    expect(await refused({ timeZone: 'Mars/Olympus' })).toEqual(['/timeZone']);
    await expectCatalogErrorCode(
      client.entities.query({ ...input, blueprint: 'missing' }, options),
      'CATALOG_NOT_FOUND',
    );
  });
});
