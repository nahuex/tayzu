/**
 * The rules about a scorecard in `./filter-sql.js` (012 task 4.4, design D3 and D5). `compileFilter`
 * takes `scorecards`, what `resolveScorecard` gives for each one, by its identifier.
 *
 * An entity has no level when the filter of the scorecard leaves it out or cannot be checked. Then only
 * `!=` and `notIn` match. `runFilter` also checks that no row gives null.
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
import { seedCatalog, type World } from './__fixtures__/filter-seed.js';
import { and, or, render, runFilter, type RunOptions } from './__fixtures__/filter-sql-helpers.js';
import { catalogEntity } from './schema.js';

type Json = Record<string, unknown>;

const property = (name: string, operator: string, value?: unknown): Json => ({
  property: name,
  operator,
  ...(value === undefined ? {} : { value }),
});
const relation = (name: string, operator: string, value?: unknown): Json => ({
  relation: name,
  operator,
  ...(value === undefined ? {} : { value }),
});
const level = (scorecard: string, operator: string, value: unknown): Json => ({
  scorecard,
  operator,
  value,
});
const passes = (scorecard: string, scorecardRule: string, value: boolean): Json => ({
  scorecard,
  scorecardRule,
  operator: '=',
  value,
});

const all = (...conditions: Json[]): Json => ({ combinator: 'and', conditions });
const any = (...conditions: Json[]): Json => ({ combinator: 'or', conditions });
const LEVELS = ['Basic', 'Bronze', 'Silver', 'Gold'];

/** With Port's levels. Each rule is its identifier, its level and its query. */
const scorecard = (identifier: string, rules: [string, string, Json][], filter?: Json): Json => ({
  identifier,
  title: identifier,
  ...(filter === undefined ? {} : { filter }),
  rules: rules.map(([name, of, query]) => ({ identifier: name, title: name, level: of, query })),
});

const HAS_LANGUAGE = property('language', 'isNotEmpty');
const CRITICAL = property('tier', '=', 'critical');
/** The blueprint has no such property, as after somebody deletes it. */
const GONE = property('gone', '=', 'x');

const SCORECARDS = [
  scorecard(
    'ready',
    [
      ['critical', 'Gold', all(CRITICAL)],
      ['language', 'Bronze', all(HAS_LANGUAGE)],
      ['team', 'Bronze', all(property('$team', 'isNotEmpty'))],
    ],
    all(property('active', '=', true)),
  ),
  scorecard('no-filter', [['language', 'Bronze', all(HAS_LANGUAGE)]]),
  scorecard('broken-filter', [['language', 'Bronze', all(HAS_LANGUAGE)]], any(HAS_LANGUAGE, GONE)),
  scorecard('broken-gold', [
    ['language', 'Bronze', all(HAS_LANGUAGE)],
    ['gone', 'Gold', any(HAS_LANGUAGE, GONE)],
  ]),
  scorecard('broken-bronze', [
    ['gone', 'Bronze', all(GONE)],
    ['language', 'Gold', all(HAS_LANGUAGE)],
  ]),
  scorecard(
    'relations',
    [
      ['system', 'Bronze', any(relation('system', '=', 'payments'), CRITICAL)],
      ['alone', 'Silver', all(relation('dependsOn', 'isEmpty'))],
      ['team', 'Gold', all(property('$team', 'in', ['platform']))],
    ],
    all(relation('uses', '!=', 'ledger')),
  ),
];

let owner: TestDb;
let app: TestDb;
let world: World;

beforeAll(async () => {
  owner = connectAsOwner(databaseUrl());
  await runMigrations(owner.$client);
  app = connect(databaseUrl());

  const active = (spec: Json, relations = {}) => ({ spec: { active: true, ...spec }, relations });
  const everything = { language: 'go', tier: 'critical' };
  const platform = { ownerTeam: 'platform' };
  world = await seedCatalog(owner, {
    system: { payments: {}, ledger: {} },
    _team: { platform: {}, data: {} },
    service: {
      basic: { ...active({}), createdBy: 'ana' },
      // One of the two rules of Bronze.
      half: active({ language: 'go' }, { system: 'payments', dependsOn: ['basic'] }),
      // The rule of Gold and one of Bronze.
      gap: active({ tier: 'critical' }, { ownerTeam: 'data' }),
      bronze: { ...active({ language: 'go' }, platform), createdBy: 'ana' },
      gold: active(everything, { ...platform, system: 'payments' }),
      // They would be Gold: the filter is false for one, and null for the other.
      out: { spec: { ...everything, active: false }, relations: { ...platform, uses: ['ledger'] } },
      unset: { spec: everything, relations: { ...platform, dependsOn: ['out', 'gold'] } },
    },
  });
}, 60_000);

afterAll(async () => {
  await Promise.all([endQuietly(app.$client), endQuietly(owner.$client)]);
}, 60_000);

const EVERYONE = ['basic', 'bronze', 'gap', 'gold', 'half', 'out', 'unset'];
const except = (...names: string[]) => EVERYONE.filter((name) => !names.includes(name));
const select = (filter: unknown, options: RunOptions = {}) =>
  runFilter(app, world, 'service', filter, { scorecards: SCORECARDS, ...options });

describe('one rule', () => {
  it.each([
    // Basic: basic, gap and half. Bronze: bronze. Gold: gold. No level: out and unset.
    [level('ready', '=', 'Basic'), ['basic', 'gap', 'half']],
    [level('ready', '=', 'Bronze'), ['bronze']],
    [level('ready', '=', 'Silver'), []],
    [level('ready', '=', 'Gold'), ['gold']],
    [level('ready', '!=', 'Basic'), ['bronze', 'gold', 'out', 'unset']],
    [level('ready', '!=', 'Bronze'), except('bronze')],
    [level('ready', '!=', 'Silver'), EVERYONE],
    [level('ready', '!=', 'Gold'), except('gold')],
    [level('ready', 'in', ['Basic', 'Bronze']), ['basic', 'bronze', 'gap', 'half']],
    [level('ready', 'in', ['Gold', 'Silver']), ['gold']],
    [level('ready', 'in', LEVELS), except('out', 'unset')],
    [level('ready', 'notIn', ['Basic', 'Bronze']), ['gold', 'out', 'unset']],
    [level('ready', 'notIn', LEVELS), ['out', 'unset']],
    [passes('ready', 'team', true), ['bronze', 'gap', 'gold']],
    [passes('ready', 'team', false), ['basic', 'half']],
    [passes('ready', 'critical', true), ['gap', 'gold']],
    [passes('ready', 'critical', false), ['basic', 'bronze', 'half']],

    // Without a filter, every entity has a level.
    [level('no-filter', 'in', LEVELS), EVERYONE],
    [level('no-filter', '=', 'Basic'), ['basic', 'gap']],
    [level('no-filter', '!=', 'Basic'), except('basic', 'gap')],
    [passes('no-filter', 'language', false), ['basic', 'gap']],

    // A filter that cannot be checked leaves everybody out.
    [level('broken-filter', '=', 'Basic'), []],
    [level('broken-filter', 'in', LEVELS), []],
    [level('broken-filter', '!=', 'Bronze'), EVERYONE],
    [level('broken-filter', 'notIn', LEVELS), EVERYONE],
    [passes('broken-filter', 'language', true), []],
    [passes('broken-filter', 'language', false), []],

    // A rule that cannot be checked is not passed.
    [passes('broken-gold', 'gone', true), []],
    [passes('broken-gold', 'gone', false), EVERYONE],
    [level('broken-gold', '=', 'Gold'), []],
    [level('broken-gold', '!=', 'Gold'), EVERYONE],
    [level('broken-gold', '=', 'Bronze'), except('basic', 'gap')],
    [level('broken-bronze', '=', 'Basic'), EVERYONE],
    [passes('broken-bronze', 'language', true), except('basic', 'gap')],

    // Relations. `out` uses the ledger. Bronze passes: gap, gold, half and unset.
    [level('relations', '=', 'Basic'), ['basic', 'bronze']],
    [level('relations', '=', 'Bronze'), ['half', 'unset']],
    [level('relations', '=', 'Silver'), ['gap']],
    [level('relations', '=', 'Gold'), ['gold']],
    [level('relations', 'notIn', LEVELS), ['out']],
    [passes('relations', 'alone', false), ['half', 'unset']],
    [passes('relations', 'team', true), ['bronze', 'gold', 'unset']],
  ])('%j', async (rule, expected) => {
    expect(await select(and(rule))).toEqual(expected);
  });
});

describe('with other rules', () => {
  const isBasic = level('ready', '=', 'Basic');
  const notGold = level('ready', '!=', 'Gold');

  it.each([
    ['or', or(level('ready', '=', 'Gold'), property('$identifier', '=', 'out')), ['gold', 'out']],
    ['a negative in or', or(notGold, property('$identifier', '=', 'gold')), EVERYONE],
    ['a negative in and', and(notGold, CRITICAL), ['gap', 'out', 'unset']],
    [
      'a group in a group',
      and(CRITICAL, or(isBasic, passes('ready', 'team', true))),
      ['gap', 'gold'],
    ],
    ['a level and a rule', and(isBasic, passes('ready', 'language', false)), ['basic', 'gap']],
    [
      'two scorecards',
      and(level('ready', 'notIn', LEVELS), level('relations', '=', 'Bronze')),
      ['unset'],
    ],
    [
      'one that cannot be checked, in or',
      or(level('broken-filter', '=', 'Basic'), isBasic),
      ['basic', 'gap', 'half'],
    ],
    ['a relation', and(isBasic, relation('system', '=', 'payments')), ['half']],
  ])('%s', async (_name, filter, expected) => {
    expect(await select(filter)).toEqual(expected);
  });

  it('the plan of the caller hides entities, and changes no level', async () => {
    const plan = sql`${catalogEntity.createdById} = 'ana'`;
    expect(await select(and(level('ready', 'in', LEVELS)), { plan })).toEqual(['basic', 'bronze']);
    expect(await select(and(level('ready', '=', 'Bronze')), { plan })).toEqual(['bronze']);
    expect(await select(and(passes('ready', 'team', false)), { plan })).toEqual(['basic']);
    // The system and the team of an entity are not in the plan.
    expect(await select(and(passes('relations', 'team', true)), { plan })).toEqual(['bronze']);
  });
});

it('no name and no value of a scorecard is in the text of the query', () => {
  const markers = {
    ...scorecard(
      'markerScorecard',
      [['markerRule', 'markerHigh', all(property('markerText', '=', 'markerValue'))]],
      all(relation('markerRelation', '=', 'markerTarget')),
    ),
    levels: [
      { title: 'markerLow', color: 'blue' },
      { title: 'markerHigh', color: 'gold' },
    ],
  };
  const { sql: text, params } = render(
    world,
    'markerBlueprint',
    and(
      level('markerScorecard', 'in', ['markerLow', 'markerHigh']),
      passes('markerScorecard', 'markerRule', false),
    ),
    { scorecards: [markers] },
  );
  expect(text).not.toMatch(/marker/i);
  expect(JSON.stringify(params)).toContain('markerValue');
});
