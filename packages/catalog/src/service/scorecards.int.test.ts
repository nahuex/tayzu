/**
 * Task 4.1 of 012-scorecards-core (design D1, D4, D6; spec scorecards, "A blueprint has scorecards"
 * and "Who writes a scorecard"): `create`, `get`, `list`, `update` and `delete`, against a real
 * PostgreSQL and the real Cerbos with the policies of the repository.
 *
 * What a scorecard gives is in `scorecards-levels.int.test.ts`, every rule of the definition in
 * `../domain/scorecard.test.ts`, and the telemetry in `../telemetry/otel-smoke-check.int.test.ts`.
 */
import { runMigrations } from '@tayzu/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
} from './__fixtures__/blueprint-test-helpers.js';
import { callerOf, observedAuthz } from './__fixtures__/entities-query-helpers.js';
import { countChangeEventsForTenant } from './__fixtures__/entity-b-test-helpers.js';
import {
  condition,
  PORT_LEVELS,
  query,
  refusal,
  relation,
  ruleOf,
  scorecardOf,
  scorecardService,
  type Scorecards,
} from './__fixtures__/scorecard-helpers.js';
import type { CatalogContext } from '../domain/context.js';
import { seedCatalog } from '../persistence/__fixtures__/filter-seed.js';

type Json = Record<string, unknown>;
type Principal = NonNullable<CatalogContext['principal']>;

/** A value of the caller, which no error may repeat. */
const MARKER = 'caller-marker';
const ISO_TEXT = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/) as string;
const NOT_FOUND = { code: 'CATALOG_NOT_FOUND' };
const FORBIDDEN = { code: 'AUTH_FORBIDDEN' };
const FULL = {
  code: 'CATALOG_LIMIT_EXCEEDED',
  details: { limit: 'scorecard.maxPerBlueprint' },
};

const RULES = [ruleOf('has-tier', 'Bronze', condition('tier', 'isNotEmpty'))];
const READINESS = scorecardOf('readiness', RULES);
const target = { blueprint: 'service', scorecard: 'readiness' };
/** The body of an update: a scorecard without its identifier. */
const changeOf = (overrides: Json = {}): Json => ({
  ...target,
  title: 'Changed',
  rules: RULES,
  expectedVersion: 1,
  ...overrides,
});

const pool = connect(databaseUrl()).$client;
const owner = connectAsOwner(databaseUrl());
const scorecards = scorecardService({ pool });

beforeAll(async () => {
  await runMigrations(owner.$client);
}, 60_000);

afterAll(async () => {
  await endQuietly(pool);
  await endQuietly(owner.$client);
}, 60_000);

/** The administrator of a new tenant with one service, that passes every rule of this file. */
async function newTenant(): Promise<CatalogContext> {
  const { tenantId } = await seedCatalog(owner, {
    system: { payments: {} },
    _team: { platform: {} },
    service: {
      api: { spec: { tier: 'critical' }, relations: { system: 'payments', ownerTeam: 'platform' } },
    },
  });
  return callerOf(tenantId);
}

const as = (caller: CatalogContext, principal: Principal): CatalogContext => ({
  ...caller,
  actor: { type: 'user', id: 'another' },
  principal,
});
const codeOf = async (call: Promise<unknown>): Promise<string> => {
  const [result] = await Promise.allSettled([call]);
  return result.status === 'fulfilled' ? 'ok' : (await refusal(call)).code;
};

describe('a scorecard is created and read', () => {
  it('Written for Port', async () => {
    const admin = await newTenant();
    const definition = {
      identifier: 'production-readiness',
      title: 'Production readiness',
      filter: query(condition('tier', '=', 'critical')),
      levels: [
        { title: 'Basic', color: 'paleBlue' },
        { title: 'Bronze', color: 'bronze' },
        { title: 'Gold', color: 'gold' },
      ],
      rules: [
        {
          ...ruleOf('has-owner', 'Bronze', condition('$team', 'isNotEmpty')),
          description: 'Somebody answers for it',
        },
        ruleOf('has-system', 'Gold', relation('system', '=', 'payments')),
        ruleOf('has-tier', 'Gold', condition('tier', 'in', ['critical', 'high'])),
      ],
    };

    const created = await scorecards.create(admin, { blueprint: 'service', ...definition });

    const by = { type: 'user', id: 'caller' };
    expect(created).toEqual({
      blueprint: 'service',
      ...definition,
      version: 1,
      createdAt: ISO_TEXT,
      createdBy: by,
      updatedAt: ISO_TEXT,
      updatedBy: by,
      canUpdate: true,
    });
    const input = { blueprint: 'service', scorecard: 'production-readiness' };
    expect(await scorecards.get(admin, input)).toEqual(created);
    expect(await scorecards.get(as(admin, { roles: ['member'] }), input)).toEqual({
      ...created,
      canUpdate: false,
    });
    // It gives levels at once.
    expect(await scorecards.levels(admin, { blueprint: 'service', entities: ['api'] })).toEqual({
      items: [{ entity: 'api', levels: [{ scorecard: 'production-readiness', level: 'Gold' }] }],
    });
  });

  it('without levels it has the ones of Port, and without a filter it says none', async () => {
    const created = await scorecards.create(await newTenant(), READINESS);

    expect(created.levels).toEqual(PORT_LEVELS);
    expect(created).not.toHaveProperty('filter');
  });

  // 057 task 2.1 (design D1).
  it('a rule keeps its deadline when it is created, read and changed', async () => {
    const admin = await newTenant();
    const withDeadline = (deadline: Json): Json[] => [
      { ...ruleOf('has-tier', 'Bronze', condition('tier', 'isNotEmpty')), deadline },
      ruleOf('has-owner', 'Gold', condition('owner', 'isNotEmpty')),
    ];
    const rules = withDeadline({ days: 30, remindDays: [7, 1] });

    const created = await scorecards.create(admin, { ...READINESS, rules });
    expect(created.rules).toEqual(rules);
    expect(created.rules[1]).not.toHaveProperty('deadline');
    expect(await scorecards.get(admin, target)).toEqual(created);

    const changed = withDeadline({ days: 60 });
    const updated = await scorecards.update(admin, changeOf({ rules: changed }));
    expect(updated).toMatchObject({ version: 2 });
    expect(updated.rules).toEqual(changed);
    expect(await scorecards.get(admin, target)).toEqual(updated);

    const removed = await scorecards.update(admin, changeOf({ expectedVersion: 2 }));
    expect(removed.rules).toEqual(RULES);
    expect(removed.rules[0]).not.toHaveProperty('deadline');
    expect(await scorecards.get(admin, target)).toEqual(removed);
  });

  const CONDITION = '/rules/0/query/conditions/0';
  const withCondition = (item: unknown): Json => ({ rules: [ruleOf('one', 'Bronze', item)] });
  it.each<[string, Json, string]>([
    ['an unknown key', { [MARKER]: 1 }, ''],
    ['a level that does not exist', { rules: [ruleOf('one', MARKER)] }, '/rules/0/level'],
    [
      'a deadline of too many days',
      { rules: [{ ...ruleOf('one', 'Bronze'), deadline: { days: 366 } }] },
      '/rules/0/deadline/days',
    ],
    [
      'a property that does not exist',
      withCondition(condition(MARKER, 'isEmpty')),
      `${CONDITION}/property`,
    ],
    [
      'the same in the filter',
      { filter: query(condition(MARKER, 'isEmpty')) },
      '/filter/conditions/0/property',
    ],
    [
      'a value of another type',
      withCondition(condition('replicas', '=', MARKER)),
      `${CONDITION}/value`,
    ],
    [
      'A rule about something else: a path',
      withCondition({
        property: { path: ['system', 'domain'] },
        operator: 'matchAny',
        value: MARKER,
      }),
      CONDITION,
    ],
    [
      'A rule about something else: who is looking',
      withCondition(relation('lead', '=', { context: 'user', property: '$identifier' })),
      `${CONDITION}/value`,
    ],
  ])('%s is refused with its place, and nothing is saved', async (_name, overrides, path) => {
    const admin = await newTenant();
    const invalid = { code: 'CATALOG_VALIDATION_FAILED', paths: [path] };

    const created = await refusal(scorecards.create(admin, { ...READINESS, ...overrides }));
    expect(created).toMatchObject(invalid);
    expect(JSON.stringify(created)).not.toContain(MARKER);
    expect((await scorecards.list(admin, {})).items).toEqual([]);

    const before = await scorecards.create(admin, READINESS);
    expect(await refusal(scorecards.update(admin, changeOf(overrides)))).toMatchObject(invalid);
    expect(await scorecards.get(admin, target)).toEqual(before);
  });

  it('a definition over a limit is refused with its name', async () => {
    const admin = await newTenant();
    const rules = Array.from({ length: 31 }, (_, index) => ruleOf(`r${String(index)}`, 'Bronze'));
    const tooMany = { code: 'CATALOG_LIMIT_EXCEEDED', details: { limit: 'scorecard.maxRules' } };

    expect(await refusal(scorecards.create(admin, { ...READINESS, rules }))).toMatchObject(tooMany);
  });
});

describe('the scorecards of one blueprint', () => {
  const fill = async (admin: CatalogContext, count: number): Promise<void> => {
    for (let index = 0; index < count; index += 1) {
      await scorecards.create(admin, scorecardOf(`card-${String(index)}`, RULES));
    }
  };

  it('two cannot have the same identifier, also when both are created at once', async () => {
    const admin = await newTenant();
    const create = () => codeOf(scorecards.create(admin, READINESS));

    expect((await Promise.all([create(), create()])).sort()).toEqual([
      'CATALOG_ALREADY_EXISTS',
      'ok',
    ]);
    expect(await create()).toBe('CATALOG_ALREADY_EXISTS');
    const elsewhere = scorecardOf('readiness', [
      ruleOf('has-domain', 'Bronze', relation('domain', 'isNotEmpty')),
    ]);
    expect(
      await codeOf(scorecards.create(admin, { ...elsewhere, blueprint: 'system' })),
      'another blueprint has its own',
    ).toBe('ok');
  });

  it('there are ten at most, and deleting one leaves its place', async () => {
    const admin = await newTenant();
    await fill(admin, 10);

    expect(await refusal(scorecards.create(admin, READINESS))).toMatchObject(FULL);
    await scorecards.delete(admin, { blueprint: 'service', scorecard: 'card-3' });
    expect(await codeOf(scorecards.create(admin, READINESS))).toBe('ok');
  });

  it('two creations at once do not pass the limit', async () => {
    const admin = await newTenant();
    await fill(admin, 9);

    const codes = await Promise.all(
      ['left', 'right'].map((name) => codeOf(scorecards.create(admin, scorecardOf(name, RULES)))),
    );

    expect(codes.sort()).toEqual(['CATALOG_LIMIT_EXCEEDED', 'ok']);
    expect((await scorecards.list(admin, {})).items).toHaveLength(10);
  });
});

describe('a scorecard is changed and deleted', () => {
  it('an update replaces the whole definition', async () => {
    const admin = await newTenant();
    const filter = query(condition('tier', '=', 'critical'));
    const created = await scorecards.create(admin, { ...READINESS, filter });
    const editor = as(admin, { roles: ['member'], moderatedBlueprints: ['service'] });
    const rules = [ruleOf('has-owner', 'Gold', condition('owner', 'isNotEmpty'))];

    const updated = await scorecards.update(editor, changeOf({ rules }));

    expect(updated).not.toHaveProperty('filter');
    expect(updated).toEqual({
      ...created,
      filter: undefined,
      title: 'Changed',
      rules,
      version: 2,
      updatedAt: ISO_TEXT,
      updatedBy: { type: 'user', id: 'another' },
    });
    expect(await scorecards.get(admin, target)).toEqual(updated);
  });

  it('Two people change it', async () => {
    const admin = await newTenant();
    await scorecards.create(admin, READINESS);
    const change = (title: string) => scorecards.update(admin, changeOf({ title }));

    // At once, only one of them is from the current version.
    const codes = await Promise.all([codeOf(change('Left')), codeOf(change('Right'))]);
    expect(codes.sort()).toEqual(['CATALOG_VERSION_CONFLICT', 'ok']);

    const before = await scorecards.get(admin, target);
    expect(before.version).toBe(2);
    for (const expectedVersion of [1, 3]) {
      expect(
        await codeOf(scorecards.update(admin, changeOf({ expectedVersion }))),
        String(expectedVersion),
      ).toBe('CATALOG_VERSION_CONFLICT');
    }
    expect(await codeOf(scorecards.update(admin, changeOf({ expectedVersion: undefined })))).toBe(
      'CATALOG_VALIDATION_FAILED',
    );
    expect(await scorecards.get(admin, target)).toEqual(before);
  });

  it('the identifier does not change', async () => {
    const admin = await newTenant();
    await scorecards.create(admin, READINESS);

    expect(
      await refusal(scorecards.update(admin, changeOf({ identifier: 'another' }))),
    ).toMatchObject({ code: 'CATALOG_VALIDATION_FAILED', paths: ['/identifier'] });
    const same = await scorecards.update(admin, changeOf({ identifier: 'readiness' }));
    expect(same).toMatchObject({ identifier: 'readiness', version: 2 });
  });

  it('a deleted one is not there, and no change event is written', async () => {
    const admin = await newTenant();
    await scorecards.create(admin, READINESS);
    await scorecards.update(admin, changeOf());

    expect(await scorecards.delete(admin, target)).toBeUndefined();

    expect(await codeOf(scorecards.get(admin, target))).toBe('CATALOG_NOT_FOUND');
    expect(await codeOf(scorecards.delete(admin, target))).toBe('CATALOG_NOT_FOUND');
    expect(await countChangeEventsForTenant(owner, admin.tenantId)).toBe(0);
  });
});

describe('the list', () => {
  const CARDS = [
    ['service', 'alpha'],
    ['service', 'beta'],
    ['service', 'gamma'],
    ['system', 'alpha'],
    ['system', 'delta'],
  ] as const;
  let admin: CatalogContext;

  beforeAll(async () => {
    admin = await newTenant();
    const levels = [
      { title: 'Low', color: 'red' },
      { title: 'High', color: 'green' },
    ];
    const rule = ruleOf('titled', 'High', condition('$title', '!=', MARKER));
    for (const [blueprint, identifier] of [...CARDS].reverse()) {
      await scorecards.create(admin, {
        ...scorecardOf(identifier, [rule], {
          levels,
          filter: query(condition('$title', '!=', '')),
        }),
        blueprint,
      });
    }
  }, 60_000);

  const namesOf = ({ items }: Awaited<ReturnType<Scorecards['list']>>) =>
    items.map(({ blueprint, identifier }) => [blueprint, identifier]);

  it('has every scorecard by blueprint and identifier, without its definition', async () => {
    const all = await scorecards.list(admin, {});

    expect(all.items).toEqual(
      CARDS.map(([blueprint, identifier]) => ({
        blueprint,
        identifier,
        title: `Card ${identifier}`,
        levels: [
          { title: 'Low', color: 'red' },
          { title: 'High', color: 'green' },
        ],
        ruleCount: 1,
        version: 1,
        updatedAt: ISO_TEXT,
      })),
    );
    expect(all.cursor).toBeUndefined();
    expect(namesOf(await scorecards.list(admin, { blueprint: 'system' }))).toEqual(CARDS.slice(3));
  });

  it.each([
    [{}, [CARDS.slice(0, 2), CARDS.slice(2, 4), CARDS.slice(4)]],
    [{ blueprint: 'service' }, [CARDS.slice(0, 2), CARDS.slice(2, 3)]],
  ])('page by page, with %j', async (input, expected) => {
    const pages: unknown[] = [];
    let cursor: string | undefined;
    do {
      const page = await scorecards.list(admin, {
        ...input,
        pageSize: 2,
        ...(cursor && { cursor }),
      });
      pages.push(namesOf(page));
      cursor = page.cursor;
    } while (cursor !== undefined && pages.length < 5);
    expect(pages).toEqual(expected);
  });

  it.each<[Json, object]>([
    [{ pageSize: 0 }, { code: 'CATALOG_VALIDATION_FAILED', paths: ['/pageSize'] }],
    [{ pageSize: 1.5 }, { code: 'CATALOG_VALIDATION_FAILED', paths: ['/pageSize'] }],
    [
      { pageSize: 101 },
      { code: 'CATALOG_LIMIT_EXCEEDED', details: { limit: 'scorecard.maxPageSize' } },
    ],
    [{ cursor: MARKER }, { code: 'CATALOG_VALIDATION_FAILED', paths: ['/cursor'] }],
    [{ blueprint: 'missing' }, NOT_FOUND],
  ])('%j is refused', async (input, expected) => {
    const answer = await refusal(scorecards.list(admin, input));
    expect(answer).toMatchObject(expected);
    expect(JSON.stringify(answer)).not.toContain(MARKER);
  });

  it('a page can have 100', async () => {
    expect((await scorecards.list(admin, { pageSize: 100 })).items).toHaveLength(5);
  });

  it.each<[string, Principal, { all: boolean; service: boolean; system: boolean }]>([
    ['an administrator', { roles: ['admin'] }, { all: true, service: true, system: true }],
    [
      'a moderator of one blueprint',
      { roles: ['member'], moderatedBlueprints: ['service'] },
      { all: true, service: true, system: false },
    ],
    ['a member', { roles: ['member'] }, { all: false, service: false, system: false }],
  ])('says whether %s can create one', async (_who, principal, expected) => {
    const caller = as(admin, principal);
    const canCreate = async (input: Json) => (await scorecards.list(caller, input)).canCreate;

    expect({
      all: await canCreate({}),
      service: await canCreate({ blueprint: 'service' }),
      system: await canCreate({ blueprint: 'system' }),
    }).toEqual(expected);
  });

  it('Cerbos gets the blueprint, except in a list of all', async () => {
    const { client, checks } = observedAuthz();
    const observed = scorecardService({ pool, authz: client });
    const listChecks = async (input: Json) => {
      checks.length = 0;
      await observed.list(admin, input);
      return (
        checks as { resources: { resource: { kind: string; attr: Json }; actions: string[] }[] }[]
      )
        .flatMap(({ resources }) => resources)
        .filter(
          ({ resource, actions }) => resource.kind === 'scorecard' && actions.includes('list'),
        )
        .map(({ resource }) => resource.attr['blueprintId']);
    };

    expect(await listChecks({ blueprint: 'service' })).toEqual(['service']);
    expect(await listChecks({})).toEqual([undefined]);
  });
});

/** Each operation, on the scorecard, the blueprint and the entity of these names. */
const OPERATIONS: Readonly<
  Record<string, (context: CatalogContext, names?: Partial<typeof target>) => Promise<unknown>>
> = {
  get: (context, names) => scorecards.get(context, { ...target, ...names }),
  summary: (context, names) => scorecards.summary(context, { ...target, ...names }),
  create: (context, names) =>
    scorecards.create(context, {
      ...scorecardOf('created', RULES),
      blueprint: names?.blueprint ?? 'service',
    }),
  update: (context, names) => scorecards.update(context, changeOf(names)),
  delete: (context, names) => scorecards.delete(context, { ...target, ...names }),
};
const WRITES = ['create', 'update', 'delete'];

describe('who may do it', () => {
  it.each<[string, Principal, string[]]>([
    ['an administrator', { roles: ['admin'] }, []],
    ['a moderator', { roles: ['member'], moderatedBlueprints: ['service'] }, []],
    ['A member', { roles: ['member'] }, WRITES],
    [
      'a moderator of another blueprint',
      { roles: ['member'], moderatedBlueprints: ['system'] },
      WRITES,
    ],
    [
      'a worker of the integrations',
      { roles: ['integration'], moderatedBlueprints: ['service'] },
      Object.keys(OPERATIONS),
    ],
    ['somebody with no role', { roles: [] }, Object.keys(OPERATIONS)],
  ])('%s, and an agent with the same roles', async (_who, principal, refused) => {
    for (const type of ['user', 'agent'] as const) {
      const admin = await newTenant();
      const created = await scorecards.create(admin, READINESS);
      const caller = { ...as(admin, principal), actor: { type, id: 'another' } };

      const codes: Record<string, string> = {};
      for (const [name, run] of Object.entries(OPERATIONS)) codes[name] = await codeOf(run(caller));

      const expected = Object.keys(OPERATIONS).map((name) => [
        name,
        refused.includes(name) ? 'AUTH_FORBIDDEN' : 'ok',
      ]);
      expect(codes, type).toEqual(Object.fromEntries(expected));
      if (refused.includes('update')) {
        expect(await scorecards.get(admin, target), 'nothing changes').toEqual(created);
      }
    }
  });

  it('a person and an agent with the same roles read the same', async () => {
    const admin = await newTenant();
    await scorecards.create(admin, READINESS);
    const read = async (type: 'user' | 'agent') => {
      const caller = { ...as(admin, { roles: ['member'] }), actor: { type, id: 'another' } };
      return [
        await scorecards.list(caller, {}),
        await scorecards.get(caller, target),
        await scorecards.summary(caller, target),
        await scorecards.ofEntity(caller, { blueprint: 'service', entity: 'api' }),
        await scorecards.levels(caller, { blueprint: 'service', entities: ['api'] }),
      ];
    };

    expect(await read('agent')).toEqual(await read('user'));
  });

  it('who may not write does not learn whether it exists', async () => {
    const member = as(await newTenant(), { roles: ['member'] });

    for (const name of WRITES) {
      expect(await refusal(OPERATIONS[name]?.(member) ?? Promise.resolve()), name).toMatchObject(
        FORBIDDEN,
      );
    }
  });
});

describe('Another organization', () => {
  it('its scorecard, its entity and its blueprint look as if they did not exist', async () => {
    const theirs = await newTenant();
    const mine = callerOf((await seedCatalog(owner, { service: { other: {} } })).tenantId);
    const nothing = callerOf(`${theirs.tenantId}x`);
    const before = await scorecards.create(theirs, READINESS);

    for (const name of ['get', 'summary', 'update', 'delete']) {
      const run = OPERATIONS[name];
      if (run === undefined) throw new Error('unreachable');
      const missing = await refusal(run(mine, { scorecard: 'missing' }));
      expect(missing, name).toMatchObject(NOT_FOUND);
      expect(await refusal(run(mine)), name).toEqual(missing);
      // A blueprint that is not there.
      expect(await refusal(run(nothing)), name).toEqual(
        await refusal(run(theirs, { blueprint: 'missing' })),
      );
      expect(await refusal(run(nothing)), name).toMatchObject(NOT_FOUND);
    }
    for (const call of [
      () => scorecards.create(nothing, READINESS),
      () => scorecards.list(nothing, { blueprint: 'service' }),
      () => scorecards.levels(nothing, { blueprint: 'service', entities: ['api'] }),
      () => scorecards.ofEntity(nothing, { blueprint: 'service', entity: 'api' }),
      () => scorecards.ofEntity(mine, { blueprint: 'service', entity: 'api' }),
    ]) {
      expect(await refusal(call())).toMatchObject(NOT_FOUND);
    }
    expect((await scorecards.list(mine, {})).items).toEqual([]);
    expect(await scorecards.levels(mine, { blueprint: 'service', entities: ['api'] })).toEqual({
      items: [],
    });

    expect(await scorecards.get(theirs, target)).toEqual(before);
  });
});
