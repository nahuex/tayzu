/** Mirrors, calculations and aggregations in the editor (061 tasks 3.5 and 3.6). */
import { within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { stubBrowser } from '../__fixtures__/catalog-app.js';
import { localeText } from '../__fixtures__/customization-server.js';
import { button, main } from '../__fixtures__/integrations-ui.js';

import {
  add,
  blueprint,
  chosen,
  edit,
  expectStopped,
  fill,
  groupsOf,
  openEditor,
  optionsOf,
  panel,
  property,
  relation,
  save,
  schemaOf,
  select,
  shownAt,
  text,
  type Json,
  type Queries,
} from './__fixtures__/blueprints-app.js';

const title = (en: string): Json => ({ title: { en } });

const DOMAIN = blueprint('domain', 'Domain', schemaOf({ yearBudget: property('Budget') }));
const SYSTEM = blueprint('system', 'System', {
  ...schemaOf({ slaLevel: property('SLA') }),
  statusSchema: { properties: { health: property('Health') }, required: [] },
  relations: { partOf: relation('Area', 'domain') },
  mirrorProperties: { mirrored: { ...title('Mirrored'), path: 'partOf.$title' } },
  calculationProperties: { risk: { ...title('Risk'), type: 'string', calculation: '"low"' } },
  aggregationProperties: {
    parts: {
      ...title('Parts'),
      target: 'service',
      calculationSpec: { calculationBy: 'entities', func: 'count' },
    },
  },
  computed: {
    mirrored: { kind: 'mirror', property: { type: 'string' }, restricted: false },
    risk: { kind: 'calculation', property: { type: 'string' }, restricted: false },
    parts: { kind: 'aggregation', property: { type: 'number' }, restricted: false },
  },
});
const DEPLOYMENT = blueprint('deployment', 'Deployment', {
  ...schemaOf({
    env: property('Environment'),
    cost: property('Cost', { type: 'number' }),
    retries: property('Retries', { type: 'integer' }),
    deployedAt: property('Deployed at', { format: 'date-time' }),
  }),
  relations: { ofService: relation('Deployed service', 'service') },
});
const TEAM = blueprint('_team', 'Team');

const RELATIONS = {
  inSystem: relation('Main system', 'system'),
  runs: relation('Runs', 'deployment', { many: true }),
};

/** The third tab of "Service", with these lists. */
const open = (lists: Json = {}) =>
  openEditor(
    [
      blueprint('service', 'Service', { relations: RELATIONS, ...lists }),
      SYSTEM,
      DOMAIN,
      DEPLOYMENT,
      TEAM,
    ],
    'computed',
  );

const way = (item: Queries): Queries => within(item.getByRole('group', { name: 'Way' }));
const step = (item: Queries, number: number): HTMLSelectElement =>
  select(way(item), `Step ${String(number)}`);
const steps = (item: Queries): number =>
  way(item).queryAllByRole('combobox', { name: /^Step / }).length;

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('has a list for each kind that Tayzu works out', async () => {
  await open();

  for (const name of ['Mirrors', 'Calculations', 'Aggregations']) {
    expect(main().getByRole('heading', { name })).toBeVisible();
  }
  expect(main().getByText('It has no mirrors yet.')).toBeVisible();
  expect(main().getByText('It has no calculations yet.')).toBeVisible();
  expect(main().getByText('It has no aggregations yet.')).toBeVisible();
});

describe('a mirror', () => {
  const mirror = (path: string): Json => ({
    mirrorProperties: { shown: { ...title('Shown'), path } },
  });
  const META = ['Created', 'Identifier', 'Team', 'Title', 'Updated'];

  it('shows its way with titles, and offers only what each blueprint has', async () => {
    const { user } = await open(mirror('inSystem.partOf.$title'));
    const item = await edit(user, 'Shown');

    expect([1, 2, 3].map((number) => chosen(step(item, number)))).toEqual([
      'Main system',
      'Area',
      'Title',
    ]);
    expect(steps(item)).toBe(3);
    expect(optionsOf(step(item, 1))).toEqual(['Main system', 'Runs']);
    expect(groupsOf(step(item, 2))).toEqual({
      'Go through': ['Area'],
      Show: [...META, 'Health', 'Parts', 'Risk', 'SLA'].toSorted(),
    });
    expect(groupsOf(step(item, 3))).toMatchObject({ Show: [...META, 'Budget'].toSorted() });
    for (const name of ['inSystem', 'partOf', 'slaLevel', 'yearBudget', 'Mirrored']) {
      expect(main().getByRole('group', { name: 'Way' })).not.toHaveTextContent(name);
    }
  });

  it.each([
    ['a property', ['Main system', 'SLA'], 'inSystem.slaLevel'],
    ['a status property', ['Main system', 'Health'], 'inSystem.status:health'],
    ['a calculation', ['Main system', 'Risk'], 'inSystem.risk'],
    [
      'the date of another blueprint',
      ['Main system', 'Area', 'Created'],
      'inSystem.partOf.$createdAt',
    ],
  ])('is chosen step by step, up to %s', async (_what, names, path) => {
    const { user } = await open();
    const item = await add(user, 'mirrors', 'Shown');
    expect(steps(item)).toBe(1);
    for (const [index, name] of names.entries()) {
      await user.selectOptions(step(item, index + 1), name);
    }
    expect(steps(item)).toBe(names.length);

    expect(await shownAt(user, 'mirrorProperties')).toEqual({ shown: { ...title('Shown'), path } });
  });

  it('starts again from a step that changes', async () => {
    const { user } = await open(mirror('inSystem.partOf.yearBudget'));
    const item = await edit(user, 'Shown');
    await user.selectOptions(step(item, 1), 'Runs');
    expect(steps(item)).toBe(2);
    expect(groupsOf(step(item, 2))).toMatchObject({ 'Go through': ['Deployed service'] });
    await user.selectOptions(step(item, 2), 'Environment');

    expect(await shownAt(user, 'mirrorProperties.shown.path')).toBe('runs.env');
  });

  it.each(['inSystem.lost', 'lost.$title'])(
    'says what is not there in %s, and keeps it',
    async (path) => {
      const { user, server } = await open(mirror(path));
      const item = await edit(user, 'Shown');
      expect(item.getByText('“lost” is not there any more.')).toBeVisible();
      fill(text(item, 'Title in English'), 'Other');

      expect(await save(user, server)).toMatchObject({
        mirrorProperties: { shown: { ...title('Other'), path } },
      });
    },
  );
});

describe('a calculation', () => {
  it('has a type and an expression', async () => {
    const { user } = await open();
    const item = await add(user, 'calculations', 'Risk');
    const expression = text(item, 'Expression');
    expect(expression).toHaveAccessibleDescription(expect.stringContaining('In jq'));
    fill(expression, '.properties.cost * 2');
    await user.selectOptions(select(item, 'Type'), 'Number');

    expect(await shownAt(user, 'calculationProperties')).toEqual({
      risk: { ...title('Risk'), type: 'number', calculation: '.properties.cost * 2' },
    });
  });

  it.each([
    ['Date', { type: 'string', format: 'date-time' }],
    ['Yes or no', { type: 'boolean' }],
    ['Object', { type: 'object' }],
  ])('can be of the type %s', async (type, written) => {
    const own = { ...title('Risk'), type: 'number', calculation: '1' };
    const { user } = await open({ calculationProperties: { risk: own } });
    await user.selectOptions(select(await edit(user, 'Risk'), 'Type'), type);

    expect(await shownAt(user, 'calculationProperties.risk')).toEqual({ ...own, ...written });
  });

  it('is not a timer, a page, a Proto or a link with a text', async () => {
    const { user } = await open();
    const offered = optionsOf(select(await add(user, 'calculations', 'Risk'), 'Type'));

    expect(offered).toContain('YAML');
    for (const type of ['timer', 'proto', 'labeledUrl', 'embeddedPage', 'openApi', 'asyncApi']) {
      expect(offered).not.toContain(localeText('en', 'blueprints', `type.${type}`));
    }
  });

  it('is a list of a type', async () => {
    const own = { ...title('Risk'), type: 'string', format: 'url', calculation: '[1]' };
    const { user } = await open({ calculationProperties: { risk: own } });
    const item = await edit(user, 'Risk');
    await user.selectOptions(select(item, 'Type'), 'List');
    await user.selectOptions(select(item, 'Type of each item'), 'Number');

    expect(await shownAt(user, 'calculationProperties.risk')).toEqual({
      ...title('Risk'),
      type: 'array',
      items: { type: 'number' },
      calculation: '[1]',
    });
  });

  it.each([
    [1, 'In the version that is saved, it failed for 1 entity.'],
    [12, 'In the version that is saved, it failed for 12 entities.'],
    [undefined, undefined],
  ])('says for how many entities it failed: %s', async (failed, message) => {
    const { user } = await open({
      calculationProperties: { risk: { ...title('Risk'), type: 'string', calculation: '.a' } },
      computed: {
        risk: { kind: 'calculation', property: { type: 'string' }, restricted: false, failed },
      },
    });
    const item = await edit(user, 'Risk');

    if (message === undefined) expect(item.queryByText(/it failed for/)).not.toBeInTheDocument();
    else expect(item.getByText(message)).toBeVisible();
  });
});

describe('an aggregation', () => {
  const COUNT = { calculationBy: 'entities', func: 'count' };
  const TARGET = 'Blueprint whose entities are used';
  const WAY = 'How they are related';
  const FUNC = 'What it does';
  const DATE = 'Date that places them in a period';
  const aggregation = (rest: Json = {}): Json => ({
    ...title('Total'),
    target: 'deployment',
    calculationSpec: COUNT,
    ...rest,
  });
  /** The panel of one that counts deployments, with `rest`. */
  const openOne = async (rest: Json = {}) => {
    const app = await open({ aggregationProperties: { total: aggregation(rest) } });
    return { ...app, item: await edit(app.user, 'Total') };
  };
  const written = 'aggregationProperties.total';

  it('counts the entities of a blueprint, that can be its own', async () => {
    const { user } = await open();
    const item = await add(user, 'aggregations', 'Total');
    const target = select(item, TARGET);
    expect(optionsOf(target).toSorted()).toEqual([
      'Deployment',
      'Domain',
      'Service (this one)',
      'System',
    ]);
    await user.selectOptions(target, 'Service (this one)');
    await user.selectOptions(select(item, FUNC), 'Counts them');

    expect(await shownAt(user, written)).toEqual(aggregation({ target: 'service' }));
  });

  const ofProperty = (func: string, rest: Json = {}): Json => ({
    calculationBy: 'property',
    func,
    property: 'cost',
    ...rest,
  });
  it.each<[string, Record<string, string>, Json]>([
    [
      'Counts them for each period, on average',
      { Period: 'Day', [DATE]: 'Deployed at' },
      { calculationBy: 'entities', func: 'average', averageOf: 'day', measureTimeBy: 'deployedAt' },
    ],
    ['Adds a number', { Number: 'Cost' }, ofProperty('sum')],
    ['Lowest of a number', { Number: 'Cost' }, ofProperty('min')],
    ['Highest of a number', { Number: 'Cost' }, ofProperty('max')],
    ['Median of a number', { Number: 'Cost' }, ofProperty('median')],
    [
      'Average of a number',
      { Number: 'Cost', Period: 'All of them together' },
      ofProperty('average', { averageOf: 'total' }),
    ],
    [
      'Average of a number',
      { Number: 'Cost', Period: 'Month', [DATE]: 'Created' },
      ofProperty('average', { averageOf: 'month', measureTimeBy: '$createdAt' }),
    ],
  ])('"%s" with %o', async (func, choices, calculationSpec) => {
    const { user, item } = await openOne();
    await user.selectOptions(select(item, FUNC), func);
    for (const [name, value] of Object.entries(choices)) {
      await user.selectOptions(select(item, name), value);
    }

    expect(await shownAt(user, written)).toEqual(aggregation({ calculationSpec }));
  });

  it('counts again with nothing of the other functions', async () => {
    const { user, item } = await openOne({
      calculationSpec: ofProperty('average', { averageOf: 'week', measureTimeBy: 'deployedAt' }),
    });
    expect(chosen(select(item, 'Number'))).toBe('Cost');
    expect(chosen(select(item, 'Period'))).toBe('Week');
    expect(chosen(select(item, DATE))).toBe('Deployed at');
    await user.selectOptions(select(item, FUNC), 'Counts them');
    for (const name of ['Number', 'Period', DATE]) {
      expect(item.queryByRole('combobox', { name })).not.toBeInTheDocument();
    }

    expect(await shownAt(user, `${written}.calculationSpec`)).toEqual(COUNT);
  });

  it('offers the numbers and the dates of its target, and each period', async () => {
    const PERIODS = ['Hour', 'Day', 'Week', 'Month'];
    const { user, item } = await openOne();
    await user.selectOptions(select(item, FUNC), 'Average of a number');
    expect(optionsOf(select(item, 'Number'))).toEqual(['Cost', 'Retries']);
    expect(optionsOf(select(item, 'Period'))).toEqual(['All of them together', ...PERIODS]);

    await user.selectOptions(select(item, FUNC), 'Counts them for each period, on average');
    expect(item.queryByRole('combobox', { name: 'Number' })).not.toBeInTheDocument();
    expect(optionsOf(select(item, 'Period'))).toEqual(PERIODS);
    expect(optionsOf(select(item, DATE)).toSorted()).toEqual(['Created', 'Deployed at', 'Updated']);
  });

  it('goes from here to them, or from them to here, or either', async () => {
    const { user, item } = await openOne();
    expect(chosen(select(item, WAY))).toBe('With one relation, in any direction');
    expect(steps(item)).toBe(0);
    await user.selectOptions(select(item, WAY), 'Going from here to them');
    expect(optionsOf(step(item, 1))).toEqual(['Main system', 'Runs']);
    await user.selectOptions(step(item, 1), 'Runs');
    expect(await shownAt(user, `${written}.pathFilter`)).toEqual([{ path: ['runs'] }]);

    await user.click(main().getByRole('tab', { name: 'Worked out by Tayzu' }));
    const again =
      main().queryByRole('group', { name: 'Total' }) === null
        ? await edit(user, 'Total')
        : panel('Total');
    await user.selectOptions(select(again, WAY), 'Going from them to here');
    expect(optionsOf(step(again, 1))).toEqual(['Deployed service']);
    await user.selectOptions(step(again, 1), 'Deployed service');
    expect(await shownAt(user, `${written}.pathFilter`)).toEqual([
      { path: ['ofService'], fromBlueprint: 'deployment' },
    ]);
  });

  it('shows the way that it has, and leaves none behind', async () => {
    const { user, item } = await openOne({
      pathFilter: [{ path: ['ofService'], fromBlueprint: 'deployment' }],
    });
    expect(chosen(select(item, WAY))).toBe('Going from them to here');
    expect(chosen(step(item, 1))).toBe('Deployed service');
    await user.selectOptions(select(item, WAY), 'With one relation, in any direction');

    expect(await shownAt(user, written)).toEqual(aggregation());
  });

  it('says where the way has to end', async () => {
    const { user, item } = await openOne({ pathFilter: [{ path: ['runs'] }] });
    const message = 'The way has to end at “Deployment”.';
    expect(item.queryByText(message)).not.toBeInTheDocument();
    await user.selectOptions(step(item, 1), 'Main system');

    expect(item.getByText(message)).toBeVisible();
  });

  describe('with conditions', () => {
    const condition = (item: Queries, number: number): Queries =>
      within(item.getByRole('group', { name: `Condition ${String(number)}` }));
    const rule = (name: string, value: unknown): Json => ({ property: name, operator: '=', value });

    it('has the ones that are written, on what its target has', async () => {
      const { user, item } = await openOne();
      expect(item.getByText('With no conditions, all of them are used.')).toBeVisible();
      await user.click(item.getByRole('button', { name: 'Add condition' }));
      const first = condition(item, 1);
      const names = optionsOf(select(first, 'Property'));
      expect(names).toEqual(expect.arrayContaining(['Environment', 'Cost', 'Deployed service']));
      expect(names).not.toContain('Main system');
      await user.selectOptions(select(first, 'Property'), 'Environment');
      fill(text(condition(item, 1), 'Value'), 'production');

      expect(await shownAt(user, `${written}.query`)).toEqual({
        combinator: 'and',
        rules: [rule('env', 'production')],
      });
    });

    it('meets all of them, or any, and has none when the last one goes', async () => {
      const rules = [rule('env', 'production'), rule('cost', 3)];
      const { user, item } = await openOne({ query: { combinator: 'and', rules } });
      const match = select(item, 'Conditions');
      expect(optionsOf(match)).toEqual(['All the conditions', 'Any of the conditions']);
      await user.selectOptions(match, 'Any of the conditions');
      await user.click(item.getByRole('button', { name: 'Remove condition 1' }));
      expect(await shownAt(user, `${written}.query`)).toEqual({
        combinator: 'or',
        rules: [rule('cost', 3)],
      });

      await user.click(button('Undo'));
      expect(await shownAt(user, `${written}.query`)).toEqual({ combinator: 'or', rules });
    });

    it('deletes the query with the last one', async () => {
      const { user, item } = await openOne({
        query: { combinator: 'and', rules: [rule('env', 'production')] },
      });
      await user.click(item.getByRole('button', { name: 'Remove condition 1' }));

      expect(await shownAt(user, written)).toEqual(aggregation());
    });

    it.each([
      ['a property', undefined, 'Property'],
      ['a value', 'Environment', 'Value'],
    ])('does not send one without %s', async (_what, chosenName, control) => {
      const { user, server, item } = await openOne();
      await user.click(item.getByRole('button', { name: 'Add condition' }));
      if (chosenName !== undefined) {
        await user.selectOptions(select(condition(item, 1), 'Property'), chosenName);
      }

      await expectStopped(user, server, () => condition(panel('Total'), 1).getByLabelText(control));
    });
  });

  it('keeps a function that the form does not know', async () => {
    const calculationSpec = { calculationBy: 'property', func: 'countDistinct', property: 'env' };
    const { user, server, item } = await openOne({ calculationSpec });
    expect(chosen(select(item, FUNC))).toBe('Another one, in the JSON');
    fill(text(item, 'Title in English'), 'Kept');

    expect(await save(user, server)).toMatchObject({
      aggregationProperties: { total: { ...title('Kept'), calculationSpec } },
    });
  });
});
