/**
 * The conditions about scorecards in the filter panel of the table (012 task 5.4, design D8; spec
 * catalog-query, "A filter by scorecard"). The rest of the editor is in `filter-menu.test.tsx`.
 *
 * Decisions this test pins:
 *
 * - A condition is `{ scorecard, operator, value }`, with the title of one level for `is` and
 *   `is not`, and a list of titles for the other two.
 * - The dialog is there while the panel waits for the list of scorecards, with no condition in it.
 * - What the panel cannot draw is written back exactly as it was.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import {
  MINE_ID,
  SCORECARDS,
  VIEW_CONFIG,
  WAIT,
  apiError,
  createTableServer,
  expectAlert,
  expectAnnounced,
  json,
  limitError,
  openTable,
  savedView,
  type TableServer,
  type User,
} from '../__fixtures__/table-customization.js';

const READINESS = 'Production readiness';
const ADVANCED = 'Advanced condition';

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const and = (...rules: unknown[]) => ({ combinator: 'and', rules });
const level = (operator: string, value: unknown, scorecard = 'readiness') => ({
  scorecard,
  operator,
  value,
});
const RULE = { scorecard: 'readiness', scorecardRule: 'has-owner', operator: '=', value: false };
const TIER = { property: 'tier', operator: '=', value: 'low' };

const pathOf = (filter: unknown): string =>
  `/catalog/service#filter=${encodeURIComponent(JSON.stringify(filter))}`;

const panel = () => screen.getByRole('dialog', { name: 'Filter' });
const condition = (number: number) =>
  within(panel()).getByRole('group', { name: `Condition ${String(number)}` });
const control = (role: string, name: string, number = 1) =>
  within(condition(number)).getByRole(role, { name });
/** The options of a select, without the one that asks to choose. */
const optionsOf = (select: HTMLElement): (string | null)[] =>
  within(select)
    .getAllByRole<HTMLOptionElement>('option')
    .filter(({ value }) => value !== '')
    .map(({ textContent }) => textContent);
const groupsOf = (select: HTMLElement): string[] =>
  Array.from(select.querySelectorAll('optgroup'), ({ label }) => label);

async function openPanel(user: User): Promise<void> {
  await user.click(screen.getByRole('button', { name: /^Filter( \(\d+\))?$/ }));
  await screen.findByRole('dialog', { name: 'Filter' });
}

/** Adds the condition `number`, about `name`. */
async function addCondition(user: User, name: string, number = 1): Promise<void> {
  await user.click(await within(panel()).findByRole('button', { name: 'Add condition' }));
  await user.selectOptions(control('combobox', 'Property', number), name);
}

/** Applies the panel, and expects `filter` in the last request and in the link. */
async function applyAs(
  filter: unknown,
  {
    user,
    history,
    server,
  }: Pick<Awaited<ReturnType<typeof openTable>>, 'user' | 'history'> & {
    readonly server: TableServer;
  },
): Promise<void> {
  await user.click(within(panel()).getByRole('button', { name: 'Apply' }));
  await waitFor(() => {
    expect(server.searches().at(-1)).toMatchObject({ query: filter });
  }, WAIT);
  const written = decodeURIComponent(history.location.hash).replace(/^#filter=/, '');
  expect(JSON.parse(written)).toEqual(filter);
}

describe('a condition about a scorecard', () => {
  it('offers the scorecards by title, between the relations and the entity', async () => {
    const server = createTableServer({ scorecards: SCORECARDS });
    const system = { title: { en: 'System' }, target: 'system', required: false, many: false };
    const { user } = await openTable('/catalog/service', {
      fetch: async (input, init) => {
        const response = await server.fetch(input, init);
        if (!input.url.endsWith('/v1/blueprints/service')) return response;
        return json(200, { ...((await response.json()) as object), relations: { system } });
      },
    });
    await openPanel(user);
    await addCondition(user, READINESS);

    const property = control('combobox', 'Property');
    expect(groupsOf(property)).toEqual(['Properties', 'Relations', 'Scorecards', 'Entity']);
    expect(optionsOf(within(property).getByRole('group', { name: 'Scorecards' }))).toEqual([
      READINESS,
      'Documentation',
    ]);
    expect(optionsOf(control('combobox', 'Operator'))).toEqual([
      'is',
      'is not',
      'is one of',
      'is not one of',
    ]);
  });

  it.each([
    ['is', '='],
    ['is not', '!='],
  ])('filters by one level with "%s"', async (text, operator) => {
    const server = createTableServer({ scorecards: SCORECARDS });
    const { user, history } = await openTable('/catalog/service', server);
    await openPanel(user);
    await addCondition(user, READINESS);
    await user.selectOptions(control('combobox', 'Operator'), text);
    expect(optionsOf(control('combobox', 'Value'))).toEqual(['Basic', 'Bronze', 'Gold']);
    await user.selectOptions(control('combobox', 'Value'), 'Gold');

    await applyAs(and(level(operator, 'Gold')), { user, history, server });
  });

  it.each([
    ['is one of', 'in'],
    ['is not one of', 'notIn'],
  ])('filters by several levels with "%s"', async (text, operator) => {
    const server = createTableServer({ scorecards: SCORECARDS });
    const { user, history } = await openTable('/catalog/service', server);
    await openPanel(user);
    await addCondition(user, READINESS);
    await user.selectOptions(control('combobox', 'Operator'), text);
    expect(within(condition(1)).getAllByRole('checkbox')).toHaveLength(3);
    await user.click(control('checkbox', 'Basic'));
    await user.click(control('checkbox', 'Bronze'));

    await applyAs(and(level(operator, ['Basic', 'Bronze'])), { user, history, server });
  });

  it('draws the condition of a view again', async () => {
    const config = { ...VIEW_CONFIG, filter: and(level('in', ['Basic', 'Bronze'])) };
    const server = createTableServer({
      scorecards: SCORECARDS,
      views: [savedView(MINE_ID, 'Latest', { config })],
    });
    const { user, history } = await openTable(`/catalog/service?view=${MINE_ID}`, server, 'api');
    await openPanel(user);

    await within(panel()).findByRole('combobox', { name: 'Property' });
    expect(control('combobox', 'Property')).toHaveDisplayValue(READINESS);
    expect(control('combobox', 'Operator')).toHaveDisplayValue('is one of');
    expect(control('checkbox', 'Basic')).toBeChecked();
    expect(control('checkbox', 'Bronze')).toBeChecked();
    expect(control('checkbox', 'Gold')).not.toBeChecked();
    await user.click(control('checkbox', 'Basic'));

    await applyAs(and(level('in', ['Bronze'])), { user, history, server });
  });
});

describe('a condition that the panel cannot draw', () => {
  it.each([
    [
      'a scorecard that was deleted',
      level('=', 'Gold', 'old'),
      'scorecard',
      '"old" no longer exists.',
    ],
    [
      'a level that the scorecard lost',
      level('in', ['Gold', 'Silver']),
      'value',
      `The condition on "${READINESS}" is not valid.`,
    ],
  ])('names %s when the server refuses the filter', async (_case, rule, key, text) => {
    const server = createTableServer({
      scorecards: SCORECARDS,
      override: (operation) =>
        operation === 'entities.query'
          ? apiError(400, 'CATALOG_VALIDATION_FAILED', `/query/rules/1/${key}`)
          : undefined,
    });
    const user = userEvent.setup();
    await renderCatalogApp(pathOf(and(TIER, rule)), server);

    await expectAlert('The filter is not valid, so no entities are shown.');
    await expectAlert(text);
    await user.click(screen.getByRole('button', { name: 'Edit filter' }));
    await screen.findByRole('dialog', { name: 'Filter' });
    await waitFor(() => {
      expect(condition(2)).toHaveTextContent(text);
    }, WAIT);
    expect(within(condition(2)).queryByRole('combobox')).toBeNull();
  });

  it('keeps a condition about a rule as it is when another one is added', async () => {
    const server = createTableServer({ scorecards: SCORECARDS });
    const { user, history } = await openTable(pathOf(and(RULE)), server, 'api');
    await openPanel(user);
    await waitFor(() => {
      expect(condition(1)).toHaveTextContent(ADVANCED);
    }, WAIT);
    expect(within(condition(1)).queryByRole('combobox')).toBeNull();

    await addCondition(user, READINESS, 2);
    await user.selectOptions(control('combobox', 'Operator', 2), 'is');
    await user.selectOptions(control('combobox', 'Value', 2), 'Gold');

    await applyAs(and(RULE, level('=', 'Gold')), { user, history, server });
  });
});

describe('the list of scorecards and the panel', () => {
  it('waits for the list', async () => {
    let release: (response: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const server = createTableServer({
      override: (operation) => (operation === 'scorecards.list' ? pending : undefined),
    });
    const { user } = await openTable(pathOf(and(level('=', 'Gold'))), server, 'api');
    await openPanel(user);
    expect(await within(panel()).findByText('Loading...')).toBeInTheDocument();
    expect(within(panel()).queryByRole('group', { name: 'Condition 1' })).toBeNull();

    release(json(200, { items: SCORECARDS, canCreate: false }));

    await within(panel()).findByRole('group', { name: 'Condition 1' }, WAIT);
    expect(control('combobox', 'Property')).toHaveDisplayValue(READINESS);
    expect(control('combobox', 'Value')).toHaveDisplayValue('Gold');
    expect(within(panel()).queryByText('Loading...')).toBeNull();
  });

  it('keeps the conditions about scorecards when the list failed', async () => {
    const server = createTableServer({
      override: (operation) =>
        operation === 'scorecards.list' ? apiError(500, 'INTERNAL_SERVER_ERROR') : undefined,
    });
    const stored = level('=', 'Gold');
    const { user, history } = await openTable(pathOf(and(stored)), server, 'api');
    await expectAnnounced('The scorecards could not be loaded, so their columns are not shown.');
    await openPanel(user);
    expect(condition(1)).toHaveTextContent(ADVANCED);

    await addCondition(user, 'Tier', 2);
    expect(groupsOf(control('combobox', 'Property', 2))).toEqual(['Properties', 'Entity']);
    await user.selectOptions(control('combobox', 'Operator', 2), 'is');
    await user.selectOptions(control('combobox', 'Value', 2), 'low');

    await applyAs(and(stored, TIER), { user, history, server });
  });

  it('explains that there are too many conditions about scorecards', async () => {
    const server = createTableServer({
      scorecards: SCORECARDS,
      override: (operation) =>
        operation === 'entities.query' ? limitError('filter.maxScorecardRules') : undefined,
    });
    await renderCatalogApp(pathOf(and(level('=', 'Gold'))), server);

    await expectAlert('A filter can have at most 2 conditions about scorecards.');
  });
});
