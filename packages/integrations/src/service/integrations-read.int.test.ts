/**
 * Integration tests for task 7.3 of 004-integrations-sdk-core (design D9): the lists and the detail,
 * and who can use every operation. They cover "A member opens the integrations" and "An integration
 * of another organization" of `specs/auth-and-rbac/spec.md`, and "A run with problems" of
 * `specs/integrations/spec.md`.
 *
 * Pages follow the catalog: `pageSize` and `cursor` in, `items` and `cursor` out.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  answer,
  codeOf,
  openIntegrationWorld,
  person,
  type Caller,
  type Integrations,
  type IntegrationWorld,
  type Run,
} from './__fixtures__/integration-world.js';
import { mappingInput } from '../mapping/__fixtures__/mapping.js';

let world: IntegrationWorld;

beforeAll(async () => {
  world = await openIntegrationWorld();
  await world.prepare();
});
afterEach(async () => {
  await world.reset();
});
afterAll(async () => {
  await world.close();
});

/** The operations on one integration, with an input that is valid except for the id. */
const ON_ONE: Readonly<Record<string, (integration: string) => Record<string, unknown>>> = {
  get: (integration) => ({ integration }),
  updateMapping: (integration) => ({ integration, mapping: mappingInput(), expectedVersion: 1 }),
  sync: (integration) => ({ integration }),
  acceptDeletions: (integration) => ({ integration }),
  listRuns: (integration) => ({ integration }),
  disconnect: (integration) => ({ integration }),
};
const ON_NONE: typeof ON_ONE = {
  list: () => ({}),
  startConnection: () => ({}),
  finishConnection: () => ({ state: 'state', code: 'code', installationId: '7' }),
};

function call(name: string, caller: Caller, input: unknown): Promise<unknown> {
  return world.integrations[name as keyof Integrations](caller, input);
}

describe('who can use the operations', () => {
  it.each(Object.entries({ ...ON_ONE, ...ON_NONE }))(
    'A member opens the integrations: %s',
    async (name, inputOf) => {
      const tenantId = world.newTenant();
      const integration = await world.seedIntegration(tenantId);
      const stored = await world.storedIntegrations(tenantId);
      const member = person(tenantId, 'member');

      // Also for an id that does not exist, or that is not an id.
      for (const id of [integration, randomUUID(), 'not-an-id']) {
        expect(await codeOf(call(name, member, inputOf(id)))).toBe('AUTH_FORBIDDEN');
      }
      expect(world.seen.heldInChecks).toEqual([]);
      expect(world.stub.requests).toEqual([]);
      expect(await world.storedIntegrations(tenantId)).toEqual(stored);
      expect(await world.storedRuns(tenantId)).toEqual([]);
      expect(await world.spanNames()).toContain(`integrations.${name}`);
    },
  );

  it.each(Object.entries(ON_ONE))(
    'An integration of another organization: %s',
    async (name, inputOf) => {
      const theirs = world.newTenant();
      const integration = await world.seedIntegration(theirs);
      await world.seedRun(theirs, integration, { state: 'queued' });
      const stored = [await world.storedIntegrations(theirs), await world.storedRuns(theirs)];
      const admin = person(world.newTenant());

      const given = await answer(call(name, admin, inputOf(integration)));
      expect(given).toMatchObject({ code: 'CATALOG_NOT_FOUND' });
      expect(given).toEqual(await answer(call(name, admin, inputOf(randomUUID()))));
      expect([await world.storedIntegrations(theirs), await world.storedRuns(theirs)]).toEqual(
        stored,
      );
    },
  );

  it.each(Object.entries(ON_ONE))(
    'an id that is not a UUID does not exist, and Cerbos never gets it: %s',
    async (name, inputOf) => {
      const admin = person(world.newTenant());
      const missing = await answer(call(name, admin, inputOf(randomUUID())));
      world.seen.cerbosIds.length = 0;
      const wrong = ['not-an-id', '../../etc', `${randomUUID()} `, "' or 1=1 --", 'a'.repeat(5000)];
      for (const id of wrong) {
        expect(await answer(call(name, admin, inputOf(id)))).toEqual(missing);
      }
      expect(world.seen.cerbosIds).toEqual(wrong.map(() => '_'));
    },
  );
});

describe('the list and the detail', () => {
  it('has the integrations of the organization only, each with its last run', async () => {
    const admin = person(world.newTenant());
    const { tenantId } = admin;
    expect(await world.integrations.list(admin, {})).toMatchObject({ items: [] });

    const [quiet, busy] = [
      await world.seedIntegration(tenantId),
      await world.seedIntegration(tenantId),
    ];
    await world.seedIntegration(world.newTenant());
    await world.seedRun(tenantId, busy, { ageSeconds: 7200, state: 'failed' });
    const last = await world.seedRun(tenantId, busy, { ageSeconds: 60 });

    const { items } = await world.integrations.list(admin, {});
    expect(items).toHaveLength(2);
    const byId = new Map(items.map((item) => [item.id, item]));
    expect(byId.get(quiet)).toMatchObject({ kind: 'github', state: 'active', lastRun: null });
    expect(byId.get(busy)).toMatchObject({
      title: 'GitHub',
      accountName: 'seeded-account',
      version: 1,
      lastRun: { id: last, state: 'succeeded' },
    });
  });

  it('gives the mapping as it was saved, and the last run', async () => {
    const admin = person(world.newTenant());
    const mapping = mappingInput({ properties: { stars: '.stars' } });
    const integration = await world.seedIntegration(admin.tenantId, { mapping });
    expect(await world.integrations.get(admin, { integration })).toMatchObject({
      id: integration,
      mapping,
      lastRun: null,
    });

    await world.seedRun(admin.tenantId, integration, { ageSeconds: 7200 });
    const run = await world.seedRun(admin.tenantId, integration, {
      ageSeconds: 60,
      state: 'running',
    });
    const { lastRun } = await world.integrations.get(admin, { integration });
    expect(lastRun).toMatchObject({ id: run, state: 'running', finishedAt: null });
    expect(new Date(lastRun?.startedAt ?? '').toISOString()).toBe(lastRun?.startedAt);
  });
});

describe('the runs of an integration', () => {
  it('A run with problems', async () => {
    const admin = person(world.newTenant());
    const integration = await world.seedIntegration(admin.tenantId);
    const counts = { repository: { created: 1, updated: 0, unchanged: 3, deleted: 0, failed: 2 } };
    const problems = [
      { kind: 'repository', object: '71', field: 'title', reason: 'expression_failed' },
      { kind: 'repository', object: '72', field: 'url', reason: 'CATALOG_VALIDATION_FAILED' },
    ];
    const seed = { state: 'with_problems', counts, problems };
    const run = await world.seedRun(admin.tenantId, integration, seed);

    const { items } = await world.integrations.listRuns(admin, { integration });
    expect(items).toMatchObject([{ id: run, state: 'with_problems', counts, problems }]);
  });

  it('come by pages, the newest first, with none lost when their times are equal', async () => {
    const admin = person(world.newTenant());
    const integration = await world.seedIntegration(admin.tenantId);
    const other = await world.seedIntegration(admin.tenantId);
    await world.seedRun(admin.tenantId, other);
    for (const ageSeconds of [500, 100, 400, 300, 200]) {
      await world.seedRun(admin.tenantId, integration, { ageSeconds });
    }
    await world.owner.query(
      `update integration_run set created_at = (select max(created_at) from integration_run
          where integration_id = $1)
        where integration_id = $1 and created_at > now() - interval '350 seconds'`,
      [integration],
    );

    const runs: Run[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await world.integrations.listRuns(admin, {
        integration,
        pageSize: 2,
        ...(cursor !== undefined && { cursor }),
      });
      expect(page.items.length).toBeLessThanOrEqual(2);
      runs.push(...page.items);
      ({ cursor } = page);
      pages += 1;
    } while (cursor !== undefined && pages < 10);

    expect(pages).toBe(3);
    expect(new Set(runs.map(({ id }) => id)).size).toBe(5);
    const times = runs.map(({ createdAt }) => Date.parse(createdAt));
    expect(times).toEqual(times.toSorted((a, b) => b - a));

    // Without a size, there is a page too.
    const { items } = await world.integrations.listRuns(admin, { integration });
    expect(items.map(({ id }) => id)).toEqual(runs.map(({ id }) => id));
  });

  it('refuse a cursor that is not theirs, and a page that is too large', async () => {
    const admin = person(world.newTenant());
    const integration = await world.seedIntegration(admin.tenantId);
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const wrong = ['nothing', encode({ k: 'x' }), encode({ __proto__: null, at: "'", id: '7' })];
    for (const cursor of wrong) {
      const error = await answer(world.integrations.listRuns(admin, { integration, cursor }));
      expect(error).toMatchObject({
        code: 'CATALOG_VALIDATION_FAILED',
        issues: [{ path: '/cursor' }],
      });
    }
    const page = { integration, pageSize: 1000 };
    expect(await codeOf(world.integrations.listRuns(admin, page))).toBe('CATALOG_LIMIT_EXCEEDED');
    for (const pageSize of [0, -1, 1.5]) {
      const attempt = world.integrations.listRuns(admin, { integration, pageSize });
      expect(await codeOf(attempt)).toBe('CATALOG_VALIDATION_FAILED');
    }
  });
});
