/**
 * Tasks 4.1 and 4.2 of 014-governance-and-policy-simulation (design D4, D5; spec `auth-and-rbac`,
 * "The reason of a permission"): what a person can do and why, against PostgreSQL and the real Cerbos
 * with the repo's `policies/`.
 *
 * > - **Why not**: GIVEN a member that is not in the list to change a blueprint WHEN an administrator
 * >   asks what they can do with one of its entities THEN the answer says that they cannot change it
 * >   because they are not in the list
 * > - **Before saving**: GIVEN permissions that an administrator is writing WHEN they ask for a person
 * >   THEN the answer is the one that they would have after saving, and the saved ones are the same
 * > - **Somebody who is not an administrator**: WHEN a member asks what another person can do THEN it
 * >   is refused
 *
 * `readCaller` is a map here. The real one is tested in `apps/api/src/identity/read-caller.int.test.ts`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// Import order is load-bearing: the harness must register before any module
// that creates instruments at import time (see pipeline.int.test.ts).
import { registration } from './__fixtures__/registered-harness.js';
import { expectCatalogErrorCode, randomTenantId } from './__fixtures__/blueprint-test-helpers.js';
import {
  ADMIN,
  ANA,
  DONE,
  memberOf,
  MODERATOR,
  observedAuthz,
  openPermissionsWorld,
  type Outcome,
  outcomeOf,
  type Parts,
  type PermissionsTenant,
  type PermissionsWorld,
  personWith,
} from './__fixtures__/entity-permissions-helpers.js';
import { answer } from './__fixtures__/team-test-helpers.js';
import {
  finishedLogRecords,
  onlySpan,
  sumDataPoints,
} from './__fixtures__/telemetry-assertions.js';
import type { AuthorizationPrincipal, CatalogContext } from '../domain/context.js';
import { createBlueprintPermissionsService } from './blueprint-permissions.js';

if ('error' in registration) throw registration.error;
const { harness } = registration;

interface Caller {
  readonly isActive: boolean;
  readonly ids: readonly string[];
  readonly principal: AuthorizationPrincipal;
}

const BOB = 'bob@example.com';
const ROBOT = 'svc-robot';
const NOBODY = 'nobody@example.com';
const ANA_ID = 'ana-1';

const yes = (reason: string) => ({ allowed: true, reason });
const no = (reason: string) => ({ allowed: false, reason });
const all = <Answer>(each: Answer) => ({ register: each, update: each, unregister: each });

/** The same list for the three actions and for `tier`. */
const everywhere = (list: object) => ({
  entities: { register: list, update: list, unregister: list, updateProperties: { tier: list } },
});

let world: PermissionsWorld;
let service: ReturnType<typeof createBlueprintPermissionsService>;
const observed = observedAuthz();
/** By tenant and identifier: who the port finds. */
const callers = new Map<string, Caller>();
const keyOf = (tenantId: string, identifier: string) => `${tenantId}/${identifier}`;

beforeAll(async () => {
  world = await openPermissionsWorld();
  service = createBlueprintPermissionsService({
    pool: world.app,
    authz: observed.authz,
    readCaller: ({ tenantId }: { readonly tenantId: string }, identifier: string) =>
      Promise.resolve(callers.get(keyOf(tenantId, identifier))),
  });
}, 60_000);

afterAll(async () => {
  await world.end();
}, 60_000);

beforeEach(() => {
  observed.requests.length = 0;
});

/** The `_user` entity, which is also what the port finds unless `caller` is `null`. */
async function addPerson(
  tenant: PermissionsTenant,
  identifier: string,
  caller: Partial<Caller> | null = {},
): Promise<void> {
  await world.entities.create(tenant.as(ADMIN, { type: 'system', id: 'seed' }), {
    blueprint: '_user',
    identifier,
    title: 'Somebody',
    spec: {
      properties: {
        status: 'Active',
        accountKind: identifier.startsWith('svc-') ? 'service' : 'standard',
      },
    },
  });
  if (caller !== null) become(tenant, identifier, caller);
}

function become(tenant: PermissionsTenant, identifier: string, caller: Partial<Caller>): void {
  callers.set(keyOf(tenant.tenantId, identifier), {
    isActive: true,
    ids: [ANA_ID],
    principal: personWith(identifier),
    ...caller,
  });
}

interface Question {
  readonly blueprint?: string;
  readonly person?: string;
  readonly entity?: string;
  readonly permissions?: unknown;
}
const explain = (tenant: PermissionsTenant, question: Question = {}, by = tenant.admin) =>
  service.explain(by, { blueprint: 'service', person: ANA, ...question });

/** A tenant with Ana, who is `principal`. */
async function tenantWith(
  principal: AuthorizationPrincipal,
  options: Parameters<PermissionsWorld['tenant']>[0] = {},
): Promise<PermissionsTenant> {
  const tenant = await world.tenant(options);
  await addPerson(tenant, ANA, { principal });
  return tenant;
}

const OF_ALPHA: Parts = { relations: { ownerTeam: 'alpha' } };
const LOCKED: Parts = { properties: { locked: true } };

describe('The reason (014 task 4.1; design D4)', () => {
  describe('of each rule, for every action and a property with a list', () => {
    const inAlpha = personWith(ANA, 'alpha');
    const listed = { teams: ['alpha'], users: [ANA], ownedByTeam: true };

    it.each<[string, AuthorizationPrincipal, object, Parts, ReturnType<typeof yes>]>([
      ['an administrator', { ...ADMIN, userIdentifier: ANA }, {}, {}, yes('admin')],
      ['a moderator', MODERATOR, {}, {}, yes('moderator')],
      ['the role', personWith(ANA), { roles: ['member'] }, {}, yes('member_role')],
      ['a team', inAlpha, { teams: ['beta', 'alpha'] }, {}, yes('team')],
      ['the person', personWith(ANA), { users: [BOB, ANA] }, {}, yes('person')],
      ['the owning team', inAlpha, { ownedByTeam: true }, OF_ALPHA, yes('owning_team')],
      ['an empty list', inAlpha, {}, OF_ALPHA, no('not_listed')],
      ['the team of others', inAlpha, { teams: ['beta'] }, OF_ALPHA, no('not_listed')],
      ['another person', inAlpha, { users: [BOB] }, OF_ALPHA, no('not_listed')],
      [
        'the owning team, which is another one',
        personWith(ANA, 'beta'),
        { ownedByTeam: true },
        OF_ALPHA,
        no('not_listed'),
      ],
      // More than one: the order of D4.
      [
        'an administrator that moderates and is listed',
        { ...inAlpha, roles: ['admin', 'member'], moderatedBlueprints: ['service'] },
        { roles: ['member'], ...listed },
        OF_ALPHA,
        yes('admin'),
      ],
      [
        'a moderator that is listed',
        { ...inAlpha, moderatedBlueprints: ['service'] },
        { roles: ['member'], ...listed },
        OF_ALPHA,
        yes('moderator'),
      ],
      ['the role and all', inAlpha, { roles: ['member'], ...listed }, OF_ALPHA, yes('member_role')],
      ['a team, the person and the owning team', inAlpha, listed, OF_ALPHA, yes('team')],
      [
        'the person and the owning team',
        inAlpha,
        { ...listed, teams: [] },
        OF_ALPHA,
        yes('person'),
      ],
    ])('%s', async (_what, principal, list, parts, expected) => {
      const tenant = await tenantWith(principal, { permissions: everywhere(list) });
      await tenant.put('api', parts);

      expect(await explain(tenant, { entity: 'api' })).toEqual({
        isActive: true,
        actions: all(expected),
        properties: [{ name: 'tier', ...expected }],
        relations: [],
      });
    });
  });

  describe('of the general rule', () => {
    it.each<[string, AuthorizationPrincipal, Parts, object]>([
      [
        'an entity with no owner',
        personWith(ANA),
        {},
        { register: yes('general'), update: yes('general'), unregister: no('general') },
      ],
      [
        'one of their team',
        personWith(ANA, 'alpha'),
        OF_ALPHA,
        { register: yes('general'), update: yes('general'), unregister: no('general') },
      ],
      ['one of another team', personWith(ANA, 'beta'), OF_ALPHA, all(no('general'))],
    ])('%s', async (_what, principal, parts, actions) => {
      const tenant = await tenantWith(principal);
      await tenant.put('api', parts);

      const expected = { isActive: true, actions, properties: [], relations: [] };
      expect(await explain(tenant, { entity: 'api' })).toEqual(expected);
    });

    it('they created it, so they can delete it', async () => {
      const tenant = await tenantWith(personWith(ANA));
      await tenant.put('api', OF_ALPHA, ANA_ID);
      const { actions } = await explain(tenant, { entity: 'api' });
      expect(actions).toEqual({ ...all(no('general')), unregister: yes('creator') });
    });

    it('only the actions without a list keep it', async () => {
      const tenant = await tenantWith(personWith(ANA), {
        permissions: { entities: { update: { teams: ['beta'] } } },
      });
      await tenant.put('api', {}, ANA_ID);
      const { actions } = await explain(tenant, { entity: 'api' });
      expect(actions).toEqual({
        register: yes('general'),
        update: no('not_listed'),
        unregister: yes('creator'),
      });
    });
  });

  describe('of a locked entity', () => {
    it.each<[string, AuthorizationPrincipal, string, boolean]>([
      ['who is in the list', personWith(ANA), 'member_role', false],
      ['a moderator', MODERATOR, 'moderator', false],
      ['an administrator', ADMIN, 'admin', true],
    ])('%s', async (_who, principal, reason, opensIt) => {
      const tenant = await tenantWith(principal, {
        permissions: everywhere({ roles: ['member'] }),
      });
      await tenant.put('api', LOCKED);
      const changing = opensIt ? yes(reason) : no('locked');

      expect(await explain(tenant, { entity: 'api' })).toEqual({
        isActive: true,
        actions: { register: yes(reason), update: changing, unregister: yes(reason) },
        properties: [{ name: 'tier', ...changing }],
        relations: [],
      });
    });
  });

  describe('with no entity: nobody owns it nor created it', () => {
    it('without lists, the general rule', async () => {
      const tenant = await tenantWith(personWith(ANA, 'alpha'));
      const { actions } = await explain(tenant);
      expect(actions).toEqual({ ...all(yes('general')), unregister: no('general') });
    });

    it('no owning team is theirs', async () => {
      const tenant = await tenantWith(personWith(ANA, 'alpha'), {
        permissions: everywhere({ ownedByTeam: true }),
      });
      const { actions, properties } = await explain(tenant);
      expect(actions).toEqual(all(no('not_listed')));
      expect(properties).toEqual([{ name: 'tier', ...no('not_listed') }]);
    });
  });

  describe('of a service account', () => {
    it.each([
      ['its first credential', 'key-1', yes('creator')],
      ['its second credential', 'key-2', yes('creator')],
      ['somebody else', 'key-3', no('general')],
    ])('an entity that %s created', async (_who, createdBy, unregister) => {
      const tenant = await world.tenant();
      await addPerson(tenant, ROBOT, { ids: ['key-1', 'key-2'], principal: memberOf() });
      await tenant.put('api', {}, createdBy);
      const { isActive, actions } = await explain(tenant, { person: ROBOT, entity: 'api' });
      expect(isActive).toBe(true);
      expect(actions).toEqual({ ...all(yes('general')), unregister });
    });

    it('with no credential, it created nothing', async () => {
      const tenant = await world.tenant();
      await addPerson(tenant, ROBOT, { ids: [], principal: memberOf() });
      await tenant.put('api');
      const expected = { ...all(yes('general')), unregister: no('general') };
      for (const question of [{ entity: 'api' }, {}]) {
        const { actions } = await explain(tenant, { person: ROBOT, ...question });
        expect(actions).toEqual(expected);
      }
    });
  });

  it('somebody disabled can do nothing, an administrator included', async () => {
    const tenant = await world.tenant({
      permissions: {
        entities: {
          update: { roles: ['member'] },
          updateProperties: { tier: { roles: ['member'] } },
          updateRelations: { environment: { users: [ANA] } },
        },
      },
    });
    await addPerson(tenant, ANA);
    await tenant.put('api', {}, ANA_ID);
    for (const principal of [ADMIN, MODERATOR, personWith(ANA)]) {
      become(tenant, ANA, { isActive: false, principal });
      expect(await explain(tenant, { entity: 'api' })).toEqual({
        isActive: false,
        actions: all(no('disabled')),
        properties: [{ name: 'tier', ...no('disabled') }],
        relations: [{ name: 'environment', ...no('disabled') }],
      });
    }
  });
});

describe('The permissions that are asked about (014 task 4.1; design D4)', () => {
  const SAVED = { entities: { update: { teams: ['beta'] } } };

  it('Before saving: the saved ones, none, or a draft, which is not stored', async () => {
    const tenant = await tenantWith(personWith(ANA), { permissions: SAVED });
    await tenant.put('api');
    const before = await service.get(tenant.admin, { blueprint: 'service' });
    const updateWith = async (question: Question) =>
      (await explain(tenant, { entity: 'api', ...question })).actions.update;
    const draft = {
      entities: { update: { users: [ANA] }, updateProperties: { note: { teams: ['beta'] } } },
    };

    expect(await updateWith({})).toEqual(no('not_listed'));
    expect(await updateWith({ permissions: null })).toEqual(yes('general'));
    const asked = await explain(tenant, { entity: 'api', permissions: draft });
    expect(asked.actions.update).toEqual(yes('person'));
    expect(asked.properties).toEqual([{ name: 'note', ...no('not_listed') }]);

    expect(await service.get(tenant.admin, { blueprint: 'service' })).toEqual(before);
    // After saving it, the answer is the same.
    await service.set(tenant.admin, {
      blueprint: 'service',
      permissions: draft,
      expectedVersion: 1,
    });
    expect(await explain(tenant, { entity: 'api' })).toEqual(asked);
  });

  it('a draft for a blueprint with none leaves it with none', async () => {
    const tenant = await tenantWith(personWith(ANA));
    const { actions } = await explain(tenant, { permissions: SAVED });
    expect(actions.update).toEqual(no('not_listed'));
    expect(await service.get(tenant.admin, { blueprint: 'service' })).toMatchObject({
      permissions: null,
      version: null,
    });
  });

  it.each([
    ['the same team twice', { entities: { update: { teams: ['beta', 'beta'] } } }, '/teams'],
    ['an unknown key', { entities: { update: { ghost: [] } } }, ''],
    ['a role that it cannot have', { entities: { update: { roles: ['admin'] } } }, '/roles'],
  ])('a draft that the parser refuses: %s', async (_what, permissions, path) => {
    const tenant = await tenantWith(personWith(ANA), { permissions: SAVED });
    const error = await expectCatalogErrorCode(
      explain(tenant, { permissions }),
      'CATALOG_VALIDATION_FAILED',
    );
    expect(error.issues?.map((issue) => issue.path)).toEqual([
      `/permissions/entities/update${path}`,
    ]);
  });

  it('the properties and the relations are sorted by name', async () => {
    const tenant = await tenantWith(personWith(ANA), {
      permissions: {
        entities: {
          updateProperties: { tier: { roles: ['member'] }, note: {}, oncall: { users: [ANA] } },
          updateRelations: { fallback: {}, environment: { roles: ['member'] } },
        },
      },
    });
    const { properties, relations } = await explain(tenant);
    expect(properties).toEqual([
      { name: 'note', ...no('not_listed') },
      { name: 'oncall', ...yes('person') },
      { name: 'tier', ...yes('member_role') },
    ]);
    expect(relations).toEqual([
      { name: 'environment', ...yes('member_role') },
      { name: 'fallback', ...no('not_listed') },
    ]);
  });

  it('as many lists as there can be, and the three actions, are all answered', async () => {
    const names = Array.from({ length: 49 }, (_, index) => `p${String(index).padStart(2, '0')}`);
    const listOf = (index: number) => (index % 2 === 0 ? { roles: ['member'] } : {});
    const tenant = await tenantWith(personWith(ANA), {
      properties: Object.fromEntries(
        names.map((name) => [name, { type: 'string', title: { en: 'P' } }]),
      ),
      permissions: {
        entities: {
          register: { roles: ['member'] },
          update: {},
          unregister: { users: [ANA] },
          updateProperties: Object.fromEntries(names.map((name, index) => [name, listOf(index)])),
          updateRelations: { environment: { users: [ANA] } },
        },
      },
    });
    expect(await explain(tenant)).toEqual({
      isActive: true,
      actions: {
        register: yes('member_role'),
        update: no('not_listed'),
        unregister: yes('person'),
      },
      properties: names.map((name, index) => ({
        name,
        ...(index % 2 === 0 ? yes('member_role') : no('not_listed')),
      })),
      relations: [{ name: 'environment', ...yes('person') }],
    });
  });
});

describe('Who can ask, and about what (014 task 4.1; design D5)', () => {
  it('Somebody who is not an administrator: a member and a moderator are refused', async () => {
    const tenant = await tenantWith(personWith(ANA));
    await tenant.put('api');
    for (const principal of [memberOf(), personWith(ANA), MODERATOR]) {
      for (const question of [{}, { entity: 'api' }, { person: NOBODY }]) {
        const asking = await outcomeOf(explain(tenant, question, tenant.as(principal)));
        expect(asking.code).toBe('AUTH_FORBIDDEN');
      }
    }
  });

  it('a person or an entity that does not exist is not found', async () => {
    const tenant = await tenantWith(personWith(ANA));
    // The first is in no place, the second is not a member any more, and the third is no person.
    await addPerson(tenant, BOB, null);
    await tenant.put('api');
    for (const question of [{ person: NOBODY }, { person: BOB }, { person: 'api' }]) {
      await expectCatalogErrorCode(explain(tenant, question), 'CATALOG_NOT_FOUND');
    }
    for (const entity of ['ghost', 'prod', ANA]) {
      await expectCatalogErrorCode(explain(tenant, { entity }), 'CATALOG_NOT_FOUND');
    }
  });

  it('another organization: the same answer as a blueprint that does not exist', async () => {
    const other = await tenantWith(personWith(ANA));
    await other.put('api');
    const nowhere: CatalogContext = { ...other.admin, tenantId: randomTenantId() };
    const ghost = await answer(explain(other, { blueprint: 'ghost' }, nowhere));
    expect(ghost).toMatchObject({ code: 'CATALOG_NOT_FOUND' });
    expect(await answer(explain(other, { entity: 'api' }, nowhere))).toEqual(ghost);

    const empty = await world.tenant();
    const mine = await tenantWith(personWith(ANA));
    // Their person and their entity, asked from another organization that has the blueprint.
    const person = await answer(explain(empty, { person: NOBODY }));
    expect(person).toMatchObject({ code: 'CATALOG_NOT_FOUND' });
    expect(await answer(explain(empty, { person: ANA }))).toEqual(person);
    const entity = await answer(explain(mine, { entity: 'ghost' }));
    expect(entity).toMatchObject({ code: 'CATALOG_NOT_FOUND' });
    expect(await answer(explain(mine, { entity: 'api' }))).toEqual(entity);
  });

  it.each(['_user', '_team'])('%s has rules of its own', async (blueprint) => {
    const tenant = await tenantWith(personWith(ANA));
    await expectCatalogErrorCode(explain(tenant, { blueprint }), 'CATALOG_RESERVED_IDENTIFIER');
  });
});

describe('What it leaves behind (design D4 and the Observability contract)', () => {
  /** Ana is refused some and allowed others, and is named in a list. */
  async function asked() {
    const tenant = await tenantWith(personWith(ANA, 'alpha'), {
      permissions: {
        entities: {
          register: { users: [ANA] },
          update: { teams: ['beta'] },
          updateProperties: { tier: { users: [BOB] }, note: { users: [ANA] } },
          updateRelations: { environment: {} },
        },
      },
    });
    await tenant.put('api', OF_ALPHA);
    await harness.reset();
    observed.requests.length = 0;
    const { actions } = await explain(tenant, { entity: 'api' });
    expect(actions).toEqual({
      register: yes('person'),
      update: no('not_listed'),
      unregister: no('general'),
    });
    await harness.forceFlush();
    return tenant;
  }

  it('Cerbos gets an id that starts with `explain-`, and never an email', async () => {
    await asked();
    const about = observed.requests.filter(({ principal }) => principal.id !== 'admin-1');
    expect(about.length).toBeGreaterThan(0);
    for (const request of about) expect(request.requestId).toMatch(/^explain-/);
    for (const request of observed.requests) expect(JSON.stringify(request)).not.toContain('@');
    // The question of the administrator is a real one.
    const own = observed.requests.filter(({ principal }) => principal.id === 'admin-1');
    expect(own.length).toBeGreaterThan(0);
    for (const { requestId } of own) expect(requestId ?? '').not.toMatch(/^explain-/);
  });

  it('a "no" is not a denied decision', async () => {
    const { tenantId } = await asked();
    const ofTenant = ({ attributes }: { attributes: Record<string, unknown> }) =>
      attributes['tayzu.tenant.id'] === tenantId;
    expect(
      finishedLogRecords(harness.logExporter, 'catalog.security.authz_denied').filter(ofTenant),
    ).toEqual([]);
    const points = sumDataPoints(harness.metricExporter, 'tayzu.authz.decisions');
    // Only that the administrator can ask.
    expect(points.filter(ofTenant).map(({ attributes }) => attributes)).toEqual([
      {
        'tayzu.tenant.id': tenantId,
        'tayzu.authz.resource.kind': 'catalog_blueprint',
        'tayzu.authz.action': 'manage_permissions',
        'tayzu.authz.decision': 'allow',
      },
    ]);
  });

  it('the audit says who asked, the blueprint, and the internal id of whom', async () => {
    const { tenantId } = await asked();
    const { rows } = await world.owner.query<{ id: string }>(
      `select e.id from catalog_entity e
         join catalog_blueprint b on b.tenant_id = e.tenant_id and b.id = e.blueprint_id
        where e.tenant_id = $1 and b.identifier = '_user' and e.identifier = $2`,
      [tenantId, ANA],
    );
    const events = finishedLogRecords(harness.logExporter, 'catalog.audit.permissions_explained');
    expect(events.map(({ attributes }) => attributes)).toEqual([
      {
        'tayzu.tenant.id': tenantId,
        'tayzu.actor.type': 'user',
        'tayzu.actor.id': 'admin-1',
        'tayzu.catalog.blueprint.identifier': 'service',
        'tayzu.catalog.permissions.person.id': rows[0]?.id,
      },
    ]);
    expect(finishedLogRecords(harness.logExporter, 'catalog.audit.mutation')).toEqual([]);
  });

  it('who is refused leaves no such event', async () => {
    const tenant = await tenantWith(personWith(ANA));
    await harness.reset();
    await outcomeOf(explain(tenant, {}, tenant.as(memberOf())));
    await harness.forceFlush();
    expect(finishedLogRecords(harness.logExporter, 'catalog.audit.permissions_explained')).toEqual(
      [],
    );
  });

  it('the span has how many lists there are, and no name', async () => {
    await asked();
    const span = onlySpan(harness.spanExporter, 'catalog.blueprint.permissions.explain');
    expect(span.attributes).toMatchObject({
      'tayzu.catalog.blueprint.identifier': 'service',
      'tayzu.catalog.permissions.listed': 5,
    });
    expect(JSON.stringify([span.attributes, span.events])).not.toMatch(
      /@|alpha|beta|tier|note|environment/,
    );
  });
});

describe('The same answer as the real one (014 task 4.2)', () => {
  const ROLES = {
    admin: { roles: ['admin'] },
    moderator: { roles: ['member'], moderatedBlueprints: ['service'] },
    member: { roles: ['member'] },
  } as const;
  /** `platform` is the team of the list, and the other owner is always one that is not theirs. */
  const TEAMS = [
    { team: 'alpha', owners: [undefined, 'alpha', 'beta'] },
    { team: 'platform', owners: [undefined, 'platform', 'alpha'] },
    { team: undefined, owners: [undefined, 'alpha'] },
  ];

  it.each<[string, object | undefined]>([
    ['none', undefined],
    ['an empty one', {}],
    ['the role `member`', { roles: ['member'] }],
    ['a team', { teams: ['platform'] }],
    ['the person', { users: [ANA] }],
    ['the owning team', { ownedByTeam: true }],
  ])(
    'the list is %s',
    async (_kind, list) => {
      const tenant = await tenantWith(personWith(ANA), {
        ...(list && { permissions: everywhere(list) }),
      });
      // Who created it only counts without a list.
      const creators = list === undefined ? ['admin-1', ANA_ID] : ['admin-1'];
      const cases = Object.entries(ROLES).flatMap(([role, principal]) =>
        TEAMS.flatMap(({ team, owners }) =>
          owners.flatMap((owner) =>
            creators.map((createdBy) => ({ role, principal, team, owner, createdBy })),
          ),
        ),
      );
      const said: Record<string, unknown> = {};
      const done: Record<string, unknown> = {};
      const can = ({ code }: Outcome): unknown =>
        code === DONE.code ? true : code === 'AUTH_FORBIDDEN' ? false : code;

      for (const [index, { role, principal, team, owner, createdBy }] of cases.entries()) {
        const name = `${role}, in ${team ?? 'no team'}, of ${owner ?? 'nobody'}, by ${createdBy}`;
        const who = { ...personWith(ANA, ...(team === undefined ? [] : [team])), ...principal };
        become(tenant, ANA, { principal: who });
        const ana = tenant.as(who, { id: ANA_ID });
        const relations = owner === undefined ? {} : { ownerTeam: owner };
        const id = `e${String(index)}`;
        await tenant.put(id, { relations, properties: { tier: 'gold', note: 'old' } }, createdBy);

        const { actions, properties } = await explain(tenant, { entity: id });
        const ofTier = list === undefined ? actions.update : properties[0];
        expect(properties.map((property) => property.name)).toEqual(list ? ['tier'] : []);
        said[name] = {
          register: actions.register.allowed,
          update: actions.update.allowed,
          tier: ofTier?.allowed,
          unregister: actions.unregister.allowed,
        };
        done[name] = {
          register: can(await tenant.create(ana, `new-${id}`, { relations })),
          update: can(await tenant.change(ana, id, { properties: { note: 'new' } })),
          tier: can(await tenant.change(ana, id, { properties: { tier: 'silver' } })),
          unregister: can(await tenant.remove(ana, id)),
        };
      }
      expect(said).toEqual(done);
    },
    40_000,
  );
});
