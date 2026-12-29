/**
 * The permissions of a blueprint through the router (014 task 2.3; design D5), against a real
 * PostgreSQL and the real Cerbos.
 *
 * The rules are tested in `../service/blueprint-permissions.int.test.ts`. Here: the routes, that
 * the change is marked as high risk, so that it asks for a recent second factor, and that the
 * router hands every field to the service and returns its answer and its errors.
 */
import { createRouterClient } from '@orpc/server';
import { runMigrations } from '@tayzu/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ADMIN_PRINCIPAL, authz } from '../service/__fixtures__/authz-test-helpers.js';
import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  expectCatalogErrorCode,
  randomTenantId,
} from '../service/__fixtures__/blueprint-test-helpers.js';
import { customizationServices } from '../service/__fixtures__/customization-services.js';
import { blueprintInput } from '../service/__fixtures__/entity-a-test-helpers.js';
import { createBlueprintPermissionsService } from '../service/blueprint-permissions.js';
import { createBlueprintService } from '../service/blueprints.js';
import { createEntityService } from '../service/entities.js';
import { bootstrapSystemBlueprints } from '../service/system-blueprints.js';
import { catalogContract, generateOpenApiDocument } from './contract.js';
import { createCatalogRouter } from './router.js';

const PATH = '/v1/blueprints/{blueprint}/permissions';
const PERSON = 'person@example.test';
const NOTHING_UNKNOWN = { teams: [], users: [], properties: [], relations: [] };

const PERMISSIONS = {
  entities: {
    register: { roles: ['member'] },
    updateProperties: { tier: { ownedByTeam: true } },
  },
};

const admin = (tenantId: string): Record<string, unknown> => ({
  tenantId,
  actor: { type: 'user', id: 'user-1' },
  principal: ADMIN_PRINCIPAL,
});

describe('the permissions of a blueprint through the router (014 task 2.3)', () => {
  const pool = connect(databaseUrl()).$client;
  const blueprints = createBlueprintService({ pool, authz });
  const client = createRouterClient(
    createCatalogRouter({
      blueprints,
      entities: createEntityService({ pool, authz }),
      ...customizationServices({ pool, authz }),
      blueprintPermissions: createBlueprintPermissionsService({
        pool,
        authz,
        readCaller: (_ctx: { readonly tenantId: string }, identifier: string) =>
          Promise.resolve(
            identifier === PERSON
              ? { isActive: true, ids: ['person-1'], principal: { roles: ['member'] } }
              : undefined,
          ),
      }),
    }),
    { context: (raw: Record<string, unknown>) => raw },
  );

  beforeAll(async () => {
    const ownerDb = connectAsOwner(databaseUrl());
    await runMigrations(ownerDb.$client);
    await endQuietly(ownerDb.$client);
  }, 60_000);

  afterAll(async () => {
    await endQuietly(pool);
  }, 60_000);

  /** An administrator of a new tenant that has the blueprint `service`. */
  async function newAdmin(): Promise<Record<string, unknown>> {
    const context = admin(randomTenantId());
    await blueprints.create(
      context,
      blueprintInput('service', {
        schema: { properties: { tier: { type: 'string', title: { en: 'Tier' } } }, required: [] },
      }),
    );
    return context;
  }

  it('GET and PUT of the same path, and only the PUT is high risk', async () => {
    const { paths } = (await generateOpenApiDocument(catalogContract)) as {
      paths?: Record<string, Record<string, Record<string, unknown>>>;
    };
    expect(Object.keys(paths?.[PATH] ?? {}).sort()).toEqual(['get', 'put']);
    expect(paths?.[PATH]?.['put']?.['x-tayzu-risk']).toBe('high');
    expect(paths?.[PATH]?.['get']).not.toHaveProperty('x-tayzu-risk');
  });

  it('blueprintPermissions.get and blueprintPermissions.set', async () => {
    const context = await newAdmin();
    const get = () => client.blueprintPermissions.get({ blueprint: 'service' }, { context });
    expect(await get()).toEqual({ permissions: null, version: null, unknown: NOTHING_UNKNOWN });

    const first = await client.blueprintPermissions.set(
      { blueprint: 'service', permissions: PERMISSIONS },
      { context },
    );
    expect(first).toEqual({ permissions: PERMISSIONS, version: 1, unknown: NOTHING_UNKNOWN });
    expect(await get()).toEqual(first);

    const change = { blueprint: 'service', permissions: { entities: {} }, expectedVersion: 1 };
    const second = await client.blueprintPermissions.set(change, { context });
    expect(second).toEqual({
      permissions: { entities: {} },
      version: 2,
      unknown: NOTHING_UNKNOWN,
    });
    await expectCatalogErrorCode(
      client.blueprintPermissions.set(change, { context }),
      'CATALOG_VERSION_CONFLICT',
    );
    expect(await get()).toEqual(second);
  });

  it('blueprintPermissions.get says that nobody can read them (task 6.3)', async () => {
    const context = await newAdmin();
    await client.blueprintPermissions.set(
      { blueprint: 'service', permissions: PERMISSIONS },
      { context },
    );
    const owner = connectAsOwner(databaseUrl()).$client;
    try {
      await owner.query(
        `update catalog_blueprint_permissions
            set permissions = '{"entities":{"update":{"teams":"x"}}}' where tenant_id = $1`,
        [context['tenantId']],
      );
    } finally {
      await endQuietly(owner);
    }
    expect(await client.blueprintPermissions.get({ blueprint: 'service' }, { context })).toEqual({
      permissions: null,
      version: 1,
      unknown: NOTHING_UNKNOWN,
      isUnreadable: true,
    });
  });

  it('blueprintPermissions.explain is a POST, and it is not high risk (task 4.1)', async () => {
    const { paths } = (await generateOpenApiDocument(catalogContract)) as {
      paths?: Record<string, Record<string, Record<string, unknown>>>;
    };
    const route = paths?.[`${PATH}/explain`];
    expect(Object.keys(route ?? {})).toEqual(['post']);
    expect(route?.['post']).not.toHaveProperty('x-tayzu-risk');
  });

  it('blueprintPermissions.explain hands every field, and returns the answer and the errors', async () => {
    const context = await newAdmin();
    const { tenantId } = context;
    await bootstrapSystemBlueprints({ pool, authz }, String(tenantId));
    const entities = createEntityService({ pool, authz });
    await entities.create(
      { ...context, actor: { type: 'system', id: 'seed' } },
      {
        blueprint: '_user',
        identifier: PERSON,
        title: 'A person',
        spec: { properties: { status: 'Active', accountKind: 'standard' } },
      },
    );
    await entities.create(
      { ...context, actor: { type: 'user', id: 'person-1' } },
      { blueprint: 'service', identifier: 'api', title: 'Api' },
    );
    const explain = (question: Record<string, unknown>) =>
      client.blueprintPermissions.explain(
        { blueprint: 'service', person: PERSON, ...question },
        { context },
      );
    const general = { allowed: true, reason: 'general' };

    expect(await explain({ entity: 'api' })).toEqual({
      isActive: true,
      actions: {
        register: general,
        update: general,
        unregister: { allowed: true, reason: 'creator' },
      },
      properties: [],
      relations: [],
    });
    expect(await explain({ permissions: PERMISSIONS })).toEqual({
      isActive: true,
      actions: {
        register: { allowed: true, reason: 'member_role' },
        update: general,
        unregister: { allowed: false, reason: 'general' },
      },
      properties: [{ name: 'tier', allowed: false, reason: 'not_listed' }],
      relations: [],
    });
    expect(await explain({ permissions: null })).toMatchObject({ properties: [] });

    await expectCatalogErrorCode(explain({ person: 'ghost@example.test' }), 'CATALOG_NOT_FOUND');
    const error = await expectCatalogErrorCode(
      explain({ permissions: { entities: { ghost: {} } } }),
      'CATALOG_VALIDATION_FAILED',
    );
    expect(error.issues?.map((issue) => issue.path)).toEqual(['/permissions/entities']);
  });

  it.each([
    ['at the top', { entities: {}, ghost: 1 }, ''],
    ['of an action', { entities: { ghost: {} } }, '/entities'],
    ['of a list', { entities: { register: { ghost: [] } } }, '/entities/register'],
  ])('the parser refuses an unknown key %s, with its path', async (_where, permissions, path) => {
    const context = await newAdmin();
    const error = await expectCatalogErrorCode(
      client.blueprintPermissions.set({ blueprint: 'service', permissions }, { context }),
      'CATALOG_VALIDATION_FAILED',
    );
    expect(error.issues?.map((issue) => issue.path)).toEqual([path]);
  });

  it('a blueprint of another organization is not found', async () => {
    await newAdmin();
    const context = admin(randomTenantId());
    for (const asking of [
      () => client.blueprintPermissions.get({ blueprint: 'service' }, { context }),
      () =>
        client.blueprintPermissions.set(
          { blueprint: 'service', permissions: { entities: {} } },
          { context },
        ),
    ]) {
      await expectCatalogErrorCode(asking(), 'CATALOG_NOT_FOUND');
    }
  });
});
