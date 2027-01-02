/**
 * Task 3.3 of 015-platform-admin-audit-log (design D3, D4, Q2, Q5; spec `audit-log`, "The history of an
 * entity"), against PostgreSQL and the real Cerbos with the repo's `policies/`.
 *
 * > - **Who changed the tier**: WHEN a member opens the history of a service THEN they see who changed
 * >   `tier`, when, and its value before and after
 * > - **An entity of another organization**: WHEN somebody asks for the history of an entity of another
 * >   organization THEN the answer is the same as for one that does not exist
 * > - **A person**: WHEN a member asks for the history of a person THEN it is refused, and an
 * >   administrator gets it
 * > - **The same identifier twice**: GIVEN an entity that was deleted, and another one with its
 * >   identifier WHEN somebody opens the history of the second THEN it starts when the second was created
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Import order is load-bearing: the harness must register before any module
// that creates instruments at import time (see pipeline.int.test.ts).
import { registration, type TelemetryTestHarness } from './__fixtures__/registered-harness.js';
import {
  auditLogOf,
  bytesOf,
  daysAgo,
  MIB,
  namesOf,
  rowsOf,
} from './__fixtures__/audit-log-helpers.js';
import { blueprintRowId, seedEntity } from './__fixtures__/blueprint-test-helpers.js';
import {
  ADMIN,
  DONE,
  MODERATOR,
  memberOf,
  openPermissionsWorld,
  personWith,
  type PermissionsWorld,
} from './__fixtures__/entity-permissions-helpers.js';
import { allPages } from './__fixtures__/rule-exceptions-helpers.js';
import { refusal } from './__fixtures__/scorecard-helpers.js';
import { finishedLogRecords, onlySpan } from './__fixtures__/telemetry-assertions.js';

const SPAN = 'catalog.audit_log.of_entity';
const API = { blueprint: 'service', entity: 'api' };

let world: PermissionsWorld;
let harness: TelemetryTestHarness;
let log: ReturnType<typeof auditLogOf>;

beforeAll(async () => {
  if ('error' in registration) throw registration.error;
  ({ harness } = registration);
  world = await openPermissionsWorld();
  log = auditLogOf({ pool: world.app });
}, 60_000);

beforeEach(async () => {
  await harness.reset();
});

afterAll(async () => {
  await world.end();
}, 60_000);

/** The organization of `openPermissionsWorld`, with a member, and rows that the test writes. */
async function newTenant() {
  const tenant = await world.tenant();
  return {
    ...tenant,
    member: tenant.as(memberOf(), { id: 'reader' }),
    eva: tenant.as(ADMIN, { id: 'eva' }),
    rows: rowsOf(world.owner, tenant.tenantId),
    /** An entity that no change tells of. */
    seed: async (identifier: string): Promise<void> => {
      const db = drizzle(world.owner);
      const blueprint = await blueprintRowId(db, tenant.tenantId, 'service');
      await seedEntity(db, tenant.tenantId, blueprint, identifier);
    },
  };
}
const tier = (value: string) => ({ properties: { tier: value } });

describe('The history of an entity (015 task 3.3)', () => {
  it('Who changed the tier', async () => {
    const { member, admin, eva, put, change, observe } = await newTenant();
    const from = Date.now();
    await put('api', { ...tier('gold'), relations: { ownerTeam: 'alpha' } });
    await put('web', tier('gold'));
    expect(await change(eva, 'api', { title: 'New name', ...tier('silver') })).toEqual(DONE);
    expect(await observe(admin, 'api')).toEqual(DONE);
    const { readNames } = namesOf({ eva: 'Eva Gil' });

    const page = await auditLogOf({ pool: world.app, readNames }).ofEntity(member, API);

    const common = { kind: 'entity', blueprint: 'service' };
    expect(page.items).toMatchObject([
      {
        ...common,
        action: 'updated',
        // Nobody has this name any more.
        actor: { type: 'user', id: 'admin-1', name: null },
        changedFields: ['status'],
        after: { status: { properties: { health: 'good' } } },
      },
      {
        ...common,
        action: 'updated',
        actor: { type: 'user', id: 'eva', name: 'Eva Gil' },
        resource: { id: 'api', name: 'New name' },
        changedFields: ['properties', 'title'],
        before: { title: 'Stored', ...tier('gold') },
        after: { title: 'New name', ...tier('silver') },
      },
      {
        ...common,
        action: 'created',
        resource: { id: 'api', name: 'Stored' },
        before: null,
        after: { ...tier('gold'), relations: { ownerTeam: 'alpha' } },
      },
    ]);
    for (const { occurredAt } of page.items) {
      expect(Math.abs(Date.parse(occurredAt) - from)).toBeLessThan(60_000);
    }
    expect(Object.keys(page)).toEqual(['items']);
  });

  it('no email of who did it, and the log of the administrator keeps it', async () => {
    const { member, admin, eva, put, change } = await newTenant();
    await put('api', { properties: { oncall: 'on-call@example.com' } });
    await change(eva, 'api', tier('gold'));
    const agent = {
      ...admin,
      actor: {
        type: 'agent' as const,
        id: 'bot',
        onBehalfOf: { type: 'user' as const, id: 'eva' },
      },
    };
    await change(agent, 'api', tier('silver'));
    const { readNames } = namesOf({ eva: 'eva@example.com', 'admin-1': 'Root' });
    const named = auditLogOf({ pool: world.app, readNames });

    const { items } = await named.ofEntity(member, API);

    expect(items).toMatchObject([
      { actor: { id: 'bot', name: null }, onBehalfOf: { id: 'eva', name: null } },
      { actor: { id: 'eva', name: null } },
      { actor: { name: 'Root' }, after: { properties: { oncall: 'on-call@example.com' } } },
    ]);
    const withoutValues = items.map((item) => ({ ...item, before: null, after: null }));
    expect(JSON.stringify(withoutValues)).not.toContain('@');
    const all = await named.list(admin, { resource: 'api' });
    expect(all.items[1]?.actor.name).toBe('eva@example.com');
  });

  it('The same identifier twice', async () => {
    const { member, admin, put, change, remove } = await newTenant();
    await put('api', tier('first'));
    await change(admin, 'api', tier('still the first'));
    await remove(admin, 'api');
    await put('api', tier('second'));
    await change(admin, 'api', tier('third'));

    const pages = await allPages((cursor) =>
      log.ofEntity(member, { ...API, pageSize: 1, ...(cursor !== undefined && { cursor }) }),
    );

    expect(pages.flat()).toMatchObject([
      { action: 'updated', before: tier('second'), after: tier('third') },
      { action: 'created', before: null, after: tier('second') },
    ]);
    expect(JSON.stringify(pages)).not.toContain('first');
  });

  it('one whose creation is not stored starts at its first change', async () => {
    const { member, admin, seed, change } = await newTenant();
    await seed('api');
    await change(admin, 'api', tier('gold'));
    await change(admin, 'api', tier('silver'));

    const { items, ...rest } = await log.ofEntity(member, API);

    expect(items.map(({ action }) => action)).toEqual(['updated', 'updated']);
    expect(items[0]).toMatchObject({ before: tier('gold'), after: tier('silver') });
    expect(rest).toEqual({});
  });

  it('no result of a rule and no timer, and they are not what was there before', async () => {
    const { member, admin, put, change, rows } = await newTenant();
    await put('api', tier('gold'));
    const snapshot = { title: 'marker', spec: { ...tier('marker'), relations: {} } };
    await rows.change({ kind: 'rule_result', snapshot });
    await rows.change({ action: 'timer_expired', snapshot });
    await change(admin, 'api', tier('silver'));

    const { items } = await log.ofEntity(member, API);

    expect(items.map(({ action }) => action)).toEqual(['updated', 'created']);
    expect(items[0]?.before).toMatchObject(tier('gold'));
    expect(JSON.stringify(items)).not.toContain('marker');
  });

  it('a year with no change is in the same answer', async () => {
    const { member, admin, seed, change, rows } = await newTenant();
    await seed('api');
    await rows.change({ action: 'created', at: daysAgo(400) });
    await change(admin, 'api', tier('gold'));

    const { items, ...rest } = await log.ofEntity(member, API);

    expect(items.map(({ action }) => action)).toEqual(['updated', 'created']);
    expect(rest).toEqual({});
  });
});

describe('Its pages (015 task 3.3; design D5)', () => {
  it('repeat and lose nothing while it changes', async () => {
    const { member, admin, put, change } = await newTenant();
    await put('api', tier('0'));
    for (const value of ['1', '2', '3']) await change(admin, 'api', tier(value));

    const first = await log.ofEntity(member, { ...API, pageSize: 2 });
    await change(admin, 'api', tier('4'));
    const second = await log.ofEntity(member, { ...API, pageSize: 2, cursor: first.cursor });

    expect([...first.items, ...second.items].map(({ after }) => after)).toMatchObject(
      ['3', '2', '1', '0'].map(tier),
    );
    expect(second.cursor).toBeUndefined();
  });

  it('at most 1 MiB of values, and at least one record', async () => {
    const { member, seed, rows } = await newTenant();
    await seed('api');
    const ids: string[] = [];
    for (const bytes of [300_000, 1.2 * MIB, 200_000, 200_000, 200_000, 200_000]) {
      const spec = { properties: { note: 'x'.repeat(bytes) }, relations: {} };
      ids.push(await rows.change({ snapshot: { title: 'The api', spec } }));
    }

    const pages = await allPages((cursor) =>
      log.ofEntity(member, { ...API, ...(cursor !== undefined && { cursor }) }),
    );

    expect(pages.flat().map(({ id }) => id)).toEqual(ids.reverse());
    for (const items of pages) {
      expect(items.length).toBeGreaterThan(0);
      if (items.length > 1) expect(bytesOf(items)).toBeLessThanOrEqual(MIB);
    }
  });

  it.each([{ pageSize: 0 }, { pageSize: 201 }, { cursor: 'not a cursor' }, { kinds: ['entity'] }])(
    '%j is not valid',
    async (input) => {
      const { member, put } = await newTenant();
      await put('api');

      expect(await refusal(log.ofEntity(member, { ...API, ...input }))).toMatchObject({
        code: 'CATALOG_VALIDATION_FAILED',
      });
    },
  );
});

describe('Who sees it (015 task 3.3; design D4)', () => {
  it('An entity of another organization, one that does not exist and one that is not seen', async () => {
    const [own, other] = [await newTenant(), await newTenant()];
    await other.put('theirs');
    await own.put('hidden', { relations: { ownerTeam: 'beta' } });
    await own.put('removed');
    await own.remove(own.admin, 'removed');
    // Sees only the entities of their teams.
    const alpha = own.as({ roles: ['viewer'], teams: ['alpha'] });
    const ask = (entity: string, by = own.member) =>
      refusal(log.ofEntity(by, { blueprint: 'service', entity }));

    const missing = await ask('missing');

    expect(missing.code).toBe('CATALOG_NOT_FOUND');
    expect(await ask('theirs')).toEqual(missing);
    expect(await ask('removed')).toEqual(missing);
    // For who cannot see an entity, one that is there is as one that is not.
    const refused = await ask('hidden', alpha);
    expect(await ask('missing', alpha)).toEqual(refused);
    expect(await ask('theirs', alpha)).toEqual(refused);
  });

  it('whoever sees it by its team, and not the one of another team', async () => {
    const { as, put } = await newTenant();
    await put('api', { relations: { ownerTeam: 'alpha' } });
    const of = (team: string) => as({ roles: ['viewer'], teams: [team] });

    expect((await log.ofEntity(of('alpha'), API)).items).toHaveLength(1);
    expect(await refusal(log.ofEntity(of('beta'), API))).toEqual(
      await refusal(log.ofEntity(of('beta'), { ...API, entity: 'missing' })),
    );
  });

  it('without a tenant it is refused', async () => {
    const call = log.ofEntity({ actor: { type: 'user', id: 'ana' }, principal: ADMIN }, API);
    expect((await refusal(call)).code).toBe('CATALOG_CONTEXT_REQUIRED');
  });

  it('A person', async () => {
    const { as, admin, tenantId } = await newTenant();
    const email = 'ana@example.com';
    const person = { blueprint: '_user', entity: email };
    await world.entities.create(as(ADMIN, { type: 'system', id: 'seed' }), {
      blueprint: '_user',
      identifier: email,
      title: 'Ana Pérez',
      spec: { properties: { status: 'Active' } },
    });
    const ofUsers = { ...MODERATOR, moderatedBlueprints: ['_user'] };

    for (const caller of [memberOf(), personWith(email), ofUsers]) {
      const refused = await refusal(log.ofEntity(as(caller), person));
      expect(refused.code).toBe('AUTH_FORBIDDEN');
      const missing = { ...person, entity: 'nobody@example.com' };
      expect(await refusal(log.ofEntity(as(caller), missing)), 'nor if it exists').toEqual(refused);
    }

    await harness.reset();
    const { items } = await log.ofEntity(admin, person);
    expect(items).toMatchObject([
      { action: 'created', kind: 'person', resource: { id: email, name: 'Ana Pérez' } },
    ]);
    await harness.forceFlush();
    const { attributes } = onlySpan(harness.spanExporter, SPAN);
    expect(attributes['tayzu.tenant.id']).toBe(tenantId);
    expect(JSON.stringify(attributes)).not.toContain('@');
    const nobody = { ...person, entity: 'nobody@example.com' };
    expect((await refusal(log.ofEntity(admin, nobody))).code).toBe('CATALOG_NOT_FOUND');
  });
});

describe('Its telemetry (015 task 3.3, "Observability contract")', () => {
  it('the span has how many, and no log event says that it was read', async () => {
    const { member, admin, put, change } = await newTenant();
    await put('api', tier('marker-value'));
    await change(admin, 'api', tier('gold'));
    await harness.reset();

    await log.ofEntity(member, API);
    await harness.forceFlush();

    const { attributes } = onlySpan(harness.spanExporter, SPAN);
    expect(attributes).toMatchObject({
      'tayzu.catalog.operation': 'audit_log.of_entity',
      'tayzu.catalog.blueprint.identifier': 'service',
      'tayzu.catalog.result.count': 2,
    });
    expect(JSON.stringify(attributes)).not.toContain('marker-value');
    expect(finishedLogRecords(harness.logExporter, 'catalog.audit.log_read')).toEqual([]);
  });

  it('the span never has what is no identifier of a blueprint', async () => {
    const { member } = await newTenant();
    await harness.reset();

    await refusal(log.ofEntity(member, { ...API, blueprint: 'somebody@example.com' }));
    await harness.forceFlush();

    const { attributes } = onlySpan(harness.spanExporter, SPAN);
    expect(JSON.stringify(attributes)).not.toContain('@');
  });
});
