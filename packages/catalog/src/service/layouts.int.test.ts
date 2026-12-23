/**
 * Integration tests for tasks 6.3, 6.4 and 6.5 of 047-catalog-ui-customization
 * (design D4, D7, D9, Q12; spec `catalog-ui-customization`, "Each blueprint has
 * one page layout" and "Customization follows the same path and isolation as the
 * catalog"), against PostgreSQL and the real Cerbos with the repo's `policies/`:
 *
 * > - **A moderator sets the layout**: GIVEN a `member` whose `moderatedBlueprints`
 * >   includes `service` WHEN they save a layout for `service` THEN it is stored,
 * >   and every user of the tenant sees it
 * > - **A member cannot set the layout**: GIVEN a `member` who does not moderate
 * >   `service` WHEN they save a layout for `service` THEN it fails with
 * >   `AUTH_FORBIDDEN`
 * > - **Two writes from the same version**: WHEN two administrators save a layout
 * >   based on the same version THEN the second one fails with
 * >   `CATALOG_VERSION_CONFLICT` and the first one stays
 * > - **A property removed from the blueprint**: GIVEN a layout that names a
 * >   property the blueprint no longer has WHEN the layout is read THEN that
 * >   property is left out, and a property the layout does not know comes last and
 * >   is shown
 * > - **Another tenant's customization is not found**: each answer is the one for
 * >   something that does not exist
 */
import { type CerbosClient } from '@tayzu/authz';
import { runMigrations } from '@tayzu/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Import order is load-bearing: the harness must register before any module
// that creates instruments at import time (see pipeline.int.test.ts).
import { registration, type TelemetryTestHarness } from './__fixtures__/registered-harness.js';
import { ADMIN_PRINCIPAL, authz } from './__fixtures__/authz-test-helpers.js';
import {
  blueprintRowId,
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  expectCatalogErrorCode,
  randomTenantId,
  selectChangeEvents,
  type TestDb,
} from './__fixtures__/blueprint-test-helpers.js';
import {
  finishedLogRecords,
  onlySpan,
  sumDataPoints,
} from './__fixtures__/telemetry-assertions.js';
import type { CatalogContext } from '../domain/context.js';
import type { CatalogLayout, ResolvedLayout } from '../domain/layout.js';
import {
  createBlueprintService,
  type BlueprintService,
  type CreateBlueprintInput,
} from './blueprints.js';
import { createLayoutService, type LayoutService } from './layouts.js';
import { bootstrapSystemBlueprints } from './system-blueprints.js';

const DENIED_EVENT = 'catalog.security.authz_denied';
const AUDIT_EVENT = 'catalog.audit.mutation';

const text = (title: string) => ({ type: 'string', title: { en: title } });

const SERVICE: CreateBlueprintInput = {
  identifier: 'service',
  title: { en: 'Service' },
  schema: { properties: { tier: text('Tier'), language: text('Language') }, required: [] },
  statusSchema: { properties: { health: text('Health') }, required: [] },
  relations: { depends_on: { title: { en: 'Depends on' }, target: 'service' } },
};

const LAYOUT: CatalogLayout = {
  table: {
    columns: [
      { id: 'title', hidden: false },
      { id: 'property:tier', hidden: true },
      { id: 'identifier', hidden: false },
    ],
    sort: { field: 'updatedAt', order: 'desc' },
  },
  details: {
    properties: [
      { id: 'status:health', hidden: true },
      { id: 'property:language', hidden: false },
    ],
    hideEmpty: true,
  },
};

/** `LAYOUT` as read: what it does not name goes last, shown. */
const RESOLVED: ResolvedLayout = {
  table: {
    columns: [
      { id: 'title', hidden: false },
      { id: 'property:tier', hidden: true },
      { id: 'identifier', hidden: false },
      { id: 'property:language', hidden: false },
      { id: 'relation:depends_on', hidden: false },
      { id: 'updatedAt', hidden: false },
    ],
    sort: { field: 'updatedAt', order: 'desc' },
  },
  details: {
    properties: [
      { id: 'status:health', hidden: true },
      { id: 'property:language', hidden: false },
      { id: 'property:tier', hidden: false },
    ],
    hideEmpty: true,
  },
};

/** A layout that differs from the others by its sort only. */
function sortedBy(field: string): CatalogLayout {
  return { table: { sort: { field, order: 'asc' } } };
}

function as(
  tenantId: string,
  id: string,
  principal: NonNullable<CatalogContext['principal']>,
): CatalogContext {
  return { tenantId, actor: { type: 'user', id }, principal };
}
const admin = (tenantId: string, id = 'admin-1') => as(tenantId, id, ADMIN_PRINCIPAL);
const member = (tenantId: string) => as(tenantId, 'member-1', { roles: ['member'] });
const moderator = (tenantId: string, blueprint: string) =>
  as(tenantId, 'moderator-1', { roles: ['member'], moderatedBlueprints: [blueprint] });

/** `'ok'` on success, otherwise the thrown value's `code`, whatever its class. */
async function outcome(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => 'ok',
    (error: unknown) => (error as { code?: unknown }).code ?? error,
  );
}

/** Input the types do not allow, as an untrusted caller could send it. */
const untrusted = (input: unknown) => input as never;

function registeredHarness(): TelemetryTestHarness {
  if ('error' in registration) {
    throw new Error(`harness registration failed: ${String(registration.error)}`, {
      cause: registration.error,
    });
  }
  return registration.harness;
}

/** The real client; `requests` holds what Cerbos, and so its decision log, received. */
function recordingAuthz(requests: unknown[]): CerbosClient {
  return new Proxy(authz, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      const method = value as (...args: unknown[]) => unknown;
      return (...args: unknown[]) => {
        requests.push(...args);
        return method.apply(target, args);
      };
    },
  });
}

describe('Each blueprint has one page layout (047 tasks 6.3-6.5; design D4)', () => {
  const harness = registeredHarness();
  const cerbosRequests: unknown[] = [];
  let owner: TestDb;
  let pool: TestDb['$client'];
  let blueprints: BlueprintService;
  let layouts: LayoutService;

  beforeAll(async () => {
    owner = connectAsOwner(databaseUrl());
    await runMigrations(owner.$client);
    pool = connect(databaseUrl()).$client;
    blueprints = createBlueprintService({ pool, authz });
    layouts = createLayoutService({ pool, authz: recordingAuthz(cerbosRequests) });
  }, 60_000);

  afterAll(async () => {
    await endQuietly(pool);
    await endQuietly(owner.$client);
  }, 60_000);

  /** A fresh tenant with the `service` blueprint; the telemetry of the setup is dropped. */
  async function newTenant(): Promise<string> {
    const tenantId = randomTenantId();
    await blueprints.create(admin(tenantId), SERVICE);
    await harness.reset();
    return tenantId;
  }

  beforeEach(async () => {
    await harness.reset();
    cerbosRequests.length = 0;
  });

  function logsOf(tenantId: string, eventName: string) {
    return finishedLogRecords(harness.logExporter, eventName)
      .map((record) => record.attributes)
      .filter((attributes) => attributes['tayzu.tenant.id'] === tenantId);
  }

  function denyDecisions(tenantId: string) {
    return sumDataPoints(harness.metricExporter, 'tayzu.authz.decisions').filter(
      ({ attributes }) =>
        attributes['tayzu.tenant.id'] === tenantId && attributes['tayzu.authz.decision'] === 'deny',
    );
  }

  async function storedRows(tenantId: string): Promise<Record<string, unknown>[]> {
    const result = await owner.execute(sql`
      select layout, version, updated_by_type, updated_by_id
      from catalog_blueprint_layout where tenant_id = ${tenantId}
    `);
    return result.rows;
  }

  describe('layouts.get (task 6.3)', () => {
    it('answers null for a blueprint with no layout', async () => {
      const tenantId = await newTenant();
      expect(await layouts.get(admin(tenantId), { blueprint: 'service' })).toEqual({
        layout: null,
        version: null,
        canUpdate: true,
      });
    });

    it('answers the resolved layout and its version when there is one', async () => {
      const tenantId = await newTenant();
      await layouts.set(admin(tenantId), { blueprint: 'service', layout: LAYOUT });
      expect(await layouts.get(admin(tenantId), { blueprint: 'service' })).toEqual({
        layout: RESOLVED,
        version: 1,
        canUpdate: true,
      });
    });

    it.each([
      { who: 'an administrator', context: admin, canUpdate: true },
      {
        who: 'a moderator of the blueprint',
        context: (tenantId: string) => moderator(tenantId, 'service'),
        canUpdate: true,
      },
      {
        who: 'a moderator of another blueprint',
        context: (tenantId: string) => moderator(tenantId, 'deployment'),
        canUpdate: false,
      },
      { who: 'a member', context: member, canUpdate: false },
    ])(
      'tells $who that canUpdate is $canUpdate, and records no denial',
      async ({ context, canUpdate }) => {
        const tenantId = await newTenant();

        // Without a layout, and with one.
        const none = await layouts.get(context(tenantId), { blueprint: 'service' });
        expect(none).toEqual({ layout: null, version: null, canUpdate });
        await layouts.set(admin(tenantId), { blueprint: 'service', layout: LAYOUT });
        const stored = await layouts.get(context(tenantId), { blueprint: 'service' });
        expect(stored).toEqual({ layout: RESOLVED, version: 1, canUpdate });

        await harness.forceFlush();
        expect(logsOf(tenantId, DENIED_EVENT)).toEqual([]);
        expect(denyDecisions(tenantId)).toEqual([]);
      },
    );

    it('answers CATALOG_NOT_FOUND for a blueprint that does not exist', async () => {
      const tenantId = await newTenant();
      for (const context of [admin(tenantId), member(tenantId)]) {
        await expectCatalogErrorCode(
          layouts.get(context, { blueprint: 'missing' }),
          'CATALOG_NOT_FOUND',
        );
      }
    });

    it('A property removed from the blueprint', async () => {
      const tenantId = await newTenant();
      await layouts.set(admin(tenantId), { blueprint: 'service', layout: LAYOUT });
      const before = await storedRows(tenantId);

      await blueprints.update(admin(tenantId), {
        ...SERVICE,
        schema: { properties: { url: text('URL'), language: text('Language') }, required: [] },
      });

      const read = await layouts.get(member(tenantId), { blueprint: 'service' });
      expect(read.layout).toEqual({
        table: {
          columns: [
            { id: 'title', hidden: false },
            { id: 'identifier', hidden: false },
            { id: 'property:url', hidden: false },
            { id: 'property:language', hidden: false },
            { id: 'relation:depends_on', hidden: false },
            { id: 'updatedAt', hidden: false },
          ],
          sort: { field: 'updatedAt', order: 'desc' },
        },
        details: {
          properties: [
            { id: 'status:health', hidden: true },
            { id: 'property:language', hidden: false },
            { id: 'property:url', hidden: false },
          ],
          hideEmpty: true,
        },
      });
      expect(read.version, 'a blueprint update never rewrites a layout').toBe(1);
      expect(await storedRows(tenantId)).toEqual(before);
    });
  });

  describe('layouts.set (task 6.4)', () => {
    it('A moderator sets the layout', async () => {
      const tenantId = await newTenant();
      const written = await layouts.set(moderator(tenantId, 'service'), {
        blueprint: 'service',
        layout: LAYOUT,
      });
      expect(written).toEqual({ layout: RESOLVED, version: 1, canUpdate: true });

      // THEN it is stored, and every user of the tenant sees it.
      expect(await storedRows(tenantId)).toEqual([
        { layout: LAYOUT, version: 1, updated_by_type: 'user', updated_by_id: 'moderator-1' },
      ]);
      for (const context of [admin(tenantId), member(tenantId), moderator(tenantId, 'service')]) {
        const read = await layouts.get(context, { blueprint: 'service' });
        expect(read).toMatchObject({ layout: RESOLVED, version: 1 });
      }
    });

    it.each([
      { who: 'a member who moderates nothing', context: member },
      {
        who: 'a moderator of another blueprint',
        context: (tenantId: string) => moderator(tenantId, 'deployment'),
      },
    ])('A member cannot set the layout: $who', async ({ context }) => {
      const tenantId = await newTenant();
      const first = await outcome(
        layouts.set(context(tenantId), { blueprint: 'service', layout: LAYOUT }),
      );
      expect(first).toBe('AUTH_FORBIDDEN');
      expect(await storedRows(tenantId), 'nothing is stored').toEqual([]);

      // Nor over a layout that exists, with the right version.
      await layouts.set(admin(tenantId), { blueprint: 'service', layout: LAYOUT });
      const before = await storedRows(tenantId);
      await harness.reset();
      const second = await outcome(
        layouts.set(context(tenantId), {
          blueprint: 'service',
          layout: sortedBy('title'),
          expectedVersion: 1,
        }),
      );
      expect(second).toBe('AUTH_FORBIDDEN');
      expect(await storedRows(tenantId), 'nothing changed').toEqual(before);

      await harness.forceFlush();
      const denied = logsOf(tenantId, DENIED_EVENT);
      expect(denied).toHaveLength(1);
      expect(denied[0]).toMatchObject({
        'tayzu.authz.resource.kind': 'blueprint_layout',
        'tayzu.authz.action': 'update',
      });
      expect(logsOf(tenantId, AUDIT_EVENT)).toEqual([]);
    });

    it('replaces the layout and increases the version', async () => {
      const tenantId = await newTenant();
      await layouts.set(admin(tenantId), { blueprint: 'service', layout: LAYOUT });
      const written = await layouts.set(admin(tenantId, 'admin-2'), {
        blueprint: 'service',
        layout: sortedBy('title'),
        expectedVersion: 1,
      });
      expect(written.version).toBe(2);
      expect(written.layout?.table.sort).toEqual({ field: 'title', order: 'asc' });
      expect(written.layout?.details.hideEmpty, 'nothing of the first one is left').toBe(false);
      expect(await storedRows(tenantId)).toEqual([
        {
          layout: sortedBy('title'),
          version: 2,
          updated_by_type: 'user',
          updated_by_id: 'admin-2',
        },
      ]);
    });

    it('Two writes from the same version', async () => {
      const tenantId = await newTenant();
      await layouts.set(admin(tenantId), { blueprint: 'service', layout: LAYOUT });

      await layouts.set(admin(tenantId, 'admin-1'), {
        blueprint: 'service',
        layout: sortedBy('title'),
        expectedVersion: 1,
      });
      await expectCatalogErrorCode(
        layouts.set(admin(tenantId, 'admin-2'), {
          blueprint: 'service',
          layout: sortedBy('identifier'),
          expectedVersion: 1,
        }),
        'CATALOG_VERSION_CONFLICT',
      );

      // AND the first one stays.
      const read = await layouts.get(admin(tenantId), { blueprint: 'service' });
      expect(read.version).toBe(2);
      expect(read.layout?.table.sort?.field).toBe('title');
    });

    it('Two writes from the same version, at the same time', async () => {
      const tenantId = await newTenant();
      await layouts.set(admin(tenantId), { blueprint: 'service', layout: LAYOUT });

      const fields = ['title', 'identifier'] as const;
      const outcomes = await Promise.all(
        fields.map((field) =>
          outcome(
            layouts.set(admin(tenantId), {
              blueprint: 'service',
              layout: sortedBy(field),
              expectedVersion: 1,
            }),
          ),
        ),
      );
      expect([...outcomes].sort()).toEqual(['CATALOG_VERSION_CONFLICT', 'ok']);

      const read = await layouts.get(admin(tenantId), { blueprint: 'service' });
      expect(read.version).toBe(2);
      expect(read.layout?.table.sort?.field).toBe(fields[outcomes.indexOf('ok')]);
    });

    it('Two first writes at the same time: one succeeds, the other is a version conflict', async () => {
      const tenantId = await newTenant();
      const fields = ['title', 'identifier'] as const;
      const outcomes = await Promise.all(
        fields.map((field) =>
          outcome(layouts.set(admin(tenantId), { blueprint: 'service', layout: sortedBy(field) })),
        ),
      );
      expect([...outcomes].sort()).toEqual(['CATALOG_VERSION_CONFLICT', 'ok']);

      const read = await layouts.get(admin(tenantId), { blueprint: 'service' });
      expect(read.version).toBe(1);
      expect(read.layout?.table.sort?.field).toBe(fields[outcomes.indexOf('ok')]);
    });

    it('A first write that waits for another first write is a version conflict, not an internal error', async () => {
      const tenantId = await newTenant();
      const blueprintId = await blueprintRowId(owner, tenantId, 'service');

      // Another first write has inserted its row and has not committed yet, so the
      // operation cannot see it and meets it only at its own insert.
      const other = await owner.$client.connect();
      try {
        await other.query('BEGIN');
        const { rows } = await other.query<{ pid: number }>('select pg_backend_pid() as pid');
        await other.query(
          `insert into catalog_blueprint_layout
             (tenant_id, blueprint_id, layout, version, updated_at, updated_by_type, updated_by_id)
           values ($1, $2, $3, 1, now(), 'user', 'other-admin')`,
          [tenantId, blueprintId, JSON.stringify(sortedBy('title'))],
        );
        const pending = outcome(
          layouts.set(admin(tenantId), { blueprint: 'service', layout: LAYOUT }),
        );
        await vi.waitFor(
          async () => {
            const blocked = await owner.execute(sql`
              select pid from pg_stat_activity where ${rows[0]?.pid}::int = any(pg_blocking_pids(pid))
            `);
            expect(blocked.rows).toHaveLength(1);
          },
          { timeout: 4_000, interval: 25 },
        );
        await other.query('COMMIT');
        expect(await pending).toBe('CATALOG_VERSION_CONFLICT');
      } finally {
        await other.query('ROLLBACK');
        other.release();
      }
      expect(await storedRows(tenantId)).toMatchObject([
        { version: 1, updated_by_id: 'other-admin' },
      ]);
    });

    it('A first write is a version conflict when a layout exists', async () => {
      const tenantId = await newTenant();
      await layouts.set(admin(tenantId), { blueprint: 'service', layout: LAYOUT });
      const before = await storedRows(tenantId);
      await expectCatalogErrorCode(
        layouts.set(admin(tenantId), { blueprint: 'service', layout: sortedBy('title') }),
        'CATALOG_VERSION_CONFLICT',
      );
      expect(await storedRows(tenantId)).toEqual(before);
    });

    it('A version for a layout that does not exist is a version conflict', async () => {
      const tenantId = await newTenant();
      await expectCatalogErrorCode(
        layouts.set(admin(tenantId), {
          blueprint: 'service',
          layout: LAYOUT,
          expectedVersion: 1,
        }),
        'CATALOG_VERSION_CONFLICT',
      );
      expect(await storedRows(tenantId)).toEqual([]);
    });

    it.each([
      {
        what: 'a column',
        layout: { table: { columns: [{ id: 'property:nope', hidden: false }] } },
      },
      {
        what: 'a property of the details',
        layout: { details: { properties: [{ id: 'status:nope', hidden: false }] } },
      },
      { what: 'a sort field', layout: sortedBy('property:tier') },
    ] satisfies { what: string; layout: CatalogLayout }[])(
      'refuses $what the blueprint does not have',
      async ({ layout }) => {
        const tenantId = await newTenant();
        await expectCatalogErrorCode(
          layouts.set(admin(tenantId), { blueprint: 'service', layout }),
          'CATALOG_VALIDATION_FAILED',
        );
        expect(await storedRows(tenantId)).toEqual([]);
      },
    );

    it.each([
      { what: 'no layout', layout: undefined, code: 'CATALOG_VALIDATION_FAILED' },
      { what: 'an unknown key', layout: { widgets: [] }, code: 'CATALOG_VALIDATION_FAILED' },
      {
        what: 'an unsafe key',
        layout: JSON.parse('{"table":{"__proto__":{}}}') as unknown,
        code: 'CATALOG_VALIDATION_FAILED',
      },
      {
        what: 'a hidden identifier',
        layout: { table: { columns: [{ id: 'identifier', hidden: true }] } },
        code: 'CATALOG_VALIDATION_FAILED',
      },
      {
        what: '257 columns',
        layout: {
          table: {
            columns: Array.from({ length: 257 }, (_, index) => ({
              id: `property:p${String(index)}`,
              hidden: false,
            })),
          },
        },
        code: 'CATALOG_LIMIT_EXCEEDED',
      },
      {
        what: 'more than 64 KiB',
        layout: { table: { columns: [{ id: 'x'.repeat(64 * 1024), hidden: false }] } },
        code: 'CATALOG_LIMIT_EXCEEDED',
      },
    ] as const)('refuses $what before Cerbos and the database', async ({ layout, code }) => {
      const connections = vi.spyOn(pool, 'connect');
      try {
        await expectCatalogErrorCode(
          layouts.set(admin(randomTenantId()), untrusted({ blueprint: 'service', layout })),
          code,
        );
        expect(cerbosRequests).toEqual([]);
        expect(connections).not.toHaveBeenCalled();
      } finally {
        connections.mockRestore();
      }
    });

    it('answers CATALOG_NOT_FOUND for a blueprint that does not exist', async () => {
      const tenantId = await newTenant();
      for (const context of [admin(tenantId), moderator(tenantId, 'missing')]) {
        await expectCatalogErrorCode(
          layouts.set(context, { blueprint: 'missing', layout: sortedBy('title') }),
          'CATALOG_NOT_FOUND',
        );
      }
    });

    it('emits the audit event of each write, and no change event', async () => {
      const tenantId = await newTenant();
      await layouts.set(admin(tenantId), { blueprint: 'service', layout: LAYOUT });
      await layouts.set(moderator(tenantId, 'service'), {
        blueprint: 'service',
        layout: sortedBy('title'),
        expectedVersion: 1,
      });
      await outcome(layouts.set(admin(tenantId), { blueprint: 'service', layout: LAYOUT }));

      await harness.forceFlush();
      const common = {
        'tayzu.tenant.id': tenantId,
        'tayzu.actor.type': 'user',
        'tayzu.catalog.resource.kind': 'layout',
        'tayzu.catalog.resource.identifier': 'service',
        'tayzu.catalog.blueprint.identifier': 'service',
      };
      // Exactly these attributes: nothing of the layout, and no change-event sequence.
      expect(logsOf(tenantId, AUDIT_EVENT)).toEqual([
        {
          ...common,
          'tayzu.actor.id': 'admin-1',
          'tayzu.catalog.mutation': 'created',
          'tayzu.catalog.version': 1,
        },
        {
          ...common,
          'tayzu.actor.id': 'moderator-1',
          'tayzu.catalog.mutation': 'updated',
          'tayzu.catalog.version': 2,
        },
      ]);
      const changes = await selectChangeEvents(owner, tenantId, 'service');
      expect(changes.map(({ action, resource_kind }) => [action, resource_kind])).toEqual([
        ['created', 'blueprint'],
      ]);
    });
  });

  describe('layouts.reset (task 6.5)', () => {
    it.each([
      { who: 'an administrator', context: admin },
      {
        who: 'a moderator of the blueprint',
        context: (tenantId: string) => moderator(tenantId, 'service'),
      },
    ])('$who resets the layout: the next read has none, and it is audited', async ({ context }) => {
      const tenantId = await newTenant();
      await layouts.set(admin(tenantId), { blueprint: 'service', layout: LAYOUT });
      await layouts.set(admin(tenantId), {
        blueprint: 'service',
        layout: LAYOUT,
        expectedVersion: 1,
      });
      await harness.reset();

      const caller = context(tenantId);
      await layouts.reset(caller, { blueprint: 'service' });

      expect(await layouts.get(member(tenantId), { blueprint: 'service' })).toEqual({
        layout: null,
        version: null,
        canUpdate: false,
      });
      expect(await storedRows(tenantId)).toEqual([]);

      await harness.forceFlush();
      expect(logsOf(tenantId, AUDIT_EVENT)).toEqual([
        {
          'tayzu.tenant.id': tenantId,
          'tayzu.actor.type': 'user',
          'tayzu.actor.id': caller.actor.id,
          'tayzu.catalog.mutation': 'deleted',
          'tayzu.catalog.resource.kind': 'layout',
          'tayzu.catalog.resource.identifier': 'service',
          'tayzu.catalog.blueprint.identifier': 'service',
          // The version that was removed, as for a deleted blueprint.
          'tayzu.catalog.version': 2,
        },
      ]);

      // A layout written after it is a first one again.
      await expectCatalogErrorCode(
        layouts.set(admin(tenantId), { blueprint: 'service', layout: LAYOUT, expectedVersion: 2 }),
        'CATALOG_VERSION_CONFLICT',
      );
      const again = await layouts.set(admin(tenantId), { blueprint: 'service', layout: LAYOUT });
      expect(again.version).toBe(1);
    });

    it('succeeds with no layout, changes nothing and emits no audit event', async () => {
      const tenantId = await newTenant();
      expect(await outcome(layouts.reset(admin(tenantId), { blueprint: 'service' }))).toBe('ok');
      expect(await storedRows(tenantId)).toEqual([]);
      await harness.forceFlush();
      expect(logsOf(tenantId, AUDIT_EVENT)).toEqual([]);
    });

    it('is refused to a member, who changes nothing', async () => {
      const tenantId = await newTenant();
      await layouts.set(admin(tenantId), { blueprint: 'service', layout: LAYOUT });
      const before = await storedRows(tenantId);
      await harness.reset();

      expect(await outcome(layouts.reset(member(tenantId), { blueprint: 'service' }))).toBe(
        'AUTH_FORBIDDEN',
      );
      expect(await storedRows(tenantId)).toEqual(before);
      await harness.forceFlush();
      expect(logsOf(tenantId, DENIED_EVENT)).toMatchObject([
        { 'tayzu.authz.resource.kind': 'blueprint_layout', 'tayzu.authz.action': 'delete' },
      ]);
      expect(logsOf(tenantId, AUDIT_EVENT)).toEqual([]);
    });

    it('answers CATALOG_NOT_FOUND for a blueprint that does not exist', async () => {
      const tenantId = await newTenant();
      await expectCatalogErrorCode(
        layouts.reset(admin(tenantId), { blueprint: 'missing' }),
        'CATALOG_NOT_FOUND',
      );
    });
  });

  it('The layout of _user follows the same rule (Q12)', async () => {
    const tenantId = randomTenantId();
    await bootstrapSystemBlueprints({ pool, authz }, tenantId);
    const layout: CatalogLayout = {
      table: { columns: [{ id: 'property:contactEmail', hidden: true }] },
    };
    const userModerator = moderator(tenantId, '_user');

    const written = await layouts.set(admin(tenantId), { blueprint: '_user', layout });
    expect(written.version).toBe(1);
    expect(written.layout?.table.columns[0]).toEqual({ id: 'property:contactEmail', hidden: true });

    const changed = await layouts.set(userModerator, {
      blueprint: '_user',
      layout,
      expectedVersion: 1,
    });
    expect(changed).toMatchObject({ version: 2, canUpdate: true });

    const plain = member(tenantId);
    expect(await layouts.get(plain, { blueprint: '_user' })).toMatchObject({
      version: 2,
      canUpdate: false,
    });
    expect(
      await outcome(layouts.set(plain, { blueprint: '_user', layout, expectedVersion: 2 })),
    ).toBe('AUTH_FORBIDDEN');
    expect(await outcome(layouts.reset(plain, { blueprint: '_user' }))).toBe('AUTH_FORBIDDEN');

    await layouts.reset(userModerator, { blueprint: '_user' });
    expect((await layouts.get(plain, { blueprint: '_user' })).layout).toBeNull();
  });

  describe("Another tenant's customization is not found", () => {
    it('a blueprint only another tenant has is not found by any operation', async () => {
      const t1 = await newTenant();
      await layouts.set(admin(t1), { blueprint: 'service', layout: LAYOUT });
      const before = await storedRows(t1);
      const t2 = admin(randomTenantId());

      const operations = (blueprint: string) => [
        layouts.get(t2, { blueprint }),
        layouts.set(t2, { blueprint, layout: sortedBy('title') }),
        layouts.set(t2, { blueprint, layout: sortedBy('title'), expectedVersion: 1 }),
        layouts.reset(t2, { blueprint }),
      ];
      const [foreign, missing] = await Promise.all(
        ['service', 'missing'].map((blueprint) =>
          Promise.all(
            operations(blueprint).map((operation) =>
              expectCatalogErrorCode(operation, 'CATALOG_NOT_FOUND'),
            ),
          ),
        ),
      );
      const answers = (errors: typeof foreign) =>
        errors?.map(({ message, issues, details }) => ({ message, issues, details }));
      expect(answers(foreign), 'the same answer as for a missing one').toEqual(answers(missing));
      expect(await storedRows(t1)).toEqual(before);
    });

    it('a blueprint with the same identifier has its own layout', async () => {
      const t1 = await newTenant();
      const t2 = await newTenant();
      await layouts.set(admin(t1), { blueprint: 'service', layout: LAYOUT });

      expect(await layouts.get(admin(t2), { blueprint: 'service' })).toEqual({
        layout: null,
        version: null,
        canUpdate: true,
      });
      await layouts.reset(admin(t2), { blueprint: 'service' });
      const own = await layouts.set(admin(t2), { blueprint: 'service', layout: sortedBy('title') });
      expect(own.version).toBe(1);
      expect(await layouts.get(admin(t1), { blueprint: 'service' })).toMatchObject({
        layout: RESOLVED,
        version: 1,
      });
    });
  });

  it('a blueprint that is not a valid identifier never reaches Cerbos as text', async () => {
    const caller = admin(await newTenant());
    const blueprint = 'q32-marker <x>!';
    for (const operation of [
      () => layouts.get(caller, { blueprint }),
      () => layouts.set(caller, { blueprint, layout: sortedBy('title') }),
      () => layouts.reset(caller, { blueprint }),
    ]) {
      expect(await outcome(operation())).not.toBe('ok');
    }
    expect(JSON.stringify(cerbosRequests)).not.toContain('q32-marker');
  });

  it('records one span for each operation, with the blueprint identifier', async () => {
    const tenantId = await newTenant();
    await layouts.set(admin(tenantId), { blueprint: 'service', layout: LAYOUT });
    await layouts.get(admin(tenantId), { blueprint: 'service' });
    await layouts.reset(admin(tenantId), { blueprint: 'service' });
    await harness.forceFlush();

    for (const operation of ['layout.get', 'layout.set', 'layout.reset']) {
      const span = onlySpan(harness.spanExporter, `catalog.${operation}`);
      expect(span.attributes).toMatchObject({
        'tayzu.tenant.id': tenantId,
        'tayzu.catalog.operation': operation,
        'tayzu.catalog.blueprint.identifier': 'service',
      });
    }
  });
});
