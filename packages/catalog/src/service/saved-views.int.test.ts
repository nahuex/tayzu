/**
 * Integration tests for tasks 7.2 to 7.5 of openspec/changes/archive/2026-12-23-047-catalog-ui-customization
 * (design D5, D7, D9; spec catalog-ui-customization, "Users save table views"), against a real
 * PostgreSQL and the real Cerbos container with the repo's `policies/`.
 *
 * ## Module under test and assumed API (`./saved-views.ts`)
 *
 * `createSavedViewService({ pool, authz, limits? })` returns `list`, `get`, `create`, `update`
 * and `delete`, each `(rawContext, input) => Promise<...>` built with `defineCatalogOperation`,
 * with the shapes of `SavedViews` below. The rest follows `./blueprints.ts`: timestamps are ISO
 * strings in UTC, `delete` returns nothing, and a blueprint that does not exist is
 * `CATALOG_NOT_FOUND`.
 *
 * 005 task 8.1 adds the optional `filter` of a config (005 design D7), at the end.
 *
 * What the spec leaves open stays open here: an unknown input field may be refused with
 * `CATALOG_VALIDATION_FAILED` or ignored, but it never has an effect.
 */
import { randomUUID } from 'node:crypto';

import type { CerbosClient } from '@tayzu/authz';
import { runMigrations } from '@tayzu/db';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// Import order is load-bearing: the harness registers before the instruments are created.
import { registration, type TelemetryTestHarness } from './__fixtures__/registered-harness.js';
import { authz as realAuthz } from './__fixtures__/authz-test-helpers.js';
import {
  blueprintRowId,
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  expectCatalogErrorCode,
  randomTenantId,
} from './__fixtures__/blueprint-test-helpers.js';
import { and, or, rule } from './__fixtures__/entities-query-helpers.js';
import { blueprintInput } from './__fixtures__/entity-a-test-helpers.js';
import { finishedLogRecords, onlySpan } from './__fixtures__/telemetry-assertions.js';
import { createBlueprintService } from './blueprints.js';
import { createEntityService } from './entities.js';
import { createSavedViewService } from './saved-views.js';
import { createUserSync } from './user-sync.js';

type Visibility = 'personal' | 'shared';
type ActorType = 'user' | 'agent' | 'integration';

interface Actor {
  readonly type: ActorType;
  readonly id: string;
}

interface Principal {
  readonly roles: readonly string[];
  readonly moderatedBlueprints?: readonly string[];
}

interface Context {
  readonly tenantId: string;
  readonly actor: Actor;
  readonly principal?: Principal;
}

interface View {
  readonly id: string;
  readonly blueprint: string;
  readonly visibility: Visibility;
  readonly name: string;
  readonly config: unknown;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly canUpdate: boolean;
}

/** Method signatures with `unknown` inputs, because the tests also send malformed ones. */
interface SavedViews {
  list(context: unknown, input: unknown): Promise<{ readonly items: readonly View[] }>;
  get(context: unknown, input: unknown): Promise<View>;
  create(context: unknown, input: unknown): Promise<View>;
  update(context: unknown, input: unknown): Promise<View>;
  delete(context: unknown, input: unknown): Promise<unknown>;
}

interface CheckRequest {
  readonly resources: readonly {
    readonly resource: { kind: string; id: string; attr?: Record<string, unknown> };
    readonly actions: readonly string[];
  }[];
}

const MEMBER: Principal = { roles: ['member'] };
const SERVICE_MODERATOR: Principal = { roles: ['member'], moderatedBlueprints: ['service'] };
const ADMIN: Principal = { roles: ['admin'] };

const EVERY_ROLE: readonly (readonly [string, Principal])[] = [
  ['a member', MEMBER],
  ['a moderator of the blueprint', SERVICE_MODERATOR],
  ['an administrator', ADMIN],
];

const MAX_VIEWS = 50;

const CONFIG = {
  formatVersion: 1,
  columns: [
    { id: 'identifier', hidden: false },
    { id: 'property:tier', hidden: false },
    { id: 'title', hidden: true },
  ],
  sort: { field: 'updatedAt', order: 'desc' },
  pageSize: 25,
};

const PROPERTIES = {
  tier: { type: 'string', title: { en: 'Tier' } },
  language: { type: 'string', title: { en: 'Language' } },
};

function person(): Actor {
  return { type: 'user', id: `u-${randomUUID()}` };
}

function as(tenantId: string, actor: Actor, principal: Principal = MEMBER): Context {
  return { tenantId, actor, principal };
}

function viewInput(name: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { blueprint: 'service', visibility: 'personal', name, config: CONFIG, ...overrides };
}

function changeInput(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, name: 'Changed', config: { formatVersion: 1 }, expectedVersion: 1, ...overrides };
}

/** All a caller can see of an answer, as plain data to compare. */
async function answer(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  return promise.then(
    () => ({ code: 'ok' }),
    (error: unknown) => {
      const { name, code, message, details, issues } = error as Record<string, unknown>;
      return { name, code, message, details, issues };
    },
  );
}

async function expectForbidden(promise: Promise<unknown>): Promise<void> {
  expect((await answer(promise))['code']).toBe('AUTH_FORBIDDEN');
}

async function expectInvalid(promise: Promise<unknown>, path: string): Promise<void> {
  const error = await expectCatalogErrorCode(promise, 'CATALOG_VALIDATION_FAILED');
  expect(error.issues?.map((issue) => issue.path)).toEqual([path]);
}

function registeredHarness(): TelemetryTestHarness {
  if ('error' in registration) {
    throw new Error('createTelemetryTestHarness() failed', { cause: registration.error });
  }
  return registration.harness;
}

describe('saved views (tasks 7.2 to 7.5; design D5, D7, D9)', () => {
  const pool = connect(databaseUrl()).$client;
  // Bypasses RLS: seeds and inspects rows without a tenant context.
  const ownerDb = connectAsOwner(databaseUrl());
  const harness = registeredHarness();

  /** Every `saved_view` check sent to Cerbos in the current test. */
  let checks: { action: string; attr: Record<string, unknown> }[] = [];
  /** Runs after each `saved_view` decision, before the pipeline goes on to the operation. */
  let afterDecision: ((action: string) => Promise<void>) | undefined;

  const authz: CerbosClient = new Proxy(realAuthz, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      const method = value as (...args: unknown[]) => unknown;
      if (prop !== 'checkResources') return method.bind(target);
      return async (request: CheckRequest) => {
        const actions: string[] = [];
        for (const entry of request.resources) {
          if (entry.resource.kind !== 'saved_view') continue;
          for (const action of entry.actions) {
            actions.push(action);
            checks.push({ action, attr: { ...entry.resource.attr } });
          }
        }
        const decision = await (method.call(target, request) as Promise<unknown>);
        for (const action of actions) await afterDecision?.(action);
        return decision;
      };
    },
  });

  const blueprints = createBlueprintService({ pool, authz: realAuthz });
  const views: SavedViews = createSavedViewService({ pool, authz });

  beforeAll(async () => {
    await runMigrations(ownerDb.$client);
  }, 60_000);

  afterEach(async () => {
    vi.restoreAllMocks();
    checks = [];
    afterDecision = undefined;
    await harness.reset();
  });

  afterAll(async () => {
    await harness.shutdown();
    await endQuietly(pool);
    await endQuietly(ownerDb.$client);
  }, 60_000);

  /** A tenant with the blueprints `service` and `deployment`. */
  async function newTenant(): Promise<string> {
    const tenantId = randomTenantId();
    const admin = as(tenantId, person(), ADMIN);
    for (const identifier of ['service', 'deployment']) {
      await blueprints.create(
        admin,
        blueprintInput(identifier, { schema: { properties: PROPERTIES, required: [] } }),
      );
    }
    return tenantId;
  }

  /** Inserts `count` views directly; without an owner they are shared. */
  async function seedViews(
    tenantId: string,
    blueprint: string,
    owner: Actor | undefined,
    count: number,
  ): Promise<void> {
    const blueprintId = await blueprintRowId(ownerDb, tenantId, blueprint);
    await ownerDb.execute(sql`
      insert into catalog_saved_view
        (id, tenant_id, blueprint_id, owner_type, owner_id, name, config, version,
         created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
      select gen_random_uuid(), ${tenantId}, ${blueprintId}::uuid, ${owner?.type ?? null}::text,
             ${owner?.id ?? null}::text, 'seed-' || n, '{"formatVersion":1}'::jsonb, 1,
             now(), 'system', 'sys', now(), 'system', 'sys'
      from generate_series(1, ${count}::int) as n
    `);
  }

  /** Every stored view of a tenant, as the operations must leave it. */
  async function storedViews(tenantId: string): Promise<Record<string, unknown>[]> {
    const result = await ownerDb.execute(sql`
      select v.id, b.identifier as blueprint, v.owner_type, v.owner_id, v.name, v.config, v.version
      from catalog_saved_view v
      join catalog_blueprint b on b.tenant_id = v.tenant_id and b.id = v.blueprint_id
      where v.tenant_id = ${tenantId}
      order by v.id
    `);
    return result.rows;
  }

  function deniedLogs(): unknown[] {
    return finishedLogRecords(harness.logExporter, 'catalog.security.authz_denied');
  }

  /** Runs `operation` and asserts that it reached neither Cerbos nor the database. */
  async function expectNoWork(operation: () => Promise<void>): Promise<void> {
    const connectSpy = vi.spyOn(pool, 'connect');
    const querySpy = vi.spyOn(pool, 'query');
    checks = [];
    await operation();
    expect(checks).toEqual([]);
    expect(connectSpy).not.toHaveBeenCalled();
    expect(querySpy).not.toHaveBeenCalled();
    connectSpy.mockRestore();
    querySpy.mockRestore();
  }

  describe('views.create (task 7.2)', () => {
    it('creates a personal view, and the answer never carries the owner', async () => {
      const tenantId = await newTenant();
      const owner = person();

      const view = await views.create(as(tenantId, owner), viewInput('My services'));

      expect(view).toEqual({
        id: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
        blueprint: 'service',
        visibility: 'personal',
        name: 'My services',
        config: CONFIG,
        version: 1,
        createdAt: expect.stringMatching(/Z$/) as string,
        updatedAt: expect.stringMatching(/Z$/) as string,
        canUpdate: true,
      });
      expect(JSON.stringify(view)).not.toContain(owner.id);
      expect(await storedViews(tenantId)).toMatchObject([
        { id: view.id, owner_type: 'user', owner_id: owner.id },
      ]);
      expect(await views.get(as(tenantId, owner), { id: view.id })).toEqual(view);
    });

    it.each([
      ['an administrator', ADMIN],
      ['a moderator of the blueprint', SERVICE_MODERATOR],
    ])('%s creates a shared view, which has no owner', async (_role, principal) => {
      const tenantId = await newTenant();

      const view = await views.create(
        as(tenantId, person(), principal),
        viewInput('Everyone', { visibility: 'shared' }),
      );

      expect(view).toMatchObject({ visibility: 'shared', canUpdate: true });
      expect(await storedViews(tenantId)).toMatchObject([{ owner_type: null, owner_id: null }]);
      expect(await views.get(as(tenantId, person()), { id: view.id })).toEqual({
        ...view,
        canUpdate: false,
      });
    });

    it('A member cannot share a view', async () => {
      const tenantId = await newTenant();
      const member = as(tenantId, person());

      await expectForbidden(
        views.create(member, viewInput('New shared', { visibility: 'shared' })),
      );

      // A copy of a personal one.
      const personal = await views.create(member, viewInput('Mine'));
      await expectForbidden(
        views.create(
          member,
          viewInput(personal.name, { visibility: 'shared', config: personal.config }),
        ),
      );
      expect(await storedViews(tenantId)).toMatchObject([
        { id: personal.id, owner_id: member.actor.id },
      ]);
    });

    it('a moderator of another blueprint cannot share a view', async () => {
      const tenantId = await newTenant();

      await expectForbidden(
        views.create(
          as(tenantId, person(), SERVICE_MODERATOR),
          viewInput('Shared', { blueprint: 'deployment', visibility: 'shared' }),
        ),
      );

      expect(await storedViews(tenantId)).toEqual([]);
    });

    it('sharing a copy leaves the personal view as it is', async () => {
      const tenantId = await newTenant();
      const moderator = as(tenantId, person(), SERVICE_MODERATOR);
      const personal = await views.create(moderator, viewInput('Same name'));

      const shared = await views.create(
        moderator,
        viewInput('Same name', { visibility: 'shared' }),
      );

      expect(shared.id).not.toBe(personal.id);
      expect(await views.get(moderator, { id: personal.id })).toEqual(personal);
    });

    it.each([
      ['owner', (victim: Actor) => victim],
      ['ownerId', (victim: Actor) => victim.id],
      ['ownerType', () => 'agent'],
      ['viewOwnerId', (victim: Actor) => victim.id],
      ['actor', (victim: Actor) => victim],
      ['tenantId', () => randomTenantId()],
    ])('the owner never comes from the input: %s', async (field, valueFor) => {
      const tenantId = await newTenant();
      const caller = person();
      const victim = person();

      const { code } = await answer(
        views.create(as(tenantId, caller), viewInput('Mine', { [field]: valueFor(victim) })),
      );

      expect(['ok', 'CATALOG_VALIDATION_FAILED']).toContain(code);
      expect(await storedViews(tenantId)).toMatchObject(
        code === 'ok' ? [{ owner_type: 'user', owner_id: caller.id }] : [],
      );
      expect(await views.list(as(tenantId, victim), { blueprint: 'service' })).toEqual({
        items: [],
      });
    });

    it('a duplicate name is refused for the same owner and blueprint only', async () => {
      const tenantId = await newTenant();
      const otherTenantId = await newTenant();
      const owner = person();
      await views.create(as(tenantId, owner), viewInput('Same'));

      await expectCatalogErrorCode(
        views.create(as(tenantId, owner), viewInput('Same')),
        'CATALOG_ALREADY_EXISTS',
      );

      await views.create(as(tenantId, person()), viewInput('Same'));
      await views.create(as(tenantId, owner), viewInput('Same', { blueprint: 'deployment' }));
      await views.create(as(otherTenantId, owner), viewInput('Same'));
      expect(await storedViews(tenantId)).toHaveLength(3);
      expect(await storedViews(otherTenantId)).toHaveLength(1);
    });

    it('a duplicate name is refused for shared views too', async () => {
      const tenantId = await newTenant();
      const otherTenantId = await newTenant();
      const shared = viewInput('Same', { visibility: 'shared' });
      await views.create(as(tenantId, person(), ADMIN), shared);

      // Another person: the owner of a shared view is nobody.
      await expectCatalogErrorCode(
        views.create(as(tenantId, person(), SERVICE_MODERATOR), shared),
        'CATALOG_ALREADY_EXISTS',
      );

      await views.create(as(tenantId, person(), ADMIN), { ...shared, blueprint: 'deployment' });
      await views.create(as(otherTenantId, person(), ADMIN), shared);
      expect(await storedViews(tenantId)).toHaveLength(2);
    });

    it('a blueprint of another tenant is answered like one that does not exist', async () => {
      const tenantId = randomTenantId();
      await newTenant(); // It has `service`; `tenantId` has no blueprint.

      for (const visibility of ['personal', 'shared']) {
        const admin = as(tenantId, person(), ADMIN);
        const foreign = await answer(views.create(admin, viewInput('A', { visibility })));
        const missing = await answer(
          views.create(admin, viewInput('A', { visibility, blueprint: 'nothing' })),
        );
        expect(foreign['code']).toBe('CATALOG_NOT_FOUND');
        expect(foreign).toEqual(missing);
      }
    });
  });

  describe('input checks of create and update (tasks 7.2 and 7.5)', () => {
    it.each([
      ['an empty name', { name: '' }, '/name'],
      ['a name with an unpaired surrogate', { name: 'bad \ud800 name' }, '/name'],
      ['a name that is only an unpaired surrogate', { name: '\ud800' }, '/name'],
      ['a config that is not an object', { config: 'columns' }, '/config'],
      ['an unknown format version', { config: { formatVersion: 2 } }, '/config/formatVersion'],
      ['a page size of 0', { config: { formatVersion: 1, pageSize: 0 } }, '/config/pageSize'],
    ])('%s is refused before any work', async (_name, overrides, path) => {
      const caller = as(randomTenantId(), person());

      await expectNoWork(async () => {
        await expectInvalid(views.create(caller, viewInput('Name', overrides)), path);
        await expectInvalid(views.update(caller, changeInput(randomUUID(), overrides)), path);
      });
    });

    it.each([['public'], [undefined], [null]])(
      'the visibility %s is refused before any work',
      async (visibility) => {
        const caller = as(randomTenantId(), person(), ADMIN);

        await expectNoWork(async () => {
          await expectInvalid(
            views.create(caller, viewInput('Name', { visibility })),
            '/visibility',
          );
        });
      },
    );

    it.each([[undefined], ['1'], [1.5]])(
      'an update with the expected version %s is refused before any work',
      async (expectedVersion) => {
        const caller = as(randomTenantId(), person());

        await expectNoWork(async () => {
          await expectInvalid(
            views.update(caller, changeInput(randomUUID(), { expectedVersion })),
            '/expectedVersion',
          );
        });
      },
    );

    it.each([
      [
        'a column',
        {
          formatVersion: 1,
          columns: [
            { id: 'identifier', hidden: false },
            { id: 'property:unknown', hidden: false },
          ],
        },
        '/config/columns/1/id',
      ],
      [
        'a sort field',
        { formatVersion: 1, sort: { field: 'property:tier', order: 'asc' } },
        '/config/sort/field',
      ],
    ])('%s the blueprint does not have is refused', async (_name, config, path) => {
      const tenantId = await newTenant();
      const owner = as(tenantId, person());
      const view = await views.create(owner, viewInput('Mine'));

      await expectInvalid(views.create(owner, viewInput('Other', { config })), path);
      await expectInvalid(views.update(owner, changeInput(view.id, { config })), path);

      expect(await views.list(owner, { blueprint: 'service' })).toEqual({ items: [view] });
    });

    it.each([
      ['text', 'not-a-uuid'],
      ['an empty text', ''],
      ['a UUID with a suffix', `${randomUUID()}x`],
      ['a number', 42],
      ['nothing', undefined],
    ])('an id that is not a UUID is refused before any work: %s', async (_name, id) => {
      const caller = as(randomTenantId(), person(), ADMIN);

      await expectNoWork(async () => {
        await expectInvalid(views.get(caller, { id }), '/id');
        await expectInvalid(views.update(caller, { ...changeInput(''), id }), '/id');
        await expectInvalid(views.delete(caller, { id }), '/id');
      });
    });
  });

  describe('The limit of views (task 7.3)', () => {
    const PERSONAL_LIMIT = { limit: 'savedViews.maxPersonalPerBlueprint' };
    const SHARED_LIMIT = { limit: 'savedViews.maxSharedPerBlueprint' };

    it('a user with the maximum number of personal views cannot create one more', async () => {
      const tenantId = await newTenant();
      const owner = person();
      await seedViews(tenantId, 'service', owner, MAX_VIEWS - 1);
      const last = await views.create(as(tenantId, owner), viewInput('The last one'));

      const error = await expectCatalogErrorCode(
        views.create(as(tenantId, owner), viewInput('One more')),
        'CATALOG_LIMIT_EXCEEDED',
      );

      expect(error.details).toEqual(PERSONAL_LIMIT);
      expect(await storedViews(tenantId)).toHaveLength(MAX_VIEWS);

      // A change is not one more, and a deletion makes room.
      await views.update(as(tenantId, owner), changeInput(last.id));
      await views.delete(as(tenantId, owner), { id: last.id });
      await views.create(as(tenantId, owner), viewInput('One more'));
    });

    it('the limit of one owner and blueprint does not affect another', async () => {
      const tenantId = await newTenant();
      const owner = person();
      await seedViews(tenantId, 'service', owner, MAX_VIEWS);

      await views.create(as(tenantId, person()), viewInput('Another owner'));
      await views.create(as(tenantId, { ...owner, type: 'agent' }), viewInput('Another type'));
      await views.create(
        as(tenantId, owner),
        viewInput('Another blueprint', { blueprint: 'deployment' }),
      );
      await views.create(as(tenantId, owner, ADMIN), viewInput('Shared', { visibility: 'shared' }));

      expect(await storedViews(tenantId)).toHaveLength(MAX_VIEWS + 4);
    });

    it('the shared views of a blueprint have their own limit, whoever creates them', async () => {
      const tenantId = await newTenant();
      await seedViews(tenantId, 'service', undefined, MAX_VIEWS);
      const shared = viewInput('One more', { visibility: 'shared' });

      for (const principal of [ADMIN, SERVICE_MODERATOR]) {
        const error = await expectCatalogErrorCode(
          views.create(as(tenantId, person(), principal), shared),
          'CATALOG_LIMIT_EXCEEDED',
        );
        expect(error.details).toEqual(SHARED_LIMIT);
      }

      await views.create(as(tenantId, person()), viewInput('Personal'));
      await views.create(as(tenantId, person(), ADMIN), { ...shared, blueprint: 'deployment' });
      expect(await storedViews(tenantId)).toHaveLength(MAX_VIEWS + 2);
    });

    /** Holds every create once it is authorized, until all `count` are. */
    function startTogether(count: number): void {
      let arrived = 0;
      let open: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      afterDecision = async (action) => {
        if (action !== 'create') return;
        arrived += 1;
        if (arrived === count) open();
        await gate;
      };
    }

    // Several pairs at once, because one pair could pass by luck without the lock.
    it('two requests at the same time: exactly one personal view is created', async () => {
      const tenantId = await newTenant();
      const owners = Array.from({ length: 4 }, person);
      for (const owner of owners) await seedViews(tenantId, 'service', owner, MAX_VIEWS - 1);
      startTogether(owners.length * 2);

      const codes = await Promise.all(
        owners.map((owner) =>
          Promise.all(
            ['First', 'Second'].map(async (name) => {
              const { code } = await answer(views.create(as(tenantId, owner), viewInput(name)));
              return code;
            }),
          ),
        ),
      );

      for (const pair of codes) {
        expect(pair).toHaveLength(2);
        expect(pair).toEqual(expect.arrayContaining(['ok', 'CATALOG_LIMIT_EXCEEDED']));
      }
      expect(await storedViews(tenantId)).toHaveLength(owners.length * MAX_VIEWS);
    });

    it('two requests at the same time: exactly one shared view is created', async () => {
      const tenantIds = [await newTenant(), await newTenant(), await newTenant()];
      for (const tenantId of tenantIds) {
        await seedViews(tenantId, 'service', undefined, MAX_VIEWS - 1);
      }
      startTogether(tenantIds.length * 2);

      const codes = await Promise.all(
        tenantIds.map((tenantId) =>
          Promise.all(
            ['First', 'Second'].map(async (name) => {
              const { code } = await answer(
                views.create(
                  as(tenantId, person(), ADMIN),
                  viewInput(name, { visibility: 'shared' }),
                ),
              );
              return code;
            }),
          ),
        ),
      );

      for (const pair of codes) {
        expect(pair).toEqual(expect.arrayContaining(['ok', 'CATALOG_LIMIT_EXCEEDED']));
      }
      for (const tenantId of tenantIds) {
        expect(await storedViews(tenantId)).toHaveLength(MAX_VIEWS);
      }
    });
  });

  describe('views.list and views.get (task 7.4)', () => {
    it.each(EVERY_ROLE)(
      "A list never shows another person's view: listed by %s",
      async (_role, principal) => {
        const tenantId = await newTenant();
        const [a, b] = [person(), person()];
        const hidden = await views.create(as(tenantId, a), viewInput('Hidden marker'));
        const shared = await views.create(
          as(tenantId, person(), ADMIN),
          viewInput('Shared', { visibility: 'shared' }),
        );
        const own = await views.create(as(tenantId, b, principal), viewInput('Own'));
        await views.create(as(tenantId, b), viewInput('Elsewhere', { blueprint: 'deployment' }));

        const result = await views.list(as(tenantId, b, principal), { blueprint: 'service' });

        // Exactly these keys: no count of what is hidden.
        expect(result).toEqual({
          items: [own, { ...shared, canUpdate: principal !== MEMBER }],
        });
        for (const text of [hidden.id, hidden.name, a.id, b.id]) {
          expect(JSON.stringify(result)).not.toContain(text);
        }
      },
    );

    it('a list has the personal views first, then the shared ones, each by name', async () => {
      const tenantId = await newTenant();
      const admin = as(tenantId, person(), ADMIN);
      for (const [name, visibility] of [
        ['delta', 'shared'],
        ['charlie', 'personal'],
        ['alpha', 'shared'],
        ['bravo', 'personal'],
      ] as const) {
        await views.create(admin, viewInput(name, { visibility }));
      }

      const { items } = await views.list(admin, { blueprint: 'service' });

      expect(items.map((view) => [view.visibility, view.name])).toEqual([
        ['personal', 'bravo'],
        ['personal', 'charlie'],
        ['shared', 'alpha'],
        ['shared', 'delta'],
      ]);
    });

    it('says whether the caller may change a view, without recording a denial', async () => {
      const tenantId = await newTenant();
      const shared = await views.create(
        as(tenantId, person(), ADMIN),
        viewInput('Shared', { visibility: 'shared', blueprint: 'deployment' }),
      );

      for (const [principal, canUpdate] of [
        [MEMBER, false],
        [SERVICE_MODERATOR, false],
        [ADMIN, true],
      ] as const) {
        const caller = as(tenantId, person(), principal);
        expect(await views.get(caller, { id: shared.id })).toEqual({ ...shared, canUpdate });
        expect(await views.list(caller, { blueprint: 'deployment' })).toEqual({
          items: [{ ...shared, canUpdate }],
        });
      }
      expect(deniedLogs()).toEqual([]);
    });

    it('the blueprint of another tenant is listed like one that does not exist', async () => {
      const tenantId = randomTenantId();
      await newTenant(); // It has `service`; `tenantId` has no blueprint.
      const admin = as(tenantId, person(), ADMIN);

      const foreign = await answer(views.list(admin, { blueprint: 'service' }));

      expect(foreign['code']).toBe('CATALOG_NOT_FOUND');
      expect(foreign).toEqual(await answer(views.list(admin, { blueprint: 'nothing' })));
    });

    it('a column the blueprint no longer has is left out', async () => {
      const tenantId = await newTenant();
      const owner = as(tenantId, person());
      const view = await views.create(owner, viewInput('Mine'));
      await blueprints.update(
        as(tenantId, person(), ADMIN),
        blueprintInput('service', {
          schema: { properties: { language: PROPERTIES.language }, required: [] },
        }),
      );

      const expected = {
        ...view,
        config: {
          ...CONFIG,
          columns: CONFIG.columns.filter((column) => column.id !== 'property:tier'),
        },
      };
      expect(await views.get(owner, { id: view.id })).toEqual(expected);
      expect(await views.list(owner, { blueprint: 'service' })).toEqual({ items: [expected] });
    });
  });

  describe('A personal view of another user is not found (tasks 7.4 and 7.5)', () => {
    const OPERATIONS: readonly (readonly [
      string,
      (context: Context, id: string, change?: Record<string, unknown>) => Promise<unknown>,
    ])[] = [
      ['get', (context, id) => views.get(context, { id })],
      ['update', (context, id, change) => views.update(context, changeInput(id, change))],
      ['delete', (context, id) => views.delete(context, { id })],
    ];

    it.each(EVERY_ROLE)('for %s, exactly like an id that does not exist', async (_role, role) => {
      const tenantId = await newTenant();
      const otherTenantId = await newTenant();
      const caller = person();
      const another = await views.create(as(tenantId, person()), viewInput('Another'));
      // The caller's own id and role, in another tenant.
      const foreignOwn = await views.create(as(otherTenantId, caller), viewInput('Foreign'));
      const foreignShared = await views.create(
        as(otherTenantId, person(), ADMIN),
        viewInput('Foreign shared', { visibility: 'shared' }),
      );
      const before = [await storedViews(tenantId), await storedViews(otherTenantId)];
      await harness.reset();

      for (const [operation, run] of OPERATIONS) {
        const missing = await answer(run(as(tenantId, caller, role), randomUUID()));
        expect(missing['code'], operation).toBe('CATALOG_NOT_FOUND');
        for (const { id } of [another, foreignOwn, foreignShared]) {
          expect(await answer(run(as(tenantId, caller, role), id)), operation).toEqual(missing);
        }
      }

      expect(deniedLogs()).toEqual([]);
      expect([await storedViews(tenantId), await storedViews(otherTenantId)]).toEqual(before);
    });

    it('a stale version or an unknown column does not reveal it either', async () => {
      const tenantId = await newTenant();
      const another = await views.create(as(tenantId, person()), viewInput('Another'));
      const admin = as(tenantId, person(), ADMIN);

      for (const change of [
        { expectedVersion: 7 },
        { config: { formatVersion: 1, columns: [{ id: 'property:unknown', hidden: false }] } },
      ]) {
        const missing = await answer(views.update(admin, changeInput(randomUUID(), change)));
        expect(missing['code']).toBe('CATALOG_NOT_FOUND');
        expect(await answer(views.update(admin, changeInput(another.id, change)))).toEqual(missing);
      }
    });

    it('an owner with the same id and another actor type is another owner', async () => {
      const tenantId = await newTenant();
      const owner = person();
      const view = await views.create(as(tenantId, owner), viewInput('Same'));
      await harness.reset();

      for (const type of ['agent', 'integration'] as const) {
        const other = as(tenantId, { type, id: owner.id });
        for (const [operation, run] of OPERATIONS) {
          expect(await answer(run(other, view.id)), operation).toEqual(
            await answer(run(other, randomUUID())),
          );
        }
        expect(await views.list(other, { blueprint: 'service' })).toEqual({ items: [] });
        // Its own view, under the same name.
        const own = await views.create(other, viewInput('Same'));
        expect(await views.list(other, { blueprint: 'service' })).toEqual({ items: [own] });
      }

      expect(deniedLogs()).toEqual([]);
      expect(await views.list(as(tenantId, owner), { blueprint: 'service' })).toEqual({
        items: [view],
      });
    });

    it.each(['update', 'delete'])(
      'a view deleted between the authorization and the %s is not found',
      async (operation) => {
        const tenantId = await newTenant();
        const owner = as(tenantId, person());
        const { id } = await views.create(owner, viewInput('Mine'));
        afterDecision = async () => {
          await ownerDb.execute(sql`
            delete from catalog_saved_view where tenant_id = ${tenantId} and id = ${id}::uuid
          `);
        };

        await expectCatalogErrorCode(
          operation === 'update'
            ? views.update(owner, changeInput(id))
            : views.delete(owner, { id }),
          'CATALOG_NOT_FOUND',
        );
      },
    );
  });

  describe('views.update and views.delete (task 7.5)', () => {
    it('the owner renames, changes and deletes a personal view', async () => {
      const tenantId = await newTenant();
      const owner = as(tenantId, person());
      const view = await views.create(owner, viewInput('Before'));
      const config = { formatVersion: 1, columns: [{ id: 'title', hidden: false }], pageSize: 10 };

      const updated = await views.update(owner, changeInput(view.id, { name: 'After', config }));

      expect(updated).toEqual({
        ...view,
        name: 'After',
        config,
        version: 2,
        updatedAt: expect.stringMatching(/Z$/) as string,
      });
      expect(await views.get(owner, { id: view.id })).toEqual(updated);

      await views.delete(owner, { id: view.id });
      await expectCatalogErrorCode(views.get(owner, { id: view.id }), 'CATALOG_NOT_FOUND');
      expect(await storedViews(tenantId)).toEqual([]);
    });

    it('an administrator and a moderator change and delete a shared view of someone else', async () => {
      const tenantId = await newTenant();
      for (const principal of [ADMIN, SERVICE_MODERATOR]) {
        const { id } = await views.create(
          as(tenantId, person(), ADMIN),
          viewInput('Shared', { visibility: 'shared' }),
        );
        const caller = as(tenantId, person(), principal);

        expect(await views.update(caller, changeInput(id))).toMatchObject({
          visibility: 'shared',
          name: 'Changed',
          version: 2,
        });
        expect(await storedViews(tenantId)).toMatchObject([{ owner_type: null, owner_id: null }]);
        await views.delete(caller, { id });
        expect(await storedViews(tenantId)).toEqual([]);
      }
    });

    it('a member cannot change or delete a shared view', async () => {
      const tenantId = await newTenant();
      const { id } = await views.create(
        as(tenantId, person(), ADMIN),
        viewInput('Shared', { visibility: 'shared' }),
      );
      const before = await storedViews(tenantId);
      const member = as(tenantId, person());

      await expectForbidden(views.update(member, changeInput(id)));
      await expectForbidden(views.delete(member, { id }));

      expect(await storedViews(tenantId)).toEqual(before);
    });

    it('A moderator of another blueprint', async () => {
      const tenantId = await newTenant();
      const { id } = await views.create(
        as(tenantId, person(), ADMIN),
        viewInput('Shared', { blueprint: 'deployment', visibility: 'shared' }),
      );
      const before = await storedViews(tenantId);
      const moderator = as(tenantId, person(), SERVICE_MODERATOR);
      checks = [];

      await expectForbidden(views.update(moderator, changeInput(id)));
      await expectForbidden(views.delete(moderator, { id }));

      // Naming the moderated blueprint, or claiming the view, changes nothing.
      for (const claim of [
        { blueprint: 'service' },
        { blueprintId: 'service' },
        { visibility: 'personal' },
        { viewOwnerId: moderator.actor.id },
      ]) {
        for (const attempt of [
          answer(views.update(moderator, changeInput(id, claim))),
          answer(views.delete(moderator, { id, ...claim })),
        ]) {
          expect(['AUTH_FORBIDDEN', 'CATALOG_VALIDATION_FAILED']).toContain(
            (await attempt)['code'],
          );
        }
      }

      // What Cerbos decided on comes from the stored row.
      const writes = checks.filter(({ action }) => action === 'update' || action === 'delete');
      expect(writes.length).toBeGreaterThanOrEqual(2);
      for (const { attr } of writes) {
        expect(attr).toMatchObject({ tenantId, blueprintId: 'deployment', visibility: 'shared' });
      }
      expect(await storedViews(tenantId)).toEqual(before);
    });

    it('an update never changes the visibility or the blueprint', async () => {
      const tenantId = await newTenant();
      const admin = as(tenantId, person(), ADMIN);
      const { id } = await views.create(admin, viewInput('Mine'));

      for (const extra of [{ visibility: 'shared' }, { blueprint: 'deployment' }]) {
        const { version } = await views.get(admin, { id });
        const { code } = await answer(
          views.update(admin, changeInput(id, { ...extra, expectedVersion: version })),
        );
        expect(['ok', 'CATALOG_VALIDATION_FAILED']).toContain(code);
        expect(await storedViews(tenantId)).toMatchObject([
          { id, blueprint: 'service', owner_type: 'user', owner_id: admin.actor.id },
        ]);
      }
    });

    it('two changes from the same version: the second one fails and the first one stays', async () => {
      const tenantId = await newTenant();
      const { id } = await views.create(
        as(tenantId, person(), ADMIN),
        viewInput('Shared', { visibility: 'shared' }),
      );
      const [first, second] = [as(tenantId, person(), ADMIN), as(tenantId, person(), ADMIN)];
      await views.update(first, changeInput(id, { name: 'First' }));

      for (const expectedVersion of [1, 3]) {
        await expectCatalogErrorCode(
          views.update(second, changeInput(id, { name: 'Second', expectedVersion })),
          'CATALOG_VERSION_CONFLICT',
        );
      }

      expect(await views.get(first, { id })).toMatchObject({ name: 'First', version: 2 });
    });

    it('two changes from the same version at the same time: exactly one passes', async () => {
      const tenantId = await newTenant();
      const owner = as(tenantId, person());
      const { id } = await views.create(owner, viewInput('Mine'));

      const answers = await Promise.all(
        ['First', 'Second'].map((name) => answer(views.update(owner, changeInput(id, { name })))),
      );

      expect(answers.map(({ code }) => code)).toEqual(
        expect.arrayContaining(['ok', 'CATALOG_VERSION_CONFLICT']),
      );
      expect(await views.get(owner, { id })).toMatchObject({ version: 2 });
    });

    it('a rename to a name the same owner already uses is refused', async () => {
      const tenantId = await newTenant();
      const admin = as(tenantId, person(), ADMIN);
      for (const visibility of ['personal', 'shared']) {
        await views.create(admin, viewInput('Taken', { visibility }));
        const { id } = await views.create(admin, viewInput('Free', { visibility }));

        await expectCatalogErrorCode(
          views.update(admin, changeInput(id, { name: 'Taken' })),
          'CATALOG_ALREADY_EXISTS',
        );
        // Its own name is not a duplicate.
        await views.update(admin, changeInput(id, { name: 'Free' }));
      }
    });

    // The refusal of a disabled user's session belongs to the app. Here: what disabling does to
    // the catalog (the `_user` entity) touches no view, and a caller with no principal gets nothing.
    it('A disabled user', async () => {
      const tenantId = await newTenant();
      const userSync = createUserSync({ pool, authz: realAuthz });
      const user = { tenantId, email: `u-${randomUUID()}@example.test`, name: 'A' };
      await userSync.upsertUser({ ...user, status: 'Active' });
      const a = as(tenantId, person(), SERVICE_MODERATOR);
      const personal = await views.create(a, viewInput('Personal'));
      const shared = await views.create(a, viewInput('Shared', { visibility: 'shared' }));

      await userSync.upsertUser({ ...user, status: 'Disabled' });

      const disabled = { tenantId, actor: a.actor };
      await expectForbidden(views.list(disabled, { blueprint: 'service' }));
      const admin = as(tenantId, person(), ADMIN);
      expect(await views.list(admin, { blueprint: 'service' })).toEqual({ items: [shared] });
      await expectCatalogErrorCode(views.get(admin, { id: personal.id }), 'CATALOG_NOT_FOUND');

      await userSync.upsertUser({ ...user, status: 'Active' });

      expect(await views.list(a, { blueprint: 'service' })).toEqual({ items: [personal, shared] });
    });
  });

  describe('telemetry of the views (design D9, Observability contract)', () => {
    it.each([['personal'], ['shared']])(
      'each operation on a %s view has its span, and each write its audit event',
      async (visibility) => {
        const tenantId = await newTenant();
        const admin = as(tenantId, person(), ADMIN);
        await harness.reset();

        const { id } = await views.create(admin, viewInput('Name-marker', { visibility }));
        await views.get(admin, { id });
        await views.list(admin, { blueprint: 'service' });
        await views.update(admin, changeInput(id, { name: 'Name-marker 2' }));
        await views.delete(admin, { id });

        for (const operation of ['create', 'get', 'update', 'delete']) {
          expect(
            onlySpan(harness.spanExporter, `catalog.view.${operation}`).attributes,
          ).toMatchObject({
            'tayzu.catalog.operation': `view.${operation}`,
            'tayzu.catalog.blueprint.identifier': 'service',
            'tayzu.catalog.view.visibility': visibility,
          });
        }
        const listSpan = onlySpan(harness.spanExporter, 'catalog.view.list');
        expect(listSpan.attributes['tayzu.catalog.blueprint.identifier']).toBe('service');
        expect(listSpan.attributes).not.toHaveProperty(['tayzu.catalog.view.visibility']);

        const audits = finishedLogRecords(harness.logExporter, 'catalog.audit.mutation');
        // Exactly these attributes: no name, and no change-event sequence.
        expect(audits.map((record) => record.attributes)).toEqual(
          [
            ['created', 1],
            ['updated', 2],
            ['deleted', 2],
          ].map(([mutation, version]) => ({
            'tayzu.tenant.id': tenantId,
            'tayzu.actor.type': 'user',
            'tayzu.actor.id': admin.actor.id,
            'tayzu.catalog.mutation': mutation,
            'tayzu.catalog.resource.kind': 'saved_view',
            'tayzu.catalog.resource.identifier': id,
            'tayzu.catalog.blueprint.identifier': 'service',
            'tayzu.catalog.view.visibility': visibility,
            'tayzu.catalog.version': version,
          })),
        );
      },
    );

    it('a view name reaches no span, log or error, and a refused write is not audited', async () => {
      const tenantId = await newTenant();
      const owner = as(tenantId, person());
      const { id } = await views.create(owner, viewInput('Name-marker'));
      await harness.reset();

      const refused = [
        await answer(views.create(owner, viewInput('Name-marker'))),
        await answer(views.create(owner, viewInput('Name-marker 2', { visibility: 'shared' }))),
        await answer(views.create(owner, viewInput('Name-marker \ud800'))),
        await answer(
          views.update(owner, changeInput(id, { name: 'Name-marker', expectedVersion: 9 })),
        ),
      ];

      expect(refused.map(({ code }) => code)).toEqual([
        'CATALOG_ALREADY_EXISTS',
        'AUTH_FORBIDDEN',
        'CATALOG_VALIDATION_FAILED',
        'CATALOG_VERSION_CONFLICT',
      ]);
      const spans = harness.spanExporter
        .getFinishedSpans()
        .map(({ name, attributes, events, status }) => ({ name, attributes, events, status }));
      const logs = [...harness.logExporter.getFinishedLogRecords()].map(
        ({ eventName, body, attributes }) => ({ eventName, body, attributes }),
      );
      expect(spans.length).toBeGreaterThan(0);
      expect(JSON.stringify([refused, spans, logs])).not.toContain('Name-marker');
      expect(finishedLogRecords(harness.logExporter, 'catalog.audit.mutation')).toEqual([]);
      expect(finishedLogRecords(harness.logExporter, 'catalog.internal_error')).toEqual([]);
    });

    it('a view writes no change event', async () => {
      const tenantId = await newTenant();
      const owner = as(tenantId, person());
      const count = async (): Promise<unknown> => {
        const result = await ownerDb.execute(sql`
          select count(*)::int as n from catalog_change_event where tenant_id = ${tenantId}
        `);
        return result.rows[0]?.['n'];
      };
      const before = await count();

      const { id } = await views.create(owner, viewInput('Mine'));
      await views.update(owner, changeInput(id));
      await views.delete(owner, { id });

      expect(await count()).toBe(before);
    });
  });

  describe('the filter of a view (005 task 8.1; 005 design D7)', () => {
    const entities = createEntityService({ pool, authz: realAuthz });
    const TIER = rule('tier', '=', 'high');
    const matchAny = (path: unknown[], rest: object = {}) => ({
      property: { path, ...rest },
      operator: 'matchAny',
      value: 'x',
    });
    const filtered = (filter: unknown) => ({ ...CONFIG, filter });

    /** `deployment` -> `service` -> `system` -> `domain`. */
    async function newLinkedTenant(): Promise<string> {
      const tenantId = randomTenantId();
      const admin = as(tenantId, person(), ADMIN);
      for (const [identifier, target] of [
        ['domain', undefined],
        ['system', 'domain'],
        ['service', 'system'],
        ['deployment', 'service'],
      ] as const) {
        await blueprints.create(
          admin,
          blueprintInput(identifier, {
            schema: { properties: PROPERTIES, required: [] },
            ...(target && { relations: { [target]: { title: { en: target }, target } } }),
          }),
        );
      }
      return tenantId;
    }

    async function removeTier(tenantId: string): Promise<void> {
      await blueprints.update(
        as(tenantId, person(), ADMIN),
        blueprintInput('service', {
          schema: { properties: { language: PROPERTIES.language }, required: [] },
        }),
      );
    }

    it('is stored and returned as written by every operation', async () => {
      const tenantId = await newLinkedTenant();
      const owner = as(tenantId, person());
      const first = filtered(
        and(
          // Decomposed: the check normalizes this text, the view keeps it.
          rule('tier', 'in', ['cafe\u0301', 'high']),
          rule('$team', 'in', { context: 'userTeams', property: '$identifier' }),
          rule('$createdBy', '=', { context: 'user', property: '$identifier' }),
          or(
            rule('$updatedAt', 'between', { preset: 'lastWeek' }),
            { relation: 'system', operator: '=', value: 'payments' },
            matchAny(['system', 'domain']),
            matchAny(['service'], { fromBlueprint: 'deployment' }),
            { operator: 'relatedTo', blueprint: 'system', value: 'x', direction: 'upstream' },
          ),
        ),
      );
      const second = filtered(or(rule('$team', 'in', ['My Teams'])));

      const created = await views.create(owner, viewInput('Mine', { config: first }));
      expect(created.config).toEqual(first);
      expect(await storedViews(tenantId)).toMatchObject([{ config: first }]);
      expect(await views.get(owner, { id: created.id })).toEqual(created);
      expect(await views.list(owner, { blueprint: 'service' })).toEqual({ items: [created] });

      const updated = await views.update(owner, changeInput(created.id, { config: second }));
      expect(updated.config).toEqual(second);
      expect(await storedViews(tenantId)).toMatchObject([{ config: second }]);
      expect(await views.get(owner, { id: created.id })).toEqual(updated);
    });

    it.each<[string, unknown, string]>([
      ['a filter that is not an object', 'tier', '/config/filter'],
      ['a filter with no rules', and(), '/config/filter/rules'],
      ['an unknown operator', and(rule('tier', 'near', 'x')), '/config/filter/rules/0/operator'],
    ])('%s is refused before any work', async (_name, filter, path) => {
      const caller = as(randomTenantId(), person());
      const config = filtered(filter);

      await expectNoWork(async () => {
        await expectInvalid(views.create(caller, viewInput('Name', { config })), path);
        await expectInvalid(views.update(caller, changeInput(randomUUID(), { config })), path);
      });
    });

    it('a filter above a limit is refused before any work', async () => {
      const caller = as(randomTenantId(), person());
      const config = filtered(and(...Array.from({ length: 51 }, () => TIER)));

      await expectNoWork(async () => {
        for (const refused of [
          views.create(caller, viewInput('Name', { config })),
          views.update(caller, changeInput(randomUUID(), { config })),
        ]) {
          const error = await expectCatalogErrorCode(refused, 'CATALOG_LIMIT_EXCEEDED');
          expect(error.details).toEqual({ limit: 'filter.maxRules' });
        }
      });
    });

    it.each<[string, unknown, string]>([
      ['a property', and(TIER, or(rule('unknown', '=', 'x'))), '/rules/1/rules/0/property'],
      ['an operator of another type', and(rule('tier', '>', 1)), '/rules/0/operator'],
      ['a value of another type', and(rule('tier', '=', 1)), '/rules/0/value'],
      ['a relation', and({ relation: 'unknown', operator: '=', value: 'x' }), '/rules/0/relation'],
      [
        'a step of a path in another blueprint',
        and(matchAny(['system', 'unknown'])),
        '/rules/0/property/path/1',
      ],
      [
        '`relatedTo` with an unknown blueprint',
        and({ operator: 'relatedTo', blueprint: 'unknown', value: 'x' }),
        '/rules/0/blueprint',
      ],
      [
        '`relatedTo` with a blueprint of another tenant',
        and({ operator: 'relatedTo', blueprint: 'foreign', value: 'x' }),
        '/rules/0/blueprint',
      ],
    ])('A filter that is not valid: %s', async (_name, filter, path) => {
      const tenantId = await newLinkedTenant();
      await blueprints.create(as(randomTenantId(), person(), ADMIN), blueprintInput('foreign'));
      const owner = as(tenantId, person());
      const view = await views.create(owner, viewInput('Mine'));
      const config = filtered(filter);

      const issuePath = `/config/filter${path}`;
      await expectInvalid(views.create(owner, viewInput('Other', { config })), issuePath);
      await expectInvalid(views.update(owner, changeInput(view.id, { config })), issuePath);

      expect(await views.list(owner, { blueprint: 'service' })).toEqual({ items: [view] });
    });

    it('The blueprint changes later', async () => {
      const tenantId = await newTenant();
      const owner = as(tenantId, person(), ADMIN);
      const config = { formatVersion: 1, filter: and(TIER) };
      const view = await views.create(owner, viewInput('Mine', { config }));
      await removeTier(tenantId);

      expect(view.config).toEqual(config);
      expect(await views.get(owner, { id: view.id })).toEqual(view);
      expect(await views.list(owner, { blueprint: 'service' })).toEqual({ items: [view] });
      await expectInvalid(
        entities.query(owner, { blueprint: 'service', query: config.filter }),
        '/query/rules/0/property',
      );
    });

    it('a rename after the blueprint changed sends the filter again, so it is refused', async () => {
      const tenantId = await newTenant();
      const owner = as(tenantId, person());
      const config = { formatVersion: 1, filter: and(TIER) };
      const view = await views.create(owner, viewInput('Mine', { config }));
      await removeTier(tenantId);

      await expectInvalid(
        views.update(owner, changeInput(view.id, { config })),
        '/config/filter/rules/0/property',
      );
      // An update always replaces the config, so there is no change of the name alone.
      await expectInvalid(
        views.update(owner, { id: view.id, name: 'Changed', expectedVersion: 1 }),
        '/config',
      );
      expect(await views.get(owner, { id: view.id })).toEqual(view);

      const repaired = await views.update(owner, changeInput(view.id));
      expect(repaired).toMatchObject({ name: 'Changed', version: 2 });
      expect(repaired.config).toEqual({ formatVersion: 1 });
    });

    it.each<[string, unknown]>([
      ['with no rules', and()],
      ['with an unknown operator', and(rule('tier', 'near', 'x'))],
      ['that is text', 'tier'],
      ['that is null', null],
    ])('a stored filter %s is returned as stored, never dropped', async (_name, filter) => {
      const tenantId = await newTenant();
      const owner = as(tenantId, person());
      const view = await views.create(owner, viewInput('Mine'));
      await ownerDb.execute(sql`
        update catalog_saved_view set config = ${JSON.stringify(filtered(filter))}::jsonb
        where tenant_id = ${tenantId}
      `);

      const expected = { ...view, config: filtered(filter) };
      expect(await views.get(owner, { id: view.id })).toEqual(expected);
      expect(await views.list(owner, { blueprint: 'service' })).toEqual({ items: [expected] });
    });

    it('a view without a filter has no `filter` key', async () => {
      const tenantId = await newTenant();
      const owner = as(tenantId, person());
      const view = await views.create(owner, viewInput('Mine'));

      const { items } = await views.list(owner, { blueprint: 'service' });
      for (const read of [view, await views.get(owner, { id: view.id }), ...items]) {
        expect(read.config).not.toHaveProperty('filter');
      }
    });
  });
});
