/**
 * Task 3.5 of 014-governance-and-policy-simulation (design D3 and the Observability contract): with lists,
 * a write is decided after it takes its locks, over what is stored in that moment. Another connection holds
 * a row, the write waits for it, something changes, and then it goes on.
 */
import type { TelemetryTestHarness } from '@tayzu/observability';
import type { PoolClient } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { registration } from './__fixtures__/registered-harness.js';
import {
  ANA,
  DONE,
  memberOf,
  openPermissionsWorld,
  type Outcome,
  type PermissionsTenant,
  type PermissionsWorld,
  personWith,
  REFUSED,
  refusedFor,
} from './__fixtures__/entity-permissions-helpers.js';
import { finishedLogRecords, sumDataPoints } from './__fixtures__/telemetry-assertions.js';

let world: PermissionsWorld;
let harness: TelemetryTestHarness;

beforeAll(async () => {
  if ('error' in registration) throw registration.error;
  ({ harness } = registration);
  world = await openPermissionsWorld();
}, 60_000);

beforeEach(async () => {
  await harness.reset();
});

afterAll(async () => {
  await world.end();
});

/** Whether the write waited for the row, and what it answered. */
type Waited = Outcome & { readonly waited: boolean };
const waited = (outcome: Outcome): Waited => ({ ...outcome, waited: true });

const ROWS = {
  blueprint: `select id from catalog_blueprint
    where tenant_id = $1 and identifier = 'service' and $2::text is not null for update`,
  entity: `select id from catalog_entity
    where tenant_id = $1 and identifier = $2 and blueprint_id =
      (select id from catalog_blueprint where tenant_id = $1 and identifier = 'service')
    for update`,
};

/** Starts `write` while another connection has the row, and lets it go on after `change`. */
async function whileHeld(
  tenant: PermissionsTenant,
  row: keyof typeof ROWS,
  write: () => Promise<Outcome>,
  change: (client: PoolClient) => Promise<void>,
): Promise<Waited> {
  const client = await world.owner.connect();
  try {
    await client.query('begin');
    const { rows } = await client.query<{ pid: number }>('select pg_backend_pid() as pid');
    expect((await client.query(ROWS[row], [tenant.tenantId, 'api'])).rowCount).toBe(1);

    let isAnswered = false;
    const writing = write().finally(() => {
      isAnswered = true;
    });
    let isWaiting = false;
    await expect
      .poll(
        async () => {
          const { rowCount } = await world.owner.query(
            'select pid from pg_stat_activity where $1 = any(pg_blocking_pids(pid))',
            [rows[0]?.pid],
          );
          isWaiting = rowCount === 1;
          return isWaiting || isAnswered;
        },
        { interval: 10, timeout: 10_000 },
      )
      .toBe(true);
    await change(client);
    await client.query('commit');
    return { ...(await writing), waited: isWaiting };
  } finally {
    // It does nothing after the commit.
    await client.query('rollback');
    client.release();
  }
}

type Change = (client: PoolClient, tenant: PermissionsTenant) => Promise<void>;

async function changeOne(client: PoolClient, text: string, values: unknown[]): Promise<void> {
  expect((await client.query(text, values)).rowCount).toBe(1);
}

const setTitle =
  (title: string): Change =>
  (client, { tenantId }) =>
    changeOne(
      client,
      `update catalog_entity set title = $2, version = version + 1
        where tenant_id = $1 and identifier = 'api'`,
      [tenantId, title],
    );
const setTier =
  (tier: string): Change =>
  (client, { tenantId }) =>
    changeOne(
      client,
      `update catalog_entity
          set spec_properties = spec_properties || jsonb_build_object('tier', $2::text),
              version = version + 1, generation = generation + 1
        where tenant_id = $1 and identifier = 'api'`,
      [tenantId, tier],
    );
/** Points a relation of `api` to another entity. */
const point =
  (relation: string, target: string, scope = 'spec'): Change =>
  (client, { tenantId }) =>
    changeOne(
      client,
      `update catalog_entity_relation r
          set target_entity_id = (
            select t.id from catalog_entity t
             where t.tenant_id = $1 and t.identifier = $3 and t.blueprint_id = d.target_blueprint_id)
         from catalog_relation_definition d, catalog_entity e
        where r.tenant_id = $1 and d.tenant_id = $1 and d.id = r.relation_definition_id
          and d.identifier = $2 and e.tenant_id = $1 and e.id = r.source_entity_id
          and e.identifier = 'api' and r.scope = $4`,
      [tenantId, relation, target, scope],
    );
const setOwner = (team: string): Change => point('ownerTeam', team);
const setPermissions =
  (entities: unknown): Change =>
  (client, { tenantId }) =>
    world.permit(client, tenantId, { entities });

const OF_ALPHA = { relations: { ownerTeam: 'alpha' } };
const TIER = '/spec/properties/tier';

describe('What changes in between (3.5)', () => {
  describe('what somebody sends back', () => {
    async function ofOncall() {
      const tenant = await world.tenant({
        permissions: { entities: { update: {}, updateProperties: { oncall: { users: [ANA] } } } },
      });
      await tenant.put('api', { title: 'Old', properties: { oncall: 'eva' } });
      return { tenant, ana: tenant.as(personWith(ANA)) };
    }

    it('the title that somebody else changed is not written over', async () => {
      const { tenant, ana } = await ofOncall();
      const sent = { title: 'Old', properties: { oncall: 'ana' } };

      expect(
        await whileHeld(
          tenant,
          'entity',
          () => tenant.change(ana, 'api', sent),
          (client) => setTitle('New')(client, tenant),
        ),
      ).toEqual(waited(REFUSED));
      expect(await tenant.stored('api')).toMatchObject({
        title: 'New',
        spec: { properties: { oncall: 'eva' } },
      });
    });

    it('the title that is now the same is not a change', async () => {
      const { tenant, ana } = await ofOncall();
      const sent = { title: 'New', properties: { oncall: 'ana' } };

      expect(
        await whileHeld(
          tenant,
          'entity',
          () => tenant.change(ana, 'api', sent),
          (client) => setTitle('New')(client, tenant),
        ),
      ).toEqual(waited(DONE));
      expect(await tenant.stored('api')).toMatchObject({ title: 'New', version: 3 });
    });

    it('a value with a list that somebody else changed is not written over', async () => {
      const tenant = await world.tenant({
        permissions: { entities: { updateProperties: { tier: { teams: ['platform'] } } } },
      });
      await tenant.put('api', { properties: { tier: 'gold' } });

      expect(
        await whileHeld(
          tenant,
          'entity',
          () =>
            tenant.change(tenant.as(memberOf()), 'api', {
              properties: { tier: 'gold', note: 'new' },
            }),
          (client) => setTier('silver')(client, tenant),
        ),
      ).toEqual(waited(refusedFor(TIER)));
      expect((await tenant.stored('api'))?.spec.properties).toMatchObject({ tier: 'silver' });
      expect((await tenant.stored('api'))?.spec.properties).not.toHaveProperty('note');
    });

    it('nor a relation of the status', async () => {
      const tenant = await world.tenant({
        permissions: { entities: { updateRelations: { environment: { teams: ['platform'] } } } },
      });
      await tenant.put('api');
      const inProd = { relations: { environment: 'prod' } };
      expect(await tenant.observe(tenant.admin, 'api', inProd)).toEqual(DONE);

      expect(
        await whileHeld(
          tenant,
          'entity',
          () => tenant.observe(tenant.as(memberOf()), 'api', inProd),
          (client) => point('environment', 'staging', 'status')(client, tenant),
        ),
      ).toEqual(waited(refusedFor('/status/relations/environment')));
      expect((await tenant.stored('api'))?.status?.relations).toEqual({ environment: 'staging' });
    });
  });

  type Write = (tenant: PermissionsTenant, by: PermissionsTenant['admin']) => Promise<Outcome>;
  const note = { properties: { note: 'new' } };
  const CHANGES: readonly (readonly [string, 'update' | 'unregister', Write])[] = [
    ['an upsert', 'update', (tenant, by) => tenant.change(by, 'api', note)],
    ['the status', 'update', (tenant, by) => tenant.observe(by, 'api')],
    ['delete', 'unregister', (tenant, by) => tenant.remove(by, 'api')],
  ];
  const WRITES: readonly (readonly [string, 'register' | 'update' | 'unregister', Write])[] = [
    ['create', 'register', (tenant, by) => tenant.create(by, 'api', note)],
    ['an upsert of a new one', 'register', (tenant, by) => tenant.change(by, 'api', note)],
    ...CHANGES,
  ];

  describe.each(CHANGES)('the owner, for %s', (_write, action, run) => {
    it.each([
      ['beta', REFUSED],
      ['alpha', DONE],
    ])('it is decided with the new one: %s', async (next, expected) => {
      const tenant = await world.tenant({
        permissions: { entities: { [action]: { ownedByTeam: true } } },
      });
      await tenant.put('api', {
        relations: { ownerTeam: next === 'alpha' ? 'beta' : 'alpha' },
      });

      expect(
        await whileHeld(
          tenant,
          'entity',
          () => run(tenant, tenant.as(memberOf('alpha'))),
          (client) => setOwner(next)(client, tenant),
        ),
      ).toEqual(waited(expected));
      const stored = await tenant.stored('api');
      if (expected === REFUSED) {
        expect(stored).toMatchObject({ version: 1, status: null });
        expect(stored?.spec.properties).not.toHaveProperty('note');
      } else {
        expect(stored?.version).not.toBe(1);
      }
    });
  });

  describe.each(WRITES)('the permissions, for %s', (_write, action, run) => {
    const platform = { [action]: { teams: ['platform'] } };
    const everybody = { [action]: { roles: ['member'] } };

    /** The caller created `api`, and it has no owner: the general rule lets them. */
    async function waiting(before: unknown, after: unknown) {
      const tenant = await world.tenant(
        before === undefined ? {} : { permissions: { entities: before } },
      );
      if (action !== 'register') await tenant.put('api', {}, 'ana');
      const stored = await tenant.stored('api');
      const outcome = await whileHeld(
        tenant,
        'blueprint',
        () => run(tenant, tenant.as(memberOf('alpha'), { id: 'ana' })),
        (client) => setPermissions(after)(client, tenant),
      );
      return { outcome, before: stored, after: await tenant.stored('api') };
    }

    it('they take the permission away', async () => {
      const { outcome, before, after } = await waiting(everybody, platform);

      expect(outcome).toEqual(waited(REFUSED));
      expect(after).toEqual(before);
    });

    it('they give it', async () => {
      const { outcome, before, after } = await waiting(platform, everybody);

      expect(outcome).toEqual(waited(DONE));
      expect(after).not.toEqual(before);
    });

    it('they are the first ones, and take it away', async () => {
      const { outcome, before, after } = await waiting(undefined, platform);

      expect(outcome).toEqual(waited(REFUSED));
      expect(after).toEqual(before);
    });

    it('they are the first ones, and it still can', async () => {
      const { outcome, before, after } = await waiting(undefined, everybody);

      expect(outcome).toEqual(waited(DONE));
      expect(after).not.toEqual(before);
    });
  });

  it('the first list is the one of a value', async () => {
    const tenant = await world.tenant();
    await tenant.put('api', { properties: { tier: 'gold' } });

    expect(
      await whileHeld(
        tenant,
        'blueprint',
        () => tenant.change(tenant.as(memberOf()), 'api', { properties: { tier: 'silver' } }),
        (client) =>
          setPermissions({ updateProperties: { tier: { teams: ['platform'] } } })(client, tenant),
      ),
    ).toEqual(waited(refusedFor(TIER)));
    expect((await tenant.stored('api'))?.spec.properties).toMatchObject({ tier: 'gold' });
  });

  it('what points to an environment that is deleted is locked before it is decided', async () => {
    const tenant = await world.tenant({
      permissions: { entities: { updateRelations: { environment: { ownedByTeam: true } } } },
    });
    await tenant.permit({ entities: { unregister: { roles: ['member'] } } }, 'environment');
    await tenant.put('api', { relations: { ...OF_ALPHA.relations, environment: 'prod' } });

    expect(
      await whileHeld(
        tenant,
        'entity',
        () => tenant.removePlace(tenant.as(memberOf('alpha')), 'prod'),
        (client) => setOwner('beta')(client, tenant),
      ),
    ).toEqual({ code: 'CATALOG_REFERENCE_VIOLATION', waited: true });
    expect((await tenant.stored('api'))?.spec.relations).toEqual({
      ownerTeam: 'beta',
      environment: 'prod',
    });
    expect(await tenant.stored('prod', 'environment')).not.toBeNull();
  });
});

describe('The decisions are counted (Observability contract)', () => {
  it('a `set_value` is one more action, with no name of a person or a property', async () => {
    const tenant = await world.tenant({
      permissions: { entities: { updateProperties: { tier: { users: [ANA] } } } },
    });
    await tenant.put('api', { properties: { tier: 'gold' } });
    await harness.reset();
    const sent = { properties: { tier: 'silver' } };

    expect(await tenant.change(tenant.as(memberOf()), 'api', sent)).toEqual(refusedFor(TIER));
    expect(await tenant.change(tenant.as(personWith(ANA)), 'api', sent)).toEqual(DONE);

    await harness.forceFlush();
    const points = sumDataPoints(harness.metricExporter, 'tayzu.authz.decisions').filter(
      ({ attributes }) => attributes['tayzu.authz.action'] === 'set_value',
    );
    const attributes = (decision: string) => ({
      'tayzu.tenant.id': tenant.tenantId,
      'tayzu.authz.resource.kind': 'catalog_entity',
      'tayzu.authz.action': 'set_value',
      'tayzu.authz.decision': decision,
    });
    expect(points).toHaveLength(2);
    expect(points).toEqual(
      expect.arrayContaining([
        { attributes: attributes('deny'), value: 1 },
        { attributes: attributes('allow'), value: 1 },
      ]),
    );
    const denied = finishedLogRecords(harness.logExporter, 'catalog.security.authz_denied');
    expect(denied.map((record) => record.attributes['tayzu.authz.action'])).toEqual(['set_value']);
    expect(JSON.stringify(denied.map((record) => record.attributes))).not.toMatch(/tier|@/);
  });
});
