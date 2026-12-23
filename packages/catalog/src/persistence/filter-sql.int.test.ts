/**
 * Assumed API of `./filter-sql.js` (005 groups 3 and 4 and task 5.4; design D2, D3, D4 and D6):
 *
 * ```ts
 * interface FilterCaller { actorId: string; userIdentifier?: string; teams: readonly string[] }
 * // One boolean SQL fragment over the unaliased `catalog_entity` row, never null.
 * function compileFilter(filter: ResolvedGroup, options: {
 *   tenantId: string; caller: FilterCaller; authorizationFilter?: SQL;
 * }): SQL;
 * ```
 *
 * The fragment follows an `and` as it is, so it carries its own parentheses. It
 * uses `tenantId`, never the setting of the session. `runFilter` checks on every
 * run that it is null on no row.
 *
 * "No value" is a missing key, a JSON null, or a value of another type than the
 * property has now. All three match the negative operators and `isEmpty`.
 *
 * This file has the properties, `filter-sql-relations.int.test.ts` the relation
 * rules, the plan, the isolation and the caller.
 */
import { runMigrations } from '@tayzu/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  type TestDb,
} from '../service/__fixtures__/blueprint-test-helpers.js';
import { and, or, render, runFilter } from './__fixtures__/filter-sql-helpers.js';
import { seedCatalog, type EntitySeed, type World } from './__fixtures__/filter-seed.js';

let owner: TestDb;
let app: TestDb;

beforeAll(async () => {
  owner = connectAsOwner(databaseUrl());
  await runMigrations(owner.$client);
  app = connect(databaseUrl());
}, 60_000);

afterAll(async () => {
  await Promise.all([endQuietly(app.$client), endQuietly(owner.$client)]);
}, 60_000);

type Rule = [property: string, operator: string, value?: unknown];

/** Seeds services and gives the function that filters them by one rule. */
async function services(seed: Record<string, EntitySeed>) {
  const world = await seedCatalog(owner, {
    service: seed,
    _team: { platform: {}, data: {} },
  });
  return ([property, operator, value]: Rule, timeZone?: string): Promise<string[]> =>
    runFilter(
      app,
      world,
      'service',
      and({ property, operator, ...(value === undefined ? {} : { value }) }),
      timeZone === undefined ? {} : { timeZone },
    );
}

/** One service for each value of a `spec` property; `undefined` leaves the key out. */
const valuesOf = (property: string, values: Record<string, unknown>) =>
  services(
    Object.fromEntries(
      Object.entries(values).map(([identifier, value]) => [
        identifier,
        { spec: value === undefined ? {} : { [property]: value } },
      ]),
    ),
  );

const is = (property: string, value: string) => ({ property, operator: '=', value });

describe('groups and equality of texts (3.1)', () => {
  let world: World;
  const filter = (input: unknown) => runFilter(app, world, 'service', input);

  beforeAll(async () => {
    world = await seedCatalog(owner, {
      service: {
        'go-critical': { spec: { language: 'go', tier: 'critical' } },
        'go-high': { spec: { language: 'go', tier: 'high' } },
        'go-low': { spec: { language: 'go', tier: 'low' } },
        'go-none': { spec: { language: 'go' } },
        'js-critical': { spec: { language: 'js', tier: 'critical' } },
      },
      // Another blueprint, which an `or` without parentheses would let in.
      deployment: { 'other-blueprint': { spec: { language: 'js', tier: 'low' } } },
    });
  });

  it('Nested groups', async () => {
    expect(
      await filter(and(is('language', 'go'), or(is('tier', 'critical'), is('tier', 'low')))),
    ).toEqual(['go-critical', 'go-low']);
  });

  it('an or at the top stays inside the blueprint', async () => {
    expect(await filter(or(is('tier', 'low'), is('language', 'js')))).toEqual([
      'go-low',
      'js-critical',
    ]);
  });

  it('groups of and inside an or', async () => {
    expect(
      await filter(
        or(
          and(is('language', 'go'), is('tier', 'high')),
          and(is('language', 'js'), is('tier', 'critical')),
          and(is('language', 'js'), is('tier', 'low')),
        ),
      ),
    ).toEqual(['go-high', 'js-critical']);
  });

  it('An entity without a value', async () => {
    const tier = (operator: string) => filter(and({ ...is('tier', 'critical'), operator }));
    expect(await tier('!=')).toEqual(['go-high', 'go-low', 'go-none']);
    expect(await tier('=')).toEqual(['go-critical', 'js-critical']);
  });

  it('in and notIn', async () => {
    const value = ['critical', 'low'];
    expect(await filter(and({ property: 'tier', operator: 'in', value }))).toEqual([
      'go-critical',
      'go-low',
      'js-critical',
    ]);
    expect(await filter(and({ property: 'tier', operator: 'notIn', value }))).toEqual([
      'go-high',
      'go-none',
    ]);
  });
});

const NO_DATES = [
  'now',
  'infinity',
  '-infinity',
  'epoch',
  'today',
  'not a date',
  '',
  '2026-02-30T00:00:00Z',
  '2026-13-45T99:99:99Z',
  '0000-01-01T00:00:00Z',
  '2026-12-23',
  '2026-12-23T08:00:00',
  '2026-12-23T08:00:00Z tomorrow',
  20261223,
  true,
  ['2026-12-23T08:00:00Z'],
  {},
];
const LONG_AGO = '1900-01-01T00:00:00Z';
const FAR_AHEAD = '2999-01-01T00:00:00Z';
const EVER = { from: LONG_AGO, to: FAR_AHEAD };

describe('without a value (D2)', () => {
  const texts = ['5', 'true', 'x'];
  /** Property, stored values of another type, rules that match none, rules that match all. */
  const table: [string, unknown[], [string, unknown][], [string, unknown][]][] = [
    [
      'owner',
      [5, true, ['x'], { x: 1 }],
      [
        ...['=', 'contains', 'beginsWith', 'endsWith'].flatMap((operator) =>
          texts.map((value): [string, unknown] => [operator, value]),
        ),
        ['in', texts],
      ],
      [
        ...['!=', 'doesNotContains', 'doesNotBeginsWith', 'doesNotEndsWith'].flatMap((operator) =>
          texts.map((value): [string, unknown] => [operator, value]),
        ),
        ['notIn', texts],
      ],
    ],
    [
      'replicas',
      ['10', 'ten', true, [10], {}],
      [
        ['=', 10],
        ['>', -1000],
        ['>=', -1000],
        ['<', 1000],
        ['<=', 1000],
        ['in', [10, 1]],
      ],
      [
        ['!=', 10],
        ['notIn', [10, 1]],
      ],
    ],
    [
      'active',
      ['true', 'false', 1, 0, [true], {}],
      [
        ['=', true],
        ['=', false],
      ],
      [
        ['!=', true],
        ['!=', false],
      ],
    ],
    [
      'releasedAt',
      NO_DATES,
      [
        ['=', '2026-12-23T08:00:00Z'],
        ['>', LONG_AGO],
        ['>=', LONG_AGO],
        ['<', FAR_AHEAD],
        ['<=', FAR_AHEAD],
        ['between', EVER],
        ['between', { preset: 'today' }],
      ],
      [
        ['!=', '2026-12-23T08:00:00Z'],
        ['notBetween', EVER],
        ['notBetween', { preset: 'today' }],
      ],
    ],
    [
      'tags',
      ['go', 5, true, { go: 1 }],
      [
        ['contains', 'go'],
        ['containsAny', ['go', '5']],
      ],
      [['doesNotContains', 'go']],
    ],
    [
      'ports',
      [80, '80', {}],
      [
        ['contains', 80],
        ['containsAny', [80, 443]],
      ],
      [['doesNotContains', 80]],
    ],
    ['config', ['a', 5, true, ['a']], [], []],
  ];

  it.each(table)('%s: a missing key, null and other types', async (property, others, none, all) => {
    const values = Object.fromEntries(
      [undefined, null, ...others].map((value, index) => [`none-${String(index)}`, value]),
    );
    const everyone = Object.keys(values).sort();
    const filter = await valuesOf(property, values);
    for (const [operator, value] of [...none, ['isNotEmpty', undefined] as const]) {
      const rule = `${operator} ${JSON.stringify(value)}`;
      expect(await filter([property, operator, value]), rule).toEqual([]);
    }
    for (const [operator, value] of [...all, ['isEmpty', undefined] as const]) {
      const rule = `${operator} ${JSON.stringify(value)}`;
      expect(await filter([property, operator, value]), rule).toEqual(everyone);
    }
  });
});

describe('text searches (3.2)', () => {
  it('Letter case', async () => {
    const filter = await valuesOf('owner', { a: 'Payments' });
    expect(await filter(['owner', 'contains', 'pay'])).toEqual(['a']);
    expect(await filter(['owner', '=', 'payments'])).toEqual([]);
    expect(await filter(['owner', 'in', ['payments', 'PAYMENTS']])).toEqual([]);
    expect(await filter(['owner', '!=', 'payments'])).toEqual(['a']);
    expect(await filter(['owner', 'notIn', ['payments']])).toEqual(['a']);
    expect(await filter(['owner', '=', 'Payments'])).toEqual(['a']);
  });

  it('every search and its negative ignore case', async () => {
    const values = {
      payments: 'Payments',
      repay: 'repay',
      payroll: 'PAYROLL',
      other: 'other',
      none: undefined,
    };
    const filter = await valuesOf('owner', values);
    for (const [search, negative, value, expected] of [
      ['contains', 'doesNotContains', 'PaY', ['payments', 'payroll', 'repay']],
      ['beginsWith', 'doesNotBeginsWith', 'pay', ['payments', 'payroll']],
      ['endsWith', 'doesNotEndsWith', 'PAY', ['repay']],
    ] as const) {
      expect(await filter(['owner', search, value]), search).toEqual(expected);
      const rest = Object.keys(values).filter((name) => !expected.some((item) => item === name));
      expect(await filter(['owner', negative, value]), negative).toEqual(rest.sort());
    }
  });

  it.each([
    '100%',
    '%',
    'a_b',
    '_',
    'c:\\dir',
    '\\',
    '\\%',
    "it's",
    '"quoted"',
    `'; drop table catalog_entity; --`,
    `' or '1'='1`,
    '$1',
  ])('A value that looks like SQL: %j', async (value) => {
    const values = {
      end: `x${value}`,
      exact: value,
      inside: `x${value}y`,
      plain: '100 axb c:dir its quoted 1',
      start: `${value}y`,
    };
    const filter = await services(
      Object.fromEntries(
        Object.entries(values).map(([identifier, stored]) => [
          identifier,
          { title: stored, spec: { owner: stored, tags: [stored] } },
        ]),
      ),
    );
    for (const property of ['owner', '$title']) {
      for (const [operator, expected] of [
        ['=', ['exact']],
        ['!=', ['end', 'inside', 'plain', 'start']],
        ['contains', ['end', 'exact', 'inside', 'start']],
        ['doesNotContains', ['plain']],
        ['beginsWith', ['exact', 'start']],
        ['doesNotBeginsWith', ['end', 'inside', 'plain']],
        ['endsWith', ['end', 'exact']],
        ['doesNotEndsWith', ['inside', 'plain', 'start']],
      ] as const) {
        expect(await filter([property, operator, value]), `${property} ${operator}`).toEqual(
          expected,
        );
      }
      expect(await filter([property, 'in', [value, 'z']])).toEqual(['exact']);
    }
    expect(await filter(['tags', 'contains', value])).toEqual(['exact']);
  });

  it('every name and value is a parameter', async () => {
    const world = await seedCatalog(owner, { markerBlueprint: { markerEntity: {} } });
    const date = '2026-12-23T08:00:00Z';
    const rule = (property: string, operator: string, value?: unknown) => ({
      property,
      operator,
      ...(value === undefined ? {} : { value }),
    });
    const search = ['contains', 'beginsWith', 'endsWith'];
    const filter = or(
      ...['=', '!=', ...search, 'doesNotContains'].map((operator) =>
        rule('markerText', operator, 'markerValue'),
      ),
      rule('markerText', 'in', ['markerValue', 'markerOther']),
      rule('markerNumber', '>', 987654321),
      rule('markerNumber', 'in', [987654321]),
      rule('markerFlag', '=', true),
      rule('markerDate', '=', date),
      rule('markerDate', 'between', { from: date, to: date }),
      rule('markerList', 'contains', 'markerValue'),
      rule('markerList', 'containsAny', ['markerValue']),
      rule('markerObject', 'isEmpty'),
      rule('status:markerStatus', '!=', 'markerValue'),
      rule('$identifier', '=', 'markerEntity'),
      rule('$title', 'contains', 'markerValue'),
      rule('$updatedAt', '<', date),
      rule('$createdBy', '=', 'markerActor'),
      rule('$team', 'in', ['markerTeam']),
    );
    const { sql: text, params } = render(world, 'markerBlueprint', filter);
    expect(text).not.toMatch(/marker|987654321|2026/i);
    expect(text).not.toContain(world.tenantId);
    const bound = JSON.stringify(params);
    for (const name of ['Text', 'Number', 'Flag', 'Date', 'List', 'Object', 'Status']) {
      expect(bound).toContain(`marker${name}`);
    }
    expect(await runFilter(app, world, 'markerBlueprint', filter)).toEqual(['markerEntity']);
  });
});

describe('numbers and booleans (3.3)', () => {
  it('compares numbers as numbers, decimals included', async () => {
    const world = await seedCatalog(owner, {
      service: {
        negative: { spec: { replicas: -0.5 } },
        zero: { spec: { replicas: 0 } },
        tenth: { spec: { replicas: 0.1 } },
        decimal: { spec: { replicas: 1.5 } },
        three: { spec: { replicas: 3 } },
        written: {},
        ten: { spec: { replicas: 10 } },
        big: { spec: { replicas: 12345678901.25 } },
        text: { spec: { replicas: '3' } },
      },
    });
    // The same number with another spelling, which JavaScript cannot write.
    await owner.execute(sql`
      update catalog_entity set spec_properties = '{"replicas": 3.0}'::jsonb
      where tenant_id = ${world.tenantId} and id = ${world.entityId('service', 'written')}
    `);
    for (const [operator, value, expected] of [
      ['=', 3, ['three', 'written']],
      ['=', 1.5, ['decimal']],
      ['=', 0.1, ['tenth']],
      ['=', 12345678901.25, ['big']],
      ['!=', 3, ['big', 'decimal', 'negative', 'ten', 'tenth', 'text', 'zero']],
      ['>', 1.5, ['big', 'ten', 'three', 'written']],
      ['>=', 1.5, ['big', 'decimal', 'ten', 'three', 'written']],
      ['<', 0.1, ['negative', 'zero']],
      ['<=', 0.1, ['negative', 'tenth', 'zero']],
      ['in', [1.5, 3], ['decimal', 'three', 'written']],
      ['notIn', [1.5, 3], ['big', 'negative', 'ten', 'tenth', 'text', 'zero']],
      ['isEmpty', undefined, ['text']],
    ] as const) {
      const rule = {
        property: 'replicas',
        operator,
        ...(value === undefined ? {} : { value }),
      };
      expect(
        await runFilter(app, world, 'service', and(rule)),
        `${operator} ${String(value)}`,
      ).toEqual(expected);
    }
  });

  it('compares booleans', async () => {
    const filter = await valuesOf('active', { yes: true, no: false, none: undefined });
    expect(await filter(['active', '=', true])).toEqual(['yes']);
    expect(await filter(['active', '=', false])).toEqual(['no']);
    expect(await filter(['active', '!=', true])).toEqual(['no', 'none']);
    expect(await filter(['active', '!=', false])).toEqual(['none', 'yes']);
  });
});

describe('dates (3.4)', () => {
  it('Two offsets, one instant: every operator compares instants', async () => {
    const filter = await valuesOf('releasedAt', {
      before: '2026-12-23T07:59:59.999Z',
      offset: '2026-12-23T10:00:00+02:00',
      utc: '2026-12-23T08:00:00Z',
      // 08:30 UTC: later than the others, and first as a text.
      after: '2026-12-23T03:30:00-05:00',
      none: undefined,
    });
    const at = '2026-12-23T08:00:00Z';
    const later = { from: '2026-12-23T09:00:00+01:00', to: '2026-12-23T08:30:00Z' };
    for (const [operator, value, expected] of [
      ['=', at, ['offset', 'utc']],
      ['=', '2026-12-23T05:00:00-03:00', ['offset', 'utc']],
      ['!=', at, ['after', 'before', 'none']],
      ['>', at, ['after']],
      ['>=', at, ['after', 'offset', 'utc']],
      ['<', at, ['before']],
      ['<=', at, ['before', 'offset', 'utc']],
      ['between', later, ['after', 'offset', 'utc']],
      ['notBetween', later, ['before', 'none']],
      ['between', { from: '2026-12-23T07:00:00Z', to: at }, ['before', 'offset', 'utc']],
    ] as const) {
      expect(
        await filter(['releasedAt', operator, value]),
        `${operator} ${JSON.stringify(value)}`,
      ).toEqual(expected);
    }
  });

  it('A stored value of an older type', async () => {
    const filter = await valuesOf('releasedAt', {
      valid: '2026-12-23T08:00:00Z',
      ...Object.fromEntries(NO_DATES.map((value, index) => [`old-${String(index)}`, value])),
    });
    expect(await filter(['releasedAt', '>', LONG_AGO])).toEqual(['valid']);
    expect(await filter(['releasedAt', '<', FAR_AHEAD])).toEqual(['valid']);
    expect(await filter(['releasedAt', 'isNotEmpty'])).toEqual(['valid']);
  });

  it.each(['$updatedAt', '$createdAt', 'releasedAt', 'status:checkedAt'])(
    'Today in another time zone: %s',
    async (property) => {
      const at = (date: string): EntitySeed => ({
        updatedAt: date,
        createdAt: date,
        spec: { releasedAt: date },
        status: { checkedAt: date },
      });
      const filter = await services({
        late: at('2026-12-23T01:00:00Z'),
        first: at('2026-12-23T03:00:00Z'),
        next: at('2026-12-24T03:00:00Z'),
      });
      const preset = (name: string, operator = 'between') =>
        filter([property, operator, { preset: name }], 'America/Montevideo');
      expect(await preset('today')).toEqual(['first']);
      expect(await preset('yesterday')).toEqual(['late']);
      expect(await preset('tomorrow')).toEqual(['next']);
      expect(await preset('today', 'notBetween')).toEqual(['late', 'next']);
      expect(await filter([property, 'between', { preset: 'today' }])).toEqual(['first', 'late']);
    },
  );
});

describe('lists, objects and emptiness (3.5)', () => {
  it('compares whole items of a list, exactly', async () => {
    const filter = await valuesOf('tags', {
      both: ['go', 'js'],
      longer: ['golang', 'go js'],
      capital: ['Go'],
      empty: [],
      none: undefined,
    });
    expect(await filter(['tags', 'contains', 'go'])).toEqual(['both']);
    expect(await filter(['tags', 'doesNotContains', 'go'])).toEqual([
      'capital',
      'empty',
      'longer',
      'none',
    ]);
    expect(await filter(['tags', 'containsAny', ['js', 'golang', 'rust']])).toEqual([
      'both',
      'longer',
    ]);
  });

  it('compares numbers and booleans in a list with their type', async () => {
    const ports = await valuesOf('ports', { web: [80, 443], other: [8080], text: ['80'] });
    expect(await ports(['ports', 'contains', 80])).toEqual(['web']);
    expect(await ports(['ports', 'containsAny', [443, 8080]])).toEqual(['other', 'web']);
    expect(await ports(['ports', 'doesNotContains', 80])).toEqual(['other', 'text']);
    const flags = await valuesOf('flags', { yes: [true], no: [false], both: [true, false] });
    expect(await flags(['flags', 'contains', false])).toEqual(['both', 'no']);
  });

  it.each([
    ['owner', { none: undefined, null: null, blank: '' }, { text: 'x' }],
    ['tags', { none: undefined, null: null, list: [] }, { item: ['x'], blankItem: [''] }],
    [
      'config',
      { none: undefined, null: null, object: {} },
      { key: { a: 1 }, nullKey: { a: null } },
    ],
    ['replicas', { none: undefined, null: null }, { zero: 0, one: 1 }],
    ['active', { none: undefined, null: null }, { no: false, yes: true }],
    ['releasedAt', { none: undefined, null: null }, { date: '2026-12-23T08:00:00Z' }],
  ])('isEmpty and isNotEmpty of %s', async (property, empty, filled) => {
    const filter = await valuesOf(property, { ...empty, ...filled });
    expect(await filter([property, 'isEmpty'])).toEqual(Object.keys(empty).sort());
    expect(await filter([property, 'isNotEmpty'])).toEqual(Object.keys(filled).sort());
  });
});

describe('status and meta-properties (3.6)', () => {
  it('A property of the observed status, and an entity with no status', async () => {
    const filter = await services({
      ok: { status: { health: 'ok', load: 0.5, alerts: ['disk'] } },
      bad: { status: { health: 'Not OK', load: 2 } },
      empty: { status: {} },
      // The name in `spec` is not the one in `status`.
      none: { spec: { health: 'ok', load: 1, alerts: ['disk'] } },
    });
    for (const [rule, expected] of [
      [['status:health', '=', 'ok'], ['ok']],
      [
        ['status:health', '!=', 'ok'],
        ['bad', 'empty', 'none'],
      ],
      [['status:health', 'in', ['ok']], ['ok']],
      [
        ['status:health', 'notIn', ['ok']],
        ['bad', 'empty', 'none'],
      ],
      [
        ['status:health', 'contains', 'ok'],
        ['bad', 'ok'],
      ],
      [
        ['status:health', 'doesNotContains', 'ok'],
        ['empty', 'none'],
      ],
      [
        ['status:health', 'isEmpty'],
        ['empty', 'none'],
      ],
      [
        ['status:health', 'isNotEmpty'],
        ['bad', 'ok'],
      ],
      [['status:load', '<=', 1], ['ok']],
      [
        ['status:load', '!=', 2],
        ['empty', 'none', 'ok'],
      ],
      [['status:alerts', 'contains', 'disk'], ['ok']],
      [
        ['status:alerts', 'doesNotContains', 'disk'],
        ['bad', 'empty', 'none'],
      ],
    ] satisfies [Rule, string[]][]) {
      expect(await filter(rule), JSON.stringify(rule)).toEqual(expected);
    }
  });

  it('identifier, title, dates and authors', async () => {
    const filter = await services({
      'checkout-API': {
        title: 'Checkout',
        createdBy: 'ana',
        updatedBy: 'bea',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-03-01T00:00:00Z',
      },
      orders: {
        title: 'The orders',
        createdBy: 'Ana',
        updatedBy: 'ana',
        createdAt: '2026-02-01T00:00:00Z',
        updatedAt: '2026-02-01T00:00:00Z',
      },
    });
    const [checkout, orders] = [['checkout-API'], ['orders']];
    for (const [rule, expected] of [
      [['$identifier', '=', 'orders'], orders],
      [['$identifier', '=', 'checkout-api'], []],
      [['$identifier', 'notIn', ['orders']], checkout],
      [['$identifier', 'endsWith', '-api'], checkout],
      [['$title', '=', 'Checkout'], checkout],
      [['$title', 'beginsWith', 'the '], orders],
      [['$title', 'doesNotContains', 'ORDERS'], checkout],
      [['$createdBy', '=', 'ana'], checkout],
      [['$createdBy', '!=', 'ana'], orders],
      [['$updatedBy', 'in', ['ana', 'eva']], orders],
      [['$updatedBy', 'notIn', ['ana', 'eva']], checkout],
      [['$createdAt', '=', '2026-01-01T01:00:00+01:00'], checkout],
      [['$createdAt', '>', '2026-01-01T00:00:00Z'], orders],
      [['$updatedAt', '>', '2026-02-01T00:00:00Z'], checkout],
      [['$updatedAt', '!=', '2026-02-01T00:00:00Z'], checkout],
    ] satisfies [Rule, string[]][]) {
      expect(await filter(rule), JSON.stringify(rule)).toEqual(expected);
    }
  });

  it('$team is the declared relation ownerTeam, and an entity may have none', async () => {
    const filter = await services({
      platform: { relations: { ownerTeam: 'platform' } },
      data: { relations: { ownerTeam: 'data' } },
      observed: { statusRelations: { ownerTeam: 'platform' } },
      other: { relations: { teams: ['platform'] } },
      none: {},
    });
    const without = ['none', 'observed', 'other'];
    for (const [rule, expected] of [
      [['$team', '=', 'platform'], ['platform']],
      [['$team', '=', 'Platform'], []],
      [
        ['$team', '!=', 'platform'],
        ['data', ...without],
      ],
      [['$team', 'in', ['platform', 'missing']], ['platform']],
      [
        ['$team', 'notIn', ['platform', 'missing']],
        ['data', ...without],
      ],
      [['$team', 'isEmpty'], without],
      [
        ['$team', 'isNotEmpty'],
        ['data', 'platform'],
      ],
    ] satisfies [Rule, string[]][]) {
      expect(await filter(rule), JSON.stringify(rule)).toEqual(expected);
    }
  });
});
