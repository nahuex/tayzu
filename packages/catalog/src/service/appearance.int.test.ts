/**
 * Integration tests for tasks 8.2 and 8.3 of 047-catalog-ui-customization
 * (design D6, D7, D9; spec `catalog-ui-customization`, "The organization sets its
 * appearance" and "Customization follows the same path and isolation as the
 * catalog"), against PostgreSQL and the real Cerbos with the repo's `policies/`:
 *
 * > - **An administrator publishes a banner**: WHEN an administrator saves a banner
 * >   of level `warning` with a text in `en` THEN every user of the tenant sees it
 * >   in the app, in `en` also when their locale is `es`
 * > - **A banner with an address or markup**: it is shown as the same characters
 * > - **A member cannot change the appearance**: WHEN a `member` saves the
 * >   appearance THEN it fails with `AUTH_FORBIDDEN`
 * > - **Another tenant's customization is not found**: each answer is the one for
 * >   something that does not exist
 *
 * What the app draws (the locale fallback, the end time, no link) is tested with
 * the app; here the operation returns the banner as it was written.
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
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  expectCatalogErrorCode,
  randomTenantId,
  type TestDb,
} from './__fixtures__/blueprint-test-helpers.js';
import {
  finishedLogRecords,
  onlySpan,
  sumDataPoints,
} from './__fixtures__/telemetry-assertions.js';
import type { OrganizationAppearance } from '../domain/appearance.js';
import type { CatalogContext } from '../domain/context.js';
import { createAppearanceService, type AppearanceService } from './appearance.js';

const DENIED_EVENT = 'catalog.security.authz_denied';
const AUDIT_EVENT = 'catalog.audit.mutation';

const APPEARANCE: OrganizationAppearance = {
  displayName: 'Acme',
  icon: 'Rocket',
  banner: {
    text: { en: 'Maintenance tonight', es: 'Mantenimiento esta noche' },
    level: 'warning',
    endsAt: '2027-01-01T00:00:00.000Z',
  },
};

function as(
  tenantId: string,
  id: string,
  principal: NonNullable<CatalogContext['principal']>,
): CatalogContext {
  return { tenantId, actor: { type: 'user', id }, principal };
}
const admin = (tenantId: string, id = 'admin-1') => as(tenantId, id, ADMIN_PRINCIPAL);
const member = (tenantId: string) => as(tenantId, 'member-1', { roles: ['member'] });
/** The Moderator grant is for a blueprint, so it gives nothing here. */
const moderator = (tenantId: string) =>
  as(tenantId, 'moderator-1', { roles: ['member'], moderatedBlueprints: ['service'] });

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

describe('The organization sets its appearance (047 tasks 8.2-8.3; design D6)', () => {
  const harness = registeredHarness();
  const cerbosRequests: unknown[] = [];
  let owner: TestDb;
  let pool: TestDb['$client'];
  let appearance: AppearanceService;

  beforeAll(async () => {
    owner = connectAsOwner(databaseUrl());
    await runMigrations(owner.$client);
    pool = connect(databaseUrl()).$client;
    appearance = createAppearanceService({ pool, authz: recordingAuthz(cerbosRequests) });
  }, 60_000);

  afterAll(async () => {
    await endQuietly(pool);
    await endQuietly(owner.$client);
  }, 60_000);

  beforeEach(async () => {
    await harness.reset();
    cerbosRequests.length = 0;
  });

  function logsOf(tenantId: string, eventName: string) {
    return finishedLogRecords(harness.logExporter, eventName)
      .map((record) => record.attributes)
      .filter((attributes) => attributes['tayzu.tenant.id'] === tenantId);
  }

  async function storedRows(tenantId: string): Promise<Record<string, unknown>[]> {
    const result = await owner.execute(sql`
      select display_name, icon, banner, version, updated_by_type, updated_by_id
      from catalog_organization_appearance where tenant_id = ${tenantId}
    `);
    return result.rows;
  }

  describe('appearance.get (task 8.2)', () => {
    it.each([
      { who: 'an administrator', context: admin, canUpdate: true },
      { who: 'a member', context: member, canUpdate: false },
      { who: 'a moderator', context: moderator, canUpdate: false },
    ])(
      'gives $who an empty one, then the stored one, with canUpdate $canUpdate and no denial',
      async ({ context, canUpdate }) => {
        const tenantId = randomTenantId();
        expect(await appearance.get(context(tenantId))).toEqual({ version: null, canUpdate });

        await appearance.set(admin(tenantId), APPEARANCE);
        expect(await appearance.get(context(tenantId))).toEqual({
          ...APPEARANCE,
          version: 1,
          canUpdate,
        });

        await harness.forceFlush();
        expect(logsOf(tenantId, DENIED_EVENT)).toEqual([]);
        const denials = sumDataPoints(harness.metricExporter, 'tayzu.authz.decisions').filter(
          ({ attributes }) =>
            attributes['tayzu.tenant.id'] === tenantId &&
            attributes['tayzu.authz.decision'] === 'deny',
        );
        expect(denials).toEqual([]);
      },
    );

    it("Another tenant's customization is not found", async () => {
      const t1 = randomTenantId();
      const t2 = randomTenantId();
      await appearance.set(admin(t1), APPEARANCE);

      expect(await appearance.get(admin(t2))).toEqual({ version: null, canUpdate: true });
      await expectCatalogErrorCode(
        appearance.set(admin(t2), { displayName: 'Globex', expectedVersion: 1 }),
        'CATALOG_VERSION_CONFLICT',
      );
      expect((await appearance.set(admin(t2), { displayName: 'Globex' })).version).toBe(1);
      expect(await appearance.get(admin(t1))).toEqual({
        ...APPEARANCE,
        version: 1,
        canUpdate: true,
      });
    });
  });

  describe('appearance.set (task 8.3)', () => {
    it('An administrator publishes a banner', async () => {
      const tenantId = randomTenantId();
      const banner = { text: { en: 'Maintenance tonight' }, level: 'warning' } as const;
      expect(await appearance.set(admin(tenantId), { banner })).toEqual({
        banner,
        version: 1,
        canUpdate: true,
      });
      for (const context of [admin(tenantId, 'admin-2'), member(tenantId), moderator(tenantId)]) {
        expect((await appearance.get(context)).banner).toEqual(banner);
      }
    });

    it('stores the display name, the icon and the banner in both locales, and who wrote them', async () => {
      const tenantId = randomTenantId();
      expect(await appearance.set(admin(tenantId), APPEARANCE)).toEqual({
        ...APPEARANCE,
        version: 1,
        canUpdate: true,
      });
      expect(await storedRows(tenantId)).toEqual([
        {
          display_name: 'Acme',
          icon: 'Rocket',
          banner: APPEARANCE.banner,
          version: 1,
          updated_by_type: 'user',
          updated_by_id: 'admin-1',
        },
      ]);
    });

    it('A banner with an address or markup keeps the same characters', async () => {
      const tenantId = randomTenantId();
      const text = { en: 'See https://example.com', es: '<b>now</b> \u{1f680}' };
      await appearance.set(admin(tenantId), { banner: { text, level: 'info' } });
      expect((await appearance.get(member(tenantId))).banner?.text).toEqual(text);
    });

    it('replaces the whole appearance: a part that is not sent is removed', async () => {
      const tenantId = randomTenantId();
      await appearance.set(admin(tenantId), APPEARANCE);

      const renamed = { displayName: 'Globex', version: 2, canUpdate: true };
      expect(
        await appearance.set(admin(tenantId, 'admin-2'), {
          displayName: 'Globex',
          expectedVersion: 1,
        }),
      ).toEqual(renamed);
      expect(await appearance.get(admin(tenantId))).toEqual(renamed);
      expect(await storedRows(tenantId)).toMatchObject([
        { icon: null, banner: null, version: 2, updated_by_id: 'admin-2' },
      ]);

      await appearance.set(admin(tenantId), { expectedVersion: 2 });
      expect(await appearance.get(admin(tenantId))).toEqual({ version: 3, canUpdate: true });
    });

    it.each([
      { who: 'a member', context: member },
      { who: 'a moderator', context: moderator },
    ])('A member cannot change the appearance: $who', async ({ context }) => {
      const tenantId = randomTenantId();
      expect(await outcome(appearance.set(context(tenantId), { displayName: 'Mine' }))).toBe(
        'AUTH_FORBIDDEN',
      );
      expect(await storedRows(tenantId), 'nothing is stored').toEqual([]);

      await appearance.set(admin(tenantId), APPEARANCE);
      const before = await storedRows(tenantId);
      await harness.reset();
      expect(
        await outcome(
          appearance.set(context(tenantId), { displayName: 'Mine', expectedVersion: 1 }),
        ),
      ).toBe('AUTH_FORBIDDEN');
      expect(await storedRows(tenantId), 'nothing changed').toEqual(before);

      await harness.forceFlush();
      const denied = logsOf(tenantId, DENIED_EVENT);
      expect(denied).toHaveLength(1);
      expect(denied[0]).toMatchObject({
        'tayzu.authz.resource.kind': 'organization_appearance',
        'tayzu.authz.action': 'update',
      });
      expect(logsOf(tenantId, AUDIT_EVENT)).toEqual([]);
    });

    it('A second write from the same version is a version conflict, and the first one stays', async () => {
      const tenantId = randomTenantId();
      await appearance.set(admin(tenantId), APPEARANCE);
      await appearance.set(admin(tenantId), { displayName: 'First', expectedVersion: 1 });
      await expectCatalogErrorCode(
        appearance.set(admin(tenantId, 'admin-2'), { displayName: 'Second', expectedVersion: 1 }),
        'CATALOG_VERSION_CONFLICT',
      );
      expect(await appearance.get(admin(tenantId))).toEqual({
        displayName: 'First',
        version: 2,
        canUpdate: true,
      });
    });

    it('A first write is a version conflict when there is one already', async () => {
      const tenantId = randomTenantId();
      await appearance.set(admin(tenantId), APPEARANCE);
      const before = await storedRows(tenantId);
      await expectCatalogErrorCode(
        appearance.set(admin(tenantId), { displayName: 'Second' }),
        'CATALOG_VERSION_CONFLICT',
      );
      expect(await storedRows(tenantId)).toEqual(before);
    });

    it.each([
      { what: 'Two first writes', stored: false },
      { what: 'Two writes from the same version', stored: true },
    ])('$what at the same time: one succeeds, the other is a conflict', async ({ stored }) => {
      const tenantId = randomTenantId();
      if (stored) await appearance.set(admin(tenantId), APPEARANCE);

      const names = ['First', 'Second'] as const;
      const outcomes = await Promise.all(
        names.map((displayName) =>
          outcome(
            appearance.set(admin(tenantId), {
              displayName,
              ...(stored && { expectedVersion: 1 }),
            }),
          ),
        ),
      );
      expect([...outcomes].sort()).toEqual(['CATALOG_VERSION_CONFLICT', 'ok']);
      expect(await appearance.get(admin(tenantId))).toEqual({
        displayName: names[outcomes.indexOf('ok')],
        version: stored ? 2 : 1,
        canUpdate: true,
      });
    });

    it('A first write that waits for another first write is a version conflict, not an internal error', async () => {
      const tenantId = randomTenantId();

      // Another first write has inserted its row and has not committed yet, so the
      // operation cannot see it and meets it only at its own insert.
      const other = await owner.$client.connect();
      try {
        await other.query('BEGIN');
        const { rows } = await other.query<{ pid: number }>('select pg_backend_pid() as pid');
        await other.query(
          `insert into catalog_organization_appearance
             (tenant_id, display_name, version, updated_at, updated_by_type, updated_by_id)
           values ($1, 'Other', 1, now(), 'user', 'other-admin')`,
          [tenantId],
        );
        const pending = outcome(appearance.set(admin(tenantId), APPEARANCE));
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
      expect(await storedRows(tenantId)).toMatchObject([{ display_name: 'Other', version: 1 }]);
    });

    it.each([
      { what: 'an unknown key', input: { logo: 'x' }, code: 'CATALOG_VALIDATION_FAILED' },
      {
        what: 'an unsafe key',
        input: JSON.parse('{"displayName":"Acme","__proto__":{}}') as unknown,
        code: 'CATALOG_VALIDATION_FAILED',
      },
      {
        what: 'a display name of 65 characters',
        input: { displayName: 'x'.repeat(65) },
        code: 'CATALOG_VALIDATION_FAILED',
      },
      {
        what: 'an unknown level',
        input: { banner: { text: { en: 'Hello' }, level: 'fatal' } },
        code: 'CATALOG_VALIDATION_FAILED',
      },
      {
        what: 'more than 8 KiB',
        input: { displayName: 'x'.repeat(8 * 1024) },
        code: 'CATALOG_LIMIT_EXCEEDED',
      },
      // PostgreSQL cannot store an unpaired surrogate in `jsonb`, and the driver
      // turns it into another character in `text`.
      {
        what: 'an unpaired surrogate in the display name',
        input: { displayName: 'Acme \ud800' },
        code: 'CATALOG_VALIDATION_FAILED',
      },
      {
        what: 'an unpaired surrogate in the icon',
        input: { icon: 'Rocket\ud800' },
        code: 'CATALOG_VALIDATION_FAILED',
      },
      {
        what: 'an unpaired surrogate in the banner in en',
        input: { banner: { text: { en: 'Hello \ud800' }, level: 'info' } },
        code: 'CATALOG_VALIDATION_FAILED',
      },
      {
        what: 'an unpaired surrogate in the banner in es',
        input: { banner: { text: { en: 'Hello', es: '\udc00 Hola' }, level: 'info' } },
        code: 'CATALOG_VALIDATION_FAILED',
      },
    ] as const)('refuses $what before Cerbos and the database', async ({ input, code }) => {
      const connections = vi.spyOn(pool, 'connect');
      try {
        await expectCatalogErrorCode(
          appearance.set(admin(randomTenantId()), untrusted(input)),
          code,
        );
        expect(cerbosRequests).toEqual([]);
        expect(connections).not.toHaveBeenCalled();
      } finally {
        connections.mockRestore();
      }
    });

    it('accepts a surrogate pair in the display name', async () => {
      const tenantId = randomTenantId();
      await appearance.set(admin(tenantId), { displayName: 'Acme \u{1f680}' });
      expect((await appearance.get(member(tenantId))).displayName).toBe('Acme \u{1f680}');
    });

    it('emits the audit event of each write, with no blueprint, sequence or text', async () => {
      const tenantId = randomTenantId();
      await appearance.set(admin(tenantId), APPEARANCE);
      await appearance.set(admin(tenantId, 'admin-2'), {
        displayName: 'Globex',
        expectedVersion: 1,
      });
      await outcome(appearance.set(admin(tenantId), APPEARANCE));

      await harness.forceFlush();
      const common = {
        'tayzu.tenant.id': tenantId,
        'tayzu.actor.type': 'user',
        'tayzu.catalog.resource.kind': 'appearance',
        'tayzu.catalog.resource.identifier': 'appearance',
      };
      // Exactly these attributes.
      expect(logsOf(tenantId, AUDIT_EVENT)).toEqual([
        {
          ...common,
          'tayzu.actor.id': 'admin-1',
          'tayzu.catalog.mutation': 'created',
          'tayzu.catalog.version': 1,
        },
        {
          ...common,
          'tayzu.actor.id': 'admin-2',
          'tayzu.catalog.mutation': 'updated',
          'tayzu.catalog.version': 2,
        },
      ]);
    });
  });

  it('records one span for each operation, and no text in telemetry or in what Cerbos receives', async () => {
    const tenantId = randomTenantId();
    await appearance.set(admin(tenantId), {
      displayName: 'marker-name',
      icon: 'marker-icon',
      banner: { text: { en: 'marker-banner' }, level: 'critical' },
    });
    await appearance.get(admin(tenantId));
    await harness.forceFlush();

    for (const operation of ['appearance.get', 'appearance.set']) {
      const span = onlySpan(harness.spanExporter, `catalog.${operation}`);
      expect(span.attributes).toMatchObject({
        'tayzu.tenant.id': tenantId,
        'tayzu.catalog.operation': operation,
      });
    }
    const emitted = JSON.stringify([
      harness.spanExporter
        .getFinishedSpans()
        .map(({ name, attributes, events, status }) => ({ name, attributes, events, status })),
      harness.logExporter
        .getFinishedLogRecords()
        .map(({ eventName, body, attributes }) => ({ eventName, body, attributes })),
      cerbosRequests,
    ]);
    expect(emitted).toContain(tenantId);
    expect(emitted).not.toContain('marker-');
  });
});
