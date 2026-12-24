/**
 * Integration tests for tasks 6.1 and 6.2 of openspec/changes/archive/2026-12-23-053-teams-and-membership (design D2,
 * D5; spec teams-and-membership, "Deleting a team never opens what it owns"), against a real
 * PostgreSQL and the real Cerbos with the repo's `policies/`.
 *
 * Assumed API of `./teams.js`: `delete(context, { team })` answers `{ membersRemoved: number }`. The
 * security event is of task 7.3, and the step-up of task 7.1.
 */
import type { CerbosClient } from '@tayzu/authz';
import { runMigrations } from '@tayzu/db';
import type { Pool, PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { catalogContract } from '../api/contract.js';
import { defaultCatalogLimits } from '../domain/limits.js';
import { authz } from './__fixtures__/authz-test-helpers.js';
import {
  blueprintRowId,
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  expectCatalogErrorCode,
  selectChangeEvents,
} from './__fixtures__/blueprint-test-helpers.js';
import { blueprintInput, entityInput } from './__fixtures__/entity-a-test-helpers.js';
import {
  countChangeEventsForTenant,
  entityRowId,
  relationDefinitionRowId,
  seedManyReferrers,
  selectChangeEventActors,
} from './__fixtures__/entity-b-test-helpers.js';
import {
  afterDecision,
  answer,
  caller,
  system,
  teamSeeds,
  type CheckRequest,
  type Teams,
} from './__fixtures__/team-test-helpers.js';
import { createBlueprintService } from './blueprints.js';
import type { DeleteEntityInput } from './entities.js';
import { createTeamService } from './teams.js';

interface TeamsWithDelete extends Teams {
  delete(context: unknown, input: unknown): Promise<{ readonly membersRemoved: number }>;
}

/** The answer of an operation, or the code it failed with. */
async function outcome(promise: Promise<unknown>): Promise<unknown> {
  return promise.catch((error: unknown) => (error as { code?: unknown }).code ?? String(error));
}

/** The real Cerbos client, but the person `callerId` may see no entity. */
function hidingEntitiesFrom(callerId: string): CerbosClient {
  type Request = CheckRequest & { readonly principal: { readonly id: string } };
  return new Proxy(authz, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      const method = value as (...args: unknown[]) => unknown;
      if (prop !== 'checkResources') return method.bind(target);
      return async (request: Request) => {
        const hidden =
          request.principal.id === callerId &&
          request.resources.every(({ resource }) => resource.kind === 'catalog_entity');
        if (!hidden) return method.call(target, request);
        return {
          results: request.resources.map(({ resource }) => ({ resource, isAllowed: () => false })),
        };
      };
    },
  });
}

type HookedPool = (pool: Pool, hook: (pid: number) => Promise<void>) => Pool;

/** The real pool, with `before` awaited before each query of the connections it gives. */
function beforeQueries(
  pool: Pool,
  before: (text: string, client: PoolClient) => Promise<void>,
): Pool {
  const holding = (client: PoolClient): PoolClient =>
    new Proxy(client, {
      get(target, prop) {
        const value: unknown = Reflect.get(target, prop, target);
        if (typeof value !== 'function') return value;
        const method = value as (...args: unknown[]) => unknown;
        if (prop !== 'query') return method.bind(target);
        return async (...args: unknown[]) => {
          const [query] = args as [string | { readonly text: string }];
          await before(typeof query === 'string' ? query : query.text, target);
          return method.apply(target, args);
        };
      },
    });
  return new Proxy(pool, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      if (prop === 'connect') return async () => holding(await target.connect());
      return (value as (...args: unknown[]) => unknown).bind(target);
    },
  });
}

/**
 * `hook(pid)` is awaited just before each commit of a transaction that wrote or locked something:
 * all its locks are held, and nobody else sees what it did. A hook that throws makes that commit
 * fail.
 */
const beforeWriteCommit: HookedPool = (pool, hook) =>
  beforeQueries(pool, async (text, client) => {
    if (text !== 'COMMIT') return;
    const { rows } = await client.query<{ pid: number; xid: string | null }>(
      'select pg_backend_pid() as pid, pg_current_xact_id_if_assigned()::text as xid',
    );
    if (rows[0] && rows[0].xid !== null) await hook(rows[0].pid);
  });

/** `hook(pid)` is awaited after an entity is read, and just before its new version is written. */
const beforeEntityUpdate: HookedPool = (pool, hook) =>
  beforeQueries(pool, async (text, client) => {
    if (!/^\s*update catalog_entity\s/.test(text)) return;
    const { rows } = await client.query<{ pid: number }>('select pg_backend_pid() as pid');
    if (rows[0]) await hook(rows[0].pid);
  });

describe('deletion of a team (6.1, 6.2; design D5)', () => {
  const pool = connect(databaseUrl()).$client;
  const ownerDb = connectAsOwner(databaseUrl());
  const seeds = teamSeeds(pool, ownerDb);
  const blueprints = createBlueprintService({ pool, authz });
  const teams: TeamsWithDelete = createTeamService({ pool, authz });

  beforeAll(async () => {
    await runMigrations(ownerDb.$client);
  }, 60_000);

  afterAll(async () => {
    await endQuietly(pool);
    await endQuietly(ownerDb.$client);
  });

  /** An organization with teams, and a blueprint `service` with two relations to `_team`. */
  async function newTenant(...names: string[]): Promise<string> {
    const tenantId = await seeds.newTenant(...names);
    const toTeam = { title: { en: 'Team' }, target: '_team', required: false };
    await blueprints.create(
      system(tenantId),
      blueprintInput('service', {
        relations: { ownerTeam: { ...toTeam, many: false }, teams: { ...toTeam, many: true } },
      }),
    );
    return tenantId;
  }

  const createService = (
    tenantId: string,
    identifier: string,
    relations: Record<string, string | string[]>,
  ) =>
    seeds.entities.create(
      system(tenantId),
      entityInput('service', identifier, {
        title: 'Quarterly Numbers',
        spec: { properties: {}, relations },
      }),
    );

  const storedService = (tenantId: string, identifier: string) =>
    seeds.entities.get(system(tenantId), { blueprint: 'service', identifier });

  /** Everything a deletion could change. */
  async function stored(tenantId: string, people: readonly string[], services: readonly string[]) {
    return {
      team: await seeds.storedTeam(tenantId, 'payments'),
      people: await Promise.all(people.map((person) => seeds.storedPerson(tenantId, person))),
      services: await Promise.all(services.map((service) => storedService(tenantId, service))),
      changeEvents: await countChangeEventsForTenant(ownerDb, tenantId),
    };
  }

  it('A team with members only', async () => {
    const tenantId = await newTenant('payments', 'platform');
    const one = await seeds.seedPerson(tenantId, { teams: ['payments', 'platform'] });
    const two = await seeds.seedPerson(tenantId, { status: 'Disabled', teams: ['payments'] });
    const other = await seeds.seedPerson(tenantId, { teams: ['platform'] });
    const admin = caller(tenantId, 'admin');

    expect(await teams.delete(admin, { team: 'payments' })).toEqual({ membersRemoved: 2 });

    expect(await seeds.storedTeam(tenantId, 'payments')).toBeNull();
    expect(await seeds.storedPerson(tenantId, one)).toEqual({
      status: 'Active',
      teams: ['platform'],
      version: 2,
    });
    expect(await seeds.storedPerson(tenantId, two)).toEqual({
      status: 'Disabled',
      teams: [],
      version: 2,
    });
    expect(await seeds.storedPerson(tenantId, other)).toMatchObject({ version: 1 });
    // D2: the system writes, on behalf of the person who asked.
    const asked = {
      actor_type: 'system',
      on_behalf_of_type: 'user',
      on_behalf_of_id: admin.actor.id,
    };
    const events = await selectChangeEvents(ownerDb, tenantId, 'payments');
    expect(events.map((event) => event.action)).toEqual(['created', 'deleted']);
    expect(await seeds.lastChange(tenantId, 'payments')).toEqual(asked);
    expect(await seeds.lastChange(tenantId, one)).toEqual(asked);
    expect(await seeds.lastChange(tenantId, two)).toEqual(asked);
  });

  it.each([
    ['A team that owns entities', { ownerTeam: 'payments' }],
    ['a relation named `teams` of another blueprint holds the team too', { teams: ['payments'] }],
  ])('%s', async (_name, relations) => {
    const tenantId = await newTenant('payments');
    const person = await seeds.seedPerson(tenantId, { teams: ['payments'] });
    await createService(tenantId, 'ledger', relations);
    const before = await stored(tenantId, [person], ['ledger']);

    const error = await expectCatalogErrorCode(
      teams.delete(caller(tenantId, 'admin'), { team: 'payments' }),
      'CATALOG_REFERENCE_VIOLATION',
    );

    expect(error.details).toEqual({ referrers: ['ledger'] });
    expect(await stored(tenantId, [person], ['ledger'])).toEqual(before);
  });

  it('The refusal names no person', async () => {
    const tenantId = await newTenant('payments');
    const one = await seeds.seedPerson(tenantId, { teams: ['payments'] });
    const two = await seeds.seedPerson(tenantId, { teams: ['payments'] });
    await createService(tenantId, 'ledger', { ownerTeam: 'payments' });

    const refused = await answer(teams.delete(caller(tenantId, 'admin'), { team: 'payments' }));

    expect(refused).toMatchObject({
      code: 'CATALOG_REFERENCE_VIOLATION',
      details: { referrers: ['ledger'] },
    });
    // Neither named nor counted.
    expect(refused['details']).not.toHaveProperty('notVisible');
    for (const text of [one, two, '@', 'Some Person', 'Team payments', 'Quarterly Numbers']) {
      expect(JSON.stringify(refused)).not.toContain(text);
    }
  });

  /**
   * The policies of today let everyone who may delete a team see every entity, so the decision is
   * replaced for the caller only: the system, which does the write, still sees them all.
   */
  it('the refusal only counts what the caller may not see', async () => {
    const tenantId = await newTenant('payments');
    await seeds.seedPerson(tenantId, { teams: ['payments'] });
    await createService(tenantId, 'ledger', { ownerTeam: 'payments' });
    await createService(tenantId, 'invoices', { ownerTeam: 'payments' });
    const admin = caller(tenantId, 'admin');
    const hiding: TeamsWithDelete = createTeamService({
      pool,
      authz: hidingEntitiesFrom(admin.actor.id),
    });

    const refused = await answer(hiding.delete(admin, { team: 'payments' }));

    expect(refused).toMatchObject({
      code: 'CATALOG_REFERENCE_VIOLATION',
      details: { referrers: [], notVisible: 2 },
    });
    expect(JSON.stringify(refused)).not.toMatch(/ledger|invoices/);
  });

  it('a relation of the observed status does not hold the team', async () => {
    const tenantId = await newTenant('payments');
    await createService(tenantId, 'ledger', {});
    await seeds.entities.writeStatus(system(tenantId), {
      blueprint: 'service',
      identifier: 'ledger',
      relations: { teams: ['payments'] },
      observedGeneration: 1,
      source: 'github',
    });

    const deleted = await teams.delete(caller(tenantId, 'admin'), { team: 'payments' });

    // The entity is not a member.
    expect(deleted).toEqual({ membersRemoved: 0 });
    expect(await seeds.storedTeam(tenantId, 'payments')).toBeNull();
    expect((await storedService(tenantId, 'ledger')).status?.relations['teams'] ?? []).toEqual([]);
  });

  it('A member deletes a team', async () => {
    const tenantId = await newTenant('payments');
    const user = await seeds.seedPerson(tenantId, { teams: ['payments'] });
    await createService(tenantId, 'ledger', { ownerTeam: 'payments' });
    const before = await stored(tenantId, [user], ['ledger']);
    const member = {
      ...caller(tenantId, 'member'),
      principal: { roles: ['member'], userIdentifier: user },
    };

    const refused = await answer(teams.delete(member, { team: 'payments' }));

    expect(refused['code']).toBe('AUTH_FORBIDDEN');
    expect(refused).toEqual(await answer(teams.delete(member, { team: 'nobody' })));
    expect(await stored(tenantId, [user], ['ledger'])).toEqual(before);
  });

  it('A team of another organization', async () => {
    const foreignTenant = await newTenant('payments');
    const foreigner = await seeds.seedPerson(foreignTenant, { teams: ['payments'] });
    await createService(foreignTenant, 'ledger', { ownerTeam: 'payments' });
    const before = await stored(foreignTenant, [foreigner], ['ledger']);
    const admin = caller(await newTenant(), 'admin');

    const foreign = await answer(teams.delete(admin, { team: 'payments' }));

    expect(foreign['code']).toBe('CATALOG_NOT_FOUND');
    expect(foreign).toEqual(await answer(teams.delete(admin, { team: 'nobody' })));
    expect(await stored(foreignTenant, [foreigner], ['ledger'])).toEqual(before);
  });

  it('an identifier that is not one never reaches Cerbos', async () => {
    const tenantId = await newTenant();
    const requests: CheckRequest[] = [];
    const recorded: TeamsWithDelete = createTeamService({
      pool,
      authz: afterDecision((request) => {
        requests.push(request);
      }),
    });

    await expectCatalogErrorCode(
      recorded.delete(caller(tenantId, 'admin'), { team: 'q-marker <x>!' }),
      'CATALOG_VALIDATION_FAILED',
    );

    expect(JSON.stringify(requests)).not.toContain('q-marker');
  });

  /** Bulk seed: `referrer-0`, `referrer-1` and so on, each with `payments` in one relation. */
  async function seedMany(tenantId: string, blueprint: string, relation: string, count: number) {
    const teamBlueprint = await blueprintRowId(ownerDb, tenantId, '_team');
    const source = await blueprintRowId(ownerDb, tenantId, blueprint);
    await seedManyReferrers(
      ownerDb,
      tenantId,
      source,
      await relationDefinitionRowId(ownerDb, tenantId, source, relation),
      await entityRowId(ownerDb, tenantId, teamBlueprint, 'payments'),
      count,
    );
  }

  it('a team that owns more entities than one check of Cerbos takes', async () => {
    const tenantId = await newTenant('payments');
    await seedMany(tenantId, 'service', 'ownerTeam', 60);
    const admin = caller(tenantId, 'admin');
    const hiding: TeamsWithDelete = createTeamService({
      pool,
      authz: hidingEntitiesFrom(admin.actor.id),
    });

    const seen = await answer(teams.delete(admin, { team: 'payments' }));
    const hidden = await answer(hiding.delete(admin, { team: 'payments' }));

    expect(seen['code']).toBe('CATALOG_REFERENCE_VIOLATION');
    // The caller sees all 60, so there is no `notVisible`.
    const { referrers, ...rest } = seen['details'] as { referrers: string[] };
    expect(rest).toEqual({});
    expect(new Set(referrers).size).toBe(10);
    expect(referrers.filter((name) => !/^referrer-\d+$/.test(name))).toEqual([]);
    expect(hidden).toMatchObject({
      code: 'CATALOG_REFERENCE_VIOLATION',
      details: { referrers: [], notVisible: 60 },
    });
    expect(await seeds.storedTeam(tenantId, 'payments')).not.toBeNull();
  });

  /** The default of 1,000 is proven with the deletion of any entity (`entities-delete`). */
  describe('the limit of references detached at once', () => {
    const limited: TeamsWithDelete = createTeamService({
      pool,
      authz,
      limits: { ...defaultCatalogLimits, detach: { maxReferrers: 2 } },
    });

    it('a team over it is refused and nothing changes, until it has fewer members', async () => {
      const tenantId = await newTenant('payments');
      await seedMany(tenantId, '_user', 'teams', 3);
      const people = ['referrer-0', 'referrer-1', 'referrer-2'];
      const before = await stored(tenantId, people, []);
      const admin = caller(tenantId, 'admin');

      const error = await expectCatalogErrorCode(
        limited.delete(admin, { team: 'payments' }),
        'CATALOG_LIMIT_EXCEEDED',
      );

      expect(error.details).toEqual({ limit: 'detach.maxReferrers' });
      expect(await stored(tenantId, people, [])).toEqual(before);

      await limited.removeMember(admin, { team: 'payments', user: 'referrer-0' });
      expect(await limited.delete(admin, { team: 'payments' })).toEqual({ membersRemoved: 2 });
    });

    it('a team over it that also owns something is refused for what it owns', async () => {
      const tenantId = await newTenant('payments');
      await seedMany(tenantId, '_user', 'teams', 3);
      await createService(tenantId, 'ledger', { ownerTeam: 'payments' });

      const error = await expectCatalogErrorCode(
        limited.delete(caller(tenantId, 'admin'), { team: 'payments' }),
        'CATALOG_REFERENCE_VIOLATION',
      );

      expect(error.details).toEqual({ referrers: ['ledger'] });
    });
  });

  describe('a deadlock (SQLSTATE 40P01) ends the deletion', () => {
    /**
     * The second connection has the member's row and then asks for the team, the opposite order of
     * the deletion. PostgreSQL ends the transaction whose wait reaches `deadlock_timeout` (1 s)
     * first: the deletion, because the second connection only waits once it sees it waiting.
     */
    it('it is tried again', async () => {
      const tenantId = await newTenant('payments');
      const user = await seeds.seedPerson(tenantId, { teams: ['payments'] });
      const other = await ownerDb.$client.connect();
      const lock = (identifier: string) =>
        other.query(
          'select id from catalog_entity where tenant_id = $1 and identifier = $2 for update',
          [tenantId, identifier],
        );
      try {
        await other.query('begin');
        const { rows } = await other.query<{ pid: number }>('select pg_backend_pid() as pid');
        await lock(user);

        const deleting = outcome(teams.delete(caller(tenantId, 'admin'), { team: 'payments' }));
        await expect
          .poll(
            async () => {
              const waiting = await ownerDb.$client.query(
                'select pid from pg_stat_activity where $1 = any(pg_blocking_pids(pid))',
                [rows[0]?.pid],
              );
              return waiting.rowCount;
            },
            { interval: 10, timeout: 4_000 },
          )
          .toBe(1);
        // Rejects with 40P01 if this side were the one that PostgreSQL ends.
        expect((await lock('payments')).rowCount).toBe(1);
        await other.query('rollback');

        expect(await deleting).toEqual({ membersRemoved: 1 });
        expect(await seeds.storedTeam(tenantId, 'payments')).toBeNull();
        expect(await seeds.storedPerson(tenantId, user)).toMatchObject({ teams: [], version: 2 });
      } finally {
        await other.query('rollback');
        other.release();
      }
    }, 30_000);

    it.each<[number, unknown]>([
      [2, { membersRemoved: 1 }],
      [3, 'CATALOG_VERSION_CONFLICT'],
    ])('%i in a row end in %j', async (deadlocks, expected) => {
      const tenantId = await newTenant('payments');
      const user = await seeds.seedPerson(tenantId, { teams: ['payments'] });
      const before = await stored(tenantId, [user], []);
      let tries = 0;
      const unlucky: TeamsWithDelete = createTeamService({
        authz,
        pool: beforeWriteCommit(pool, () => {
          tries += 1;
          return tries > deadlocks
            ? Promise.resolve()
            : Promise.reject(Object.assign(new Error('deadlock detected'), { code: '40P01' }));
        }),
      });

      const result = await outcome(unlucky.delete(caller(tenantId, 'admin'), { team: 'payments' }));

      expect(result).toEqual(expected);
      expect(tries, 'three tries in total').toBe(3);
      if (deadlocks === 3) expect(await stored(tenantId, [user], [])).toEqual(before);
    });
  });

  /** Each order of the two, with the first one about to commit when the second one starts. */
  describe('at the same time as the deletion', () => {
    /** Until `pid` keeps someone waiting, or `other` is over without waiting. */
    async function untilItWaits(pid: number, other: Promise<unknown>): Promise<void> {
      const state = { over: false };
      void other.then(() => {
        state.over = true;
      });
      await expect
        .poll(
          async () => {
            const waiting = await ownerDb.$client.query(
              'select pid from pg_stat_activity where $1 = any(pg_blocking_pids(pid))',
              [pid],
            );
            return state.over || waiting.rowCount !== 0;
          },
          { interval: 10, timeout: 4_000 },
        )
        .toBe(true);
    }

    async function overlapped(
      first: (held: Pool) => Promise<unknown>,
      second: () => Promise<unknown>,
      startsSecond: HookedPool = beforeWriteCommit,
    ): Promise<{ readonly first: unknown; readonly second: unknown }> {
      const started: Promise<unknown>[] = [];
      const held = startsSecond(pool, async (pid) => {
        if (started.length > 0) return;
        const other = outcome(second());
        started.push(other);
        await untilItWaits(pid, other);
      });
      const firstOutcome = await outcome(first(held));
      expect(started, `the first one wrote (${JSON.stringify(firstOutcome)})`).toHaveLength(1);
      return { first: firstOutcome, second: await started[0] };
    }

    const deleteWith = (service: TeamsWithDelete, tenantId: string) =>
      service.delete(caller(tenantId, 'admin'), { team: 'payments' });

    it('a person added first leaves the team with the others', async () => {
      const tenantId = await newTenant('payments');
      const member = await seeds.seedPerson(tenantId, { teams: ['payments'] });
      const user = await seeds.seedPerson(tenantId);

      const result = await overlapped(
        (held) =>
          createTeamService({ pool: held, authz }).addMember(caller(tenantId, 'admin'), {
            team: 'payments',
            user,
          }),
        () => deleteWith(teams, tenantId),
      );

      expect(result).toEqual({ first: { changed: true }, second: { membersRemoved: 2 } });
      expect(await seeds.storedTeam(tenantId, 'payments')).toBeNull();
      expect(await seeds.storedPerson(tenantId, member)).toMatchObject({ teams: [] });
      expect(await seeds.storedPerson(tenantId, user)).toMatchObject({ teams: [], version: 3 });
    }, 30_000);

    it('a person added second finds no team', async () => {
      const tenantId = await newTenant('payments');
      const user = await seeds.seedPerson(tenantId);

      const result = await overlapped(
        (held) => deleteWith(createTeamService({ pool: held, authz }), tenantId),
        () => teams.addMember(caller(tenantId, 'admin'), { team: 'payments', user }),
      );

      expect(result).toEqual({ first: { membersRemoved: 0 }, second: 'CATALOG_NOT_FOUND' });
      expect(await seeds.storedTeam(tenantId, 'payments')).toBeNull();
      expect(await seeds.storedPerson(tenantId, user)).toMatchObject({ teams: [], version: 1 });
    }, 30_000);

    it('An entity gets the team while it is deleted: the entity is first', async () => {
      const tenantId = await newTenant('payments');
      const user = await seeds.seedPerson(tenantId, { teams: ['payments'] });
      const heldSeeds = (held: Pool) => teamSeeds(held, ownerDb).entities;

      const result = await overlapped(
        (held) =>
          heldSeeds(held).create(
            system(tenantId),
            entityInput('service', 'ledger', {
              spec: { properties: {}, relations: { ownerTeam: 'payments' } },
            }),
          ),
        () => deleteWith(teams, tenantId),
      );

      expect(result).toMatchObject({
        first: { identifier: 'ledger' },
        second: 'CATALOG_REFERENCE_VIOLATION',
      });
      expect(await seeds.storedTeam(tenantId, 'payments')).not.toBeNull();
      expect((await storedService(tenantId, 'ledger')).spec.relations).toMatchObject({
        ownerTeam: 'payments',
      });
      expect(await seeds.storedPerson(tenantId, user)).toMatchObject({ teams: ['payments'] });
    }, 30_000);

    it('An entity gets the team while it is deleted: the deletion is first', async () => {
      const tenantId = await newTenant('payments');

      const result = await overlapped(
        (held) => deleteWith(createTeamService({ pool: held, authz }), tenantId),
        () => createService(tenantId, 'ledger', { ownerTeam: 'payments' }),
      );

      expect(result).toEqual({
        first: { membersRemoved: 0 },
        second: 'CATALOG_REFERENCE_VIOLATION',
      });
      expect(await seeds.storedTeam(tenantId, 'payments')).toBeNull();
      expect(await outcome(storedService(tenantId, 'ledger'))).toBe('CATALOG_NOT_FOUND');
    }, 30_000);

    /** The history of one entity, oldest first. */
    async function history(tenantId: string, identifier: string) {
      const events = await selectChangeEventActors(ownerDb, tenantId, identifier);
      return events
        .toSorted((one, other) => Number(one.seq) - Number(other.seq))
        .map(({ action, version, snapshot }) => ({ action, version, snapshot }));
    }

    it('a member disabled while they are detached: each change has its version, and the history says so', async () => {
      const tenantId = await newTenant('payments');
      const user = await seeds.seedPerson(tenantId, { teams: ['payments'] });

      const result = await overlapped(
        (held) => deleteWith(createTeamService({ pool: held, authz }), tenantId),
        () => seeds.setStatus(tenantId, user, 'Disabled'),
        beforeEntityUpdate,
      );

      expect(result).toEqual({ first: { membersRemoved: 1 }, second: undefined });
      const events = await history(tenantId, user);
      expect(events.map(({ version }) => version)).toEqual([1, 2, 3]);
      expect(events[2]?.snapshot).toMatchObject({
        spec: { properties: { status: 'Disabled' }, relations: {} },
      });
      expect(await seeds.storedPerson(tenantId, user)).toEqual({
        status: 'Disabled',
        teams: [],
        version: 3,
      });
    }, 30_000);

    it('a member deleted while they are detached: both succeed, and nothing follows their deletion', async () => {
      const tenantId = await newTenant('payments');
      const user = await seeds.seedPerson(tenantId, { teams: ['payments'] });

      const result = await overlapped(
        (held) => deleteWith(createTeamService({ pool: held, authz }), tenantId),
        () => seeds.deleteEntity(tenantId, '_user', user),
        beforeEntityUpdate,
      );

      expect(result).toEqual({ first: { membersRemoved: 1 }, second: undefined });
      expect((await history(tenantId, user)).map(({ action }) => action)).toEqual([
        'created',
        'updated',
        'deleted',
      ]);
      expect(await seeds.storedPerson(tenantId, user)).toBeNull();
      expect(await seeds.storedTeam(tenantId, 'payments')).toBeNull();
    }, 30_000);
  });

  describe('the internal option is not in the public deletion of an entity (6.1)', () => {
    it('the contract takes the entity and `detachReferences`, and nothing else', () => {
      const { inputSchema } = catalogContract.entities.delete['~orpc'];
      const { properties } = z.toJSONSchema(inputSchema as z.ZodType) as {
        properties: Record<string, { properties: Record<string, unknown> }>;
      };

      expect(
        Object.entries(properties).map(([place, schema]) => [
          place,
          Object.keys(schema.properties).sort(),
        ]),
      ).toEqual([
        ['params', ['blueprint', 'entity']],
        ['query', ['detachReferences']],
      ]);
    });

    it('the service does not take it from its input, whatever its name', async () => {
      const tenantId = await newTenant('payments');
      const person = await seeds.seedPerson(tenantId, { teams: ['payments'] });
      const before = await stored(tenantId, [person], []);
      const known: DeleteEntityInput = { blueprint: '_team', identifier: 'payments' };
      const optional: readonly (string | symbol)[] = ['detachReferences', 'expectedVersion'];
      // Any other name that is read answers with the blueprint of people.
      const input = new Proxy(known, {
        get: (target, prop, receiver): unknown =>
          prop in target || typeof prop === 'symbol' || optional.includes(prop)
            ? Reflect.get(target, prop, receiver)
            : ['_user'],
      });

      await expectCatalogErrorCode(
        seeds.entities.delete(system(tenantId), input),
        'CATALOG_REFERENCE_VIOLATION',
      );

      expect(await stored(tenantId, [person], [])).toEqual(before);
    });
  });
});
