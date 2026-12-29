/**
 * Task 2.3 of 014-governance-and-policy-simulation (design D1, D5, D8; spec `auth-and-rbac`,
 * "A blueprint has its own permissions"): to read and to save the permissions of a blueprint,
 * against PostgreSQL and the real Cerbos with the repo's `policies/`.
 *
 * > - **Another organization**: WHEN somebody asks for the permissions of a blueprint of another
 * >   organization THEN the answer is the same as for one that does not exist
 *
 * What the parser refuses is tested in `../domain/blueprint-permissions.test.ts`, and that the
 * route asks for a recent second factor in `../api/blueprint-permissions-router.int.test.ts`.
 */
import { runMigrations } from '@tayzu/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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
  acquireBlueprintRowLock,
  blueprintRowLocation,
  waitForBlueprintRowWaiters,
} from './__fixtures__/entity-b-test-helpers.js';
import { answer, teamSeeds } from './__fixtures__/team-test-helpers.js';
import { finishedLogRecords, onlySpan } from './__fixtures__/telemetry-assertions.js';
import type { CatalogContext } from '../domain/context.js';
import { defaultCatalogLimits } from '../domain/limits.js';
import {
  createBlueprintPermissionsService,
  type BlueprintPermissionsService,
} from './blueprint-permissions.js';
import {
  createBlueprintService,
  type BlueprintService,
  type CreateBlueprintInput,
} from './blueprints.js';

const text = (title: string) => ({ type: 'string', title: { en: title } });

/** The names of the fields are unusual, so that they can be looked for in the telemetry. */
const SERVICE: CreateBlueprintInput = {
  identifier: 'service',
  title: { en: 'Service' },
  schema: { properties: { markerTier: text('Tier'), language: text('Language') }, required: [] },
  relations: { markerRuns: { title: { en: 'Runs' }, target: 'service' } },
};

/** Only `explain` asks who somebody is. */
const nobody = () => Promise.resolve(undefined);

const NOTHING_UNKNOWN = { teams: [], users: [], properties: [], relations: [] };
const NONE = { permissions: null, version: null, unknown: NOTHING_UNKNOWN };

/** The example of D1: five lists. */
const example = (person: string) => ({
  entities: {
    register: { teams: ['platform'] },
    update: { roles: ['member'], ownedByTeam: true },
    unregister: { users: [person] },
    updateProperties: { markerTier: { teams: ['security'] } },
    updateRelations: { markerRuns: { ownedByTeam: true } },
  },
});
const registerBy = (...teams: string[]) => ({ entities: { register: { teams } } });

function as(
  tenantId: string,
  type: CatalogContext['actor']['type'],
  principal: NonNullable<CatalogContext['principal']>,
): CatalogContext {
  return { tenantId, actor: { type, id: `${type}-1` }, principal };
}
const admin = (tenantId: string) => as(tenantId, 'user', ADMIN_PRINCIPAL);

function registeredHarness(): TelemetryTestHarness {
  if ('error' in registration) {
    throw new Error(`harness registration failed: ${String(registration.error)}`, {
      cause: registration.error,
    });
  }
  return registration.harness;
}

describe('The permissions of a blueprint (014 task 2.3; design D1, D5, D8)', () => {
  const harness = registeredHarness();
  let owner: TestDb;
  let pool: TestDb['$client'];
  let blueprints: BlueprintService;
  let permissions: BlueprintPermissionsService;
  let seeds: ReturnType<typeof teamSeeds>;

  beforeAll(async () => {
    owner = connectAsOwner(databaseUrl());
    await runMigrations(owner.$client);
    pool = connect(databaseUrl()).$client;
    blueprints = createBlueprintService({ pool, authz });
    permissions = createBlueprintPermissionsService({ pool, authz, readCaller: nobody });
    seeds = teamSeeds(pool, owner);
  }, 60_000);

  afterAll(async () => {
    await endQuietly(pool);
    await endQuietly(owner.$client);
  }, 60_000);

  /** A tenant with `service`, two teams and a person. The telemetry of the setup is dropped. */
  async function newTenant(): Promise<{ tenantId: string; person: string }> {
    const tenantId = await seeds.newTenant('platform', 'security');
    const person = await seeds.seedPerson(tenantId);
    await blueprints.create(admin(tenantId), SERVICE);
    await harness.reset();
    return { tenantId, person };
  }

  const get = (tenantId: string, blueprint = 'service') =>
    permissions.get(admin(tenantId), { blueprint });
  const set = (tenantId: string, document: unknown, expectedVersion?: number) =>
    permissions.set(admin(tenantId), {
      blueprint: 'service',
      permissions: document,
      ...(expectedVersion !== undefined && { expectedVersion }),
    });

  async function storedRows(tenantId: string): Promise<Record<string, unknown>[]> {
    const { rows } = await owner.execute(sql`
      select permissions, version, updated_at, updated_by_type, updated_by_id
      from catalog_blueprint_permissions where tenant_id = ${tenantId}
    `);
    return rows;
  }

  async function entityId(tenantId: string, identifier: string): Promise<string> {
    const { rows } = await owner.execute<{ id: string }>(sql`
      select id from catalog_entity where tenant_id = ${tenantId} and identifier = ${identifier}
    `);
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('the entity was not seeded');
    return id;
  }

  async function audits(tenantId: string) {
    await harness.forceFlush();
    return finishedLogRecords(harness.logExporter, 'catalog.audit.mutation')
      .map(({ attributes }) => attributes)
      .filter(
        (attributes) =>
          attributes['tayzu.tenant.id'] === tenantId &&
          attributes['tayzu.catalog.resource.kind'] === 'blueprint_permissions',
      );
  }

  /** Refused at `path`, and the answer does not repeat `name`. */
  async function expectRefused(saving: Promise<unknown>, path: string, name: string) {
    const error = await expectCatalogErrorCode(saving, 'CATALOG_VALIDATION_FAILED');
    expect(error.issues?.map((issue) => issue.path)).toEqual([path]);
    const { message, issues, details } = error;
    expect(JSON.stringify({ message, issues, details })).not.toContain(name);
  }

  describe('to read and to save them', () => {
    it('answers null for a blueprint with none', async () => {
      const { tenantId } = await newTenant();
      expect(await get(tenantId)).toEqual(NONE);
    });

    it('answers the document as it was given, and who saved it is stored', async () => {
      const { tenantId, person } = await newTenant();
      const first = { permissions: example(person), version: 1, unknown: NOTHING_UNKNOWN };
      expect(await set(tenantId, example(person))).toEqual(first);
      expect(await get(tenantId)).toEqual(first);
      expect(await storedRows(tenantId)).toMatchObject([
        { version: 1, updated_by_type: 'user', updated_by_id: 'user-1' },
      ]);

      // The whole document is replaced.
      const second = {
        permissions: registerBy('security'),
        version: 2,
        unknown: NOTHING_UNKNOWN,
      };
      expect(await set(tenantId, registerBy('security'), 1)).toEqual(second);
      expect(await get(tenantId)).toEqual(second);
    });

    it('a save that changes nothing keeps the version and has no audit', async () => {
      const { tenantId, person } = await newTenant();
      const first = await set(tenantId, example(person));
      const before = await storedRows(tenantId);
      await harness.reset();

      expect(await set(tenantId, example(person), 1)).toEqual(first);
      expect(await storedRows(tenantId)).toEqual(before);
      expect(await audits(tenantId)).toEqual([]);
    });
  });

  it.each([
    ['a member', 'user', { roles: ['member'] }],
    ['a moderator of it', 'user', { roles: ['member'], moderatedBlueprints: ['service'] }],
    ['an integration', 'integration', { roles: ['integration'] }],
    ['a workflow', 'workflow', { roles: ['workflow'] }],
  ] as const)('%s neither sees nor changes them', async (_who, type, principal) => {
    const { tenantId } = await newTenant();
    await set(tenantId, registerBy('platform'));
    const before = await storedRows(tenantId);
    await harness.reset();
    const caller = as(tenantId, type, principal);

    const input = { blueprint: 'service', permissions: registerBy('security'), expectedVersion: 1 };
    const answers = [
      await answer(permissions.get(caller, { blueprint: 'service' })),
      await answer(permissions.set(caller, input)),
    ];
    expect(answers.map(({ code }) => code)).toEqual(['AUTH_FORBIDDEN', 'AUTH_FORBIDDEN']);
    expect(await storedRows(tenantId)).toEqual(before);

    expect(await audits(tenantId)).toEqual([]);
    const denied = finishedLogRecords(harness.logExporter, 'catalog.security.authz_denied')
      .map(({ attributes }) => attributes)
      .filter((attributes) => attributes['tayzu.tenant.id'] === tenantId);
    const check = {
      'tayzu.authz.resource.kind': 'catalog_blueprint',
      'tayzu.authz.action': 'manage_permissions',
    };
    expect(denied).toMatchObject([check, check]);
  });

  it('the ones that nobody can read are told, and can be saved again (task 6.3)', async () => {
    const { tenantId } = await newTenant();
    await set(tenantId, registerBy('platform'));
    await set(tenantId, registerBy('security'), 1);
    expect(await get(tenantId)).not.toHaveProperty('isUnreadable');
    await owner.execute(sql`
      update catalog_blueprint_permissions
      set permissions = '{"entities":{"update":{"teams":"x"}}}'::jsonb where tenant_id = ${tenantId}
    `);

    expect(await get(tenantId)).toEqual({
      permissions: null,
      version: 2,
      unknown: NOTHING_UNKNOWN,
      isUnreadable: true,
    });
    await expectCatalogErrorCode(set(tenantId, registerBy('platform')), 'CATALOG_VERSION_CONFLICT');

    const saved = { permissions: registerBy('platform'), version: 3, unknown: NOTHING_UNKNOWN };
    // What `set` answers has no prototype, on purpose.
    const answer = structuredClone(await set(tenantId, registerBy('platform'), 2));
    expect(answer).toStrictEqual(saved);
    expect(await get(tenantId)).toStrictEqual(saved);
  });

  describe('the version', () => {
    it('is a conflict when it is not the stored one', async () => {
      const { tenantId } = await newTenant();
      const conflict = (saving: Promise<unknown>) =>
        expectCatalogErrorCode(saving, 'CATALOG_VERSION_CONFLICT');

      await conflict(set(tenantId, registerBy('platform'), 1));
      expect(await storedRows(tenantId)).toEqual([]);

      await set(tenantId, registerBy('platform'));
      await conflict(set(tenantId, registerBy('security')));
      await set(tenantId, registerBy('security'), 1);
      await conflict(set(tenantId, registerBy('platform'), 1));
      expect(await get(tenantId)).toMatchObject({
        permissions: registerBy('security'),
        version: 2,
      });
    });

    it.each([
      ['the first ones', false],
      ['the next ones', true],
    ])('two at the same time, %s: one is saved, the other is a conflict', async (_what, exist) => {
      const { tenantId } = await newTenant();
      if (exist) await set(tenantId, registerBy());
      const documents = [registerBy('platform'), registerBy('security')];

      const answers = await Promise.all(
        documents.map((document) => answer(set(tenantId, document, exist ? 1 : undefined))),
      );
      const codes = answers.map(({ code }) => code);
      expect([...codes].sort()).toEqual(['CATALOG_VERSION_CONFLICT', 'ok']);
      expect(await get(tenantId)).toMatchObject({
        permissions: documents[codes.indexOf('ok')],
        version: exist ? 2 : 1,
      });
    });
  });

  describe('what is refused', () => {
    // An entity of `service` has this name, so it is not enough that some entity has it.
    const GHOST = 'ghost';
    const GHOST_PERSON = 'ghost@example.test';

    it.each([
      ['a team to register', { register: { teams: [GHOST] } }, '/entities/register/teams'],
      [
        'a team to change, after one that exists',
        { update: { teams: ['platform', GHOST] } },
        '/entities/update/teams',
      ],
      [
        'a person to delete',
        { unregister: { users: [GHOST_PERSON] } },
        '/entities/unregister/users',
      ],
      [
        'a team of a property',
        { updateProperties: { markerTier: { teams: [GHOST] } } },
        '/entities/updateProperties',
      ],
      [
        'a person of a relation',
        { updateRelations: { markerRuns: { users: [GHOST_PERSON] } } },
        '/entities/updateRelations',
      ],
      ['a property', { updateProperties: { ghost: {} } }, '/entities/updateProperties'],
      ['a relation', { updateRelations: { ghost: {} } }, '/entities/updateRelations'],
    ])('%s that does not exist', async (_what, entities, path) => {
      const { tenantId } = await newTenant();
      for (const identifier of [GHOST, GHOST_PERSON]) {
        await seeds.entities.create(admin(tenantId), {
          blueprint: 'service',
          identifier,
          title: 'Not a team nor a person',
        });
      }
      await expectRefused(set(tenantId, { entities }), path, GHOST);
      expect(await storedRows(tenantId)).toEqual([]);
    });

    it('a document that the parser refuses', async () => {
      const { tenantId } = await newTenant();
      const document = { entities: { update: { ghost: [] } } };
      await expectRefused(set(tenantId, document), '/entities/update', GHOST);
      expect(await storedRows(tenantId)).toEqual([]);
    });

    it('more than the limits of the service', async () => {
      const { tenantId } = await newTenant();
      const limited = createBlueprintPermissionsService({
        pool,
        authz,
        readCaller: nobody,
        limits: {
          ...defaultCatalogLimits,
          permissions: { ...defaultCatalogLimits.permissions, maxTeams: 1 },
        },
      });
      const error = await expectCatalogErrorCode(
        limited.set(admin(tenantId), {
          blueprint: 'service',
          permissions: registerBy('platform', 'security'),
        }),
        'CATALOG_LIMIT_EXCEEDED',
      );
      expect(error.details).toEqual({ limit: 'permissions.maxTeams' });
    });

    it('a blueprint of the system', async () => {
      const { tenantId } = await newTenant();
      await expectCatalogErrorCode(
        permissions.set(admin(tenantId), {
          blueprint: '_user',
          permissions: registerBy('platform'),
        }),
        'CATALOG_RESERVED_IDENTIFIER',
      );
      expect(await storedRows(tenantId)).toEqual([]);
    });
  });

  it('what is deleted later is told as unknown, and does not stop another save', async () => {
    const { tenantId, person } = await newTenant();
    const document = {
      entities: {
        update: { teams: ['security', 'platform'], users: [person] },
        updateProperties: { markerTier: { teams: ['security'] } },
        updateRelations: { markerRuns: {} },
      },
    };
    await set(tenantId, document);
    await seeds.deleteEntity(tenantId, '_team', 'security');
    await seeds.deleteEntity(tenantId, '_team', 'platform');
    await seeds.deleteEntity(tenantId, '_user', person);
    await blueprints.update(admin(tenantId), {
      ...SERVICE,
      schema: { properties: { language: text('Language') }, required: [] },
      relations: {},
    });

    const unknown = {
      teams: ['platform', 'security'],
      users: [person],
      properties: ['markerTier'],
      relations: ['markerRuns'],
    };
    expect(await get(tenantId)).toEqual({ permissions: document, version: 1, unknown });

    const next = { entities: { ...document.entities, register: { roles: ['member'] } } };
    expect(await set(tenantId, next, 1)).toEqual({ permissions: next, version: 2, unknown });

    // One that was never there is still refused.
    const other = { entities: { ...next.entities, unregister: { teams: ['ghost'] } } };
    await expectRefused(set(tenantId, other, 2), '/entities/unregister/teams', 'ghost');

    // D1: a property that comes back is protected again.
    await blueprints.update(admin(tenantId), SERVICE);
    expect(await get(tenantId)).toEqual({
      permissions: next,
      version: 2,
      unknown: { ...unknown, properties: [], relations: [] },
    });

    // They can be taken out too.
    expect(await set(tenantId, { entities: {} }, 2)).toEqual({
      permissions: { entities: {} },
      version: 3,
      unknown: NOTHING_UNKNOWN,
    });
  });

  it('to save the definition keeps them, and to delete the blueprint deletes them', async () => {
    const { tenantId, person } = await newTenant();
    const saved = await set(tenantId, example(person));
    await blueprints.update(admin(tenantId), { ...SERVICE, title: { en: 'Another title' } });
    expect(await get(tenantId)).toEqual(saved);

    await blueprints.delete(admin(tenantId), { identifier: 'service' });
    expect(await storedRows(tenantId)).toEqual([]);
    await blueprints.create(admin(tenantId), SERVICE);
    expect(await get(tenantId)).toEqual(NONE);
  });

  it('a save waits while a write of an entity holds the blueprint', async () => {
    const { tenantId } = await newTenant();
    const location = await blueprintRowLocation(owner, tenantId, 'service');
    const held = await acquireBlueprintRowLock(owner.$client, tenantId, 'service', 'share');
    const saving = answer(set(tenantId, registerBy('platform')));
    try {
      await waitForBlueprintRowWaiters(owner, location, 1);
      expect(await storedRows(tenantId)).toEqual([]);
    } finally {
      await held.release();
    }
    expect(await saving).toEqual({ code: 'ok' });
    expect(await get(tenantId)).toMatchObject({ version: 1 });
  });

  describe('two organizations', () => {
    it('Another organization', async () => {
      const { tenantId } = await newTenant();
      await set(tenantId, registerBy('platform'));
      const before = await storedRows(tenantId);

      const other = admin(randomTenantId());
      for (const ask of [
        (blueprint: string) => permissions.get(other, { blueprint }),
        (blueprint: string) =>
          permissions.set(other, { blueprint, permissions: { entities: { register: {} } } }),
      ]) {
        const missing = await answer(ask('missing'));
        expect(missing).toMatchObject({ code: 'CATALOG_NOT_FOUND' });
        expect(await answer(ask('service'))).toEqual(missing);
      }
      expect(await storedRows(tenantId)).toEqual(before);
    });

    it('with the same blueprint, neither has the permissions, the teams or the people of the other', async () => {
      const one = await newTenant();
      const two = await newTenant();
      await seeds.seedTeam(one.tenantId, 'only-one');
      const saved = await set(one.tenantId, registerBy('only-one'));
      expect(await get(two.tenantId)).toEqual(NONE);

      const { tenantId } = two;
      await expectRefused(
        set(tenantId, registerBy('only-one')),
        '/entities/register/teams',
        'only-one',
      );
      await expectRefused(
        set(tenantId, { entities: { register: { users: [one.person] } } }),
        '/entities/register/users',
        one.person,
      );
      await set(tenantId, registerBy('platform'));
      expect(await get(one.tenantId)).toEqual(saved);
    });
  });

  describe('telemetry', () => {
    it('each change is audited, with the names of what changed and the internal ids', async () => {
      const { tenantId, person } = await newTenant();
      const platform = await entityId(tenantId, 'platform');
      const security = await entityId(tenantId, 'security');
      const personId = await entityId(tenantId, person);
      const tier = { markerTier: { users: [person] } };
      const runs = { markerRuns: { ownedByTeam: true } };

      await set(tenantId, {
        entities: { register: { teams: ['platform'] }, updateProperties: tier },
      });
      // The person goes to another list, so they neither enter nor leave.
      await set(
        tenantId,
        {
          entities: { register: { teams: ['security'], users: [person] }, updateRelations: runs },
        },
        1,
      );
      await set(
        tenantId,
        { entities: { update: {}, unregister: { roles: ['member'] }, updateRelations: runs } },
        2,
      );
      await answer(set(tenantId, registerBy('platform')));

      const audit = (
        version: number,
        changed: string[],
        added: string[],
        removed: string[],
      ): Record<string, unknown> => ({
        'tayzu.actor.type': 'user',
        'tayzu.actor.id': 'user-1',
        'tayzu.catalog.mutation': version === 1 ? 'created' : 'updated',
        'tayzu.catalog.resource.identifier': 'service',
        'tayzu.catalog.version': version,
        'tayzu.catalog.permissions.changed': changed,
        'tayzu.catalog.permissions.added': [...added].sort(),
        'tayzu.catalog.permissions.removed': [...removed].sort(),
      });
      expect(await audits(tenantId)).toMatchObject([
        audit(1, ['register', 'updateProperties'], [platform, personId], []),
        audit(2, ['register', 'updateProperties', 'updateRelations'], [security], [platform]),
        audit(3, ['register', 'unregister', 'update'], [], [security, personId]),
      ]);
    });

    it('each operation has its span, with how many lists there are', async () => {
      const { tenantId, person } = await newTenant();
      const listed = async (operation: 'get' | 'set') => {
        await harness.forceFlush();
        const { attributes } = onlySpan(
          harness.spanExporter,
          `catalog.blueprint.permissions.${operation}`,
        );
        await harness.reset();
        expect(attributes['tayzu.tenant.id']).toBe(tenantId);
        return attributes['tayzu.catalog.permissions.listed'];
      };

      await get(tenantId);
      expect(await listed('get')).toBe(0);
      await set(tenantId, example(person));
      expect(await listed('set')).toBe(5);
      await get(tenantId);
      expect(await listed('get')).toBe(5);
    });

    it('no email and no name of a field is in a span, a log or a metric', async () => {
      const { tenantId, person } = await newTenant();
      await set(tenantId, example(person));
      await get(tenantId);
      await set(tenantId, registerBy('platform'), 1);
      // The refused ones too.
      const missing = 'ghost@example.test';
      await answer(set(tenantId, { entities: { update: { users: [missing] } } }, 2));
      await answer(set(tenantId, { entities: { updateProperties: { markerGhost: {} } } }, 2));
      await answer(set(tenantId, example(person)));
      await harness.forceFlush();

      const spans = harness.spanExporter
        .getFinishedSpans()
        .map(({ name, attributes, events, status }) => ({ name, attributes, events, status }));
      const logs = [...harness.logExporter.getFinishedLogRecords()].map(
        ({ eventName, body, attributes }) => ({ eventName, body, attributes }),
      );
      const metrics = harness.metricExporter
        .getMetrics()
        .flatMap(({ scopeMetrics }) => scopeMetrics.flatMap((scope) => scope.metrics))
        .flatMap(({ descriptor, dataPoints }) =>
          dataPoints.map(({ attributes }) => ({ name: descriptor.name, attributes })),
        );
      for (const exported of [spans, logs, metrics]) {
        expect(exported.length).toBeGreaterThan(0);
        const seen = JSON.stringify(exported);
        for (const name of [person, missing, 'markerTier', 'markerRuns', 'markerGhost']) {
          expect(seen).not.toContain(name);
        }
      }
    });
  });
});
