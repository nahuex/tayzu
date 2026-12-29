/**
 * Task 4.1 of 014-governance-and-policy-simulation (design D4): who a person or a service account is,
 * for the question of what they can do, over the real tables.
 *
 * > The roles, the teams, the blueprints that somebody moderates and their internal id come from one
 * > function, the one of the sign-in. Somebody disabled can do nothing, and the answer says so.
 * > A service account can have several credentials, and what one of them creates is of that credential.
 *
 * `createReadCaller({ appPool, authRepository })` (`./read-caller.js`) is the port `readCaller` of
 * `createBlueprintPermissionsService`:
 * `(ctx: { tenantId }, identifier) => Promise<{ isActive, ids, principal } | undefined>`.
 */
import { randomUUID } from 'node:crypto';

import { MACHINE_PRINCIPAL } from '@tayzu/auth';
import { createCerbosClient } from '@tayzu/authz';
import { createEntityService, createUserSync, type UserSyncInput } from '@tayzu/catalog';
import { runMigrations } from '@tayzu/db';
import type { Pool } from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';

import { harnessPools } from '../__fixtures__/pools.js';
import { createAuthRepository } from './auth-repository.js';
import { createReadCaller } from './read-caller.js';

const ROBOT = 'svc-robot';

describe('createReadCaller (014 task 4.1; design D4)', () => {
  let authPool: Pool;
  let readCaller: ReturnType<typeof createReadCaller>;
  let entities: ReturnType<typeof createEntityService>;
  let userSync: ReturnType<typeof createUserSync>;

  beforeAll(async () => {
    const pools = await harnessPools();
    authPool = pools.authPool;
    await runMigrations(authPool);
    const authz = createCerbosClient({ address: 'localhost:3593', tls: false });
    entities = createEntityService({ pool: pools.appPool, authz });
    userSync = createUserSync({ pool: pools.appPool, authz });
    readCaller = createReadCaller({
      appPool: pools.appPool,
      authRepository: createAuthRepository(authPool),
    });
  }, 60_000);

  async function newTenant(): Promise<string> {
    const id = `org-${randomUUID()}`;
    await authPool.query(
      'insert into auth.organization (id, name, slug, created_at) values ($1, $2, $3, now())',
      [id, 'Org', `slug-${id}`],
    );
    return id;
  }

  /** A user of the sign-in, with no place in any organization. */
  async function newUser(): Promise<{ id: string; email: string }> {
    const id = `usr-${randomUUID()}`;
    const email = `u-${randomUUID()}@example.test`;
    await authPool.query(
      `insert into auth."user" (id, name, email, email_verified, created_at, updated_at)
       values ($1, 'User', $2, true, now(), now())`,
      [id, email],
    );
    return { id, email };
  }

  async function join(tenantId: string, userId: string, role = 'member'): Promise<void> {
    await authPool.query(
      `insert into auth.member (id, organization_id, user_id, role, created_at)
       values ($1, $2, $3, $4, now())`,
      [`mem-${randomUUID()}`, tenantId, userId, role],
    );
  }

  /** The `_user` entity. */
  async function describeUser(
    tenantId: string,
    identifier: string,
    own: Pick<UserSyncInput, 'status' | 'accountKind'> = {},
  ): Promise<void> {
    await userSync.upsertUser({
      tenantId,
      email: identifier,
      name: 'Somebody',
      portRole: 'member',
      status: 'Active',
      accountKind: 'standard',
      ...own,
    });
  }

  async function moderate(tenantId: string, identifier: string, teams: string[]): Promise<void> {
    const system = {
      tenantId,
      actor: { type: 'system', id: 'read-caller-test' },
      principal: { roles: ['admin'] },
    };
    for (const team of teams) {
      await entities.create(system, { blueprint: '_team', identifier: team, title: team });
    }
    await entities.upsert(system, {
      blueprint: '_user',
      identifier,
      title: 'Somebody',
      mode: 'merge',
      spec: { properties: { moderatedBlueprints: ['service'] }, relations: { teams } },
    });
  }

  async function newPerson(
    status: NonNullable<UserSyncInput['status']> = 'Active',
    role?: string,
  ): Promise<{ tenantId: string; id: string; email: string }> {
    const tenantId = await newTenant();
    const user = await newUser();
    await join(tenantId, user.id, role);
    await describeUser(tenantId, user.email, { status });
    return { tenantId, ...user };
  }

  async function newKey(
    tenantId: string,
    metadata: object | null,
    { enabled = true, configId = 'machine-credential' } = {},
  ): Promise<string> {
    const id = `key-${randomUUID()}`;
    await authPool.query(
      `insert into auth.apikey
         (id, name, reference_id, key, config_id, enabled, metadata, created_at, updated_at)
       values ($1, 'Key', $2, $3, $4, $5, $6, now(), now())`,
      [id, tenantId, `hash-${id}`, configId, enabled, metadata && JSON.stringify(metadata)],
    );
    return id;
  }

  describe('a person', () => {
    it.each([
      ['member', 'member'],
      ['admin', 'admin'],
      ['owner', 'admin'],
    ])('with the role %s: their id, and what the sign-in says of them', async (stored, role) => {
      const { tenantId, id, email } = await newPerson('Active', stored);
      await moderate(tenantId, email, ['platform', 'security']);
      expect(await readCaller({ tenantId }, email)).toEqual({
        isActive: true,
        ids: [id],
        principal: {
          roles: [role],
          teams: ['platform', 'security'],
          moderatedBlueprints: ['service'],
          userIdentifier: email,
        },
      });
    });

    it.each(['Staged', 'Invited', 'Disabled'] as const)('%s is not active', async (status) => {
      const { tenantId, id, email } = await newPerson(status);
      expect(await readCaller({ tenantId }, email)).toMatchObject({ isActive: false, ids: [id] });
    });

    it('banned is not active, whatever their `_user` says', async () => {
      const { tenantId, id, email } = await newPerson();
      await authPool.query('update auth."user" set banned = true where id = $1', [id]);
      expect(await readCaller({ tenantId }, email)).toMatchObject({ isActive: false, ids: [id] });
    });

    it('nobody is found without a membership, without a `_user`, or in another organization', async () => {
      const { tenantId, email } = await newPerson();
      // Not a member, and with a `_user`: one that is a user of the sign-in, and one that is not.
      const left = await newUser();
      await describeUser(tenantId, left.email);
      const unknown = `u-${randomUUID()}@example.test`;
      await describeUser(tenantId, unknown);
      // A member with no `_user`.
      const undescribed = await newUser();
      await join(tenantId, undescribed.id);
      for (const identifier of [left.email, unknown, undescribed.email, 'ghost@example.test']) {
        expect(await readCaller({ tenantId }, identifier)).toBeUndefined();
      }

      // Another organization: with nothing of theirs, with only the membership, with only the `_user`.
      const [nothing, onlyMember, onlyUser] = [
        await newTenant(),
        await newTenant(),
        await newTenant(),
      ];
      const found = await readCaller({ tenantId }, email);
      await join(onlyMember, String(found?.ids[0]));
      await describeUser(onlyUser, email);
      for (const other of [nothing, onlyMember, onlyUser]) {
        expect(await readCaller({ tenantId: other }, email)).toBeUndefined();
      }
    });
  });

  describe('a service account', () => {
    it('has the ids of its credentials that are enabled, and is a machine', async () => {
      const tenantId = await newTenant();
      const other = await newTenant();
      await describeUser(tenantId, ROBOT, { accountKind: 'service' });
      await describeUser(other, ROBOT, { accountKind: 'service' });
      // What its entity says does not count: a machine token never carries it.
      await moderate(tenantId, ROBOT, ['platform']);
      const own = [
        await newKey(tenantId, { userId: ROBOT }),
        await newKey(tenantId, { userId: ROBOT, createdBy: 'admin-1' }),
      ];
      await newKey(tenantId, { userId: ROBOT }, { enabled: false });
      await newKey(tenantId, { userId: ROBOT }, { configId: 'default' });
      await newKey(tenantId, { userId: 'svc-other' });
      await newKey(tenantId, { createdBy: ROBOT });
      await newKey(tenantId, null);
      const theirs = await newKey(other, { userId: ROBOT });

      const found = await readCaller({ tenantId }, ROBOT);
      expect(found).toMatchObject({ isActive: true });
      expect([...(found?.ids ?? [])].sort()).toEqual([...own].sort());
      expect(found?.principal).toEqual(MACHINE_PRINCIPAL);
      expect((await readCaller({ tenantId: other }, ROBOT))?.ids).toEqual([theirs]);
    });

    it.each([
      ['Active', true],
      ['Disabled', false],
    ] as const)('%s, with no credential, has no ids', async (status, isActive) => {
      const tenantId = await newTenant();
      await describeUser(tenantId, ROBOT, { accountKind: 'service', status });
      expect(await readCaller({ tenantId }, ROBOT)).toEqual({
        isActive,
        ids: [],
        principal: MACHINE_PRINCIPAL,
      });
    });

    it('is not found without a `_user`, though a credential names it', async () => {
      const tenantId = await newTenant();
      await newKey(tenantId, { userId: ROBOT });
      expect(await readCaller({ tenantId }, ROBOT)).toBeUndefined();
    });
  });
});
