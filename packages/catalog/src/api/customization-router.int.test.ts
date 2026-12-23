/**
 * The ten operations of 047-catalog-ui-customization through the router
 * (tasks 9.1 and 9.2; design D4 to D7; spec catalog-ui-customization), against a real
 * PostgreSQL and the real Cerbos container.
 *
 * The rules of each operation are tested in `../service/*.int.test.ts`. Here: the router
 * hands every input field to the right service, and returns its answer and its errors.
 *
 * Assumed API: `client.layouts.get|set|reset`, `client.views.list|create|get|update|delete`
 * and `client.appearance.get|set`, with the path parameters named `blueprint` and `view`.
 */
import { randomUUID } from 'node:crypto';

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
import type { CatalogContext } from '../domain/context.js';
import { createBlueprintService } from '../service/blueprints.js';
import { createEntityService } from '../service/entities.js';
import { createCatalogRouter } from './router.js';

const LAYOUT = {
  table: {
    columns: [
      { id: 'title', hidden: true },
      { id: 'identifier', hidden: false },
    ],
    sort: { field: 'updatedAt', order: 'desc' as const },
  },
  details: { properties: [{ id: 'property:tier', hidden: true }], hideEmpty: true },
};

/** `LAYOUT` as read: what it does not name comes last, shown. */
const RESOLVED_LAYOUT = {
  table: {
    columns: [
      ...LAYOUT.table.columns,
      { id: 'property:tier', hidden: false },
      { id: 'updatedAt', hidden: false },
    ],
    sort: LAYOUT.table.sort,
  },
  details: LAYOUT.details,
};

const CONFIG = {
  formatVersion: 1 as const,
  columns: [
    { id: 'property:tier', hidden: false },
    { id: 'identifier', hidden: false },
  ],
  sort: { field: 'title', order: 'desc' as const },
  pageSize: 25,
};

const APPEARANCE = {
  displayName: 'Acme',
  icon: 'rocket',
  banner: {
    text: { en: 'Maintenance', es: 'Mantenimiento' },
    level: 'warning' as const,
    endsAt: '2099-01-01T00:00:00Z',
  },
};

type HostContext = CatalogContext & Record<string, unknown>;

function admin(tenantId: string): HostContext {
  return {
    tenantId,
    actor: { type: 'user', id: `u-${randomUUID()}` },
    principal: ADMIN_PRINCIPAL,
  };
}

/** All a caller can see of an error, as plain data to compare. */
async function refusal(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  return promise.then(
    () => ({ code: 'ok' }),
    (error: unknown) => {
      const { name, code, status, message, data } = error as Record<string, unknown>;
      return { name, code, status, message, data };
    },
  );
}

describe('the customization operations through the router (047 tasks 9.1 and 9.2)', () => {
  const pool = connect(databaseUrl()).$client;
  const blueprints = createBlueprintService({ pool, authz });
  const client = createRouterClient(
    createCatalogRouter({
      blueprints,
      entities: createEntityService({ pool, authz }),
      ...customizationServices({ pool, authz }),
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
  async function newAdmin(): Promise<HostContext> {
    const context = admin(randomTenantId());
    await blueprints.create(
      context,
      blueprintInput('service', {
        schema: { properties: { tier: { type: 'string', title: { en: 'Tier' } } }, required: [] },
      }),
    );
    return context;
  }

  function createView(context: HostContext, name: string, visibility: 'personal' | 'shared') {
    return client.views.create(
      { blueprint: 'service', visibility, name, config: CONFIG },
      { context },
    );
  }

  it('layouts.get, layouts.set and layouts.reset', async () => {
    const context = await newAdmin();
    const get = () => client.layouts.get({ blueprint: 'service' }, { context });
    const none = { layout: null, version: null, canUpdate: true };
    expect(await get()).toEqual(none);

    const first = await client.layouts.set({ blueprint: 'service', layout: LAYOUT }, { context });
    expect(first).toEqual({ layout: RESOLVED_LAYOUT, version: 1, canUpdate: true });
    expect(await get()).toEqual(first);

    const second = await client.layouts.set(
      { blueprint: 'service', layout: {}, expectedVersion: 1 },
      { context },
    );
    expect(second.version).toBe(2);

    // Without the version it was based on, the change is refused.
    await expectCatalogErrorCode(
      client.layouts.set({ blueprint: 'service', layout: LAYOUT }, { context }),
      'CATALOG_VERSION_CONFLICT',
    );
    expect(await get()).toEqual(second);

    expect(await client.layouts.reset({ blueprint: 'service' }, { context })).toBeUndefined();
    expect(await get()).toEqual(none);
  });

  it('views.create, views.get, views.list, views.update and views.delete', async () => {
    const context = await newAdmin();
    const personal = await createView(context, 'Mine', 'personal');
    const shared = await createView(context, 'Everyone', 'shared');

    expect(personal).toEqual({
      id: expect.any(String) as string,
      blueprint: 'service',
      visibility: 'personal',
      name: 'Mine',
      config: CONFIG,
      version: 1,
      createdAt: expect.stringMatching(/Z$/) as string,
      updatedAt: expect.stringMatching(/Z$/) as string,
      canUpdate: true,
    });
    expect(shared.visibility).toBe('shared');
    expect(await client.views.get({ view: personal.id }, { context })).toEqual(personal);
    expect(await client.views.list({ blueprint: 'service' }, { context })).toEqual({
      items: [personal, shared],
    });

    const change = {
      view: personal.id,
      name: 'Renamed',
      config: { formatVersion: 1 as const, pageSize: 10 },
      expectedVersion: 1,
    };
    const updated = await client.views.update(change, { context });
    expect(updated).toMatchObject({
      id: personal.id,
      name: 'Renamed',
      config: change.config,
      version: 2,
    });
    await expectCatalogErrorCode(
      client.views.update(change, { context }),
      'CATALOG_VERSION_CONFLICT',
    );

    expect(await client.views.delete({ view: personal.id }, { context })).toBeUndefined();
    expect(await client.views.list({ blueprint: 'service' }, { context })).toEqual({
      items: [shared],
    });
  });

  it('the filter of a view: a round trip, and its errors with their path (005 task 8.2)', async () => {
    const context = await newAdmin();
    const rule = { property: 'tier', operator: '=', value: 'high' };
    const filter = {
      combinator: 'and',
      rules: [
        rule,
        { property: '$team', operator: 'in', value: ['My Teams'] },
        { property: '$updatedAt', operator: 'between', value: { preset: 'lastWeek' } },
      ],
    };
    const input = (name: string, value: unknown) => ({
      blueprint: 'service',
      visibility: 'personal' as const,
      name,
      config: { ...CONFIG, filter: value },
    });

    const view = await client.views.create(input('Mine', filter), { context });
    expect(view.config).toEqual({ ...CONFIG, filter });
    expect(await client.views.get({ view: view.id }, { context })).toEqual(view);
    expect(await client.views.list({ blueprint: 'service' }, { context })).toEqual({
      items: [view],
    });

    const config = { formatVersion: 1 as const, filter: { combinator: 'or', rules: [rule] } };
    const change = { view: view.id, name: 'Mine', config, expectedVersion: 1 };
    const updated = await client.views.update(change, { context });
    expect(updated.config).toEqual(config);
    expect(await client.views.get({ view: view.id }, { context })).toEqual(updated);

    // The operation checks the filter, so its own errors come back.
    for (const [refused, path] of [
      ['tier', '/config/filter'],
      [{ combinator: 'and', rules: [] }, '/config/filter/rules'],
      [
        { combinator: 'and', rules: [{ ...rule, property: 'unknown' }] },
        '/config/filter/rules/0/property',
      ],
    ] as const) {
      const error = await expectCatalogErrorCode(
        client.views.create(input('Other', refused), { context }),
        'CATALOG_VALIDATION_FAILED',
      );
      expect(error.issues?.map((issue) => issue.path)).toEqual([path]);
    }
    const tooMany = { combinator: 'and', rules: Array.from({ length: 51 }, () => rule) };
    const error = await expectCatalogErrorCode(
      client.views.create(input('Other', tooMany), { context }),
      'CATALOG_LIMIT_EXCEEDED',
    );
    expect(error.details).toEqual({ limit: 'filter.maxRules' });
  });

  it('a malformed stored filter comes back as stored, so the view never looks unfiltered', async () => {
    const context = await newAdmin();
    const view = await createView(context, 'Mine', 'personal');
    expect(view.config).not.toHaveProperty('filter');

    const config = { ...CONFIG, filter: 'tier' };
    const ownerPool = connectAsOwner(databaseUrl()).$client;
    try {
      await ownerPool.query('update catalog_saved_view set config = $1 where tenant_id = $2', [
        JSON.stringify(config),
        context.tenantId,
      ]);
    } finally {
      await endQuietly(ownerPool);
    }

    expect(await client.views.get({ view: view.id }, { context })).toEqual({ ...view, config });
    expect(await client.views.list({ blueprint: 'service' }, { context })).toEqual({
      items: [{ ...view, config }],
    });
  });

  it('appearance.get and appearance.set', async () => {
    const context = admin(randomTenantId());
    expect(await client.appearance.get({}, { context })).toEqual({
      version: null,
      canUpdate: true,
    });

    const first = await client.appearance.set(APPEARANCE, { context });
    expect(first).toEqual({ ...APPEARANCE, version: 1, canUpdate: true });
    expect(await client.appearance.get({}, { context })).toEqual(first);

    // The whole appearance is replaced, from the version it was based on.
    const second = await client.appearance.set(
      { displayName: 'Acme 2', expectedVersion: 1 },
      { context },
    );
    expect(second).toEqual({ displayName: 'Acme 2', version: 2, canUpdate: true });
    await expectCatalogErrorCode(
      client.appearance.set(APPEARANCE, { context }),
      'CATALOG_VERSION_CONFLICT',
    );
    expect(await client.appearance.get({}, { context })).toEqual(second);
  });

  it("Another tenant's customization is not found", async () => {
    const t1 = await newAdmin();
    await client.layouts.set({ blueprint: 'service', layout: LAYOUT }, { context: t1 });
    const shared = await createView(t1, 'Everyone', 'shared');
    const appearance = await client.appearance.set(APPEARANCE, { context: t1 });

    // `t2` has no blueprint, and the user is an administrator there.
    const t2 = admin(randomTenantId());
    const layoutCalls = [
      (blueprint: string) => client.layouts.get({ blueprint }, { context: t2 }),
      (blueprint: string) => client.layouts.set({ blueprint, layout: {} }, { context: t2 }),
      (blueprint: string) => client.layouts.reset({ blueprint }, { context: t2 }),
      (blueprint: string) => client.views.list({ blueprint }, { context: t2 }),
      (blueprint: string) =>
        client.views.create(
          { blueprint, visibility: 'shared', name: 'Everyone', config: CONFIG },
          { context: t2 },
        ),
    ];
    const viewCalls = [
      (view: string) => client.views.get({ view }, { context: t2 }),
      (view: string) =>
        client.views.update(
          { view, name: 'Taken', config: CONFIG, expectedVersion: 1 },
          { context: t2 },
        ),
      (view: string) => client.views.delete({ view }, { context: t2 }),
    ];
    for (const [calls, foreign, missing] of [
      [layoutCalls, 'service', 'missing'],
      [viewCalls, shared.id, randomUUID()],
    ] as const) {
      for (const call of calls) {
        const expected = await refusal(call(missing));
        expect(expected).toMatchObject({ code: 'CATALOG_NOT_FOUND', status: 404 });
        expect(await refusal(call(foreign))).toEqual(expected);
      }
    }
    expect(await client.appearance.get({}, { context: t2 })).toEqual({
      version: null,
      canUpdate: true,
    });

    // The same blueprint identifier in `t2` has no layout and no view of `t1`.
    await blueprints.create(t2, blueprintInput('service'));
    expect(await client.layouts.get({ blueprint: 'service' }, { context: t2 })).toMatchObject({
      layout: null,
      version: null,
    });
    expect(await client.views.list({ blueprint: 'service' }, { context: t2 })).toEqual({
      items: [],
    });
    await client.appearance.set({ displayName: 'Other' }, { context: t2 });

    // Nothing of `t1` changed.
    expect(await client.layouts.get({ blueprint: 'service' }, { context: t1 })).toEqual({
      layout: RESOLVED_LAYOUT,
      version: 1,
      canUpdate: true,
    });
    expect(await client.views.get({ view: shared.id }, { context: t1 })).toEqual(shared);
    expect(await client.appearance.get({}, { context: t1 })).toEqual(appearance);
  });
});
