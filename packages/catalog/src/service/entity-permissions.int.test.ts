/**
 * Tasks 3.2, 3.3 and 3.4 of 014-governance-and-policy-simulation (design D1 to D3; spec auth-and-rbac, "A
 * blueprint has its own permissions" and "A property has its own list"): who registers, changes and
 * deletes the entities of a blueprint that has lists. What changes between the decision and the write is
 * in `./entity-permissions-locks.int.test.ts`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ADMIN,
  ANA,
  DONE,
  memberOf,
  MODERATOR,
  observedAuthz,
  openPermissionsWorld,
  outcomeOf,
  type PermissionsTenant,
  type PermissionsWorld,
  personWith,
  REFUSED,
  refusedFor,
} from './__fixtures__/entity-permissions-helpers.js';
import {
  type ExceptionsWorld,
  MEMBER,
  openExceptionsWorld,
} from './__fixtures__/rule-exceptions-helpers.js';
import { NO_OWNER } from './__fixtures__/rule-results-helpers.js';
import type { AuthorizationPrincipal, CatalogContext } from '../domain/context.js';
import { AuthorizationError } from '../domain/errors.js';
import { createEntityService } from './entities.js';

let world: PermissionsWorld;

beforeAll(async () => {
  world = await openPermissionsWorld();
}, 60_000);

afterAll(async () => {
  await world.end();
});

type ListedAction = 'register' | 'update' | 'unregister';
type Write = (tenant: PermissionsTenant, by: CatalogContext) => Promise<unknown>;

const OF_ALPHA = { relations: { ownerTeam: 'alpha' } };
const NEW = { properties: { note: 'new' }, ...OF_ALPHA };

/** Each write of the service. The entity `api` is there for the ones that need it. */
const WRITES: readonly (readonly [string, ListedAction, Write])[] = [
  ['create', 'register', (tenant, by) => tenant.create(by, 'api', NEW)],
  ['an upsert of a new one', 'register', (tenant, by) => tenant.change(by, 'api', NEW)],
  [
    'an upsert of one that exists',
    'update',
    (tenant, by) => tenant.change(by, 'api', { properties: { note: 'new' } }),
  ],
  ['the status', 'update', (tenant, by) => tenant.observe(by, 'api')],
  ['delete', 'unregister', (tenant, by) => tenant.remove(by, 'api')],
];

/** A tenant where the write can be done: `api` is of `alpha`, and is there unless it is registered. */
async function readyFor(action: ListedAction, entities: unknown): Promise<PermissionsTenant> {
  const tenant = await world.tenant({ permissions: { entities } });
  if (action !== 'register') await tenant.put('api', OF_ALPHA);
  return tenant;
}

const VIEWER: AuthorizationPrincipal = { roles: ['viewer'], teams: ['alpha', 'platform'] };

/** Each kind of list, with who is in it and who is not. */
const KINDS: readonly (readonly [
  string,
  Record<string, unknown>,
  AuthorizationPrincipal,
  readonly AuthorizationPrincipal[],
])[] = [
  ['a role', { roles: ['member'] }, memberOf('beta'), [VIEWER]],
  // The team that owns it has the general rule, which the list replaces.
  ['a team', { teams: ['platform'] }, memberOf('beta', 'platform'), [memberOf('alpha'), VIEWER]],
  [
    'a person',
    { users: ['Ana@Example.com'] },
    personWith('aNA@example.COM'),
    [personWith('eva@example.com', 'alpha'), memberOf('alpha')],
  ],
  ['the owning team', { ownedByTeam: true }, memberOf('alpha'), [memberOf('platform'), VIEWER]],
];

describe('The lists of the actions (3.2)', () => {
  describe.each(WRITES)('%s', (_write, action, run) => {
    it.each(KINDS)('the list has %s', async (_kind, list, listed, others) => {
      const tenant = await readyFor(action, { [action]: list });
      const before = await tenant.stored('api');

      for (const other of others) {
        expect(await run(tenant, tenant.as(other))).toEqual(REFUSED);
      }
      expect(await tenant.stored('api')).toEqual(before);

      expect(await run(tenant, tenant.as(listed))).toEqual(DONE);
      expect(await tenant.stored('api')).not.toEqual(before);
    });

    it.each([
      ['an administrator', ADMIN],
      ['a moderator', MODERATOR],
    ])('an empty list is only for %s', async (_who, principal) => {
      const tenant = await readyFor(action, { [action]: {} });
      const before = await tenant.stored('api');

      for (const other of [
        personWith(ANA, 'alpha', 'platform'),
        { ...memberOf('alpha'), moderatedBlueprints: ['environment'] },
      ]) {
        expect(await run(tenant, tenant.as(other, { id: 'admin-1' }))).toEqual(REFUSED);
      }
      expect(await tenant.stored('api')).toEqual(before);
      expect(await run(tenant, tenant.as(principal))).toEqual(DONE);
    });

    it.each(['integration', 'workflow'] as const)(
      'what moderates the blueprint passes every list: %s',
      async (type) => {
        const only = { users: [ANA] };
        const tenant = await readyFor(action, {
          register: only,
          update: only,
          unregister: only,
          updateProperties: { note: only },
          updateRelations: { ownerTeam: only },
        });
        const by = (moderatedBlueprints: string[]) =>
          tenant.as({ roles: [type], teams: [], moderatedBlueprints }, { type, id: `${type}-1` });

        expect(await run(tenant, by(['environment']))).toMatchObject({ code: 'AUTH_FORBIDDEN' });
        expect(await run(tenant, by(['service']))).toEqual(DONE);
      },
    );

    it.each([
      ['a number', { entities: { update: 7 } }],
      ['a list that is not one', { entities: { unregister: { teams: 'platform' } } }],
      ['nothing', {}],
    ])('permissions that cannot be read deny: %s', async (_what, permissions) => {
      const tenant = await world.tenant({ permissions });
      // It has no owner, and the caller created it: the general rule would let them.
      if (action !== 'register') await tenant.put('api', {}, 'ana');
      const before = await tenant.stored('api');

      const outcome = await run(tenant, tenant.as(memberOf('alpha', 'platform'), { id: 'ana' }));

      expect(outcome).not.toEqual(DONE);
      expect(await tenant.stored('api')).toEqual(before);
      // The same person can when they are repaired.
      await tenant.permit({ entities: {} });
      expect(await run(tenant, tenant.as(memberOf('alpha'), { id: 'ana' }))).toEqual(DONE);
    });
  });

  it('Only one team registers', async () => {
    const tenant = await world.tenant({
      permissions: { entities: { register: { teams: ['platform'] } } },
    });

    expect(await tenant.create(tenant.as(memberOf('alpha')), 'api')).toEqual(REFUSED);
    expect(await tenant.stored('api')).toBeNull();
    expect(await tenant.create(tenant.as(memberOf('platform')), 'api')).toEqual(DONE);
  });

  it('Nothing was said: the actions without a list keep the general rule', async () => {
    const tenant = await world.tenant({
      permissions: { entities: { register: { teams: ['platform'] } } },
    });
    await tenant.put('free', {}, 'ana');
    await tenant.put('theirs', OF_ALPHA);
    const ana = tenant.as(memberOf('beta'), { id: 'ana' });
    const note = { properties: { note: 'new' } };

    expect(await tenant.change(ana, 'free', note)).toEqual(DONE);
    expect(await tenant.observe(ana, 'free')).toEqual(DONE);
    expect(await tenant.change(ana, 'theirs', note)).toEqual(REFUSED);
    expect(await tenant.change(tenant.as(memberOf('alpha')), 'theirs', note)).toEqual(DONE);
    expect(await tenant.remove(ana, 'theirs')).toEqual(REFUSED);
    expect(await tenant.remove(ana, 'free')).toEqual(DONE);
  });

  it('a list to change says nothing about to register', async () => {
    const tenant = await world.tenant({
      permissions: { entities: { update: { teams: ['platform'] } } },
    });
    const ana = tenant.as(memberOf('beta'));

    expect(await tenant.create(ana, 'free')).toEqual(DONE);
    expect(await tenant.change(ana, 'other')).toEqual(DONE);
    expect(await tenant.create(ana, 'theirs', OF_ALPHA)).toEqual(REFUSED);
  });

  it('A locked entity', async () => {
    const everybody = { roles: ['member'] };
    const tenant = await world.tenant({
      permissions: {
        entities: {
          update: everybody,
          unregister: everybody,
          updateProperties: { oncall: everybody, locked: everybody },
        },
      },
    });
    await tenant.put('api', { properties: { locked: true } });
    const before = await tenant.stored('api');
    const ana = tenant.as(memberOf());

    expect(await tenant.change(ana, 'api', { properties: { note: 'new' } })).toEqual(REFUSED);
    expect(await tenant.observe(ana, 'api')).toEqual(REFUSED);
    expect(await tenant.change(ana, 'api', { properties: { oncall: 'ana' } })).toEqual(
      refusedFor('/spec/properties/oncall'),
    );
    expect(await tenant.change(ana, 'api', { properties: { locked: false } })).toEqual(
      refusedFor('/spec/properties/locked'),
    );
    expect(await tenant.stored('api')).toEqual(before);
    // To delete it is as today (T4).
    expect(await tenant.remove(ana, 'api')).toEqual(DONE);
  });

  it('a person, an agent and a service account have the same answer', async () => {
    const actors = [
      { type: 'user', id: 'usr-1' },
      { type: 'agent', id: 'agent-1' },
      { type: 'integration', id: 'svc-1' },
    ] as const;
    const answers = [];
    for (const actor of actors) {
      const tenant = await world.tenant({
        permissions: {
          entities: {
            register: { roles: ['member'] },
            update: { teams: ['platform'] },
            unregister: { ownedByTeam: true },
            updateProperties: { tier: { teams: ['beta'] } },
          },
        },
      });
      const own = [];
      for (const team of ['platform', 'alpha', 'beta']) {
        const by = tenant.as(memberOf(team), actor);
        own.push(
          await tenant.create(by, team, OF_ALPHA),
          await tenant.change(by, team, { properties: { note: 'new' } }),
          await tenant.change(by, team, { properties: { tier: 'gold' } }),
          await tenant.observe(by, team),
          await tenant.remove(by, team),
        );
      }
      answers.push(own);
    }

    const tier = refusedFor('/spec/properties/tier');
    const expected = [
      ...[DONE, DONE, tier, DONE, REFUSED],
      ...[DONE, REFUSED, tier, REFUSED, DONE],
      ...[DONE, REFUSED, DONE, REFUSED, REFUSED],
    ];
    expect(answers).toEqual([expected, expected, expected]);
  });

  it('the email of a person never reaches Cerbos', async () => {
    const tenant = await world.tenant({
      permissions: {
        entities: { update: { users: [ANA] }, updateProperties: { tier: { users: [ANA] } } },
      },
    });
    await tenant.put('api');
    const { authz, requests } = observedAuthz();
    const { change } = tenant.through(createEntityService({ pool: world.app, authz }));

    const sent = { properties: { note: 'new', tier: 'gold' } };
    expect(await change(tenant.as(personWith(ANA)), 'api', sent)).toEqual(DONE);

    const actions = requests.flatMap(({ resources }) => resources.flatMap((one) => one.actions));
    expect(actions).toEqual(expect.arrayContaining(['update', 'set_value']));
    expect(JSON.stringify(requests).toLowerCase()).not.toContain(ANA);
  });
});

describe('Another owner (3.2, D1)', () => {
  const to = (ownerTeam: string | null) => ({ relations: { ownerTeam } });
  const ownerOf = async (tenant: PermissionsTenant): Promise<unknown> =>
    (await tenant.stored('api'))?.spec.relations['ownerTeam'];
  async function owned(entities: unknown, ownerTeam: string | null = 'alpha') {
    const tenant = await world.tenant({ permissions: { entities } });
    await tenant.put('api', ownerTeam === null ? {} : to(ownerTeam));
    return tenant;
  }

  it('who can change it, and is not of its team, cannot make it theirs', async () => {
    const tenant = await owned({
      update: { roles: ['member'] },
      // The list to register is not the general rule of the new owner.
      register: { roles: ['member'] },
      updateProperties: { tier: { ownedByTeam: true } },
    });
    const beta = tenant.as(memberOf('beta'));

    expect(await tenant.change(beta, 'api', to('beta'))).toEqual(REFUSED);
    expect(await tenant.change(beta, 'api', to(null))).toEqual(REFUSED);
    // The owning team cannot give it to a team that they are not of.
    expect(await tenant.change(tenant.as(memberOf('alpha')), 'api', to('beta'))).toEqual(REFUSED);
    expect(await ownerOf(tenant)).toBe('alpha');

    expect(await tenant.change(beta, 'api', { properties: { note: 'new' } })).toEqual(DONE);
    expect(await tenant.change(tenant.as(memberOf('alpha', 'beta')), 'api', to('beta'))).toEqual(
      DONE,
    );
    expect(await ownerOf(tenant)).toBe('beta');
  });

  it('the owning team that is not in the list to change cannot hand it over', async () => {
    const tenant = await owned({ update: { teams: ['platform'] } });

    for (const teams of [['alpha', 'beta'], ['platform'], ['platform', 'beta']]) {
      expect(await tenant.change(tenant.as(memberOf(...teams)), 'api', to('beta'))).toEqual(
        REFUSED,
      );
    }
    expect(await ownerOf(tenant)).toBe('alpha');
    const all = tenant.as(memberOf('platform', 'alpha', 'beta'));
    expect(await tenant.change(all, 'api', to('beta'))).toEqual(DONE);
  });

  it('with a list of its own, only that list decides', async () => {
    const tenant = await owned({
      update: { teams: ['alpha'] },
      updateRelations: { ownerTeam: { teams: ['platform'] } },
    });

    expect(await tenant.change(tenant.as(memberOf('alpha', 'beta')), 'api', to('beta'))).toEqual(
      refusedFor('/spec/relations/ownerTeam'),
    );
    expect(await ownerOf(tenant)).toBe('alpha');
    expect(await tenant.change(tenant.as(memberOf('platform')), 'api', to('beta'))).toEqual(DONE);
    expect(await ownerOf(tenant)).toBe('beta');
  });

  it('one with no owner can be claimed by who can change it', async () => {
    const tenant = await owned({ update: { teams: ['platform'] } }, null);

    expect(await tenant.change(tenant.as(memberOf('beta')), 'api', to('beta'))).toEqual(REFUSED);
    // Only for a team of theirs.
    expect(await tenant.change(tenant.as(memberOf('platform')), 'api', to('beta'))).toEqual(
      REFUSED,
    );
    const both = tenant.as(memberOf('platform', 'beta'));
    expect(await tenant.change(both, 'api', to('beta'))).toEqual(DONE);
    expect(await ownerOf(tenant)).toBe('beta');
  });
});

describe('What follows the permission to change (3.2)', () => {
  let exceptions: ExceptionsWorld;

  beforeAll(async () => {
    exceptions = await openExceptionsWorld();
  }, 60_000);
  afterAll(async () => {
    await exceptions.end();
  }, 60_000);

  it('who asks for an exception of a rule', async () => {
    const tenant = await exceptions.broken({ api: NO_OWNER, web: NO_OWNER });
    const listed = tenant.person('ana', { ...MEMBER, teams: ['platform'] });
    const other = tenant.person('eva');
    const canAsk = async (by: CatalogContext) =>
      (await exceptions.deadlines.ofEntity(by, { blueprint: 'service', entity: 'api' })).canAsk;
    const permit = (entities: unknown) =>
      world.permit(exceptions.owner, tenant.tenantId, { entities });

    await permit({ update: { teams: ['platform'] } });
    expect([await canAsk(listed), await canAsk(other)]).toEqual([true, false]);
    expect(await outcomeOf(tenant.ask(other))).toMatchObject({ code: 'AUTH_FORBIDDEN' });
    expect(await tenant.exceptionsStored()).toEqual([]);
    expect(await outcomeOf(tenant.ask(listed))).toEqual(DONE);

    // Other lists, and none to change: the general rule.
    await permit({ register: {}, updateProperties: { tier: {} } });
    expect(await canAsk(other)).toBe(true);
    expect(await outcomeOf(tenant.ask(other, { entity: 'web' }))).toEqual(DONE);
  });

  it('to compare says nothing to who cannot change it', async () => {
    const tenant = await world.tenant({
      permissions: {
        entities: {
          update: { teams: ['platform'] },
          updateProperties: { oncall: { users: [ANA] } },
        },
      },
    });
    await tenant.put('api', { properties: { oncall: 'ana' } });
    const compare = async (principal: AuthorizationPrincipal) => {
      const { results } = await world.entities.compare(tenant.as(principal), {
        entities: [
          { blueprint: 'service', identifier: 'api', properties: { oncall: 'ana' }, relations: {} },
        ],
      });
      return results;
    };

    expect(await compare(memberOf('platform'))).toEqual([{ outcome: 'unchanged', own: false }]);
    expect(await compare(memberOf('alpha'))).toEqual([{ outcome: 'unknown' }]);
    expect(await compare(personWith(ANA))).toEqual([{ outcome: 'unknown' }]);
  });
});

const TIER = '/spec/properties/tier';
const ENVIRONMENT = '/spec/relations/environment';

describe('The lists of the properties (3.3)', () => {
  const STORED = {
    properties: { tier: 'gold', note: 'old', settings: { a: 1, b: { c: 2, d: 3 } } },
    relations: { environment: 'prod' },
  };
  const PROTECTED = {
    entities: {
      updateProperties: { tier: { teams: ['platform'] }, settings: { teams: ['platform'] } },
      updateRelations: { environment: { teams: ['platform'] } },
    },
  };
  /** Everybody can change it, but not what has a list. */
  async function guarded() {
    const tenant = await world.tenant({ permissions: PROTECTED });
    await tenant.put('api', STORED);
    return { tenant, member: tenant.as(memberOf()), listed: tenant.as(memberOf('platform')) };
  }

  it('A property that is protected', async () => {
    const { tenant, member, listed } = await guarded();
    const before = await tenant.stored('api');
    const sent = { properties: { tier: 'silver', note: 'new' } };

    expect(await tenant.change(member, 'api', sent)).toEqual(refusedFor(TIER));
    expect(await tenant.stored('api')).toEqual(before);

    expect(await tenant.change(listed, 'api', sent)).toEqual(DONE);
    expect((await tenant.stored('api'))?.spec.properties).toMatchObject(sent.properties);
  });

  it('It did not change', async () => {
    const { tenant, member } = await guarded();
    const sent = {
      ...STORED,
      // The same one, in another order.
      properties: { ...STORED.properties, note: 'new', settings: { b: { d: 3, c: 2 }, a: 1 } },
    };

    expect(await tenant.change(member, 'api', sent)).toEqual(DONE);
    expect(
      await tenant.change(
        member,
        'api',
        { ...sent, properties: { ...sent.properties, note: 'newer' } },
        'replace',
      ),
    ).toEqual(DONE);
    expect((await tenant.stored('api'))?.spec).toMatchObject({
      properties: { ...STORED.properties, note: 'newer' },
      relations: STORED.relations,
    });
  });

  it('to take a value out is to change it', async () => {
    const { tenant, member, listed } = await guarded();
    const before = await tenant.stored('api');
    const { tier, ...rest } = STORED.properties;
    expect(tier).toBe('gold');

    expect(await tenant.change(member, 'api', { properties: { tier: null } })).toEqual(
      refusedFor(TIER),
    );
    expect(await tenant.change(member, 'api', { relations: { environment: null } })).toEqual(
      refusedFor(ENVIRONMENT),
    );
    expect(await tenant.change(member, 'api', { ...STORED, properties: rest }, 'replace')).toEqual(
      refusedFor(TIER),
    );
    expect(
      await tenant.change(member, 'api', { properties: STORED.properties }, 'replace'),
    ).toEqual(refusedFor(ENVIRONMENT));
    expect(await tenant.stored('api')).toEqual(before);

    expect(await tenant.change(listed, 'api', { properties: { tier: null } })).toEqual(DONE);
    expect((await tenant.stored('api'))?.spec.properties).not.toHaveProperty('tier');
  });

  it('a default that the blueprint puts back is the same value, or it is not', async () => {
    const tenant = await world.tenant({
      permissions: { entities: { updateProperties: { channel: {} } } },
    });
    await tenant.put('same', {});
    await tenant.put('other', { properties: { channel: 'ours' } });
    const member = tenant.as(memberOf());
    const sent = { properties: { note: 'new' } };

    expect(await tenant.change(member, 'same', sent, 'replace')).toEqual(DONE);
    expect(await tenant.change(member, 'other', sent, 'replace')).toEqual(
      refusedFor('/spec/properties/channel'),
    );
    expect((await tenant.stored('other'))?.spec.properties).toMatchObject({ channel: 'ours' });
  });

  it('the answer has every name that was refused, in order, and no value', async () => {
    const { member } = await guarded();
    const error: unknown = await world.entities
      .upsert(member, {
        blueprint: 'service',
        identifier: 'api',
        title: 'Stored',
        mode: 'merge',
        spec: {
          properties: { tier: 'secret-value', note: 'secret-note', settings: { a: 'secret' } },
          relations: { environment: 'staging' },
        },
      })
      .catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(AuthorizationError);
    expect(error).toMatchObject(refusedFor('/spec/properties/settings', TIER, ENVIRONMENT));
    const { message, stack } = error as Error;
    expect(`${message} ${String(stack)} ${JSON.stringify(error)}`).not.toMatch(/secret|staging/);
  });

  describe('Only that property', () => {
    async function opened() {
      const tenant = await world.tenant({
        permissions: {
          entities: {
            updateProperties: { oncall: { users: [ANA] }, tier: { teams: ['platform'] } },
          },
        },
      });
      await tenant.put('api', {
        properties: { oncall: 'eva', tier: 'gold' },
        relations: { ownerTeam: 'alpha' },
      });
      return { tenant, ana: tenant.as(personWith(ANA)) };
    }
    const oncall = { oncall: 'ana' };

    it('they change it', async () => {
      const { tenant, ana } = await opened();

      expect(await tenant.change(ana, 'api', { properties: oncall })).toEqual(DONE);
      expect((await tenant.stored('api'))?.spec).toMatchObject({
        properties: { oncall: 'ana', tier: 'gold' },
        relations: { ownerTeam: 'alpha' },
      });
      // The owning team can change the rest, and not this one.
      expect(
        await tenant.change(tenant.as(memberOf('alpha')), 'api', { properties: { oncall: 'x' } }),
      ).toEqual(refusedFor('/spec/properties/oncall'));
    });

    it.each([
      ['the title', { title: 'Other', properties: oncall }],
      ['the icon', { icon: 'rocket', properties: oncall }],
      ['the owner', { properties: oncall, relations: { ownerTeam: null } }],
      ['another property', { properties: { ...oncall, note: 'new' } }],
      ['another relation', { properties: oncall, relations: { fallback: 'prod' } }],
      ['nothing', {}],
      ['the same one', { properties: { oncall: 'eva' } }],
    ])('and nothing else: %s', async (_what, sent) => {
      const { tenant, ana } = await opened();
      const before = await tenant.stored('api');

      expect(await tenant.change(ana, 'api', sent)).toEqual(REFUSED);
      expect(await tenant.stored('api')).toEqual(before);
    });

    it('nor one with another list, the status, or to delete it', async () => {
      const { tenant, ana } = await opened();
      const before = await tenant.stored('api');

      expect(await tenant.change(ana, 'api', { properties: { ...oncall, tier: 'x' } })).toEqual(
        refusedFor(TIER),
      );
      expect(await tenant.observe(ana, 'api')).toEqual(REFUSED);
      expect(await tenant.remove(ana, 'api')).toEqual(REFUSED);
      expect(await tenant.stored('api')).toEqual(before);
    });
  });

  describe.each(['create', 'change'] as const)('when it is registered, with %s', (write) => {
    it('every value that is sent counts, and a default does not', async () => {
      const tenant = await world.tenant({
        permissions: {
          entities: {
            register: { roles: ['member'] },
            updateProperties: { tier: { teams: ['platform'] }, channel: { teams: ['platform'] } },
            updateRelations: { environment: { teams: ['platform'] } },
          },
        },
      });
      const member = tenant.as(memberOf());

      expect(await tenant[write](member, 'api', { properties: { tier: 'gold' } })).toEqual(
        refusedFor(TIER),
      );
      // The value of the default, but sent.
      expect(await tenant[write](member, 'api', { properties: { channel: 'general' } })).toEqual(
        refusedFor('/spec/properties/channel'),
      );
      expect(await tenant[write](member, 'api', STORED)).toEqual(refusedFor(TIER, ENVIRONMENT));
      expect(await tenant.stored('api')).toBeNull();

      expect(await tenant[write](member, 'api', { properties: { note: 'new' } })).toEqual(DONE);
      expect((await tenant.stored('api'))?.spec.properties).toEqual({
        note: 'new',
        channel: 'general',
      });
      expect(await tenant[write](tenant.as(memberOf('platform')), 'web', STORED)).toEqual(DONE);
    });

    it('who is only in the list of a value cannot register', async () => {
      const tenant = await world.tenant({
        permissions: {
          entities: { register: {}, updateProperties: { oncall: { users: [ANA] } } },
        },
      });

      expect(
        await tenant[write](tenant.as(personWith(ANA)), 'api', { properties: { oncall: 'ana' } }),
      ).toEqual(REFUSED);
      expect(await tenant.stored('api')).toBeNull();
    });
  });

  it('a relation of the status needs its list too', async () => {
    const { tenant, member, listed } = await guarded();
    const inProd = { relations: { environment: 'prod' } };
    const refused = refusedFor('/status/relations/environment');

    expect(await tenant.observe(member, 'api', inProd)).toEqual(refused);
    expect((await tenant.stored('api'))?.status).toBeNull();
    // One without a list.
    expect(
      await tenant.observe(member, 'api', {
        properties: { health: 'good' },
        relations: { fallback: 'prod' },
      }),
    ).toEqual(DONE);

    expect(await tenant.observe(listed, 'api', inProd)).toEqual(DONE);
    // The same, another one, and none.
    expect(
      await tenant.observe(member, 'api', { ...inProd, properties: { health: 'bad' } }),
    ).toEqual(DONE);
    expect(await tenant.observe(member, 'api', { relations: { environment: 'staging' } })).toEqual(
      refused,
    );
    expect(await tenant.observe(member, 'api')).toEqual(refused);
    expect((await tenant.stored('api'))?.status).toMatchObject({
      properties: { health: 'bad' },
      ...inProd,
    });
  });

  describe('an empty relation of many, and none stored, are the same (6.3)', () => {
    const DEPS = '/spec/relations/deps';
    const TAGS = '/spec/properties/tags';
    async function withDeps() {
      const title = { en: 'Title' };
      const tenant = await world.tenant({
        properties: { tags: { type: 'array', items: { type: 'string' }, title } },
        relations: { deps: { title, target: 'environment', many: true } },
        permissions: {
          entities: {
            updateProperties: { tags: { teams: ['platform'] } },
            updateRelations: { deps: { teams: ['platform'] } },
          },
        },
      });
      return { tenant, member: tenant.as(memberOf()), listed: tenant.as(memberOf('platform')) };
    }
    const sent = (note: string, ...deps: string[]) => ({
      properties: { note },
      relations: { deps },
    });

    it.each(['merge', 'replace'] as const)('to change it, with %s', async (mode) => {
      const { tenant, member } = await withDeps();
      await tenant.put('api', { properties: { note: 'old' } });
      expect(await tenant.change(member, 'api', sent('new'), mode)).toEqual(DONE);
      expect((await tenant.stored('api'))?.spec.properties).toMatchObject({ note: 'new' });
      expect(await tenant.change(member, 'api', sent('new', 'prod'), mode)).toEqual(
        refusedFor(DEPS),
      );
    });

    it.each(['create', 'change'] as const)('to register it, with %s', async (write) => {
      const { tenant, member } = await withDeps();
      expect(await tenant[write](member, 'api', sent('new'))).toEqual(DONE);
      expect(await tenant[write](member, 'other', sent('new', 'prod'))).toEqual(refusedFor(DEPS));
    });

    it('in the status', async () => {
      const { tenant, member, listed } = await withDeps();
      await tenant.put('api');
      const observed = (health: string, ...deps: string[]) => ({
        properties: { health },
        relations: { deps },
      });
      expect(await tenant.observe(member, 'api', observed('good'))).toEqual(DONE);
      expect(await tenant.observe(listed, 'api', observed('good', 'prod'))).toEqual(DONE);
      expect(await tenant.observe(member, 'api', observed('good'))).toEqual(
        refusedFor('/status/relations/deps'),
      );
    });

    it('to take out the ones that it has is a change', async () => {
      const { tenant, member, listed } = await withDeps();
      await tenant.put('api', sent('old', 'prod'));
      expect(await tenant.change(member, 'api', sent('new'))).toEqual(refusedFor(DEPS));
      expect((await tenant.stored('api'))?.spec.properties).toMatchObject({ note: 'old' });
      expect(await tenant.change(listed, 'api', sent('new'))).toEqual(DONE);
    });

    it('an empty property is a value', async () => {
      const { tenant, member } = await withDeps();
      await tenant.put('api');
      const empty = { properties: { note: 'new', tags: [] } };
      expect(await tenant.change(member, 'api', empty)).toEqual(refusedFor(TAGS));
      expect(await tenant.create(member, 'other', empty)).toEqual(refusedFor(TAGS));
    });
  });

  it('who is only in the list of a relation cannot write the status', async () => {
    const tenant = await world.tenant({
      permissions: {
        entities: { update: {}, updateRelations: { environment: { users: [ANA] } } },
      },
    });
    await tenant.put('api');
    const inProd = { relations: { environment: 'prod' } };
    const ana = tenant.as(personWith(ANA));

    expect(await tenant.observe(ana, 'api', inProd)).toEqual(REFUSED);
    expect(await tenant.change(ana, 'api', inProd)).toEqual(DONE);
  });

  describe('more lists than one request to Cerbos takes', () => {
    const names = Array.from(
      { length: 50 },
      (_each, index) => `p${String(index).padStart(2, '0')}`,
    );
    /** Each list is another one. */
    async function many(without: readonly string[]) {
      const tenant = await world.tenant({
        properties: Object.fromEntries(
          names.map((name) => [name, { type: 'string', title: { en: name } }]),
        ),
        permissions: {
          entities: {
            updateProperties: Object.fromEntries(
              names.map((name) => [
                name,
                { teams: [`team-${name}`], users: without.includes(name) ? [] : [ANA] },
              ]),
            ),
          },
        },
      });
      await tenant.put('api');
      const sent = {
        properties: { ...Object.fromEntries(names.map((name) => [name, 'x'])), note: 'new' },
      };
      return { tenant, sent, ana: tenant.as(personWith(ANA)) };
    }

    it('all of them count, the last ones too', async () => {
      const { tenant, sent, ana } = await many(['p49', 'p00', 'p25']);
      const before = await tenant.stored('api');

      expect(await tenant.change(ana, 'api', sent)).toEqual(
        refusedFor('/spec/properties/p00', '/spec/properties/p25', '/spec/properties/p49'),
      );
      expect(await tenant.stored('api')).toEqual(before);
    });

    it('who is in all of them changes everything', async () => {
      const { tenant, sent, ana } = await many([]);

      expect(await tenant.change(ana, 'api', sent)).toEqual(DONE);
      expect((await tenant.stored('api'))?.spec.properties).toMatchObject(sent.properties);
    });
  });

  it('a question that Cerbos does not answer is a no', async () => {
    const { tenant, listed } = await guarded();
    const before = await tenant.stored('api');
    const { authz, requests } = observedAuthz((request, real) =>
      request.resources.some(({ actions }) => actions.includes('set_value'))
        ? Object.assign(Object.create(real) as typeof real, { results: [] })
        : real,
    );
    const { change } = tenant.through(createEntityService({ pool: world.app, authz }));

    expect(await change(listed, 'api', { properties: { tier: 'silver' } })).toMatchObject({
      code: 'AUTH_FORBIDDEN',
    });
    expect(
      requests.flatMap(({ resources }) => resources.flatMap(({ actions }) => actions)),
    ).toContain('set_value');
    expect(await tenant.stored('api')).toEqual(before);
  });
});

describe('To delete, and take out of others (3.4)', () => {
  const NOT_DETACHED = { code: 'CATALOG_REFERENCE_VIOLATION' };
  const BOTH = { relations: { environment: 'prod', fallback: 'prod' } };

  /** Every member can delete an environment. */
  async function pointed(entities: unknown) {
    const tenant = await world.tenant({ permissions: { entities } });
    await tenant.permit({ entities: { unregister: { roles: ['member'] } } }, 'environment');
    return tenant;
  }
  /** The environment is there, and so is what points to it. */
  async function expectNothingDetached(
    tenant: PermissionsTenant,
    before: Readonly<Record<string, unknown>>,
  ) {
    expect(await tenant.stored('prod', 'environment')).not.toBeNull();
    for (const [name, stored] of Object.entries(before)) {
      expect(await tenant.stored(name)).toEqual(stored);
    }
  }

  // The one with a list goes first in one, and last in the other.
  it.each(['environment', 'fallback'])(
    'the list of each relation counts, also when the other has none: %s',
    async (listed) => {
      const tenant = await pointed({ updateRelations: { [listed]: { teams: ['platform'] } } });
      await tenant.put('api', BOTH);
      const before = { api: await tenant.stored('api') };

      expect(await tenant.removePlace(tenant.as(memberOf()), 'prod')).toEqual(NOT_DETACHED);
      await expectNothingDetached(tenant, before);

      expect(await tenant.removePlace(tenant.as(memberOf('platform')), 'prod')).toEqual(DONE);
      expect(await tenant.stored('prod', 'environment')).toBeNull();
      expect((await tenant.stored('api'))?.spec.relations).toEqual({});
    },
  );

  it.each(['environment', 'fallback'])(
    'who is only in the list of %s cannot take it out of the other one',
    async (listed) => {
      const tenant = await pointed({
        update: {},
        updateRelations: { [listed]: { users: [ANA] } },
      });
      await tenant.put('api', BOTH);
      await tenant.put('web', { relations: { [listed]: 'staging' } });
      const before = { api: await tenant.stored('api') };
      const ana = tenant.as(personWith(ANA));

      expect(await tenant.removePlace(ana, 'prod')).toEqual(NOT_DETACHED);
      await expectNothingDetached(tenant, before);
      // Only through the one that has them in its list.
      expect(await tenant.removePlace(ana, 'staging')).toEqual(DONE);
      expect((await tenant.stored('web'))?.spec.relations).toEqual({});
    },
  );

  it('a relation with no list needs the permission to change what points to it', async () => {
    const tenant = await pointed({ update: { teams: ['platform'] } });
    await tenant.put('api', { relations: { fallback: 'prod' } });
    const before = { api: await tenant.stored('api') };

    expect(await tenant.removePlace(tenant.as(memberOf()), 'prod')).toEqual(NOT_DETACHED);
    await expectNothingDetached(tenant, before);
    expect(await tenant.removePlace(tenant.as(memberOf('platform')), 'prod')).toEqual(DONE);
  });

  it('one that is refused is enough, and a locked one always is', async () => {
    const tenant = await pointed({ updateRelations: { environment: { ownedByTeam: true } } });
    const inProd = { environment: 'prod' };
    await tenant.put('a', { relations: { ...inProd, ownerTeam: 'alpha' } });
    await tenant.put('b', { relations: { ...inProd, ownerTeam: 'beta' } });
    await tenant.put('c', { relations: { ...inProd, ownerTeam: 'alpha' } });
    await tenant.put('locked', {
      properties: { locked: true },
      relations: { environment: 'staging', ownerTeam: 'alpha' },
    });
    const before: Record<string, unknown> = {};
    for (const name of ['a', 'b', 'c', 'locked']) before[name] = await tenant.stored(name);

    const alpha = tenant.as(memberOf('alpha'));
    expect(await tenant.removePlace(alpha, 'prod')).toEqual(NOT_DETACHED);
    expect(await tenant.removePlace(alpha, 'staging')).toEqual(NOT_DETACHED);
    await expectNothingDetached(tenant, before);
    expect(await tenant.removePlace(tenant.as(memberOf('alpha', 'beta')), 'prod')).toEqual(DONE);
  });
});
