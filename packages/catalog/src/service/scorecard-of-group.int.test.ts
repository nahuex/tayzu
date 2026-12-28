/**
 * Task 4.3 of 013-scorecards-integrations-and-groups (design D4; spec scorecards, "A scorecard of a
 * group on its own"): a scorecard that a group wrote says which one, and is changed and deleted
 * only through it. Against a real PostgreSQL as `tayzu_app` and the real Cerbos.
 */
import { runMigrations } from '@tayzu/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
} from './__fixtures__/blueprint-test-helpers.js';
import { callerOf } from './__fixtures__/entities-query-helpers.js';
import {
  callerWith,
  groupService,
  HAS_OWNER,
  newGroupTenant,
  sharedGroup,
} from './__fixtures__/scorecard-group-helpers.js';
import { refusal, scorecardOf, scorecardService } from './__fixtures__/scorecard-helpers.js';
import type { CatalogContext } from '../domain/context.js';

type Principal = NonNullable<CatalogContext['principal']>;

const OF_GROUP = { blueprint: 'service', scorecard: 'service_readiness' };
const BY_HAND = { blueprint: 'service', scorecard: 'by-hand' };
const CHANGE = { title: 'Changed', rules: [HAS_OWNER], expectedVersion: 1 };
const ADMIN: Principal = { roles: ['admin'] };
const MODERATOR: Principal = { roles: ['member'], moderatedBlueprints: ['service'] };

const pool = connect(databaseUrl()).$client;
const owner = connectAsOwner(databaseUrl());
const groups = groupService({ pool });
const scorecards = scorecardService({ pool });

beforeAll(async () => {
  await runMigrations(owner.$client);
}, 60_000);

afterAll(async () => {
  await endQuietly(pool);
  await endQuietly(owner.$client);
}, 60_000);

/** With the group `readiness`, and one scorecard of `service` that is of no group. */
async function newTenant(): Promise<CatalogContext> {
  const admin = await newGroupTenant({ owner, pool }, { withLibraries: false });
  await groups.create(admin, sharedGroup());
  await scorecards.create(admin, scorecardOf('by-hand', [HAS_OWNER]));
  return admin;
}

describe('A scorecard of a group on its own', () => {
  it('says which group it is of, when it is read and in the list', async () => {
    const admin = await newTenant();

    expect(await scorecards.get(admin, OF_GROUP)).toMatchObject({ group: 'readiness' });
    expect(await scorecards.get(admin, BY_HAND)).not.toHaveProperty('group');

    const { items } = await scorecards.list(admin, {});
    const groupOf = items.map((item) => [
      item.identifier,
      'group' in item ? item.group : 'no group',
    ]);
    expect(groupOf).toEqual([
      ['library_readiness', 'readiness'],
      ['by-hand', 'no group'],
      ['service_readiness', 'readiness'],
    ]);
  });

  it.each<[string, Principal, CatalogContext['actor']['type']]>([
    ['a moderator', MODERATOR, 'user'],
    ['an administrator', ADMIN, 'user'],
    ['an agent with the role of administrator', ADMIN, 'agent'],
  ])('%s cannot change or delete it', async (_who, principal, type) => {
    const admin = await newTenant();
    const caller = callerWith(admin, principal, type);
    const before = await scorecards.get(admin, OF_GROUP);
    const group = await groups.get(admin, { group: 'readiness' });
    const refused = {
      code: 'CATALOG_REFERENCE_VIOLATION',
      details: { reason: 'scorecard_group', group: 'readiness' },
    };

    expect((await scorecards.get(caller, OF_GROUP)).canUpdate).toBe(false);
    expect(await refusal(scorecards.update(caller, { ...OF_GROUP, ...CHANGE }))).toMatchObject(
      refused,
    );
    expect(await refusal(scorecards.delete(caller, OF_GROUP))).toMatchObject(refused);

    expect(await scorecards.get(admin, OF_GROUP)).toEqual(before);
    expect(await groups.get(admin, { group: 'readiness' })).toEqual(group);

    // One that is written by hand is as always.
    expect((await scorecards.get(caller, BY_HAND)).canUpdate).toBe(true);
    const changed = await scorecards.update(caller, { ...BY_HAND, ...CHANGE });
    expect(changed).toMatchObject({ title: 'Changed', version: 2 });
    expect(changed).not.toHaveProperty('group');
    expect(await scorecards.delete(caller, BY_HAND)).toBeUndefined();
  });

  it('who may not write one, or is of another organization, does not learn about the group', async () => {
    const admin = await newTenant();
    const member = callerWith(admin, { roles: ['member'] });
    const stranger = callerOf(`${admin.tenantId}x`);

    for (const [caller, code] of [
      [member, 'AUTH_FORBIDDEN'],
      [stranger, 'CATALOG_NOT_FOUND'],
    ] as const) {
      for (const call of [
        () => scorecards.update(caller, { ...OF_GROUP, ...CHANGE }),
        () => scorecards.delete(caller, OF_GROUP),
      ]) {
        const answer = await refusal(call());
        expect(answer.code).toBe(code);
        expect(JSON.stringify(answer)).not.toContain('readiness');
      }
    }
  });

  it('it is written by hand again when the group is gone', async () => {
    const admin = await newTenant();
    await groups.delete(admin, { group: 'readiness' });

    const created = await scorecards.create(admin, scorecardOf('service_readiness', [HAS_OWNER]));

    expect(created).not.toHaveProperty('group');
    expect(await scorecards.update(admin, { ...OF_GROUP, ...CHANGE })).toMatchObject({
      version: 2,
    });
  });
});
