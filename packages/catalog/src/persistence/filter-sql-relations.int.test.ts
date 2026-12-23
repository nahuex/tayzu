/**
 * Relation rules, the plan, tenant isolation and the caller in `./filter-sql.js`
 * (005 tasks 4.1 to 4.5 and 5.4; design D3, D4 and D6). The API is in the header
 * of `filter-sql.int.test.ts`.
 *
 * `relatedTo` selects by the entity it names: `upstream` gives the ones that
 * entity points at, `downstream` the ones that point at it.
 *
 * `authorizationFilter` is the Cerbos plan as SQL over `catalog_entity`, as
 * `ENTITY_PLAN_MAPPER` of `service/entities.ts` renders it. A run with a plan
 * also applies it to the results, as the page does.
 */
import { randomUUID } from 'node:crypto';

import { runMigrations } from '@tayzu/db';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
  randomTenantId,
  type TestDb,
} from '../service/__fixtures__/blueprint-test-helpers.js';
import {
  and,
  nodesOf,
  or,
  render,
  runFilter,
  select,
  worstPlan,
  type PlanNode,
} from './__fixtures__/filter-sql-helpers.js';
import {
  seedCatalog,
  type CatalogSeed,
  type EntitySeed,
  type World,
} from './__fixtures__/filter-seed.js';
import type { FilterCaller } from './filter-sql.js';
import { catalogEntity } from './schema.js';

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

const relation = (name: string, operator: string, value?: unknown) => ({
  relation: name,
  operator,
  ...(value === undefined ? {} : { value }),
});
const relatedTo = (blueprint: string, value: unknown, rest: object = {}) => ({
  operator: 'relatedTo',
  blueprint,
  value,
  ...rest,
});
const path = (steps: unknown[], value: unknown, fromBlueprint?: string) => ({
  property: { path: steps, ...(fromBlueprint === undefined ? {} : { fromBlueprint }) },
  operator: 'matchAny',
  value,
});
const hops = (name: string, maxHops: number) => ({ relation: name, maxHops });
const upstream = { direction: 'upstream' };
const downstream = { direction: 'downstream' };

describe('without a plan', () => {
  let world: World;
  const filter = (blueprint: string, rule: unknown) => runFilter(app, world, blueprint, and(rule));

  beforeAll(async () => {
    world = await seedCatalog(owner, {
      domain: { retail: {}, bank: {} },
      system: {
        payments: { relations: { domain: 'retail' } },
        orders: { relations: { domain: 'bank' } },
        lonely: {},
      },
      service: {
        one: { relations: { system: 'payments' } },
        two: { relations: { system: 'orders' } },
        many: { relations: { uses: ['payments', 'orders'] } },
        needs: { relations: { runtime: 'payments' } },
        none: {},
        observed: { statusRelations: { system: 'payments', uses: ['payments'] } },
        // A service with the identifier of a system, and one that points at it.
        payments: {},
        dep: { relations: { dependsOn: ['payments'] } },
        // s1 -> s2 -> s3 -> s4, and only s3 has a system.
        s1: { relations: { dependsOn: ['s2'] } },
        s2: { relations: { dependsOn: ['s3'] } },
        s3: { relations: { dependsOn: ['s4'], system: 'lonely' } },
        s4: {},
      },
      deployment: {
        'on-one': { relations: { service: 'one' } },
        'on-two': { relations: { service: 'two' } },
        'on-many': { relations: { service: 'many' } },
        'on-observed': { relations: { service: 'observed' } },
        'on-nothing': {},
        'observed-on-one': { statusRelations: { service: 'one' } },
        'on-s1': { relations: { service: 's1' } },
        'on-s2': { relations: { service: 's2' } },
        'on-s3': { relations: { service: 's3' } },
      },
      squad: {
        a: { relations: { parent: 'd' } },
        b: { relations: { parent: 'a' } },
        c: { relations: { parent: 'b' } },
        d: { relations: { parent: 'c' } },
        alone: {},
        observed: { statusRelations: { parent: 'a' } },
      },
    });
  });

  const everyone = [
    'dep',
    'many',
    'needs',
    'none',
    'observed',
    'one',
    'payments',
    's1',
    's2',
    's3',
    's4',
    'two',
  ];
  const except = (...names: string[]) => everyone.filter((name) => !names.includes(name));

  describe('relation (4.1)', () => {
    it.each([
      ['system', '=', 'payments', ['one']],
      ['system', '!=', 'payments', except('one')],
      ['system', 'in', ['payments', 'orders', 'missing'], ['one', 'two']],
      ['system', 'notIn', ['payments', 'orders', 'missing'], except('one', 'two')],
      ['system', 'isEmpty', undefined, except('one', 's3', 'two')],
      ['system', 'isNotEmpty', undefined, ['one', 's3', 'two']],
      ['system', '=', 'Payments', []],
      ['system', '=', 'missing', []],
      ['system', '!=', 'missing', everyone],
      ['system', 'notIn', ['missing'], everyone],
      ['runtime', '=', 'payments', ['needs']],
    ])('%s %s %j', async (name, operator, value, expected) => {
      expect(await filter('service', relation(name, operator, value))).toEqual(expected);
    });

    it('a relation with many targets: one is enough, and a negative needs none', async () => {
      const uses = (operator: string, value?: unknown) =>
        filter('service', relation('uses', operator, value));
      expect(await uses('=', 'payments')).toEqual(['many']);
      expect(await uses('=', 'orders')).toEqual(['many']);
      expect(await uses('in', ['orders', 'missing'])).toEqual(['many']);
      expect(await uses('!=', 'payments')).toEqual(except('many'));
      expect(await uses('notIn', ['orders', 'missing'])).toEqual(except('many'));
      expect(await uses('isEmpty')).toEqual(except('many'));
      expect(await uses('isNotEmpty')).toEqual(['many']);
    });
  });

  describe('relatedTo (4.2)', () => {
    it.each([
      ['no direction', {}, ['many', 'needs', 'one']],
      ['downstream: the ones that point at it', downstream, ['many', 'needs', 'one']],
      ['upstream: it points at no service', upstream, []],
      ['required', { required: true }, ['needs']],
      ['optional', { required: false }, ['many', 'one']],
      ['required and downstream', { ...downstream, required: true }, ['needs']],
      ['required and upstream', { ...upstream, required: true }, []],
    ])('services by a system, %s', async (_name, rest, expected) => {
      expect(await filter('service', relatedTo('system', 'payments', rest))).toEqual(expected);
    });

    it.each([
      ['no direction', {}, ['payments']],
      ['upstream: the ones it points at', upstream, ['payments']],
      ['downstream: no system points at it', downstream, []],
      ['required', { required: true }, ['payments']],
      ['optional', { required: false }, []],
    ])('systems by a service, %s', async (_name, rest, expected) => {
      expect(await filter('system', relatedTo('service', 'needs', rest))).toEqual(expected);
    });

    it('both directions of one blueprint, one relation away', async () => {
      expect(await filter('service', relatedTo('service', 's2'))).toEqual(['s1', 's3']);
      expect(await filter('service', relatedTo('service', 's2', upstream))).toEqual(['s3']);
      expect(await filter('service', relatedTo('service', 's2', downstream))).toEqual(['s1']);
    });

    it('a list of values, a missing one, and an observed relation', async () => {
      expect(await filter('service', relatedTo('system', ['orders', 'lonely']))).toEqual([
        'many',
        's3',
        'two',
      ]);
      expect(await filter('service', relatedTo('system', 'missing'))).toEqual([]);
      expect(await filter('system', relatedTo('service', 'observed'))).toEqual([]);
    });
  });

  describe('matchAny (4.3)', () => {
    it('Along a path', async () => {
      const steps = ['service', 'system'];
      expect(await filter('deployment', path(steps, 'payments'))).toEqual(['on-one']);
      expect(await filter('deployment', path(steps, ['payments', 'orders', 'missing']))).toEqual([
        'on-one',
        'on-two',
      ]);
      expect(await filter('deployment', path(steps, 'missing'))).toEqual([]);
      // The identifier of a step in the middle is not the end of the path.
      expect(await filter('deployment', path(steps, 'one'))).toEqual([]);
      expect(await filter('deployment', path([...steps, 'domain'], 'retail'))).toEqual(['on-one']);
      expect(await filter('deployment', path(['service'], 'one'))).toEqual(['on-one']);
    });

    it('through a relation with many targets', async () => {
      const steps = ['service', 'uses', 'domain'];
      expect(await filter('deployment', path(steps, 'retail'))).toEqual(['on-many']);
      expect(await filter('deployment', path(steps, 'bank'))).toEqual(['on-many']);
    });

    it('fromBlueprint: the path starts there and leads to the results', async () => {
      const from = (blueprint: string, steps: unknown[], value: unknown) =>
        filter(blueprint, path(steps, value, 'deployment'));
      expect(await from('service', ['service'], 'on-one')).toEqual(['one']);
      expect(await from('system', ['service', 'system'], 'on-one')).toEqual(['payments']);
      expect(await from('system', ['service', 'system'], ['on-one', 'on-two'])).toEqual([
        'orders',
        'payments',
      ]);
      expect(await from('system', ['service', 'uses'], 'on-many')).toEqual(['orders', 'payments']);
      expect(await from('domain', ['service', 'system', 'domain'], 'on-one')).toEqual(['retail']);
      expect(await from('system', ['service', 'system'], 'missing')).toEqual([]);
      expect(await from('system', ['service', 'system'], 'on-observed')).toEqual([]);
      expect(await from('service', ['service'], 'observed-on-one')).toEqual([]);
    });
  });

  describe('maxHops (4.4)', () => {
    it.each([
      [1, ['b']],
      [2, ['b', 'c']],
      [3, ['b', 'c', 'd']],
      // Four hops go round: `a` reaches itself, as four plain steps do.
      [4, ['a', 'b', 'c', 'd']],
      [15, ['a', 'b', 'c', 'd']],
    ])('Descendants with a limit and a cycle: %i hops', async (maxHops, expected) => {
      expect(await filter('squad', path([hops('parent', maxHops)], 'a'))).toEqual(expected);
    });

    it('plain steps are an exact number of hops', async () => {
      const parents = (count: number) => Array<string>(count).fill('parent');
      expect(await filter('squad', path(parents(2), 'a'))).toEqual(['c']);
      expect(await filter('squad', path(parents(4), 'a'))).toEqual(['a']);
    });

    it('ancestors, with fromBlueprint', async () => {
      const ancestors = (maxHops: number) =>
        filter('squad', path([hops('parent', maxHops)], 'a', 'squad'));
      expect(await ancestors(1)).toEqual(['d']);
      expect(await ancestors(2)).toEqual(['c', 'd']);
      expect(await ancestors(15)).toEqual(['a', 'b', 'c', 'd']);
    });

    it('in the middle of a path, one hop at least', async () => {
      const through = (maxHops: number) =>
        filter('deployment', path(['service', hops('dependsOn', maxHops), 'system'], 'lonely'));
      expect(await through(1)).toEqual(['on-s2']);
      expect(await through(2)).toEqual(['on-s1', 'on-s2']);
      expect(await through(12)).toEqual(['on-s1', 'on-s2']);
      expect(
        await filter(
          'system',
          path(['service', hops('dependsOn', 5), 'system'], 'on-s1', 'deployment'),
        ),
      ).toEqual(['lonely']);
    });
  });

  it('every kind of rule inside groups', async () => {
    expect(
      await runFilter(
        app,
        world,
        'service',
        and(
          or(
            relation('system', '=', 'payments'),
            relatedTo('system', 'orders'),
            path(['system', 'domain'], 'bank'),
          ),
          relation('uses', 'isEmpty'),
        ),
      ),
    ).toEqual(['one', 'two']);
  });
});

it('a dense graph: 30 entities related to each other, 15 hops, under a second', async () => {
  const names = Array.from({ length: 30 }, (_item, index) => `s${String(index)}`);
  const world = await seedCatalog(owner, {
    service: {
      ...Object.fromEntries(
        names.map((name) => [
          name,
          { relations: { dependsOn: names.filter((other) => other !== name) } },
        ]),
      ),
      alone: {},
    },
  });
  for (const from of [undefined, 'service']) {
    const start = performance.now();
    const found = await runFilter(
      app,
      world,
      'service',
      and(path([hops('dependsOn', 15)], 's0', from)),
    );
    // Two queries: the filter, and the check that it is never null.
    expect(performance.now() - start).toBeLessThan(1000);
    expect(found).toEqual([...names].sort());
  }
});

/**
 * The entities a relation rule starts from, and each step of a path, are read
 * once, whatever plan PostgreSQL chooses. The last step is free: it is the one
 * that meets the results, and may run once for each of them.
 */
describe('the start and each step are read once, with the worst plan', () => {
  let world: World;

  beforeAll(async () => {
    // Four of each, so that a step has several rows to repeat the one before it for.
    const four = (name: string, relations: (index: number) => EntitySeed['relations']) =>
      Object.fromEntries(
        [0, 1, 2, 3].map((index) => [`${name}-${String(index)}`, { relations: relations(index) }]),
      );
    world = await seedCatalog(owner, {
      domain: four('dom', () => ({})),
      system: four('sys', (index) => ({ domain: `dom-${String(index)}` })),
      service: four('svc', (index) => ({
        system: `sys-${String(index)}`,
        dependsOn: [0, 1, 2, 3].filter((other) => other !== index).map((id) => `svc-${String(id)}`),
      })),
      deployment: four('dep', (index) => ({ service: `svc-${String(index)}` })),
    });
  });

  /** The conditions of one node name it: the values of a filter are constants in its plan. */
  const names = (node: PlanNode, value: string) =>
    JSON.stringify({ ...node, Plans: [] }).includes(value);

  const reads = (plan: PlanNode, wanted: (node: PlanNode) => boolean) =>
    nodesOf(plan)
      .filter((node) => node['Relation Name'] !== undefined && wanted(node))
      .map((node) => node['Actual Loops']);

  /** What a node runs itself, without the InitPlans, which run apart. */
  const ownNodes = (node: PlanNode): PlanNode[] => [
    node,
    ...(node.Plans ?? [])
      .filter((child) => child['Parent Relationship'] !== 'InitPlan')
      .flatMap(ownNodes),
  ];

  /** The times a step ran: the top nodes that read its relation and none of a later step. */
  function runsOf(node: PlanNode, step: string, later: string[]): number[] {
    const own = ownNodes(node);
    const has = (name: string) => own.some((item) => names(item, `'${name}'`));
    if (has(step) && !later.some(has)) return [node['Actual Loops']];
    return (node.Plans ?? []).flatMap((child) => runsOf(child, step, later));
  }

  function expectOnce(loops: number[], what: string): void {
    expect(loops.length, `the plan does not read ${what}`).toBeGreaterThan(0);
    expect(new Set(loops), `times it reads ${what}`).toEqual(new Set([1]));
  }

  const deep = hops('dependsOn', 3);

  /** The rule, the entity it starts from, and the relations of its path in the order it walks them. */
  it.each<[string, string, object, string, string[]]>([
    [
      'a path of two steps with fromBlueprint',
      'system',
      path(['service', 'system'], 'dep-0', 'deployment'),
      'dep-0',
      ['service', 'system'],
    ],
    [
      'a path of three steps with fromBlueprint',
      'domain',
      path(['service', 'system', 'domain'], 'dep-0', 'deployment'),
      'dep-0',
      ['service', 'system', 'domain'],
    ],
    [
      'maxHops in the middle of a path with fromBlueprint',
      'system',
      path(['service', deep, 'system'], 'dep-0', 'deployment'),
      'dep-0',
      ['service', 'dependsOn', 'system'],
    ],
    [
      'maxHops alone with fromBlueprint',
      'service',
      path([deep], 'svc-0', 'service'),
      'svc-0',
      ['dependsOn'],
    ],
    ['relatedTo downstream', 'service', relatedTo('system', 'sys-0', downstream), 'sys-0', []],
    ['relatedTo upstream', 'system', relatedTo('service', 'svc-0', upstream), 'svc-0', []],
    [
      'a path without fromBlueprint',
      'deployment',
      path(['service', 'system', 'domain'], 'dom-0'),
      'dom-0',
      ['domain', 'system', 'service'],
    ],
    ['a relation', 'service', relation('system', '=', 'sys-0'), 'sys-0', []],
  ])('%s', async (_name, blueprint, rule, start, steps) => {
    const plan = await worstPlan(app, world, blueprint, and(rule));
    expectOnce(
      reads(plan, (node) => names(node, start)),
      'the entities it starts from',
    );
    // The start of these rules is the only thing that reads a blueprint.
    if ('blueprint' in rule || JSON.stringify(rule).includes('fromBlueprint')) {
      expectOnce(
        reads(plan, (node) => node['Relation Name'] === 'catalog_blueprint'),
        'the blueprint it starts from',
      );
    }
    for (const [index, step] of steps.slice(0, -1).entries()) {
      expectOnce(runsOf(plan, step, steps.slice(index + 1)), `the step ${step}`);
    }
  });
});

it('every name and value of a relation rule is a parameter', async () => {
  const world = await seedCatalog(owner, { markerBlueprint: { markerEntity: {} } });
  const me = { context: 'user', property: '$identifier' };
  const caller = {
    actorId: 'markerActor',
    userIdentifier: 'markerUser@example.com',
    teams: ['markerTeam'],
  };
  // Two filters, because one takes five relation rules at most, `$team` included.
  // `selecting` is the rule that selects the entity.
  const selecting = relation('markerRelation', '!=', 'markerTarget');
  const filters = [
    or(
      selecting,
      relation('markerLead', '=', me),
      path([hops('markerRelation', 3), 'markerRelation'], 'markerTarget'),
      path(['markerRelation'], 'markerTarget', 'markerBlueprint'),
    ),
    or(
      selecting,
      relatedTo('markerBlueprint', ['markerTarget'], { required: false }),
      { property: '$createdBy', operator: '=', value: me },
      { property: '$team', operator: 'in', value: { ...me, context: 'userTeams' } },
    ),
  ];
  const bound: string[] = [];
  for (const filter of filters) {
    const { sql: text, params } = render(world, 'markerBlueprint', filter, { caller });
    expect(text).not.toMatch(/marker/i);
    expect(text).not.toContain(world.tenantId);
    expect(JSON.stringify(params)).toContain(world.tenantId);
    bound.push(JSON.stringify(params));
    expect(await runFilter(app, world, 'markerBlueprint', filter, { caller })).toEqual([
      'markerEntity',
    ]);
  }
  for (const name of ['markerRelation', 'markerLead', 'markerBlueprint']) {
    expect(bound.join()).toContain(name);
  }
});

/** As `ENTITY_PLAN_MAPPER` renders a condition on `createdBy` and one on `ownerTeam`. */
const PLANS: [string, SQL][] = [
  ['createdBy', sql`${catalogEntity.createdById} = ${'alice'}`],
  [
    'ownerTeam',
    sql`(
      select t.identifier
      from catalog_entity_relation r
      join catalog_relation_definition d
        on d.tenant_id = r.tenant_id and d.id = r.relation_definition_id
      join catalog_entity t on t.tenant_id = r.tenant_id and t.id = r.target_entity_id
      where r.tenant_id = ${catalogEntity.tenantId} and r.source_entity_id = ${catalogEntity.id}
        and r.scope = 'spec' and d.identifier = 'ownerTeam'
      order by r.position
      limit 1
    ) = any(${sql.param(['platform'])}::text[])`,
  ],
];

describe.each(PLANS)('the plan at every step, on %s (4.5)', (_name, plan) => {
  let world: World;
  const filter = (blueprint: string, rule: unknown) =>
    runFilter(app, world, blueprint, and(rule), { plan });

  /** Both plans allow `open`, and neither allows `hidden` nor `orphan`, which has no team. */
  const entity = (createdBy: string, team: string | undefined, relations: object): EntitySeed => ({
    createdBy,
    relations: { ...(team === undefined ? {} : { ownerTeam: team }), ...relations },
  });
  const open = (relations: object = {}) => entity('alice', 'platform', relations);
  const hidden = (relations: object = {}) => entity('mallory', 'data', relations);
  const orphan = (relations: object = {}) => entity('mallory', undefined, relations);

  beforeAll(async () => {
    world = await seedCatalog(owner, {
      _team: { platform: {}, data: {} },
      system: { 'sys-a': open(), 'sys-b': open(), 'sys-c': open(), 'sys-hidden': hidden() },
      service: {
        'svc-open': open({ system: 'sys-a' }),
        'svc-hidden': hidden({ system: 'sys-b' }),
        'svc-orphan': orphan({ system: 'sys-c' }),
        'svc-last': open({ system: 'sys-hidden' }),
        'svc-free': open(),
      },
      deployment: {
        'dep-open': open({ service: 'svc-open' }),
        'dep-middle': open({ service: 'svc-hidden' }),
        'dep-orphan': open({ service: 'svc-orphan' }),
        'dep-last': open({ service: 'svc-last' }),
        'dep-hidden': hidden({ service: 'svc-open' }),
      },
      // q1 -> q2 (hidden) -> q3 -> q4
      squad: {
        q1: open({ parent: 'q2' }),
        q2: hidden({ parent: 'q3' }),
        q3: open({ parent: 'q4' }),
        q4: open(),
      },
    });
  });

  it('Through a hidden entity: a path', async () => {
    const reach = (system: string) => filter('deployment', path(['service', 'system'], system));
    expect(await reach('sys-a')).toEqual(['dep-open']);
    expect(await reach('missing')).toEqual([]);
    expect(await reach('sys-b')).toEqual([]);
    expect(await reach('sys-c')).toEqual([]);
    // Without the plan the hidden step counts, so the plan is what removes it.
    const rule = and(path(['service', 'system'], ['sys-b', 'sys-c']));
    expect(await runFilter(app, world, 'deployment', rule)).toEqual(['dep-middle', 'dep-orphan']);
  });

  it('Through a hidden entity: a path from another blueprint, and a hidden start', async () => {
    const from = (deployment: string) =>
      filter('system', path(['service', 'system'], deployment, 'deployment'));
    expect(await from('dep-open')).toEqual(['sys-a']);
    expect(await from('missing')).toEqual([]);
    expect(await from('dep-middle')).toEqual([]);
    expect(await from('dep-orphan')).toEqual([]);
    expect(await from('dep-hidden')).toEqual([]);
    expect(await filter('service', path(['service'], 'dep-hidden', 'deployment'))).toEqual([]);
  });

  it('Through a hidden entity: maxHops', async () => {
    const walk = [hops('parent', 15)];
    expect(await filter('squad', path(walk, 'q4'))).toEqual(['q3']);
    expect(await filter('squad', path(walk, 'q3'))).toEqual([]);
    expect(await filter('squad', path(walk, 'q3', 'squad'))).toEqual(['q4']);
    expect(await filter('squad', path(walk, 'q1', 'squad'))).toEqual([]);
    expect(await filter('squad', path(walk, 'q2', 'squad'))).toEqual([]);
    expect(await runFilter(app, world, 'squad', and(path(walk, 'q4')))).toEqual(['q1', 'q2', 'q3']);
  });

  it('Only the declaring entity is hidden: relatedTo', async () => {
    for (const direction of [{}, upstream, { required: false }]) {
      const systems = (service: string) =>
        filter('system', relatedTo('service', service, direction));
      expect(await systems('svc-open')).toEqual(['sys-a']);
      expect(await systems('missing')).toEqual([]);
      expect(await systems('svc-hidden')).toEqual([]);
      expect(await systems('svc-orphan')).toEqual([]);
    }
  });

  it('a hidden target is the identifier that the declaring entity shows', async () => {
    expect(await filter('service', relation('system', '=', 'sys-hidden'))).toEqual(['svc-last']);
    expect(await filter('service', relatedTo('system', 'sys-hidden'))).toEqual(['svc-last']);
    expect(await filter('deployment', path(['service'], 'svc-hidden'))).toEqual(['dep-middle']);
    expect(await filter('deployment', path(['service', 'system'], 'sys-hidden'))).toEqual([
      'dep-last',
    ]);
    expect(await filter('squad', path([hops('parent', 15)], 'q2'))).toEqual(['q1']);
  });

  it('a hidden result that declares the relation, with the negative operators', async () => {
    const services = ['svc-free', 'svc-last', 'svc-open'];
    // Only `svc-hidden` points at `sys-b`: the same answers as for a missing system.
    for (const system of ['sys-b', 'missing']) {
      expect(await filter('service', relation('system', '=', system))).toEqual([]);
      expect(await filter('service', relation('system', 'in', [system]))).toEqual([]);
      expect(await filter('service', relatedTo('system', system))).toEqual([]);
      expect(await filter('service', relation('system', '!=', system))).toEqual(services);
      expect(await filter('service', relation('system', 'notIn', [system]))).toEqual(services);
    }
    expect(await filter('service', relation('system', 'isEmpty'))).toEqual(['svc-free']);
    expect(await filter('service', relation('system', '!=', 'sys-hidden'))).toEqual([
      'svc-free',
      'svc-open',
    ]);
  });
});

const ME: FilterCaller = {
  actorId: 'actor-a',
  userIdentifier: 'a@example.com',
  teams: ['platform'],
};
const me = { context: 'user', property: '$identifier' };
const myTeams = { context: 'userTeams', property: '$identifier' };

describe('tenant isolation (D3, D6)', () => {
  const full: CatalogSeed = {
    _team: { platform: {} },
    _user: { 'a@example.com': {} },
    system: { payments: {} },
    service: {
      checkout: {
        relations: { system: 'payments', ownerTeam: 'platform', lead: 'a@example.com' },
      },
    },
    deployment: { web: { relations: { service: 'checkout' } } },
    squad: { a: {}, b: { relations: { parent: 'a' } }, c: { relations: { parent: 'b' } } },
  };
  /** Kind of rule, blueprint, rule, and what it selects in the full tenant. */
  const RULES: [string, string, object, string[]][] = [
    ['relation', 'service', relation('system', '=', 'payments'), ['checkout']],
    ['relation, not empty', 'service', relation('system', 'isNotEmpty'), ['checkout']],
    ['relation, me', 'service', relation('lead', '=', me), ['checkout']],
    ['$team', 'service', { property: '$team', operator: '=', value: 'platform' }, ['checkout']],
    ['$team, mine', 'service', { property: '$team', operator: 'in', value: myTeams }, ['checkout']],
    ['downstream', 'service', relatedTo('system', 'payments', { required: false }), ['checkout']],
    ['upstream', 'system', relatedTo('service', 'checkout', { required: false }), ['payments']],
    ['path', 'deployment', path(['service', 'system'], 'payments'), ['web']],
    ['path from', 'system', path(['service', 'system'], 'web', 'deployment'), ['payments']],
    ['hops', 'squad', path([hops('parent', 5)], 'a'), ['b', 'c']],
    ['hops from', 'squad', path([hops('parent', 5)], 'c', 'squad'), ['a', 'b']],
  ];
  let here: World;
  let there: World;

  beforeAll(async () => {
    // The same identifiers here, with no relation and no `payments`.
    here = await seedCatalog(owner, {
      _team: { platform: {} },
      _user: { 'a@example.com': {} },
      system: { orders: {} },
      service: { checkout: {} },
      deployment: { web: {} },
      squad: { a: {}, b: {}, c: {} },
    });
    there = await seedCatalog(owner, full);
  });

  it.each(RULES)('An entity of another tenant: %s', async (_kind, blueprint, rule, expected) => {
    for (const pool of [app, owner]) {
      const run = (world: World) => runFilter(pool, world, blueprint, and(rule), { caller: ME });
      expect(await run(there)).toEqual(expected);
      expect(await run(here)).toEqual([]);
    }
  });

  it('An entity of another tenant: a negative rule answers as for a missing one', async () => {
    for (const pool of [app, owner]) {
      for (const system of ['payments', 'missing']) {
        for (const rule of [
          relation('system', '!=', system),
          relation('system', 'notIn', [system]),
        ]) {
          expect(await runFilter(pool, here, 'service', and(rule))).toEqual(['checkout']);
        }
      }
    }
  });

  /**
   * The foreign keys keep an edge inside its tenant, so real rows cannot show a
   * missing `tenant_id` filter. This works on temporary copies of the tables,
   * which have no foreign key and no row-level security and hide the real ones
   * until the rollback. `change` gives some of their rows to another tenant.
   */
  async function withCopies(
    world: World,
    change: SQL | undefined,
    run: (db: Parameters<typeof select>[0]) => Promise<void>,
  ): Promise<void> {
    const client = await owner.$client.connect();
    try {
      await client.query('begin');
      const db = drizzle(client);
      for (const name of [
        'catalog_blueprint',
        'catalog_relation_definition',
        'catalog_entity',
        'catalog_entity_relation',
      ]) {
        const table = sql.identifier(name);
        await db.execute(sql`create temp table ${table} (like public.${table}) on commit drop`);
        await db.execute(
          sql`insert into pg_temp.${table} select * from public.${table} where tenant_id = ${world.tenantId}`,
        );
      }
      if (change !== undefined) expect((await db.execute(change)).rowCount).toBeGreaterThan(0);
      await run(db);
    } finally {
      await client.query('rollback');
      client.release();
    }
  }

  const other = randomTenantId();
  const edgesOf = (blueprint: string, identifier: string) => () =>
    sql`update pg_temp.catalog_entity_relation set tenant_id = ${other}
        where source_entity_id = ${there.entityId(blueprint, identifier)}`;
  const entityRow = (blueprint: string, identifier: string) => () =>
    sql`update pg_temp.catalog_entity set tenant_id = ${other}
        where id = ${there.entityId(blueprint, identifier)}`;
  const blueprintRow = (identifier: string) => () =>
    sql`update pg_temp.catalog_blueprint set tenant_id = ${other}
        where id = ${there.blueprintId(identifier)}`;
  const everyDefinition = () =>
    sql`update pg_temp.catalog_relation_definition set tenant_id = ${other}`;

  const every = Object.fromEntries(RULES.map(([kind]) => [kind, [] as string[]]));
  const none = (...kinds: string[]) =>
    Object.fromEntries(kinds.map((kind) => [kind, [] as string[]]));

  /** What is of another tenant, and what the rules that read it select then. */
  it.each<[string, () => SQL, Record<string, string[]>]>([
    ['the definitions', everyDefinition, every],
    [
      'the relations of the service',
      edgesOf('service', 'checkout'),
      none(
        ...['relation', 'relation, not empty', 'relation, me', '$team', '$team, mine'],
        ...['downstream', 'upstream', 'path', 'path from'],
      ),
    ],
    ['the relations of the deployment', edgesOf('deployment', 'web'), none('path', 'path from')],
    ['the last relation of a walk', edgesOf('squad', 'b'), { hops: [], 'hops from': ['b'] }],
    ['the first relation of a walk', edgesOf('squad', 'c'), { hops: ['b'], 'hops from': [] }],
    ['the target', entityRow('system', 'payments'), none('relation', 'downstream', 'path')],
    ['the team', entityRow('_team', 'platform'), none('$team', '$team, mine')],
    ['the user', entityRow('_user', 'a@example.com'), none('relation, me')],
    [
      'the entity in the middle',
      entityRow('service', 'checkout'),
      none('upstream', 'path', 'path from'),
    ],
    ['the start of a path', entityRow('deployment', 'web'), none('path from')],
    ['the middle of a walk', entityRow('squad', 'b'), none('hops', 'hops from')],
    ['the end of a walk', entityRow('squad', 'a'), none('hops')],
    ['the blueprint named by downstream', blueprintRow('system'), none('downstream')],
    ['the blueprint named by upstream', blueprintRow('service'), none('upstream')],
    ['the blueprint a path starts from', blueprintRow('deployment'), none('path from')],
  ])('every table is filtered by tenant: %s', async (_name, change, expected) => {
    const rules = RULES.filter(([kind]) => kind in expected);
    expect(rules).toHaveLength(Object.keys(expected).length);
    await withCopies(there, undefined, async (db) => {
      for (const [kind, blueprint, rule, full] of rules) {
        expect(await select(db, there, blueprint, and(rule), { caller: ME }), kind).toEqual(full);
      }
    });
    await withCopies(there, change(), async (db) => {
      for (const [kind, blueprint, rule] of rules) {
        expect(await select(db, there, blueprint, and(rule), { caller: ME }), kind).toEqual(
          expected[kind],
        );
      }
    });
  });
});

describe('the caller (5.4)', () => {
  let world: World;
  const filter = (rule: unknown, caller: FilterCaller) =>
    runFilter(app, world, 'service', and(rule), { caller });
  const property = (name: string, operator: string, value: unknown) => ({
    property: name,
    operator,
    value,
  });

  beforeAll(async () => {
    world = await seedCatalog(owner, {
      _team: { platform: {}, data: {} },
      _user: {
        'a@example.com': { relations: { memberOf: 'platform' } },
        'b@example.com': { relations: { memberOf: 'data' } },
      },
      service: {
        mine: {
          createdBy: 'actor-a',
          updatedBy: 'actor-b',
          relations: {
            ownerTeam: 'platform',
            lead: 'a@example.com',
            reviewers: ['b@example.com', 'a@example.com'],
            teams: ['data', 'platform'],
          },
        },
        theirs: {
          createdBy: 'actor-b',
          updatedBy: 'actor-a',
          relations: {
            ownerTeam: 'data',
            lead: 'b@example.com',
            teams: ['data'],
            dependsOn: ['mine'],
          },
        },
        // The actor's id and the user's identifier are not the same thing.
        nobodys: { createdBy: 'a@example.com', updatedBy: 'a@example.com' },
      },
    });
  });

  it('The services of my teams', async () => {
    for (const value of [myTeams, ['My Teams']]) {
      expect(await filter(property('$team', 'in', value), ME)).toEqual(['mine']);
      expect(await filter(property('$team', 'notIn', value), ME)).toEqual(['nobodys', 'theirs']);
    }
    const both = { ...ME, teams: ['data', 'platform'] };
    expect(await filter(property('$team', 'in', myTeams), both)).toEqual(['mine', 'theirs']);
  });

  it('Created by me', async () => {
    expect(await filter(property('$createdBy', '=', me), ME)).toEqual(['mine']);
    expect(await filter(property('$createdBy', '!=', me), ME)).toEqual(['nobodys', 'theirs']);
    expect(await filter(property('$updatedBy', '=', me), ME)).toEqual(['theirs']);
    expect(await filter(property('$updatedBy', '!=', me), ME)).toEqual(['mine', 'nobodys']);
  });

  it('relation rules that end in the caller or in their teams', async () => {
    for (const [rule, expected] of [
      [relation('lead', '=', me), ['mine']],
      [relation('lead', '!=', me), ['nobodys', 'theirs']],
      [relation('reviewers', '=', me), ['mine']],
      [relation('teams', 'in', myTeams), ['mine']],
      [relation('teams', 'notIn', myTeams), ['nobodys', 'theirs']],
      [relatedTo('_user', me), ['mine']],
      [relatedTo('_team', myTeams), ['mine']],
      [path(['dependsOn', 'lead'], me), ['theirs']],
      [path(['lead', 'memberOf'], myTeams), ['mine']],
    ] satisfies [object, string[]][]) {
      expect(await filter(rule, ME), JSON.stringify(rule)).toEqual(expected);
    }
  });

  const ABOUT_THE_CALLER = [
    property('$team', 'in', myTeams),
    property('$team', 'notIn', myTeams),
    property('$createdBy', '=', me),
    property('$createdBy', '!=', me),
    property('$updatedBy', '=', me),
    property('$updatedBy', '!=', me),
    relation('lead', '=', me),
    relation('lead', '!=', me),
    relation('teams', 'in', myTeams),
    relation('teams', 'notIn', myTeams),
    relatedTo('_user', me),
    relatedTo('_team', myTeams),
    path(['dependsOn', 'lead'], me),
    path(['lead', 'memberOf'], myTeams),
  ];

  it.each(ABOUT_THE_CALLER.map((rule) => [JSON.stringify(rule), rule] as const))(
    'A machine asks for its own: %s',
    async (_name, rule) => {
      const others = property('$createdBy', '=', 'actor-b');
      for (const teams of [['platform'], []]) {
        const machine = { actorId: 'actor-a', teams };
        expect(await filter(rule, machine)).toEqual([]);
        // Only that rule is false, not the filter around it.
        expect(await filter(or(rule, others), machine)).toEqual(['theirs']);
      }
    },
  );

  it('a person of no team: in matches nothing, and notIn everything', async () => {
    const alone = { ...ME, teams: [] };
    for (const rule of [
      property('$team', 'in', myTeams),
      relation('teams', 'in', myTeams),
      relatedTo('_team', myTeams),
      path(['lead', 'memberOf'], myTeams),
    ]) {
      expect(await filter(rule, alone), JSON.stringify(rule)).toEqual([]);
    }
    for (const rule of [property('$team', 'notIn', myTeams), relation('teams', 'notIn', myTeams)]) {
      expect(await filter(rule, alone), JSON.stringify(rule)).toEqual([
        'mine',
        'nobodys',
        'theirs',
      ]);
    }
  });

  it('a caller nobody knows gets the answer of a missing entity', async () => {
    const stranger = { actorId: randomUUID(), userIdentifier: 'z@example.com', teams: ['missing'] };
    for (const rule of [
      property('$createdBy', '=', me),
      relation('lead', '=', me),
      property('$team', 'in', myTeams),
    ]) {
      expect(await filter(rule, stranger), JSON.stringify(rule)).toEqual([]);
    }
  });
});
