/**
 * Tasks 5.1 and 5.2 of 011-catalog-advanced-properties (design D4 to D6; spec catalog-core, "They can
 * be filtered and scored"): a scorecard with the properties that Tayzu works out, and the trigger of
 * its rules. Each organization has the blueprints of `entity-computed-helpers.ts`.
 */
import { runMigrations, withTenantTransaction } from '@tayzu/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  connect,
  connectAsOwner,
  databaseUrl,
  endQuietly,
} from './__fixtures__/blueprint-test-helpers.js';
import { and } from './__fixtures__/entities-query-helpers.js';
import {
  ADMIN,
  as,
  computedSeeds,
  type EntityOfSeed,
  type Seed,
} from './__fixtures__/entity-computed-helpers.js';
import { authz } from './__fixtures__/authz-test-helpers.js';
import { HOUR, MINUTE } from './__fixtures__/rule-results-helpers.js';
import {
  condition,
  query,
  refusal,
  ruleOf,
  scorecardOf,
  scorecardService,
} from './__fixtures__/scorecard-helpers.js';
import { createBlueprintService, type CreateBlueprintInput } from './blueprints.js';
import { createCalculations } from './calculations.js';
import { createEntityService } from './entities.js';
import { createRuleResults, openRuleResults } from './rule-results.js';

type Json = Record<string, unknown>;

const app = connect(databaseUrl());
const pool = app.$client;
const owner = connectAsOwner(databaseUrl());
const seeds = computedSeeds(app, owner);
const blueprints = createBlueprintService({ pool, authz });
const entities = createEntityService({ pool, authz });
const scorecards = scorecardService({ pool });

const clock = { now: new Date() };
const calculations = createCalculations({ pool, now: () => clock.now });

beforeAll(async () => {
  await runMigrations(owner.$client);
}, 60_000);

afterAll(async () => {
  await calculations.close();
  await endQuietly(pool);
  await endQuietly(owner.$client);
}, 60_000);

const TIERED = ruleOf('tiered', 'Bronze', condition('tier', '=', 'critical'));
/** Gold with `item`, Bronze without it, and Basic without a tier. */
const cardOf = (identifier: string, item: Json, overrides: Json = {}): Json =>
  scorecardOf(identifier, [TIERED, ruleOf('computed', 'Gold', item)], overrides);

const LISTS = ['mirrorProperties', 'calculationProperties', 'aggregationProperties'] as const;
type Lists = Partial<Record<(typeof LISTS)[number], Json>>;

/** Saves a blueprint with other properties that Tayzu works out. */
async function edit(tenantId: string, identifier: string, change: (lists: Lists) => Lists) {
  const admin = as(tenantId, ADMIN);
  const read = (await blueprints.get(admin, { identifier })) as unknown as Json & Lists;
  const lists = Object.fromEntries(
    LISTS.flatMap((list) => (read[list] === undefined ? [] : [[list, read[list]]])),
  );
  const { title, schema, relations } = read;
  await blueprints.update(admin, {
    identifier,
    title,
    schema,
    relations,
    ...change(lists),
  } as unknown as CreateBlueprintInput);
}
const without =
  (...names: string[]) =>
  (lists: Lists): Lists => {
    const rest: Lists = {};
    for (const list of LISTS) {
      const kept = Object.entries(lists[list] ?? {}).filter(([name]) => !names.includes(name));
      if (kept.length > 0) rest[list] = Object.fromEntries(kept);
    }
    return rest;
  };

describe('a rule over each kind (5.1)', () => {
  const SERVICES = ['bare', 'broken', 'good', 'poor'];
  const critical = (system?: string): EntityOfSeed => ({
    properties: { tier: 'critical' },
    ...(system !== undefined && { relations: { system } }),
  });
  let tenantId: string;

  beforeAll(async () => {
    tenantId = await seeds.organization({
      system: { payments: { title: 'Payments' }, ledger: {}, late: {} },
      service: {
        good: critical('payments'),
        poor: critical('ledger'),
        broken: critical('ledger'),
        bare: critical('late'),
      },
      incident: {
        open: { properties: { status: 'OPEN' }, relations: { service: 'poor' } },
        closed: { properties: { status: 'CLOSED' }, relations: { service: 'good' } },
      },
    });
    const store = (...input: Parameters<typeof seeds.storeCalculations>) =>
      seeds.storeCalculations(...input);
    await store(tenantId, 'system', 'payments', { label: { value: 'system payments' } });
    await store(tenantId, 'system', 'ledger', { label: { problem: 'failed' } });
    // Nothing of `late` nor of `bare`: they are not ready.
    await store(tenantId, 'service', 'good', { docs: { value: 'https://docs.example.com/good' } });
    await store(tenantId, 'service', 'poor', { docs: { value: 'https://docs.example.com/poor' } });
    await store(tenantId, 'service', 'broken', { docs: { problem: 'failed' } });
  }, 60_000);

  it.each([
    ['a mirror', condition('systemTitle', '=', 'Payments'), ['good']],
    [
      'a mirror of a calculation of another blueprint',
      condition('systemLabel', '=', 'system payments'),
      ['good'],
    ],
    ['a calculation', condition('docs', '=', 'https://docs.example.com/good'), ['good']],
    ['an aggregation', condition('openIncidents', '=', 0), ['bare', 'broken', 'good']],
  ])('%s: the level, the numbers and the filter', async (what, item, passing) => {
    const admin = as(tenantId, ADMIN);
    const blueprint = 'service';
    const name = what.replaceAll(' ', '-');
    const inRule = `rule-${name}`;
    const inFilter = `filter-${name}`;
    await scorecards.create(admin, cardOf(inRule, item));
    await scorecards.create(admin, scorecardOf(inFilter, [TIERED], { filter: query(item) }));
    const behind = SERVICES.filter((service) => !passing.includes(service));

    // The level of each entity.
    for (const entity of SERVICES) {
      const isPassed = passing.includes(entity);
      const { items } = await scorecards.ofEntity(admin, { blueprint, entity });
      const card = items.find(({ scorecard }) => scorecard === inRule);
      expect(card?.level, entity).toBe(isPassed ? 'Gold' : 'Bronze');
      expect(
        card?.rules.map(({ identifier, result }) => [identifier, result]),
        entity,
      ).toEqual([
        ['tiered', 'passed'],
        ['computed', isPassed ? 'passed' : 'notPassed'],
      ]);
      const filtered = items.find(({ scorecard }) => scorecard === inFilter);
      expect(filtered?.level, entity).toBe(isPassed ? 'Bronze' : null);
    }
    const { items } = await scorecards.levels(admin, { blueprint, entities: SERVICES });
    expect(
      items.map(({ entity, levels }) => [
        entity,
        levels.find(({ scorecard }) => scorecard === inRule)?.level,
      ]),
    ).toEqual(SERVICES.map((entity) => [entity, passing.includes(entity) ? 'Gold' : 'Bronze']));

    // The numbers.
    const summary = await scorecards.summary(admin, { blueprint, scorecard: inRule });
    expect(summary.total).toBe(4);
    expect(summary.levels.map(({ title, count }) => [title, count])).toEqual([
      ['Basic', 0],
      ['Bronze', behind.length],
      ['Silver', 0],
      ['Gold', passing.length],
    ]);
    expect(
      summary.rules.map(({ identifier, canBeChecked, passed }) => [
        identifier,
        canBeChecked,
        passed,
      ]),
    ).toEqual([
      ['tiered', true, 4],
      ['computed', true, passing.length],
    ]);
    const filtered = await scorecards.summary(admin, { blueprint, scorecard: inFilter });
    expect([filtered.filterCanBeChecked, filtered.total]).toEqual([true, passing.length]);

    // The filter by level.
    const at = async (level: string): Promise<string[]> => {
      const filter = and({ scorecard: inRule, operator: 'in', value: [level] });
      const page = await entities.query(admin, { blueprint, query: filter, pageSize: 100 });
      return page.items.map(({ identifier }) => identifier);
    };
    expect(await at('Gold')).toEqual(passing);
    expect(await at('Bronze')).toEqual(behind);
  });

  it.each([
    ['A mirror', 'domainTitle', condition('domainTitle', '=', 'Shop')],
    ['A calculation', 'docs', condition('docs', '=', 'https://docs.example.com/api')],
    ['An aggregation', 'incidents', condition('incidents', '=', 0)],
  ])(
    '%s is taken out: its rule cannot be checked, as with a written one',
    async (_, name, item) => {
      const own = await seeds.organization({
        domain: { shop: { title: 'Shop' } },
        system: { payments: { relations: { domain: 'shop' } } },
        service: { api: critical('payments') },
      });
      await seeds.storeCalculations(own, 'service', 'api', {
        docs: { value: 'https://docs.example.com/api' },
      });
      const admin = as(own, ADMIN);
      const inRule = cardOf('in-rule', item);
      await scorecards.create(admin, inRule);
      await scorecards.create(admin, scorecardOf('in-filter', [TIERED], { filter: query(item) }));
      const ofEntity = async () => {
        const { items } = await scorecards.ofEntity(admin, { blueprint: 'service', entity: 'api' });
        return Object.fromEntries(
          items.map(({ scorecard, level, filterCanBeChecked, rules }) => [
            scorecard,
            { level, filterCanBeChecked, rules: rules.map(({ result }) => result) },
          ]),
        );
      };
      expect(await ofEntity(), 'before').toMatchObject({
        'in-rule': { level: 'Gold' },
        'in-filter': { level: 'Bronze' },
      });

      await edit(own, 'service', without(name));

      expect(await ofEntity()).toEqual({
        'in-rule': {
          level: 'Bronze',
          filterCanBeChecked: true,
          rules: ['passed', 'cannotBeChecked'],
        },
        'in-filter': { level: null, filterCanBeChecked: false, rules: [] },
      });
      const summaryOf = (scorecard: string) =>
        scorecards.summary(admin, { blueprint: 'service', scorecard });
      expect((await summaryOf('in-rule')).rules.map(({ canBeChecked }) => canBeChecked)).toEqual([
        true,
        false,
      ]);
      expect(await summaryOf('in-filter')).toMatchObject({ filterCanBeChecked: false, total: 0 });
      // It can be read, and not saved again.
      const again = { ...inRule, scorecard: 'in-rule', expectedVersion: 1 };
      const { code, paths } = await refusal(scorecards.update(admin, again));
      expect(code).toBe('CATALOG_VALIDATION_FAILED');
      expect(paths[0]).toMatch(/^\/rules\/1\/query\/conditions\/0\//);
    },
  );
});

describe('the trigger of a rule (5.2)', () => {
  const SEED: Seed = {
    domain: { shop: {} },
    system: { payments: { title: 'Payments', relations: { domain: 'shop' } } },
    service: { api: { properties: { tier: 'critical' }, relations: { system: 'payments' } } },
  };
  const DOCS = condition('docs', '=', 'https://docs.example.com/api');
  const LABEL = condition('systemLabel', '=', 'system payments');
  const PLAIN = scorecardOf('plain', [TIERED]);
  const results = createRuleResults({ pool, now: () => clock.now });

  const advance = (milliseconds: number): void => {
    clock.now = new Date(clock.now.getTime() + milliseconds);
  };

  /** An organization with a trigger on the rules of these scorecards. Nothing is worked out yet. */
  async function organization(
    cards: readonly Json[],
    prepare?: (tenantId: string) => Promise<void>,
  ) {
    const tenantId = await seeds.organization(SEED);
    await prepare?.(tenantId);
    for (const card of cards) await scorecards.create(as(tenantId, ADMIN), card);
    const { rows } = await owner.$client.query<{ last_seq: string }>(
      'select last_seq from catalog_tenant_sequence where tenant_id = $1',
      [tenantId],
    );
    const at = { lastSeq: rows[0]?.last_seq ?? '0', now: clock.now };
    await withTenantTransaction(pool, { tenantId }, (client) =>
      openRuleResults(client, tenantId, at),
    );
    return tenantId;
  }

  async function drain(
    tenantId: string,
    service: { refresh(tenantId: string): Promise<{ readonly outcome: string }> } = results,
  ): Promise<void> {
    for (let steps = 0; steps < 50; steps += 1) {
      if ((await service.refresh(tenantId)).outcome === 'idle') return;
    }
    throw new Error('it is never idle');
  }
  const calculate = (tenantId: string) => drain(tenantId, calculations);

  /** `rule:entity before > after` of each event, in order. */
  async function changes(tenantId: string): Promise<string[]> {
    const { rows } = await owner.$client.query<{ change: string }>(
      `select format('%s:%s %s > %s', snapshot->>'rule', snapshot->>'entity',
           snapshot->'before'->>'result', snapshot->'after'->>'result') as change
         from catalog_change_event
        where tenant_id = $1 and resource_kind = 'rule_result' order by seq`,
      [tenantId],
    );
    return rows.map(({ change }) => change);
  }

  /** The rules that are not passed, by `scorecard/entity`. */
  async function stored(tenantId: string): Promise<Record<string, string[]>> {
    const { rows } = await owner.$client.query<{ name: string; failed: Json }>(
      `select s.identifier || '/' || e.identifier as name, r.failed
         from catalog_rule_result r
         join catalog_scorecard s on s.tenant_id = r.tenant_id and s.id = r.scorecard_id
         join catalog_entity e on e.tenant_id = r.tenant_id and e.id = r.entity_id
        where r.tenant_id = $1`,
      [tenantId],
    );
    return Object.fromEntries(rows.map(({ name, failed }) => [name, Object.keys(failed)]));
  }

  async function expectBackInAMinute(tenantId: string): Promise<void> {
    const { rows } = await owner.$client.query<{ next_at: Date }>(
      'select next_at from catalog_rule_result_cursor where tenant_id = $1',
      [tenantId],
    );
    const wait = (rows[0]?.next_at.getTime() ?? Infinity) - clock.now.getTime();
    expect(wait, 'when somebody looks again').toBeLessThanOrEqual(MINUTE);
  }

  /** Neither now nor in an hour, with everything worked out again. */
  async function expectSilence(tenantId: string): Promise<void> {
    await drain(tenantId);
    expect(await changes(tenantId), 'now').toEqual([]);
    advance(HOUR);
    await calculate(tenantId);
    await drain(tenantId);
    expect(await changes(tenantId), 'in an hour').toEqual([]);
  }

  it.each([
    [
      'a mirror',
      condition('systemTitle', '=', 'Payments'),
      (tenantId: string) => seeds.change(tenantId, 'system', 'payments', { title: 'Billing' }),
    ],
    [
      'an aggregation',
      condition('openIncidents', '=', 0),
      (tenantId: string) =>
        entities.create(as(tenantId, ADMIN), {
          blueprint: 'incident',
          identifier: 'outage',
          title: 'Outage',
          spec: { properties: { status: 'OPEN' }, relations: { service: 'api' } },
        }),
    ],
  ])('a related entity breaks a rule over %s: one event, within the hour', async (_, item, act) => {
    const tenantId = await organization([cardOf('card', item)]);
    await drain(tenantId);
    expect(await stored(tenantId)).toEqual({ 'card/api': [] });

    await act(tenantId);
    await drain(tenantId);
    advance(HOUR - MINUTE);
    await drain(tenantId);
    expect(await changes(tenantId), 'before the hour').toEqual([]);

    advance(MINUTE);
    await drain(tenantId);
    expect(await changes(tenantId)).toEqual(['computed:api Passed > Not passed']);

    advance(HOUR);
    await drain(tenantId);
    expect(await changes(tenantId), 'once').toHaveLength(1);
  });

  /** `domain` counts its systems with that label. */
  const countLabels = (tenantId: string) =>
    edit(tenantId, 'domain', () => ({
      aggregationProperties: {
        labelled: {
          title: 'Labelled',
          target: 'system',
          calculationSpec: { calculationBy: 'entities', func: 'count' },
          query: {
            combinator: 'and',
            rules: [{ property: 'label', operator: '=', value: 'system payments' }],
          },
        },
      },
    }));
  const LABELLED = {
    ...scorecardOf('card', [ruleOf('computed', 'Gold', condition('labelled', '=', 1))]),
    blueprint: 'domain',
  };
  /** Each one with the calculation that it uses, and the same value written in another way. */
  const USES: [
    what: string,
    card: Json,
    entity: string,
    calculation: [blueprint: string, name: string, expression: string],
    prepare?: (tenantId: string) => Promise<void>,
  ][] = [
    [
      'a calculation',
      cardOf('card', DOCS),
      'card/api',
      ['service', 'docs', '.identifier | "https://docs.example.com/" + .'],
    ],
    [
      'a calculation in its filter',
      scorecardOf('card', [TIERED], { filter: query(DOCS) }),
      'card/api',
      ['service', 'docs', '.identifier | "https://docs.example.com/" + .'],
    ],
    [
      'a mirror of a calculation',
      cardOf('card', LABEL),
      'card/api',
      ['system', 'label', '.identifier | "system " + .'],
    ],
    [
      'an aggregation that asks for a calculation',
      LABELLED,
      'card/shop',
      ['system', 'label', '.identifier | "system " + .'],
      countLabels,
    ],
  ];

  it.each(USES)(
    'the first pass waits for what is not worked out: %s',
    async (_what, card, entity, _calculation, prepare) => {
      const tenantId = await organization([card], prepare);

      await drain(tenantId);
      expect(await stored(tenantId), 'nothing is stored before').toEqual({});
      await expectBackInAMinute(tenantId);

      await calculate(tenantId);
      advance(MINUTE);
      await drain(tenantId);
      expect(await stored(tenantId)).toEqual({ [entity]: [] });
      await expectSilence(tenantId);
      expect(await stored(tenantId)).toEqual({ [entity]: [] });
    },
  );

  it.each(USES)(
    'it waits again when the expression changes: %s',
    async (_what, card, entity, [blueprint, name, expression], prepare) => {
      const tenantId = await organization([card], prepare);
      await calculate(tenantId);
      await drain(tenantId);
      expect(await stored(tenantId), 'before').toEqual({ [entity]: [] });

      await edit(tenantId, blueprint, (lists) => {
        const own = lists.calculationProperties ?? {};
        const changed = { ...(own[name] as Json), calculation: expression };
        return { ...lists, calculationProperties: { ...own, [name]: changed } };
      });
      // The definition of another blueprint is looked at when its hour comes, at the latest.
      advance(HOUR);
      await drain(tenantId);
      expect(await changes(tenantId), 'while it waits').toEqual([]);
      await expectBackInAMinute(tenantId);

      await calculate(tenantId);
      advance(MINUTE);
      await expectSilence(tenantId);
      expect(await stored(tenantId)).toEqual({ [entity]: [] });
    },
  );

  it('an entity that changes while its scorecard waits has no event either', async () => {
    const tenantId = await organization([cardOf('card', DOCS)]);
    await drain(tenantId);

    await seeds.change(tenantId, 'service', 'api', { title: 'Another' });
    await drain(tenantId);
    expect(await changes(tenantId)).toEqual([]);

    await calculate(tenantId);
    advance(MINUTE);
    await expectSilence(tenantId);
    expect(await stored(tenantId)).toEqual({ 'card/api': [] });
  });

  it('the other scorecards of the organization go on', async () => {
    const mirrored = cardOf('mirrored', condition('systemTitle', '=', 'Payments'));
    const tenantId = await organization([cardOf('card', DOCS), PLAIN, mirrored]);

    await drain(tenantId);
    expect(await stored(tenantId)).toEqual({ 'plain/api': [], 'mirrored/api': [] });

    await seeds.change(tenantId, 'service', 'api', { properties: { tier: 'low' } });
    // The calculations reach the change, and their first pass is not done.
    const { rowCount } = await owner.$client.query(
      `update catalog_calculation_cursor c set last_seq = s.last_seq
         from catalog_tenant_sequence s
        where s.tenant_id = c.tenant_id and c.tenant_id = $1`,
      [tenantId],
    );
    expect(rowCount, 'precondition: there is a place').toBe(1);
    await drain(tenantId);
    expect(await changes(tenantId)).toEqual([
      'tiered:api Passed > Not passed',
      'tiered:api Passed > Not passed',
    ]);
    const { rows } = await owner.$client.query<{ identifier: string }>(
      `select s.identifier from catalog_rule_result_walk w
         join catalog_scorecard s on s.tenant_id = w.tenant_id and s.id = w.scorecard_id
        where w.tenant_id = $1 and w.reason = 'first'`,
      [tenantId],
    );
    expect(rows, 'the one that waits').toEqual([{ identifier: 'card' }]);
  });

  describe('a calculation of the data of the entity', () => {
    /** Its results are stored, and everything is worked out. */
    async function started(): Promise<string> {
      const item = condition('shownTier', '=', 'critical');
      const card = scorecardOf('card', [ruleOf('computed', 'Gold', item)]);
      const tenantId = await organization([card], (own) =>
        edit(own, 'service', (lists) => ({
          ...lists,
          calculationProperties: {
            ...lists.calculationProperties,
            shownTier: { title: 'Tier', type: 'string', calculation: '.properties.tier' },
          },
        })),
      );
      await calculate(tenantId);
      await drain(tenantId);
      expect(await stored(tenantId), 'before').toEqual({ 'card/api': [] });
      return tenantId;
    }

    it('the entity changes: its event is there after the calculations, with no hour', async () => {
      const tenantId = await started();

      await seeds.change(tenantId, 'service', 'api', { properties: { tier: 'low' } });
      expect(await results.refresh(tenantId)).toEqual({ outcome: 'idle', entities: 0, changed: 0 });
      expect(await changes(tenantId), 'before the calculations').toEqual([]);

      await calculate(tenantId);
      await drain(tenantId);
      expect(await changes(tenantId)).toEqual(['computed:api Passed > Not passed']);
    });

    it('an entity that is created after the first pass has no event', async () => {
      const tenantId = await started();

      await entities.create(as(tenantId, ADMIN), {
        blueprint: 'service',
        identifier: 'web',
        title: 'web',
        spec: { properties: { tier: 'critical' }, relations: {} },
      });
      await drain(tenantId);
      expect(await changes(tenantId), 'before the calculations').toEqual([]);

      await calculate(tenantId);
      await expectSilence(tenantId);
      expect(await stored(tenantId)).toEqual({ 'card/api': [], 'card/web': [] });
    });
  });

  it.each([
    ['before it was worked out', false],
    ['after it was', true],
  ])('the last calculation is taken out %s: its scorecard does not wait', async (_, isReady) => {
    const tenantId = await organization([cardOf('card', DOCS)]);
    if (isReady) await calculate(tenantId);
    await drain(tenantId);

    await edit(
      tenantId,
      'service',
      without('docs', 'shownTitle', 'systemLabel', 'systemShownDomain'),
    );
    await edit(tenantId, 'system', without('label', 'shownDomain'));
    await drain(tenantId);

    expect(await stored(tenantId)).toEqual({ 'card/api': ['computed'] });
    await calculate(tenantId);
    await expectSilence(tenantId);
    expect(await stored(tenantId)).toEqual({ 'card/api': ['computed'] });
  });
});
