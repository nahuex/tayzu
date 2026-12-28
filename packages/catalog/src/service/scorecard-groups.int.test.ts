/**
 * Tasks 4.1 and 4.2 of 013-scorecards-integrations-and-groups (design D4 to D6; spec scorecards,
 * "The same standard for several blueprints"): the operations of a group, against a real
 * PostgreSQL as `tayzu_app` and the real Cerbos with the policies of the repository.
 *
 * Every rule of the document is in `../domain/scorecard-group.test.ts`, and a scorecard of a group
 * on its own in `scorecard-of-group.int.test.ts`.
 */
import { runMigrations } from '@tayzu/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Import order is load-bearing: the harness must register before any module that creates
// instruments at import time (see pipeline.int.test.ts).
import { registration } from './__fixtures__/registered-harness.js';
import { authz } from './__fixtures__/authz-test-helpers.js';
import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
} from './__fixtures__/blueprint-test-helpers.js';
import { callerOf, observedAuthz } from './__fixtures__/entities-query-helpers.js';
import { countChangeEventsForTenant } from './__fixtures__/entity-b-test-helpers.js';
import {
  callerWith,
  groupService,
  HAS_OWNER,
  HAS_TIER,
  LEVELS,
  newGroupTenant,
  ownGroup,
  sharedGroup,
  type Group,
} from './__fixtures__/scorecard-group-helpers.js';
import {
  condition,
  PORT_LEVELS,
  query,
  refusal,
  ruleOf,
  scorecardOf,
  scorecardService,
} from './__fixtures__/scorecard-helpers.js';
import { finishedLogRecords } from './__fixtures__/telemetry-assertions.js';
import type { CatalogContext } from '../domain/context.js';
import { createBlueprintService } from './blueprints.js';

type Json = Record<string, unknown>;
type Principal = NonNullable<CatalogContext['principal']>;

/** A value of the caller, which no error may repeat. */
const MARKER = 'caller-marker';
const ISO_TEXT = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/) as string;
const NOT_FOUND = { code: 'CATALOG_NOT_FOUND' };
const READINESS = { group: 'readiness' };
const CRITICAL = query(condition('tier', '=', 'critical'));
const OWNED = query(condition('owner', '=', 'ana'));
const MEMBERS = [
  { blueprint: 'library', scorecard: 'library_readiness' },
  { blueprint: 'service', scorecard: 'service_readiness' },
];

const pool = connect(databaseUrl()).$client;
const owner = connectAsOwner(databaseUrl());
const groups = groupService({ pool });
const scorecards = scorecardService({ pool });
const blueprints = createBlueprintService({ pool, authz });

beforeAll(async () => {
  await runMigrations(owner.$client);
}, 60_000);

afterAll(async () => {
  await endQuietly(pool);
  await endQuietly(owner.$client);
}, 60_000);

const newTenant = (options?: { withLibraries: boolean }) =>
  newGroupTenant({ owner, pool }, options);

/** The body of an update: a group without its identifier. */
const changeOf = (document: Json, expectedVersion: unknown = 1): Json => {
  const { identifier: group, ...rest } = document;
  return { group, expectedVersion, ...rest };
};
const codeOf = async (call: Promise<unknown>): Promise<string> => {
  const [result] = await Promise.allSettled([call]);
  return result.status === 'fulfilled' ? 'ok' : (await refusal(call)).code;
};

/** Every scorecard of the tenant as it is stored, by its identifier. */
async function storedScorecards(tenantId: string) {
  const { rows } = await owner.execute<{ identifier: string; id: string; version: number }>(sql`
    select identifier, id, version from catalog_scorecard where tenant_id = ${tenantId}
  `);
  return Object.fromEntries(rows.map(({ identifier, ...row }) => [identifier, row]));
}
const namesOf = async (tenantId: string) => Object.keys(await storedScorecards(tenantId)).sort();

/** All that a write could change. */
const everything = async (admin: CatalogContext) => ({
  scorecards: await storedScorecards(admin.tenantId),
  groups: (await groups.list(admin, {})).items,
});

/** `count` scorecards of `service` that somebody wrote by hand. */
async function writeByHand(admin: CatalogContext, count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await scorecards.create(admin, scorecardOf(`card-${String(index)}`, [HAS_OWNER]));
  }
}

const levelsIn = async (admin: CatalogContext, blueprint: string, entity: string) =>
  (await scorecards.ofEntity(admin, { blueprint, entity })).items.map(({ scorecard, level }) => [
    scorecard,
    level,
  ]);

describe('a group is created and read', () => {
  it('One standard for two blueprints', async () => {
    const admin = await newTenant();

    const created = await groups.create(admin, sharedGroup());

    const by = { type: 'user', id: 'caller' };
    expect(created).toEqual({
      identifier: 'readiness',
      title: 'Readiness',
      levels: LEVELS,
      blueprints: ['library', 'service'],
      rules: [HAS_OWNER],
      filters: {},
      members: MEMBERS,
      version: 1,
      createdAt: ISO_TEXT,
      createdBy: by,
      updatedAt: ISO_TEXT,
      updatedBy: by,
      canUpdate: true,
    });
    expect(created).not.toHaveProperty('scorecards');
    expect(await groups.get(admin, READINESS)).toEqual(created);

    // Each one has a scorecard, with the levels and the title of the group.
    for (const { blueprint, scorecard } of MEMBERS) {
      expect(await scorecards.get(admin, { blueprint, scorecard })).toMatchObject({
        blueprint,
        identifier: scorecard,
        title: 'Readiness',
        levels: LEVELS,
        rules: [HAS_OWNER],
        version: 1,
        createdBy: by,
      });
    }
    // The page of an entity of either shows its level in it.
    expect(await levelsIn(admin, 'service', 'api')).toEqual([['service_readiness', 'Bronze']]);
    expect(await levelsIn(admin, 'library', 'ui')).toEqual([['library_readiness', 'Bronze']]);
    expect(await levelsIn(admin, 'library', 'bare')).toEqual([['library_readiness', 'Basic']]);
  });

  it('with the same rules, a blueprint can have its own filter', async () => {
    const admin = await newTenant();

    const created = await groups.create(
      admin,
      sharedGroup({ filters: { library: OWNED, service: null } }),
    );

    expect(created.filters).toEqual({ library: OWNED });
    expect(await groups.get(admin, READINESS)).toEqual(created);
    expect(await levelsIn(admin, 'library', 'bare')).toEqual([['library_readiness', null]]);
    expect(await levelsIn(admin, 'service', 'api')).toEqual([['service_readiness', 'Bronze']]);
  });

  it('with rules of each one, it is read as it was written', async () => {
    const admin = await newTenant();
    const own = {
      service: { rules: [HAS_OWNER, HAS_TIER], filter: CRITICAL },
      library: { rules: [HAS_OWNER] },
    };

    const created = await groups.create(admin, ownGroup(own, { levels: undefined }));

    expect(created).toMatchObject({ levels: PORT_LEVELS, members: MEMBERS, version: 1 });
    expect(created.scorecards).toEqual(own);
    expect(Object.keys(created.scorecards ?? {})).toEqual(['library', 'service']);
    for (const key of ['blueprints', 'rules', 'filters']) expect(created).not.toHaveProperty(key);
    expect(await groups.get(admin, READINESS)).toEqual(created);
    expect(
      await scorecards.get(admin, { blueprint: 'service', scorecard: 'service_readiness' }),
    ).toMatchObject(own.service);
  });

  it('it can take the tenth place of a blueprint, and not the eleventh', async () => {
    const admin = await newTenant();
    await writeByHand(admin, 9);
    expect(await codeOf(groups.create(admin, sharedGroup()))).toBe('ok');
    const before = await everything(admin);

    const second = sharedGroup({ identifier: 'security' });
    expect(await refusal(groups.create(admin, second))).toMatchObject({
      code: 'CATALOG_LIMIT_EXCEEDED',
      details: { limit: 'scorecard.maxPerBlueprint', blueprint: 'service' },
    });
    expect(await everything(admin)).toEqual(before);
    // The ones it has are not new.
    const change = changeOf(sharedGroup({ title: 'Changed' }));
    expect(await codeOf(groups.update(admin, change))).toBe('ok');
    // They count for the ones that are written by hand too.
    expect(await codeOf(scorecards.create(admin, scorecardOf('one-more', [HAS_OWNER])))).toBe(
      'CATALOG_LIMIT_EXCEEDED',
    );
  });

  it('an organization has fifty at most, also when two are created at once', async () => {
    const admin = await newTenant();
    await owner.execute(sql`
      insert into catalog_scorecard_group
        (id, tenant_id, identifier, definition, version,
         created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
      select gen_random_uuid(), ${admin.tenantId}, 'g' || n,
             jsonb_build_object('identifier', 'g' || n, 'title', 'G', 'levels',
                                ${JSON.stringify(LEVELS)}::jsonb, 'rules', '[]'::jsonb),
             1, now(), 'user', 'seed', now(), 'user', 'seed'
        from generate_series(1, 49) n
    `);
    const create = (identifier: string) => groups.create(admin, sharedGroup({ identifier }));

    const codes = await Promise.all([codeOf(create('left')), codeOf(create('right'))]);

    expect(codes.sort()).toEqual(['CATALOG_LIMIT_EXCEEDED', 'ok']);
    expect(await refusal(create('another'))).toMatchObject({
      code: 'CATALOG_LIMIT_EXCEEDED',
      details: { limit: 'scorecardGroup.maxPerTenant' },
    });
    expect((await groups.list(admin, {})).items, 'the list has all of them').toHaveLength(50);
    expect(await namesOf(admin.tenantId)).toHaveLength(2);
  });
});

describe('a group that is refused saves nothing', () => {
  const RULE = '/rules/1/query/conditions/0/property';
  const missing = { blueprints: ['service', 'missing'] };
  it.each<[string, Json, readonly string[], Json | undefined]>([
    [
      'A rule that does not fit',
      sharedGroup({ rules: [HAS_OWNER, HAS_TIER] }),
      [RULE, '/blueprints/1'],
      { blueprint: 'library' },
    ],
    [
      'A rule that does not fit, of one blueprint',
      ownGroup({ service: { rules: [HAS_TIER] }, library: { rules: [HAS_OWNER, HAS_TIER] } }),
      [`/scorecards/library${RULE}`],
      { blueprint: 'library' },
    ],
    [
      'a filter that does not fit',
      sharedGroup({ filters: { service: CRITICAL, library: CRITICAL } }),
      ['/filters/library/conditions/0/property'],
      { blueprint: 'library' },
    ],
    [
      'a filter that does not fit, of one blueprint',
      ownGroup({ library: { rules: [HAS_OWNER], filter: CRITICAL } }),
      ['/scorecards/library/filter/conditions/0/property'],
      { blueprint: 'library' },
    ],
    ['a blueprint that does not exist', sharedGroup(missing), ['/blueprints/1'], undefined],
    [
      'a blueprint that does not exist, with its rules',
      ownGroup({ service: { rules: [HAS_OWNER] }, missing: { rules: [HAS_OWNER] } }),
      ['/scorecards/missing'],
      undefined,
    ],
    [
      'a system blueprint',
      sharedGroup({ blueprints: ['service', '_user'] }),
      ['/blueprints/1'],
      undefined,
    ],
    ['an unknown key', sharedGroup({ [MARKER]: MARKER }), [''], undefined],
  ])('%s', async (_name, document, paths, details) => {
    const admin = await newTenant();

    const refused = await refusal(groups.create(admin, document));

    expect(refused).toMatchObject({ code: 'CATALOG_VALIDATION_FAILED', paths });
    if (details !== undefined) expect(refused.details).toMatchObject(details);
    expect(JSON.stringify(refused)).not.toContain(MARKER);
    expect(await everything(admin)).toEqual({ scorecards: {}, groups: [] });

    // The same when it is changed.
    const before = await groups.create(admin, sharedGroup());
    const stored = await everything(admin);
    expect(await refusal(groups.update(admin, changeOf(document)))).toEqual(refused);
    expect(await groups.get(admin, READINESS)).toEqual(before);
    expect(await everything(admin)).toEqual(stored);
  });

  it('The name is taken', async () => {
    const admin = await newTenant();
    const moderator = callerWith(admin, { roles: ['member'], moderatedBlueprints: ['service'] });
    await scorecards.create(moderator, scorecardOf('service_readiness', [HAS_TIER]));
    const taken = {
      code: 'CATALOG_ALREADY_EXISTS',
      details: { blueprint: 'service', scorecard: 'service_readiness' },
    };
    const before = await everything(admin);

    expect(await refusal(groups.create(admin, sharedGroup()))).toMatchObject(taken);
    expect(await everything(admin)).toEqual(before);

    // The same when the blueprint is added later.
    await groups.create(admin, sharedGroup({ blueprints: ['library'] }));
    const withLibrary = await everything(admin);
    expect(await refusal(groups.update(admin, changeOf(sharedGroup())))).toMatchObject(taken);
    expect(await everything(admin)).toEqual(withLibrary);
  });

  it('two groups cannot have the same identifier, also when both are created at once', async () => {
    const admin = await newTenant();
    const create = () => groups.create(admin, sharedGroup());

    expect((await Promise.all([codeOf(create()), codeOf(create())])).sort()).toEqual([
      'CATALOG_ALREADY_EXISTS',
      'ok',
    ]);
    const again = await refusal(create());
    expect(again.code).toBe('CATALOG_ALREADY_EXISTS');
    expect(again.details ?? {}, 'it is not about a scorecard').not.toHaveProperty('scorecard');
    expect(await namesOf(admin.tenantId)).toEqual(['library_readiness', 'service_readiness']);
  });
});

describe('a group is changed', () => {
  it('A blueprint less', async () => {
    const admin = await newTenant();
    await groups.create(admin, sharedGroup());
    const before = await storedScorecards(admin.tenantId);

    const updated = await groups.update(admin, changeOf(sharedGroup({ blueprints: ['service'] })));

    expect(updated).toMatchObject({ version: 2, blueprints: ['service'], members: [MEMBERS[1]] });
    expect(updated.members).toHaveLength(1);
    expect(await groups.get(admin, READINESS)).toEqual(updated);
    expect(await storedScorecards(admin.tenantId)).toEqual({
      service_readiness: before['service_readiness'],
    });
  });

  it('a blueprint more', async () => {
    const admin = await newTenant();
    await groups.create(admin, sharedGroup({ blueprints: ['library'] }));
    const before = await storedScorecards(admin.tenantId);
    const editor = callerWith(admin, { roles: ['admin'] });

    const updated = await groups.update(editor, changeOf(sharedGroup()));

    expect(updated).toMatchObject({
      version: 2,
      members: MEMBERS,
      createdBy: { type: 'user', id: 'caller' },
      updatedBy: { type: 'user', id: 'another' },
    });
    const after = await storedScorecards(admin.tenantId);
    expect(after['library_readiness']).toEqual(before['library_readiness']);
    expect(after['service_readiness']?.version).toBe(1);
  });

  it('only the scorecards that are different are written', async () => {
    const admin = await newTenant();
    await groups.create(admin, sharedGroup());
    const before = await storedScorecards(admin.tenantId);
    const versions = async () =>
      Object.fromEntries(
        Object.entries(await storedScorecards(admin.tenantId)).map(([name, { id, version }]) => {
          expect(id, 'it is the same scorecard').toBe(before[name]?.id);
          return [name, version];
        }),
      );

    await groups.update(admin, changeOf(sharedGroup({ filters: { library: OWNED } })));
    expect(await versions()).toEqual({ library_readiness: 2, service_readiness: 1 });

    // The title and the levels are of all of them.
    await groups.update(
      admin,
      changeOf(sharedGroup({ filters: { library: OWNED }, title: 'Changed' }), 2),
    );
    expect(await versions()).toEqual({ library_readiness: 3, service_readiness: 2 });
  });

  it('the shape can change, in both directions', async () => {
    const admin = await newTenant();
    await groups.create(admin, sharedGroup());
    const service = { rules: [HAS_OWNER] };
    const library = { rules: [ruleOf('has-owner', 'Bronze', condition('owner', '=', 'ana'))] };

    const own = await groups.update(admin, changeOf(ownGroup({ service, library })));

    expect(own.scorecards).toEqual({ service, library });
    for (const key of ['blueprints', 'rules', 'filters']) expect(own).not.toHaveProperty(key);
    expect(await groups.get(admin, READINESS)).toEqual(own);
    expect(await storedScorecards(admin.tenantId)).toMatchObject({
      library_readiness: { version: 2 },
      service_readiness: { version: 1 },
    });

    const shared = await groups.update(admin, changeOf(sharedGroup(), 2));

    expect(shared).toMatchObject({
      version: 3,
      blueprints: ['library', 'service'],
      rules: [HAS_OWNER],
      filters: {},
    });
    expect(shared).not.toHaveProperty('scorecards');
    expect(await groups.get(admin, READINESS)).toEqual(shared);
  });

  it('two people change it, and only one is from the current version', async () => {
    const admin = await newTenant();
    await groups.create(admin, sharedGroup());
    const change = (title: string) => groups.update(admin, changeOf(sharedGroup({ title })));

    const results = await Promise.allSettled([change('Left'), change('Right')]);

    const won = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
    const lost = results.filter(({ status }) => status === 'rejected');
    expect([won.length, lost.length]).toEqual([1, 1]);
    expect(lost[0]).toMatchObject({ reason: { code: 'CATALOG_VERSION_CONFLICT' } });
    const after = await groups.get(admin, READINESS);
    expect(after).toEqual(won[0]);
    expect(after.version).toBe(2);
    for (const { blueprint, scorecard } of MEMBERS) {
      expect(await scorecards.get(admin, { blueprint, scorecard })).toMatchObject({
        title: after.title,
        version: 2,
      });
    }

    for (const version of [1, 3]) {
      expect(await codeOf(groups.update(admin, changeOf(sharedGroup(), version)))).toBe(
        'CATALOG_VERSION_CONFLICT',
      );
    }
    expect(await groups.get(admin, READINESS)).toEqual(after);
  });

  it.each<[string, Json, string]>([
    ['no version', { expectedVersion: undefined }, '/expectedVersion'],
    ['another identifier', { identifier: 'another' }, '/identifier'],
  ])('%s is refused with its place', async (_name, overrides, path) => {
    const admin = await newTenant();
    const before = await groups.create(admin, sharedGroup());

    expect(
      await refusal(groups.update(admin, { ...changeOf(sharedGroup()), ...overrides })),
    ).toMatchObject({ code: 'CATALOG_VALIDATION_FAILED', paths: [path] });
    expect(await groups.get(admin, READINESS)).toEqual(before);
  });
});

describe('a group is deleted, or one of its blueprints', () => {
  it('its scorecards go with it, and the ones written by hand stay', async () => {
    const admin = await newTenant();
    await writeByHand(admin, 1);
    await groups.create(admin, sharedGroup());
    const events = await countChangeEventsForTenant(owner, admin.tenantId);

    expect(await groups.delete(admin, READINESS)).toBeUndefined();

    expect(await everything(admin)).toMatchObject({ groups: [] });
    expect(await namesOf(admin.tenantId)).toEqual(['card-0']);
    expect(await codeOf(groups.get(admin, READINESS))).toBe('CATALOG_NOT_FOUND');
    expect(await codeOf(groups.delete(admin, READINESS))).toBe('CATALOG_NOT_FOUND');
    expect(
      await countChangeEventsForTenant(owner, admin.tenantId),
      'it is no change of the catalog',
    ).toBe(events);
    expect(await codeOf(groups.create(admin, sharedGroup())), 'the name is free').toBe('ok');
  });

  it.each<[string, Json, Json, Json]>([
    [
      'with the same rules',
      sharedGroup(),
      { blueprints: ['service'], rules: [HAS_OWNER], filters: {} },
      { blueprints: [], rules: [HAS_OWNER], filters: {} },
    ],
    [
      'with rules of each one',
      ownGroup({ service: { rules: [HAS_TIER] }, library: { rules: [HAS_OWNER] } }),
      { scorecards: { service: { rules: [HAS_TIER] } } },
      { scorecards: {} },
    ],
  ])('a blueprint that is deleted is out of it, %s', async (_name, document, one, none) => {
    const admin = await newTenant({ withLibraries: false });
    await groups.create(admin, document);
    const shapeOf = ({ blueprints: names, rules, filters, scorecards: own }: Group) =>
      own === undefined ? { blueprints: names, rules, filters } : { scorecards: own };

    await blueprints.delete(admin, { identifier: 'library' });

    const left = await groups.get(admin, READINESS);
    expect(shapeOf(left)).toEqual(one);
    expect(left.members).toEqual([MEMBERS[1]]);

    // The group stays without any. Other blueprints of the seed point at `service`.
    await owner.execute(sql`
      delete from catalog_scorecard where tenant_id = ${admin.tenantId}
    `);
    const empty = await groups.get(admin, READINESS);
    expect(shapeOf(empty)).toEqual(none);
    expect(empty.members).toEqual([]);
    expect((await groups.list(admin, {})).items).toMatchObject([
      { identifier: 'readiness', blueprints: [] },
    ]);
  });
});

describe('many at once', () => {
  it('two groups that share blueprints in another order never block each other', async () => {
    const admin = await newTenant();
    const names = ['service', 'library', 'system', 'domain'];
    const rules = [ruleOf('titled', 'Bronze', condition('$title', '!=', ''))];
    const pair = (title: string) =>
      [names, [...names].reverse()].map((order, index) =>
        sharedGroup({ identifier: `g${String(index)}`, title, blueprints: order, rules }),
      );

    for (let round = 0; round < 8; round += 1) {
      const created = pair('Created').map((document) => codeOf(groups.create(admin, document)));
      expect(await Promise.all(created), `create ${String(round)}`).toEqual(['ok', 'ok']);
      const updated = pair('Changed').map((document) =>
        codeOf(groups.update(admin, changeOf(document))),
      );
      expect(await Promise.all(updated), `update ${String(round)}`).toEqual(['ok', 'ok']);
      const deleted = ['g0', 'g1'].map((group) => codeOf(groups.delete(admin, { group })));
      expect(await Promise.all(deleted), `delete ${String(round)}`).toEqual(['ok', 'ok']);
    }
  }, 60_000);

  it('a group and a scorecard written by hand do not pass the limit together', async () => {
    const admin = await newTenant();
    await writeByHand(admin, 9);

    const codes = await Promise.all([
      codeOf(groups.create(admin, sharedGroup())),
      codeOf(scorecards.create(admin, scorecardOf('by-hand', [HAS_OWNER]))),
    ]);

    expect(codes.sort()).toEqual(['CATALOG_LIMIT_EXCEEDED', 'ok']);
  });
});

describe('the list', () => {
  it('has every group by its identifier, without its rules', async () => {
    const admin = await newTenant();
    await groups.create(admin, sharedGroup({ identifier: 'security', title: 'Security' }));
    await groups.create(admin, ownGroup({ service: { rules: [HAS_TIER] } }));

    const item = { levels: LEVELS, version: 1, updatedAt: ISO_TEXT };
    expect(await groups.list(admin, {})).toEqual({
      items: [
        { ...item, identifier: 'readiness', title: 'Readiness', blueprints: ['service'] },
        { ...item, identifier: 'security', title: 'Security', blueprints: ['library', 'service'] },
      ],
      canCreate: true,
    });
  });
});

const OPERATIONS: Readonly<
  Record<string, (context: CatalogContext, group?: string) => Promise<unknown>>
> = {
  list: (context) => groups.list(context, {}),
  get: (context, group = 'readiness') => groups.get(context, { group }),
  create: (context) => groups.create(context, sharedGroup({ identifier: 'created' })),
  update: (context, group = 'readiness') =>
    groups.update(context, changeOf(sharedGroup({ identifier: group, title: 'Changed' }))),
  delete: (context, group = 'readiness') => groups.delete(context, { group }),
};
const WRITES = ['create', 'update', 'delete'];
const OF_ONE = ['get', 'update', 'delete'];

describe('Who writes a group', () => {
  it.each<[string, Principal, string[]]>([
    ['an administrator', { roles: ['admin'] }, []],
    ['a member', { roles: ['member'] }, WRITES],
    [
      'a moderator of every blueprint of it',
      { roles: ['member'], moderatedBlueprints: ['service', 'library'] },
      WRITES,
    ],
    ['a worker of the integrations', { roles: ['integration'] }, Object.keys(OPERATIONS)],
    ['somebody with no role', { roles: [] }, Object.keys(OPERATIONS)],
  ])('%s, and an agent with the same roles', async (_who, principal, refused) => {
    for (const type of ['user', 'agent'] as const) {
      const admin = await newTenant();
      await groups.create(admin, sharedGroup());
      const before = await everything(admin);
      const caller = callerWith(admin, principal, type);

      const codes: Record<string, string> = {};
      for (const [name, run] of Object.entries(OPERATIONS)) codes[name] = await codeOf(run(caller));

      const expected = Object.keys(OPERATIONS).map((name) => [
        name,
        refused.includes(name) ? 'AUTH_FORBIDDEN' : 'ok',
      ]);
      expect(codes, type).toEqual(Object.fromEntries(expected));
      if (refused.includes('update')) {
        expect(await everything(admin), 'nothing changes').toEqual(before);
      }
    }
  });

  it('a member reads the same, and is told that they cannot write', async () => {
    const admin = await newTenant();
    const created = await groups.create(admin, sharedGroup());
    const { items } = await groups.list(admin, {});

    for (const type of ['user', 'agent'] as const) {
      const member = callerWith(admin, { roles: ['member'] }, type);
      expect(await groups.get(member, READINESS)).toEqual({ ...created, canUpdate: false });
      expect(await groups.list(member, {})).toEqual({ items, canCreate: false });
    }
  });

  it('who may not write does not learn whether it exists', async () => {
    const admin = await newTenant();
    await groups.create(admin, sharedGroup());
    const member = callerWith(admin, { roles: ['member'] });

    for (const name of ['update', 'delete']) {
      const there = await refusal(OPERATIONS[name]?.(member) ?? Promise.resolve());
      expect(there, name).toMatchObject({ code: 'AUTH_FORBIDDEN' });
      expect(await refusal(OPERATIONS[name]?.(member, 'missing') ?? Promise.resolve())).toEqual(
        there,
      );
    }
  });

  it('Cerbos gets the identifier and the tenant, and never a malformed name', async () => {
    const admin = await newTenant();
    const { client, checks } = observedAuthz();
    const observed = groupService({ pool, authz: client });
    const asked = async (call: () => Promise<unknown>) => {
      checks.length = 0;
      const code = await codeOf(call());
      const [first] = (checks as { resources: { resource: unknown; actions: string[] }[] }[])
        .flatMap(({ resources }) => resources)
        .map(({ resource, actions }) => ({ resource, actions }));
      return { code, ...first };
    };
    const check = (action: string, id: string, code = 'ok') => ({
      code,
      resource: { kind: 'scorecard_group', id, attr: { tenantId: admin.tenantId } },
      actions: [action],
    });
    const missing = 'CATALOG_NOT_FOUND';

    expect(await asked(() => observed.list(admin, {}))).toMatchObject(check('list', '_'));
    expect(await asked(() => observed.create(admin, sharedGroup()))).toMatchObject(
      check('create', '_'),
    );
    expect(await asked(() => observed.get(admin, READINESS))).toEqual(check('view', 'readiness'));
    for (const group of [`${MARKER} x`, '_readiness', 'x'.repeat(36), 7, undefined]) {
      expect(await asked(() => observed.get(admin, { group }))).toEqual(
        check('view', '_', missing),
      );
      expect(await asked(() => observed.delete(admin, { group }))).toEqual(
        check('delete', '_', missing),
      );
      const change = { ...changeOf(sharedGroup()), group };
      expect(await asked(() => observed.update(admin, change))).toEqual(
        check('update', '_', missing),
      );
    }
  });
});

describe('Another organization', () => {
  it('its group and its blueprints look as if they did not exist', async () => {
    const theirs = await newTenant();
    const mine = await newTenant({ withLibraries: false });
    await blueprints.delete(mine, { identifier: 'library' });
    const before = await groups.create(theirs, sharedGroup());
    const only = sharedGroup({ blueprints: ['service'] });

    for (const name of OF_ONE) {
      const run = OPERATIONS[name];
      if (run === undefined) throw new Error('unreachable');
      const missing = await refusal(run(mine, 'missing'));
      expect(missing, name).toMatchObject(NOT_FOUND);
      expect(await refusal(run(mine)), name).toEqual(missing);
    }
    expect((await groups.list(mine, {})).items).toEqual([]);
    // A blueprint that only they have is as one that nobody has.
    expect(await refusal(groups.create(mine, sharedGroup()))).toEqual(
      await refusal(groups.create(mine, sharedGroup({ blueprints: ['service', 'missing'] }))),
    );
    // Each organization has its own names.
    expect(await codeOf(groups.create(mine, only))).toBe('ok');
    expect(await codeOf(groups.delete(mine, READINESS))).toBe('ok');

    expect(await groups.get(theirs, READINESS)).toEqual(before);
    expect(await namesOf(theirs.tenantId)).toEqual(['library_readiness', 'service_readiness']);
  });

  it('nothing is read without a tenant', async () => {
    for (const [name, run] of Object.entries(OPERATIONS)) {
      expect(await codeOf(run(callerOf(''))), name).not.toBe('ok');
    }
  });
});

describe('the audit log', () => {
  it('has one entry for the group, and one for each scorecard that is written or deleted', async () => {
    if ('error' in registration) throw registration.error;
    const { harness } = registration;
    const admin = await newTenant();
    const auditOf = async (call: () => Promise<unknown>) => {
      await harness.reset();
      const code = await codeOf(call());
      await harness.forceFlush();
      const entries = finishedLogRecords(harness.logExporter, 'catalog.audit.mutation')
        .map(({ attributes }) => attributes)
        .filter((attributes) => attributes['tayzu.tenant.id'] === admin.tenantId);
      const key = (entry: object): string => JSON.stringify(Object.entries(entry).sort());
      return { code, entries: entries.map(key).sort(), key };
    };
    const entry = (mutation: string, version: number, blueprint?: string) => ({
      'tayzu.tenant.id': admin.tenantId,
      'tayzu.actor.type': 'user',
      'tayzu.actor.id': 'caller',
      'tayzu.catalog.mutation': mutation,
      'tayzu.catalog.version': version,
      ...(blueprint === undefined
        ? {
            'tayzu.catalog.resource.kind': 'scorecard_group',
            'tayzu.catalog.resource.identifier': 'readiness',
          }
        : {
            'tayzu.catalog.resource.kind': 'scorecard',
            'tayzu.catalog.resource.identifier': `${blueprint}_readiness`,
            'tayzu.catalog.blueprint.identifier': blueprint,
          }),
    });
    const expectAudit = async (
      call: () => Promise<unknown>,
      code: string,
      ...expected: object[]
    ) => {
      const { code: actual, entries, key } = await auditOf(call);
      expect(actual).toBe(code);
      // Exactly these attributes: no title, and nothing of the rules.
      expect(entries).toEqual(expected.map(key).sort());
    };

    await expectAudit(
      () => groups.create(admin, sharedGroup()),
      'ok',
      entry('created', 1),
      entry('created', 1, 'library'),
      entry('created', 1, 'service'),
    );
    await expectAudit(
      () => groups.update(admin, changeOf(sharedGroup({ filters: { library: OWNED } }))),
      'ok',
      entry('updated', 2),
      entry('updated', 2, 'library'),
    );
    await expectAudit(
      () => groups.update(admin, changeOf(sharedGroup())),
      'CATALOG_VERSION_CONFLICT',
    );
    await expectAudit(
      () => groups.update(admin, changeOf(sharedGroup({ blueprints: ['service'] }), 2)),
      'ok',
      entry('updated', 3),
      entry('deleted', 2, 'library'),
    );
    await expectAudit(
      () => groups.delete(admin, READINESS),
      'ok',
      entry('deleted', 3),
      entry('deleted', 1, 'service'),
    );
  });
});
