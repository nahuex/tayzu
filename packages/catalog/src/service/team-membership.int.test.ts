/**
 * Integration tests for tasks 5.1 to 5.3 of openspec/changes/archive/2026-12-23-053-teams-and-membership (design D3,
 * D4; spec teams-and-membership, "Administrators decide who is in a team"), against a real
 * PostgreSQL and the real Cerbos with the repo's `policies/`.
 *
 * Assumed API of `./teams.js`: `addMember` and `removeMember`, each `(context, { team, user })`,
 * answer `{ changed: boolean }`. The security events are of task 7.3.
 */
import { runMigrations } from '@tayzu/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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
  beforeCheckout,
  caller,
  system,
  teamSeeds,
  type PersonOptions,
  type PersonStatus,
  type StoredPerson,
  type Teams,
} from './__fixtures__/team-test-helpers.js';
import { createTeamService } from './teams.js';

type Change = 'addMember' | 'removeMember';

const BOTH: readonly Change[] = ['addMember', 'removeMember'];

describe('membership of a team (5.1 to 5.3; design D3, D4)', () => {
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

  describe('addMember (5.1)', () => {
    it.each<PersonStatus>(['Staged', 'Invited', 'Active'])(
      'adds a person in the state %s, who keeps the rest',
      async (status) => {
        const tenantId = await seeds.newTenant('payments', 'platform');
        const user = await seeds.seedPerson(tenantId, { status, teams: ['platform'] });
        const admin = caller(tenantId, 'admin');

        expect(await teams.addMember(admin, { team: 'payments', user })).toEqual({ changed: true });

        expect(await seeds.storedPerson(tenantId, user)).toEqual({
          status,
          teams: ['payments', 'platform'],
          version: 2,
        });
        expect(await seeds.lastChange(tenantId, user)).toEqual({
          actor_type: 'system',
          on_behalf_of_type: 'user',
          on_behalf_of_id: admin.actor.id,
        });
      },
    );

    it('A service account', async () => {
      const tenantId = await seeds.newTenant('payments');
      const user = await seeds.seedPerson(tenantId, { accountKind: 'service' });
      const before = await seeds.storedPerson(tenantId, user);

      await expectCatalogErrorCode(
        teams.addMember(caller(tenantId, 'admin'), { team: 'payments', user }),
        'CATALOG_VALIDATION_FAILED',
      );

      expect(await seeds.storedPerson(tenantId, user)).toEqual(before);
    });

    it('Too many teams', async () => {
      const names = Array.from({ length: 50 }, (_, index) => `team-${String(index)}`);
      const tenantId = await seeds.newTenant('one-more');
      await Promise.all(names.map((name) => seeds.seedTeam(tenantId, name)));
      const user = await seeds.seedPerson(tenantId, { teams: names });
      const before = await seeds.storedPerson(tenantId, user);
      const admin = caller(tenantId, 'admin');

      const error = await expectCatalogErrorCode(
        teams.addMember(admin, { team: 'one-more', user }),
        'CATALOG_LIMIT_EXCEEDED',
      );
      // A repeated call adds nothing, so it is not over the limit.
      const repeated = await teams.addMember(admin, { team: 'team-0', user });

      expect(error.details).toMatchObject({ limit: 'team.teamsPerUser' });
      expect(repeated).toEqual({ changed: false });
      expect(await seeds.storedPerson(tenantId, user)).toEqual(before);
    });
  });

  it('A disabled person (5.2)', async () => {
    const tenantId = await seeds.newTenant('payments', 'platform');
    const user = await seeds.seedPerson(tenantId, { status: 'Disabled', teams: ['payments'] });
    const admin = caller(tenantId, 'admin');

    await expectCatalogErrorCode(
      teams.addMember(admin, { team: 'platform', user }),
      'CATALOG_VALIDATION_FAILED',
    );
    expect(await seeds.storedPerson(tenantId, user)).toMatchObject({ teams: ['payments'] });

    expect(await teams.removeMember(admin, { team: 'payments', user })).toEqual({ changed: true });
    expect(await seeds.storedPerson(tenantId, user)).toMatchObject({
      status: 'Disabled',
      teams: [],
    });
  });

  it('removeMember removes one team and keeps the others (5.2)', async () => {
    const tenantId = await seeds.newTenant('payments', 'platform');
    const user = await seeds.seedPerson(tenantId, { teams: ['payments', 'platform'] });
    const admin = caller(tenantId, 'admin');

    expect(await teams.removeMember(admin, { team: 'payments', user })).toEqual({ changed: true });

    expect(await seeds.storedPerson(tenantId, user)).toMatchObject({ teams: ['platform'] });
    expect(await seeds.lastChange(tenantId, user)).toMatchObject({
      on_behalf_of_id: admin.actor.id,
    });
  });

  it.each<[Change, readonly string[]]>([
    ['addMember', ['payments']],
    ['removeMember', ['platform']],
  ])('a repeated %s changes nothing', async (change, already) => {
    const tenantId = await seeds.newTenant('payments', 'platform');
    const user = await seeds.seedPerson(tenantId, { teams: already });
    const before = await seeds.storedPerson(tenantId, user);

    const repeated = await teams[change](caller(tenantId, 'admin'), { team: 'payments', user });

    expect(repeated).toEqual({ changed: false });
    expect(await seeds.storedPerson(tenantId, user)).toEqual(before);
  });

  it.each<[string, Change, readonly string[]]>([
    ['A member adds themselves', 'addMember', []],
    ['A member removes themselves', 'removeMember', ['payments']],
  ])('%s', async (_name, change, already) => {
    const tenantId = await seeds.newTenant('payments');
    const user = await seeds.seedPerson(tenantId, { teams: already });
    const before = await seeds.storedPerson(tenantId, user);
    const member = caller(tenantId, 'member');

    const refused = await answer(
      teams[change](
        { ...member, principal: { ...member.principal, userIdentifier: user } },
        { team: 'payments', user },
      ),
    );

    expect(refused['code']).toBe('AUTH_FORBIDDEN');
    expect(await seeds.storedPerson(tenantId, user)).toEqual(before);
  });

  describe.each(BOTH)('%s of what the organization does not have', (change) => {
    it('a missing and a foreign person have the same answer, and nobody is created', async () => {
      const foreignTenant = await seeds.newTenant('payments');
      const foreigner = await seeds.seedPerson(foreignTenant, { teams: ['payments'] });
      const before = await seeds.storedPerson(foreignTenant, foreigner);
      const tenantId = await seeds.newTenant('payments');
      const run = (user: string) =>
        answer(teams[change](caller(tenantId, 'admin'), { team: 'payments', user }));

      const foreign = await run(foreigner);

      expect(foreign['code']).toBe('CATALOG_NOT_FOUND');
      expect(foreign).toEqual(await run('nobody@example.test'));
      expect(await seeds.storedPerson(tenantId, foreigner)).toBeNull();
      expect(await seeds.storedPerson(tenantId, 'nobody@example.test')).toBeNull();
      expect(await seeds.storedPerson(foreignTenant, foreigner)).toEqual(before);
    });

    it('a missing and a foreign team have the same answer', async () => {
      await seeds.newTenant('payments');
      const tenantId = await seeds.newTenant();
      const user = await seeds.seedPerson(tenantId);
      const before = await seeds.storedPerson(tenantId, user);
      const run = (team: string) =>
        answer(teams[change](caller(tenantId, 'admin'), { team, user }));

      const foreign = await run('payments');

      expect(foreign['code']).toBe('CATALOG_NOT_FOUND');
      expect(foreign).toEqual(await run('nobody'));
      expect(await seeds.storedPerson(tenantId, user)).toEqual(before);
    });
  });

  describe('a change of the same person at the same time (5.3)', () => {
    interface Race {
      /** The person before the other change landed. */
      readonly before: StoredPerson | null;
      /** The person when both ended. */
      readonly after: StoredPerson | null;
      readonly code: unknown;
      /** What a success answered. */
      readonly changed: boolean | undefined;
    }

    /**
     * Runs `change` on the team `payments` once for each step it takes on the database, with
     * `other` done just before that step. `check` gets every one of those runs.
     */
    async function atEveryStep(
      change: Change,
      person: PersonOptions,
      other: (tenantId: string, user: string) => Promise<unknown>,
      check: (race: Race, step: string) => void,
    ): Promise<void> {
      for (let step = 1; ; step += 1) {
        const tenantId = await seeds.newTenant('payments', 'platform');
        const user = await seeds.seedPerson(tenantId, person);
        const seen: { landed: boolean; before: StoredPerson | null; changed?: boolean } = {
          landed: false,
          before: null,
        };
        const racing: Teams = createTeamService({
          authz,
          pool: beforeCheckout(pool, async (n) => {
            if (n !== step) return;
            seen.landed = true;
            seen.before = await seeds.storedPerson(tenantId, user);
            await other(tenantId, user);
          }),
        });

        const { code } = await answer(
          racing[change](caller(tenantId, 'admin'), { team: 'payments', user }).then((output) => {
            seen.changed = output.changed;
          }),
        );

        if (!seen.landed) {
          // The operation was over before this step, so every step has had its run.
          expect(step, 'at least a read and a write').toBeGreaterThan(2);
          return;
        }
        const after = await seeds.storedPerson(tenantId, user);
        check(
          { before: seen.before, after, code, changed: seen.changed },
          `the other change landed before step ${String(step)}`,
        );
      }
    }

    it('At the same time as a change of status', async () => {
      await atEveryStep(
        'addMember',
        { status: 'Active' },
        (tenantId, user) => seeds.setStatus(tenantId, user, 'Disabled'),
        ({ before, after, code }, step) => {
          // Whoever was disabled before the write is refused, as any disabled person.
          const wasAdded = before?.teams.includes('payments') === true;
          expect(code, step).toBe(wasAdded ? 'ok' : 'CATALOG_VALIDATION_FAILED');
          expect(after, step).toMatchObject({
            status: 'Disabled',
            teams: wasAdded ? ['payments'] : [],
          });
        },
      );
    }, 30_000);

    it('a change of status that still allows it: both are kept', async () => {
      await atEveryStep(
        'addMember',
        { status: 'Invited' },
        (tenantId, user) => seeds.setStatus(tenantId, user, 'Active'),
        ({ after, code }, step) => {
          expect(code, step).toBe('ok');
          expect(after, step).toMatchObject({ status: 'Active', teams: ['payments'] });
        },
      );
    }, 30_000);

    it.each<[string, Change, readonly string[], readonly string[]]>([
      ['two teams added at once', 'addMember', [], ['payments', 'platform']],
      ['one team removed and one added', 'removeMember', ['payments'], ['platform']],
    ])(
      '%s: both are kept',
      async (_name, change, already, expected) => {
        await atEveryStep(
          change,
          { teams: already },
          async (tenantId, user) => {
            const other = await teams.addMember(caller(tenantId, 'admin'), {
              team: 'platform',
              user,
            });
            expect(other).toEqual({ changed: true });
          },
          ({ after, code }, step) => {
            expect(code, step).toBe('ok');
            expect(after?.teams, step).toEqual(expected);
          },
        );
      },
      30_000,
    );

    it('A person deleted in between', async () => {
      await atEveryStep(
        'addMember',
        {},
        (tenantId, user) => seeds.deleteEntity(tenantId, '_user', user),
        ({ before, after, code }, step) => {
          const wasAdded = before?.teams.includes('payments') === true;
          expect(code, step).toBe(wasAdded ? 'ok' : 'CATALOG_NOT_FOUND');
          expect(after, step).toBeNull();
        },
      );
    }, 30_000);

    describe('the team is deleted in between', () => {
      /** As the deletion of a team does: it leaves its members' lists. */
      const deleteTeam = (tenantId: string) =>
        seeds.entities.delete(system(tenantId), {
          blueprint: '_team',
          identifier: 'payments',
          detachReferences: true,
        });

      it('addMember is not found, or was over before', async () => {
        await atEveryStep(
          'addMember',
          { teams: ['platform'] },
          deleteTeam,
          ({ before, after, code }, step) => {
            const wasAdded = before?.teams.includes('payments') === true;
            expect(code, step).toBe(wasAdded ? 'ok' : 'CATALOG_NOT_FOUND');
            expect(after?.teams, step).toEqual(['platform']);
          },
        );
      }, 30_000);

      it('removeMember is not found, has nothing to change, or was over before', async () => {
        await atEveryStep(
          'removeMember',
          { teams: ['payments', 'platform'] },
          deleteTeam,
          ({ before, after, code, changed }, step) => {
            const wasRemoved = before?.teams.includes('payments') === false;
            const right = wasRemoved
              ? [{ code: 'ok', changed: true }]
              : [{ code: 'CATALOG_NOT_FOUND' }, { code: 'ok', changed: false }];
            expect(right, step).toContainEqual({ code, changed });
            expect(after?.teams, step).toEqual(['platform']);
          },
        );
      }, 30_000);
    });

    it.each([
      [2, 'ok', ['payments']],
      [3, 'CATALOG_VERSION_CONFLICT', []],
    ])('%i conflicts in a row end in %s', async (conflicts, code, expected) => {
      const tenantId = await seeds.newTenant('payments');
      const user = await seeds.seedPerson(tenantId, { status: 'Staged' });
      let writes = 0;
      const racing: Teams = createTeamService({
        pool,
        // The entity service decides on `update` after the read and before the write.
        authz: afterDecision(async ({ resources }) => {
          const isWrite = resources.some(
            ({ resource, actions }) =>
              resource.kind === 'catalog_entity' && actions.includes('update'),
          );
          if (!isWrite) return;
          writes += 1;
          if (writes > conflicts) return;
          await seeds.setStatus(tenantId, user, writes % 2 === 1 ? 'Invited' : 'Active');
        }),
      });

      const result = await answer(
        racing.addMember(caller(tenantId, 'admin'), { team: 'payments', user }),
      );

      expect(result['code']).toBe(code);
      expect(writes, 'three tries in total').toBe(3);
      expect((await seeds.storedPerson(tenantId, user))?.teams).toEqual(expected);
    });

    /**
     * The second connection locks as the deletion of a team does: the team, then its members.
     * PostgreSQL ends the transaction whose wait reaches `deadlock_timeout` (1 s) first. That is
     * the operation, because the second connection only starts to wait once it sees it waiting.
     */
    it('a deadlock with the deletion of the team is tried again', async () => {
      const tenantId = await seeds.newTenant('payments');
      const user = await seeds.seedPerson(tenantId);
      const deletion = await ownerDb.$client.connect();
      const lock = (identifier: string) =>
        deletion.query(
          'select id from catalog_entity where tenant_id = $1 and identifier = $2 for update',
          [tenantId, identifier],
        );
      try {
        await deletion.query('begin');
        const { rows } = await deletion.query<{ pid: number }>('select pg_backend_pid() as pid');
        await lock('payments');

        const adding = answer(
          teams.addMember(caller(tenantId, 'admin'), { team: 'payments', user }),
        );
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
        expect((await lock(user)).rowCount).toBe(1);
        await deletion.query('rollback');

        expect(await adding).toEqual({ code: 'ok' });
        expect((await seeds.storedPerson(tenantId, user))?.teams).toEqual(['payments']);
      } finally {
        await deletion.query('rollback');
        deletion.release();
      }
    }, 30_000);
  });
});
