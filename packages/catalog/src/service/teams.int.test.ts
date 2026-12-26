/**
 * Integration tests for tasks 4.2 to 4.4 of openspec/changes/archive/2026-12-23-053-teams-and-membership (design D2,
 * D3; spec teams-and-membership, "Administrators manage teams"), against a real PostgreSQL and the
 * real Cerbos with the repo's `policies/`.
 *
 * Assumed API of `./teams.js`: `createTeamService({ pool, authz, limits? })` returns `create`,
 * `update`, `addMember` and `removeMember`, with the shapes of `Teams`.
 */
import { runMigrations } from '@tayzu/db';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { defaultCatalogLimits } from '../domain/limits.js';
import { authz } from './__fixtures__/authz-test-helpers.js';
import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  expectCatalogErrorCode,
} from './__fixtures__/blueprint-test-helpers.js';
import {
  afterDecision,
  answer,
  caller,
  teamSeeds,
  type CallerContext,
  type CheckRequest,
  type Teams,
} from './__fixtures__/team-test-helpers.js';
import { createTeamService } from './teams.js';

describe('teams (4.2 to 4.4; design D2, D3)', () => {
  const pool = connect(databaseUrl()).$client;
  const ownerDb = connectAsOwner(databaseUrl());
  const seeds = teamSeeds(pool, ownerDb);
  const teams: Teams = createTeamService({ pool, authz });

  beforeAll(async () => {
    await runMigrations(ownerDb.$client);
  }, 60_000);

  afterAll(async () => {
    await endQuietly(pool);
    await endQuietly(ownerDb.$client);
  });

  async function teamsSeenBy(context: CallerContext): Promise<string[]> {
    const { items } = await seeds.entities.list(context, { blueprint: '_team' });
    return items.map((team) => team.identifier);
  }

  describe('create (4.2)', () => {
    it('A new team', async () => {
      const tenantId = await seeds.newTenant();
      await seeds.seedPerson(tenantId);
      const admin = caller(tenantId, 'admin');

      const created = await teams.create(admin, {
        identifier: 'payments',
        title: 'Payments',
        description: 'Moves money',
      });

      expect(created).toMatchObject({
        blueprint: '_team',
        identifier: 'payments',
        title: 'Payments',
        spec: { properties: { description: 'Moves money' } },
        version: 1,
      });
      expect(await teamsSeenBy(caller(tenantId, 'member'))).toEqual(['payments']);
      const related = await seeds.entities.listRelated(admin, {
        blueprint: '_team',
        identifier: 'payments',
        direction: 'backward',
      });
      expect(related.items).toEqual([]);
      // D2: the system writes, on behalf of the person who asked.
      expect(await seeds.lastChange(tenantId, 'payments')).toEqual({
        actor_type: 'system',
        on_behalf_of_type: 'user',
        on_behalf_of_id: admin.actor.id,
      });
    });

    it('An identifier in use', async () => {
      const tenantId = await seeds.newTenant('payments');
      const before = await seeds.storedTeam(tenantId, 'payments');

      await expectCatalogErrorCode(
        teams.create(caller(tenantId, 'admin'), { identifier: 'payments', title: 'Another' }),
        'CATALOG_ALREADY_EXISTS',
      );

      expect(await seeds.storedTeam(tenantId, 'payments')).toEqual(before);
    });

    it('A member tries to create a team', async () => {
      const tenantId = await seeds.newTenant();

      const refused = await answer(
        teams.create(caller(tenantId, 'member'), { identifier: 'payments', title: 'Payments' }),
      );

      expect(refused['code']).toBe('AUTH_FORBIDDEN');
      expect(await teamsSeenBy(caller(tenantId, 'admin'))).toEqual([]);
    });

    it('the limit of an organization counts its own teams only', async () => {
      const limits = { ...defaultCatalogLimits, team: { teamsPerUser: 50, teamsPerTenant: 2 } };
      const limited: Teams = createTeamService({ pool, authz, limits });
      await seeds.newTenant('one', 'two');
      const tenantId = await seeds.newTenant('one');
      await seeds.seedPerson(tenantId);
      const admin = caller(tenantId, 'admin');

      await limited.create(admin, { identifier: 'two', title: 'Two' });
      const error = await expectCatalogErrorCode(
        limited.create(admin, { identifier: 'three', title: 'Three' }),
        'CATALOG_LIMIT_EXCEEDED',
      );

      expect(error.details).toMatchObject({ limit: 'team.teamsPerTenant' });
      expect((await teamsSeenBy(admin)).sort()).toEqual(['one', 'two']);
    });
  });

  it.each<[string, (service: Teams, context: CallerContext, bad: string) => Promise<unknown>]>([
    ['create', (s, c, bad) => s.create(c, { identifier: bad, title: 'x' })],
    ['update', (s, c, bad) => s.update(c, { team: bad, title: 'x', expectedVersion: 1 })],
    ['addMember, team', (s, c, bad) => s.addMember(c, { team: bad, user: 'p@example.test' })],
    ['addMember, user', (s, c, bad) => s.addMember(c, { team: 'payments', user: bad })],
    ['removeMember, team', (s, c, bad) => s.removeMember(c, { team: bad, user: 'p@example.test' })],
    ['removeMember, user', (s, c, bad) => s.removeMember(c, { team: 'payments', user: bad })],
  ])('%s: an identifier that is not one never reaches Cerbos', async (_name, run) => {
    const tenantId = await seeds.newTenant('payments');
    const requests: CheckRequest[] = [];
    const recorded: Teams = createTeamService({
      pool,
      authz: afterDecision((request) => {
        requests.push(request);
      }),
    });

    await expectCatalogErrorCode(
      run(recorded, caller(tenantId, 'admin'), 'q-marker <x>!'),
      'CATALOG_VALIDATION_FAILED',
    );

    expect(JSON.stringify(requests)).not.toContain('q-marker');
  });

  describe('update (4.3)', () => {
    it('changes the title and the description, and keeps the identifier and the members', async () => {
      const tenantId = await seeds.newTenant('payments');
      const person = await seeds.seedPerson(tenantId, { teams: ['payments'] });
      const admin = caller(tenantId, 'admin');

      const updated = await teams.update(admin, {
        team: 'payments',
        title: 'Money',
        description: 'Moves money',
        expectedVersion: 1,
      });

      expect(updated).toMatchObject({
        blueprint: '_team',
        identifier: 'payments',
        title: 'Money',
        spec: { properties: { description: 'Moves money' } },
        version: 2,
      });
      expect(await seeds.storedPerson(tenantId, person)).toMatchObject({ teams: ['payments'] });
      expect(await seeds.lastChange(tenantId, 'payments')).toEqual({
        actor_type: 'system',
        on_behalf_of_type: 'user',
        on_behalf_of_id: admin.actor.id,
      });
    });

    it('A member changes a team', async () => {
      const tenantId = await seeds.newTenant('payments');
      const before = await seeds.storedTeam(tenantId, 'payments');
      const change = { team: 'payments', title: 'Mine', expectedVersion: 1 };

      const refused = await answer(teams.update(caller(tenantId, 'member'), change));

      expect(refused['code']).toBe('AUTH_FORBIDDEN');
      expect(await seeds.storedTeam(tenantId, 'payments')).toEqual(before);
    });

    it('Two changes at once', async () => {
      const tenantId = await seeds.newTenant('payments');
      const change = { team: 'payments', expectedVersion: 1 };

      await teams.update(caller(tenantId, 'admin'), { ...change, title: 'First' });
      await expectCatalogErrorCode(
        teams.update(caller(tenantId, 'admin'), { ...change, title: 'Second' }),
        'CATALOG_VERSION_CONFLICT',
      );

      const stored = await seeds.storedTeam(tenantId, 'payments');
      expect(stored).toMatchObject({ title: 'First', version: 2 });
    });

    it('A team of another organization', async () => {
      const foreignTenant = await seeds.newTenant('payments');
      const before = await seeds.storedTeam(foreignTenant, 'payments');
      const tenantId = await seeds.newTenant();
      const admin = caller(tenantId, 'admin');
      const change = { title: 'Taken', expectedVersion: 1 };

      const foreign = await answer(teams.update(admin, { ...change, team: 'payments' }));
      const missing = await answer(teams.update(admin, { ...change, team: 'nobody' }));

      expect(foreign['code']).toBe('CATALOG_NOT_FOUND');
      expect(foreign).toEqual(missing);
      expect(await seeds.storedTeam(foreignTenant, 'payments')).toEqual(before);
      // The entity service creates what an upsert does not find; an update never does.
      expect(await teamsSeenBy(admin)).toEqual([]);
    });
  });

  /**
   * One connection is the strictest pool: a call that holds it while it asks for another waits
   * for itself, so it fails here every time and not only when the calls happen to overlap.
   */
  describe('no connection is held between the authorization and the write (4.4)', () => {
    const CALLS = [1, 2, 3, 4];
    const single = new Pool({
      connectionString: databaseUrl(),
      options: '-c role=tayzu_app',
      max: 1,
      connectionTimeoutMillis: 10_000,
    });
    const queued: Teams = createTeamService({ pool: single, authz });

    afterAll(async () => {
      await endQuietly(single);
    });

    it.each<[string, (context: CallerContext, n: number, person: string) => Promise<unknown>]>([
      ['create', (c, n) => queued.create(c, { identifier: `new-${String(n)}`, title: 'New' })],
      [
        'update',
        (c, n) => queued.update(c, { team: `team-${String(n)}`, title: 'New', expectedVersion: 1 }),
      ],
      ['addMember', (c, n, user) => queued.addMember(c, { team: `team-${String(n)}`, user })],
      ['removeMember', (c, _n, user) => queued.removeMember(c, { team: 'shared', user })],
    ])(
      'four calls of %s with one connection all finish',
      async (_name, run) => {
        const tenantId = await seeds.newTenant('shared', ...CALLS.map((n) => `team-${String(n)}`));
        const admin = caller(tenantId, 'admin');
        const people = await Promise.all(
          CALLS.map(() => seeds.seedPerson(tenantId, { teams: ['shared'] })),
        );

        const answers = await Promise.all(
          people.map((person, index) => answer(run(admin, index + 1, person))),
        );

        expect(answers).toEqual(CALLS.map(() => ({ code: 'ok' })));
      },
      30_000,
    );
  });
});
