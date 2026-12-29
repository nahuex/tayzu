/**
 * Task 2.2 of 011-catalog-advanced-properties (design D2, D5): what the three
 * lists of a blueprint point at, in it and in the others.
 *
 * Of a resolved property, only `kind`, `restricted` and `property` are checked.
 */
import { describe, expect, it } from 'vitest';

import { parseBlueprintDefinition } from './blueprint-definition.js';
import { parseComputedDefinitions } from './computed-definition.js';
import { computedProblems, resolveComputed, type ComputedBlueprint } from './computed-resolve.js';
import { defaultCatalogLimits } from './limits.js';

type Json = Record<string, unknown>;

const NOW = new Date('2026-12-29T12:00:00Z');
const title = { en: 'Title' };
const text = { type: 'string', title };
const number = { type: 'number', title };
const to = (target: string, many = false) => ({ title, target, many });

const mirror = (path: string): Json => ({ title: 'M', path });
const calculation = (expression: string, rest: Json = {}): Json => ({
  title: 'C',
  type: 'number',
  calculation: expression,
  ...rest,
});
const aggregation = (target: string, rest: Json = {}): Json => ({
  title: 'A',
  target,
  calculationSpec: { calculationBy: 'entities', func: 'count' },
  ...rest,
});
const sum = (property: string): Json => ({
  calculationSpec: { calculationBy: 'property', func: 'sum', property },
});
const query = (rule: unknown): Json => ({ query: { combinator: 'and', rules: [rule] } });
const mirrors = (items: Json): Json => ({ mirrorProperties: items });
const calculations = (items: Json): Json => ({ calculationProperties: items });
const aggregations = (items: Json): Json => ({ aggregationProperties: items });

interface Parts {
  properties?: Json;
  status?: Json;
  relations?: Json;
  computed?: Json;
}

function blueprint(identifier: string, parts: Parts = {}): ComputedBlueprint {
  const { properties = {}, status = {}, relations = {}, computed = {} } = parts;
  const parsed = parseComputedDefinitions(computed, {
    taken: new Set(),
    limits: defaultCatalogLimits,
  });
  return {
    ...parseBlueprintDefinition({
      identifier,
      title,
      schema: { properties },
      statusSchema: { properties: status },
      relations,
    }),
    ...(parsed === undefined ? {} : { computed: parsed }),
  };
}

const finder = (...items: ComputedBlueprint[]) => {
  const all = new Map(items.map((item) => [item.identifier, item]));
  return (identifier: string) => all.get(identifier);
};

const SERVICE: Parts = {
  properties: { tier: text, replicas: number },
  relations: {
    system: to('system'),
    systems: to('system', true),
    dependsOn: to('service', true),
    mainIncident: to('incident'),
    lead: to('_user'),
    team: to('_team'),
    ghost: to('ghost'),
  },
};

const OTHERS = [
  blueprint('domain'),
  blueprint('system', {
    properties: {
      tier: { ...text, enum: ['high', 'low'], enumColors: { high: 'red' } },
      url: { ...text, format: 'url' },
      labels: { type: 'array', title, items: { type: 'string' } },
      config: { type: 'object', title },
      size: { type: 'integer', title },
    },
    status: { replicas: number },
    relations: { domain: to('domain') },
    computed: {
      ...mirrors({ domainTitle: mirror('domain.$title') }),
      ...calculations({ score: calculation('.properties.size * 2') }),
      ...aggregations({
        services: aggregation('service'),
        risk: aggregation('incident', {
          ...sum('exposed'),
          pathFilter: [{ path: ['service', 'system'], fromBlueprint: 'incident' }],
        }),
      }),
    },
  }),
  blueprint('incident', {
    properties: {
      state: text,
      hours: number,
      points: { type: 'integer', title },
      at: { ...text, format: 'date-time' },
    },
    status: { effort: number },
    relations: { service: to('service'), team: to('_team') },
    computed: {
      ...mirrors({ serviceReplicas: mirror('service.replicas') }),
      ...calculations({
        cost: calculation('.properties.hours * 10'),
        label: calculation('.title', { type: 'string' }),
        exposed: calculation('.properties.serviceReplicas * 2'),
      }),
      ...aggregations({ peers: aggregation('service') }),
    },
  }),
  blueprint('task', { relations: { incident: to('incident') } }),
  blueprint('_user', { relations: { memberOf: to('_team'), owns: to('domain') } }),
  blueprint('_team', { relations: { parent: to('_team') } }),
];

/** `service` with these lists, among the others. */
function world(computed: Json) {
  const service = blueprint('service', { ...SERVICE, computed });
  const find = finder(service, ...OTHERS);
  return {
    resolved: resolveComputed(service, find, NOW),
    problems: computedProblems(service, find, NOW),
  };
}

/** The property `x` of `service`, which has no problem. */
function resolveX(computed: Json) {
  const { resolved, problems } = world(computed);
  expect(problems).toEqual([]);
  const x = resolved.get('x');
  if (x === undefined) throw new Error('expected x to be resolved');
  return x;
}

/** `x` is a problem of its own list, and `fine` next to it still resolves. */
function expectProblem(list: string, x: Json): void {
  const fine = mirror('system.$title');
  const { resolved, problems } = world(
    list === 'mirrorProperties' ? mirrors({ x, fine }) : { ...mirrors({ fine }), [list]: { x } },
  );
  expect([...resolved.keys()]).toEqual(['fine']);
  expect(problems.map(({ name }) => name)).toEqual(['x']);
  expect(problems[0]?.path.startsWith(`/${list}/x`)).toBe(true);
  expect(problems[0]?.message).not.toBe('');
}

describe('a mirror (011 task 2.2; design D2)', () => {
  const list = (type: string) => ({ type: 'array', items: { type } });

  it.each<[string, Json]>([
    ['system.$identifier', { type: 'string' }],
    ['system.$title', { type: 'string' }],
    ['system.$createdAt', { type: 'string', format: 'date-time' }],
    ['system.$updatedAt', { type: 'string', format: 'date-time' }],
    ['system.tier', { type: 'string', enumColors: { high: 'red' } }],
    ['system.url', { type: 'string', format: 'url' }],
    ['system.size', { type: 'integer' }],
    ['system.config', { type: 'object' }],
    ['system.labels', list('string')],
    ['system.status:replicas', { type: 'number' }],
    ['system.score', { type: 'number' }],
    ['system.services', { type: 'number' }],
    ['system.domain.$title', { type: 'string' }],
    ['team.$title', { type: 'string' }],
    ['systems.$title', list('string')],
    ['systems.labels', list('string')],
    ['systems.score', list('number')],
    ['dependsOn.system.$title', list('string')],
  ])('%s is %j', (path, property) => {
    const x = resolveX(mirrors({ x: mirror(path) }));
    expect(x).toMatchObject({ kind: 'mirror', restricted: false, property });
  });

  it('accepts $team as an end', () => {
    expect(resolveX(mirrors({ x: mirror('system.$team') })).kind).toBe('mirror');
  });

  it.each([
    ['an unknown relation', 'nope.$title'],
    ['an unknown relation in the middle', 'system.nope.$title'],
    ['a relation to a blueprint that is not there', 'ghost.$title'],
    ['an unknown end', 'system.nope'],
    ['an unknown end of the status', 'system.status:nope'],
    ['a mirror as its end', 'system.domainTitle'],
    ['an object through many', 'systems.config'],
    ['an object after many', 'dependsOn.system.config'],
    ['_user as its last', 'lead.$title'],
    ['_user in the middle', 'lead.memberOf.$title'],
    ['_team in the middle', 'team.parent.$title'],
  ])('is a problem with %s', (_, path) => {
    expectProblem('mirrorProperties', mirror(path));
  });
});

describe('a calculation (011 task 2.2; design D2, D5)', () => {
  it.each<[Json, Json]>([
    [
      { type: 'string', format: 'url' },
      { type: 'string', format: 'url' },
    ],
    [
      { type: 'array', items: { type: 'number' } },
      { type: 'array', items: { type: 'number' } },
    ],
    [
      { type: 'string', colorized: true, colors: { high: 'red' } },
      { type: 'string', enumColors: { high: 'red' } },
    ],
  ])('%j gives %j', (rest, property) => {
    const x = resolveX(calculations({ x: calculation('.identifier', rest) }));
    expect(x).toMatchObject({ kind: 'calculation', restricted: false, property });
  });

  it.each<[string, boolean]>([
    ['.properties.replicas', false],
    ['.properties.m', true],
    ['.properties["m"]', true],
    ['.properties.a', true],
    ['.properties.replicas # .properties.m', false],
  ])('%s: restricted is %j', (expression, restricted) => {
    const x = resolveX({
      ...calculations({ x: calculation(expression) }),
      ...mirrors({ m: mirror('system.size') }),
      ...aggregations({ a: aggregation('incident') }),
    });
    expect(x.restricted).toBe(restricted);
  });
});

describe('an aggregation (011 task 2.2; design D2)', () => {
  const OPEN = { property: 'state', operator: '=', value: 'OPEN' };
  const path = (steps: string[], fromBlueprint?: string): Json => ({
    pathFilter: [{ path: steps, ...(fromBlueprint === undefined ? {} : { fromBlueprint }) }],
  });
  const perDay = (measureTimeBy: string): Json => ({
    calculationSpec: {
      calculationBy: 'entities',
      func: 'average',
      averageOf: 'day',
      measureTimeBy,
    },
  });

  it.each<[string, Json]>([
    ['a relation of the target', aggregation('incident')],
    ['a relation of this blueprint', aggregation('system')],
    ['a relation to itself', aggregation('service')],
    ['a path', aggregation('domain', path(['system', 'domain']))],
    ['a path from the target', aggregation('task', path(['incident', 'service'], 'task'))],
    ['a number', aggregation('incident', sum('hours'))],
    ['a whole number', aggregation('incident', sum('points'))],
    ['a number of the status', aggregation('incident', sum('status:effort'))],
    ['a number of a calculation', aggregation('incident', sum('cost'))],
    ['a query', aggregation('incident', query(OPEN))],
    [
      'a query by a relation',
      aggregation('incident', query({ relation: 'service', operator: 'isNotEmpty' })),
    ],
    [
      'a query by a calculation',
      aggregation('incident', query({ property: 'cost', operator: '>', value: 1 })),
    ],
    ['a date', aggregation('incident', perDay('at'))],
    ['a date of the entity', aggregation('incident', perDay('$updatedAt'))],
  ])('is a number, with %s', (_, x) => {
    expect(resolveX(aggregations({ x }))).toMatchObject({
      kind: 'aggregation',
      restricted: false,
      property: { type: 'number' },
    });
  });

  const myTeams = { context: 'userTeams', property: '$identifier' };

  it.each<[string, Json]>([
    ['an unknown target', aggregation('nope')],
    ['a target with no relation', aggregation('domain')],
    ['a target two relations away', aggregation('task')],
    ['a system blueprint as its target', aggregation('_team')],
    ['a system blueprint and a path', aggregation('_team', path(['team']))],
    ['an unknown relation', aggregation('domain', path(['nope']))],
    ['a path that ends before', aggregation('domain', path(['system']))],
    ['a path from the target that ends before', aggregation('task', path(['incident'], 'task'))],
    ['a path through _user', aggregation('domain', path(['lead', 'owns']))],
    ['an unknown property', aggregation('incident', sum('nope'))],
    ['a text', aggregation('incident', sum('state'))],
    ['a calculation that is a text', aggregation('incident', sum('label'))],
    ['a mirror', aggregation('incident', sum('serviceReplicas'))],
    ['another aggregation', aggregation('incident', sum('peers'))],
    ['a time that is no date', aggregation('incident', perDay('state'))],
    ['an unknown time', aggregation('incident', perDay('nope'))],
    ...[
      { property: 'nope', operator: '=', value: 'a' },
      { property: 'hours', operator: '=', value: 'a' },
      { property: 'serviceReplicas', operator: '=', value: 1 },
      { property: 'peers', operator: '=', value: 1 },
      { relation: 'nope', operator: 'isEmpty' },
      { relation: 'team', operator: 'in', value: myTeams },
      { property: '$team', operator: 'in', value: myTeams },
    ].map((rule): [string, Json] => [
      `the query ${JSON.stringify(rule)}`,
      aggregation('incident', query(rule)),
    ]),
  ])('is a problem with %s', (_, x) => {
    expectProblem('aggregationProperties', x);
  });
});

describe('what is restricted, and what goes around (011 design D5, T4)', () => {
  const usesExposed = query({ property: 'exposed', operator: '>', value: 1 });

  it.each<[string, Json, boolean]>([
    ['a mirror of a calculation', mirrors({ x: mirror('mainIncident.cost') }), false],
    ['a mirror of a restricted one', mirrors({ x: mirror('mainIncident.exposed') }), true],
    [
      'a sum of a restricted one',
      aggregations({ x: aggregation('incident', sum('exposed')) }),
      true,
    ],
    [
      'a query by a restricted one',
      aggregations({ x: aggregation('incident', usesExposed) }),
      true,
    ],
    ['a mirror of an aggregation', mirrors({ x: mirror('system.services') }), false],
    ['a mirror of a restricted aggregation', mirrors({ x: mirror('system.risk') }), true],
  ])('%s', (_, computed, restricted) => {
    expect(resolveX(computed).restricted).toBe(restricted);
  });

  /** `a` and `b`, related in both directions, each with lists that read the other. */
  function pair(computed: (other: string) => Json) {
    const make = (identifier: string, other: string) =>
      blueprint(identifier, {
        properties: { written: number },
        relations: { [other]: to(other) },
        computed: computed(other),
      });
    const items = [make('a', 'b'), make('b', 'a')];
    const find = finder(...items);
    return items.map((item) => {
      expect(computedProblems(item, find, NOW)).toEqual([]);
      return [...resolveComputed(item, find, NOW)].map(([name, { restricted }]) => [
        name,
        restricted,
      ]);
    });
  }

  it('two blueprints can mirror what is written in the other', () => {
    expect(pair((other) => mirrors({ x: mirror(`${other}.written`) }))).toEqual([
      [['x', false]],
      [['x', false]],
    ]);
  });

  it('two blueprints with calculations that read each other end, and are restricted', () => {
    const [a, b] = pair((other) => ({
      ...calculations({ c: calculation('.properties.total') }),
      ...aggregations({ total: aggregation(other, sum('c')) }),
    }));
    const expected = [
      ['c', true],
      ['total', true],
    ];
    expect(a?.toSorted()).toEqual(expected);
    expect(b?.toSorted()).toEqual(expected);
  });

  it('a system blueprint has none of them', () => {
    const system = blueprint('_x', {
      relations: { service: to('service') },
      computed: {
        ...mirrors({ m: mirror('service.$title') }),
        ...calculations({ c: calculation('1') }),
        ...aggregations({ a: aggregation('service') }),
      },
    });
    const find = finder(system, blueprint('service', SERVICE), ...OTHERS);

    expect(resolveComputed(system, find, NOW).size).toBe(0);
    expect(
      computedProblems(system, find, NOW)
        .map(({ name }) => name)
        .sort(),
    ).toEqual(['a', 'c', 'm']);
  });
});
