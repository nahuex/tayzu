/**
 * Integration tests for tasks 7.4 to 7.6 of 004-integrations-sdk-core (design D3, D7, D9): changing
 * the mapping, asking for a sync, and disconnecting. They cover "Two administrators at once", "An
 * expression that does not compile", "A mapping that gives access" and "Disconnecting" of
 * `specs/integrations/spec.md`, and "A stopped worker" of `specs/platform-deployment/spec.md`.
 */
import { randomUUID } from 'node:crypto';

import { createEntityService } from '@tayzu/catalog';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

// Import order is load-bearing: it registers the telemetry before the instruments are created.
import {
  answer,
  codeOf,
  expectOneEvent,
  openIntegrationWorld,
  person,
  type Caller,
  type IntegrationWorld,
  type Pool,
} from './__fixtures__/integration-world.js';
import { authz } from '../../../catalog/src/service/__fixtures__/authz-test-helpers.js';
import { getIntegrationsTestDatabase } from '../../../db/src/harness.js';
import { mappingInput, RESOURCE } from '../mapping/__fixtures__/mapping.js';
import { MappingError } from '../mapping/mapping-error.js';
import { createQueue } from '../queue/queue.js';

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

/** An administrator with an integration that has `mappingInput()`. */
async function connected(): Promise<{ admin: Caller; tenantId: string; integration: string }> {
  const admin = person(world.newTenant());
  const { tenantId } = admin;
  const integration = await world.seedIntegration(tenantId, { mapping: mappingInput() });
  return { admin, tenantId, integration };
}

describe('changing the mapping (task 7.4)', () => {
  const mapping = mappingInput({ title: '.full_name', properties: { stars: '.secret_stars' } });

  it('saves it with a new version, and starts a sync', async () => {
    const { admin, tenantId, integration } = await connected();
    const saved = await world.integrations.updateMapping(admin, {
      integration,
      mapping,
      expectedVersion: 1,
    });

    expect(saved).toMatchObject({
      id: integration,
      version: 2,
      mapping,
      lastRun: { state: 'queued', acceptDeletions: false },
    });
    expect(await world.integrations.get(admin, { integration })).toEqual(saved);
    expect(await world.storedIntegrations(tenantId)).toMatchObject([
      { created_by_id: 'u-seed', updated_by_type: 'user', updated_by_id: admin.actor.id },
    ]);
    expect(await world.storedRuns(tenantId)).toMatchObject([
      { state: 'queued', requested_by_type: 'user', requested_by_id: admin.actor.id },
    ]);
    // jq can take seconds: it runs with no connection held.
    expect(world.seen.heldInChecks).toEqual([0]);
    expectOneEvent(await world.events('mapping_changed'), admin, 'INFO');
    expect(await world.telemetry()).not.toContain('secret_stars');
  });

  it('starts one also when a sync ended a moment ago, and uses the one that waits', async () => {
    const { admin, tenantId, integration } = await connected();
    await world.seedRun(tenantId, integration, { ageSeconds: 5 });
    for (const expectedVersion of [1, 2]) {
      await world.integrations.updateMapping(admin, { integration, mapping, expectedVersion });
    }
    const runs = await world.storedRuns(tenantId);
    expect(runs.map(({ state }) => state)).toEqual(['succeeded', 'queued']);
  });

  it('Two administrators at once', async () => {
    const { admin, tenantId, integration } = await connected();
    const input = { integration, mapping, expectedVersion: 1 };
    await world.integrations.updateMapping(admin, input);
    await world.reset();

    const second = { ...input, mapping: mappingInput({ title: '.other' }) };
    const colleague = person(tenantId);
    expect(await codeOf(world.integrations.updateMapping(colleague, second))).toBe(
      'CATALOG_VERSION_CONFLICT',
    );
    expect(await world.integrations.get(admin, { integration })).toMatchObject({
      version: 2,
      mapping,
    });
    expect(await world.events('mapping_changed')).toEqual([]);

    const both = [admin, colleague].map((caller) =>
      codeOf(world.integrations.updateMapping(caller, { ...input, expectedVersion: 2 })),
    );
    expect((await Promise.all(both)).sort()).toEqual(['CATALOG_VERSION_CONFLICT', 'ok']);
  });

  describe('keeps the old one, and starts nothing', () => {
    /** The answer to `change`, once nothing changed. */
    async function refusedChange(
      change: Record<string, unknown>,
      from = world.integrations,
    ): Promise<Record<string, unknown>> {
      const { admin, tenantId, integration } = await connected();
      const before = await world.storedIntegrations(tenantId);
      const input = { integration, mapping, expectedVersion: 1, ...change };
      const given = await answer(from.updateMapping(admin, input));
      expect(given['code']).not.toBe('ok');
      expect(await world.storedIntegrations(tenantId)).toEqual(before);
      expect(await world.storedRuns(tenantId)).toEqual([]);
      expect(await world.events('mapping_changed')).toEqual([]);
      return given;
    }

    it('An expression that does not compile', async () => {
      const given = await refusedChange({ mapping: mappingInput({ title: '.a |' }) });
      expect(given).toMatchObject({
        code: 'CATALOG_VALIDATION_FAILED',
        issues: [{ path: `/mapping${RESOURCE}/port/entity/mappings/title` }],
      });
    });

    it.each([
      ['the relation ownerTeam', { relations: { ownerTeam: '.team' } }],
      ['the property locked', { properties: { locked: 'true' } }],
      ['a blueprint of the system', { blueprint: '"_team"' }],
      ['a kind that the source does not have', { kind: 'issue' }],
    ])('A mapping that gives access or is not valid: %s', async (_name, parts) => {
      const given = await refusedChange({ mapping: mappingInput(parts) });
      expect(given).toMatchObject({ code: 'CATALOG_VALIDATION_FAILED' });
      expect((given['issues'] as { path: string }[])[0]?.path).toMatch(
        /^\/mapping\/resources\/0\//,
      );
      expect(world.seen.heldInChecks).toEqual([]);
    });

    it.each([undefined, null, 'text'])('a mapping that is %j', async (wrong) => {
      const given = await refusedChange({ mapping: wrong });
      expect(given).toMatchObject({ code: 'CATALOG_VALIDATION_FAILED' });
    });

    it.each([undefined, '1', 1.5])('the version %j', async (expectedVersion) => {
      expect(await refusedChange({ expectedVersion })).toMatchObject({
        code: 'CATALOG_VALIDATION_FAILED',
        issues: [{ path: '/expectedVersion' }],
      });
    });

    const failingWith = (code: 'mapping_timeout' | 'mapping_busy') =>
      world.service({
        evaluator: { ...world.evaluator, check: () => Promise.reject(new MappingError(code)) },
      });

    it('when jq does not compile it in time', async () => {
      expect(await refusedChange({}, failingWith('mapping_timeout'))).toMatchObject({
        code: 'CATALOG_VALIDATION_FAILED',
        issues: [{ path: '/mapping' }],
      });
    });

    it('when too many mappings wait for jq', async () => {
      expect(await refusedChange({}, failingWith('mapping_busy'))).toMatchObject({
        code: 'CATALOG_LIMIT_EXCEEDED',
      });
    });
  });
});

describe('asking for a sync (task 7.5)', () => {
  it('A stopped worker', async () => {
    const { admin, tenantId, integration } = await connected();
    const started = Date.now();
    const run = await world.integrations.sync(admin, { integration });
    expect(run).toMatchObject({
      type: 'full',
      state: 'queued',
      acceptDeletions: false,
      startedAt: null,
      finishedAt: null,
    });

    // It waits: the page shows since when, and a worker that comes back can take it at once.
    const { lastRun } = await world.integrations.get(admin, { integration });
    expect(lastRun).toEqual(run);
    expect(Math.abs(Date.parse(run.createdAt) - started)).toBeLessThan(10_000);
    const [stored] = await world.storedRuns(tenantId);
    expect(stored).toMatchObject({ id: run.id, requested_by_id: admin.actor.id, attempts: 0 });
    expect((stored?.['not_before'] as Date).getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('is at most once a minute for each integration, whoever asks', async () => {
    const { admin, tenantId, integration } = await connected();
    const requestedBy = admin.actor.id;
    const run = await world.seedRun(tenantId, integration, { ageSeconds: 20, requestedBy });
    const colleague = person(tenantId);
    for (const caller of [admin, colleague]) {
      expect(await answer(world.integrations.sync(caller, { integration }))).toMatchObject({
        code: 'CATALOG_LIMIT_EXCEEDED',
      });
    }
    expect(await world.storedRuns(tenantId)).toMatchObject([{ id: run, state: 'succeeded' }]);

    const other = await world.seedIntegration(tenantId);
    expect(await codeOf(world.integrations.sync(admin, { integration: other }))).toBe('ok');

    await world.owner.query(
      `update integration_run set created_at = created_at - interval '1 minute' where id = $1`,
      [run],
    );
    expect(await codeOf(world.integrations.sync(admin, { integration }))).toBe('ok');
  });

  it('gives the run that waits, and never makes a second one', async () => {
    const { admin, tenantId, integration } = await connected();
    const first = await world.integrations.sync(admin, { integration });
    expect(await world.integrations.sync(admin, { integration })).toEqual(first);
    expect(await world.storedRuns(tenantId)).toHaveLength(1);

    const second = await connected();
    const input = { integration: second.integration };
    const both = [second.admin, person(second.tenantId)].map((caller) =>
      codeOf(world.integrations.sync(caller, input)),
    );
    expect(await Promise.all(both)).toEqual(['ok', 'ok']);
    expect(await world.storedRuns(second.tenantId)).toHaveLength(1);
  });

  it('does not take `acceptDeletions`, as any unknown field', async () => {
    const { admin, tenantId, integration } = await connected();
    const refusals = [];
    for (const field of ['acceptDeletions', 'unknown']) {
      refusals.push(await answer(world.integrations.sync(admin, { integration, [field]: true })));
    }
    expect(refusals[0]).toMatchObject({ code: 'CATALOG_VALIDATION_FAILED' });
    expect(refusals[0]).toEqual(refusals[1]);
    expect(await world.storedRuns(tenantId)).toEqual([]);
  });

  it.each([
    ['sync', 'suspended'],
    ['sync', 'needs_attention'],
    ['acceptDeletions', 'suspended'],
    ['acceptDeletions', 'needs_attention'],
  ] as const)('%s makes one that is %s active again', async (operation, state) => {
    const { admin, tenantId, integration } = await connected();
    await world.owner.query('update integration set state = $2 where id = $1', [
      integration,
      state,
    ]);
    expect(await world.integrations[operation](admin, { integration })).toMatchObject({
      state: 'queued',
    });

    // The same version: a page with its mapping open can still save it.
    expect(await world.integrations.get(admin, { integration })).toMatchObject({
      state: 'active',
      version: 1,
    });
    expect(await world.storedRuns(tenantId)).toMatchObject([{ state: 'queued' }]);
    const change = { integration, mapping: mappingInput(), expectedVersion: 1 };
    expect(await codeOf(world.integrations.updateMapping(admin, change))).toBe('ok');
  });

  it('does not change a run that already started, and is no security event', async () => {
    const { admin, tenantId, integration } = await connected();
    const run = await world.seedRun(tenantId, integration, { state: 'running', ageSeconds: 10 });
    const before = await world.storedRuns(tenantId);
    expect(await world.integrations.sync(admin, { integration })).toMatchObject({
      id: run,
      state: 'running',
      acceptDeletions: false,
    });
    expect(await world.storedRuns(tenantId)).toEqual(before);
    expect(await world.events('deletions_accepted')).toEqual([]);
  });
});

/** The pool of the API when the database refuses every commit. */
function withoutCommits(pool: Pool): Pool {
  const bound = (target: object, property: string | symbol): unknown => {
    const value: unknown = Reflect.get(target, property, target);
    return typeof value === 'function' ? (value.bind(target) as unknown) : value;
  };
  return new Proxy(pool, {
    get(target, property) {
      if (property !== 'connect') return bound(target, property);
      return async () =>
        new Proxy(await target.connect(), {
          get(client, name) {
            const value = bound(client, name);
            if (name !== 'query') return value;
            return (...args: unknown[]) =>
              /^commit$/i.test(String(args[0]))
                ? Promise.reject(new Error('the commit failed'))
                : (value as (...given: unknown[]) => unknown)(...args);
          },
        });
    },
  });
}

describe('accepting the deletions (design D9, Q14)', () => {
  it('makes a new run that accepts them, and says who did it', async () => {
    const { admin, tenantId, integration } = await connected();
    const run = await world.integrations.acceptDeletions(admin, { integration });
    expect(run).toMatchObject({ type: 'full', state: 'queued', acceptDeletions: true });

    const { lastRun } = await world.integrations.get(admin, { integration });
    expect(lastRun).toEqual(run);
    expect(await world.storedRuns(tenantId)).toMatchObject([
      { id: run.id, accept_deletions: true, requested_by_id: admin.actor.id },
    ]);
    expectOneEvent(await world.events('deletions_accepted'), admin, 'INFO');
  });

  it('changes the run that waits, which is now of who accepted', async () => {
    const { admin, tenantId, integration } = await connected();
    const colleague = person(tenantId);
    const { id } = await world.integrations.sync(colleague, { integration });
    expect(await world.events('deletions_accepted')).toEqual([]);

    const expected = { id, state: 'queued', acceptDeletions: true };
    expect(await world.integrations.acceptDeletions(admin, { integration })).toMatchObject(
      expected,
    );
    // A plain sync does not take it back, and does not change who accepted.
    expect(await world.integrations.sync(colleague, { integration })).toMatchObject(expected);
    expect(await world.storedRuns(tenantId)).toMatchObject([
      {
        id,
        accept_deletions: true,
        requested_by_type: 'user',
        requested_by_id: admin.actor.id,
      },
    ]);
    expectOneEvent(await world.events('deletions_accepted'), admin, 'INFO');
  });

  it.each([false, true])(
    'does not change a run under way, and then there is no event (it accepted them: %s)',
    async (acceptDeletions) => {
      const { admin, tenantId, integration } = await connected();
      const seed = { state: 'running', ageSeconds: 10, acceptDeletions };
      const id = await world.seedRun(tenantId, integration, seed);
      const before = await world.storedRuns(tenantId);
      // The answer shows whether they were accepted.
      expect(await world.integrations.acceptDeletions(admin, { integration })).toMatchObject({
        id,
        state: 'running',
        acceptDeletions,
      });
      expect(await world.storedRuns(tenantId)).toEqual(before);
      expect(await world.events('deletions_accepted')).toEqual([]);
    },
  );

  it('has the limit of a sync: at most one a minute, whichever was asked', async () => {
    const { admin, tenantId, integration } = await connected();
    const run = await world.seedRun(tenantId, integration, { ageSeconds: 20 });
    const tooSoon = await answer(world.integrations.sync(admin, { integration }));
    expect(tooSoon).toMatchObject({ code: 'CATALOG_LIMIT_EXCEEDED' });
    expect(await answer(world.integrations.acceptDeletions(admin, { integration }))).toEqual(
      tooSoon,
    );
    expect(await world.storedRuns(tenantId)).toMatchObject([{ id: run, state: 'succeeded' }]);
    expect(await world.events('deletions_accepted')).toEqual([]);
  });

  it('takes only the integration', async () => {
    const { admin, tenantId, integration } = await connected();
    const input = { integration, acceptDeletions: true };
    expect(await answer(world.integrations.acceptDeletions(admin, input))).toMatchObject({
      code: 'CATALOG_VALIDATION_FAILED',
    });
    expect(await world.storedRuns(tenantId)).toEqual([]);
    expect(await world.events('deletions_accepted')).toEqual([]);
  });

  it('is no security event when the change is not committed', async () => {
    const { admin, tenantId, integration } = await connected();
    const failing = world.service({ pool: withoutCommits(world.pool) });
    await expect(failing.acceptDeletions(admin, { integration })).rejects.toThrow(
      'the commit failed',
    );
    expect(await world.storedRuns(tenantId)).toEqual([]);
    expect(await world.events('deletions_accepted')).toEqual([]);
  });
});

describe('Disconnecting (task 7.6)', () => {
  it('ends the run that is syncing and removes the integration, and the entities stay', async () => {
    const { admin, tenantId, integration } = await connected();
    const other = await world.seedIntegration(tenantId);
    const otherRun = await world.seedRun(tenantId, other);

    await world.blueprints.create(admin, {
      identifier: 'service',
      title: { en: 'Service' },
      schema: { properties: {} },
    });
    const entities = createEntityService({ pool: world.pool, authz });
    const entity = { blueprint: 'service', identifier: 'harbor' };
    await entities.create(admin, { ...entity, title: 'Harbor' });
    await world.owner.query(
      `insert into integration_entity (tenant_id, integration_id, entity_id, created, last_seen_at)
       select tenant_id, $2, id, true, now() from catalog_entity where tenant_id = $1`,
      [tenantId, integration],
    );

    const leaseId = randomUUID();
    const id = await world.seedRun(tenantId, integration, { state: 'running', leaseId });
    await world.seedRun(tenantId, integration, { ageSeconds: 9000 });
    const { pool: workerPool } = await getIntegrationsTestDatabase();
    const queue = createQueue({ pool: workerPool });
    // What the worker asks before each page.
    const run = { id, tenantId, integrationId: integration, type: 'full', attempts: 1, leaseId };
    const mayContinue = () => queue.renew({ ...run, type: 'full' }, { leaseMs: 60_000 });
    expect(await mayContinue()).toBe(true);

    await world.integrations.disconnect(admin, { integration });

    expect(await mayContinue()).toBe(false);
    expect(await world.storedIntegrations(tenantId)).toMatchObject([{ id: other }]);
    expect(await world.storedRuns(tenantId)).toMatchObject([{ id: otherRun }]);
    expect(await entities.get(admin, entity)).toMatchObject({ title: 'Harbor' });
    const { rows } = await world.owner.query(
      'select 1 from integration_entity where tenant_id = $1',
      [tenantId],
    );
    expect(rows).toEqual([]);
    expectOneEvent(await world.events('disconnected'), admin, 'INFO');

    // It is as if it had never been there.
    for (const name of ['get', 'disconnect', 'listRuns'] as const) {
      expect(await codeOf(world.integrations[name](admin, { integration }))).toBe(
        'CATALOG_NOT_FOUND',
      );
    }
    expect(await world.events('disconnected')).toHaveLength(1);
    await workerPool.end();
  });

  it('frees the installation, also for another organization', async () => {
    const admin = person(world.newTenant());
    const installation = world.organization();
    const { id } = await world.connect(admin, installation);
    await world.integrations.disconnect(admin, { integration: id });
    expect(await world.telemetry()).not.toContain(installation.account.login);

    expect(await codeOf(world.connect(person(world.newTenant()), installation))).toBe('ok');
  });
});
