/**
 * The properties that Tayzu works out as columns and in the filter of the table (011 task 6.1,
 * design D6; spec catalog-ui-core, "Worked out values are shown as the others").
 *
 * Decisions this test pins:
 *
 * - They are hidden until somebody shows them, and `entities.computed` is sent only then, once for
 *   the page and with the names of the shown ones.
 * - Its failure is said in its cells only.
 * - "At most 20 times" may count the first request or not.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import {
  COMPUTED_IDS,
  COMPUTED_NAMES,
  COMPUTED_TITLES,
  REVIEWED_AT,
  VALUES,
  pass,
  withComputed,
  type ComputedCall,
  type ComputedValues,
} from '../__fixtures__/computed-server.js';
import { enumTokensAround, labelTokens } from '../__fixtures__/enum-colors.js';
import {
  AUTHORED,
  MINE_ID,
  SERVER_TEXT,
  VIEW_CONFIG,
  WAIT,
  apiError,
  button,
  columns,
  createTableServer,
  expectHeaders,
  headers,
  limitError,
  openColumns,
  openTable,
  savedView,
  settle,
  toggleColumn,
  type User,
} from '../__fixtures__/table-customization.js';
import { formatDate } from '../lib/format.js';

const PATH = '/catalog/service';
const GROUP = 'Worked out by Tayzu';

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A layout with the title and `ids`. */
const layoutOf = (...ids: string[]) => ({
  layout: {
    table: {
      columns: columns(
        ...['identifier', 'title', ...ids],
        ...['-property:tier', '-property:language', '-property:url', '-updatedAt'],
      ),
    },
    details: { properties: [], hideEmpty: false },
  },
  version: 3,
  canUpdate: true,
});

/** A server whose layout shows `ids`. */
const showing = (ids: readonly string[], options?: Parameters<typeof withComputed>[1]) =>
  withComputed(createTableServer({ layout: layoutOf(...ids) }), options);

function cell(entity: string, column: string): HTMLElement {
  const row = screen.getByRole('link', { name: entity }).closest('tr');
  const found = row?.querySelectorAll('td')[headers().indexOf(column)];
  if (found === undefined) throw new Error(`No cell of ${entity} under ${column}`);
  return found;
}

async function expectCell(entity: string, column: string, text: string): Promise<void> {
  await waitFor(() => {
    expect(cell(entity, column)).toHaveTextContent(text);
  }, WAIT);
}

const asked = (calls: readonly ComputedCall[]) =>
  calls.map(({ identifiers, properties }) => ({ identifiers, properties }));

const ROWS = ['api', 'worker'];

describe('the columns of the properties that Tayzu works out', () => {
  it('are hidden and not asked for, until one is shown from the panel', async () => {
    const server = withComputed(createTableServer());
    const { user } = await openTable(PATH, server);
    const panel = await openColumns(user);
    for (const name of COMPUTED_TITLES) {
      expect(within(panel).getByRole('checkbox', { name })).not.toBeChecked();
    }
    await settle();
    expect(headers()).toEqual(AUTHORED);
    expect(server.computedCalls).toEqual([]);

    await user.click(within(panel).getByRole('checkbox', { name: 'Deploys' }));
    await user.keyboard('{Escape}');

    await expectHeaders([...AUTHORED.slice(0, -1), 'Deploys', 'Updated']);
    await expectCell('api', 'Deploys', '1,234');
    expect(asked(server.computedCalls)).toEqual([{ identifiers: ROWS, properties: ['deploys'] }]);
  });

  it('are shown by a layout, each as a written property of its type', async () => {
    const server = showing(COMPUTED_IDS);
    await openTable(PATH, server);

    await expectHeaders(['Identifier', 'Title', ...COMPUTED_TITLES]);
    await expectCell('api', 'Deploys', '1,234');
    expect(cell('api', 'Contacts')).toHaveTextContent('ana, bo');
    expect(within(cell('api', 'Runbook')).getByRole('link')).toHaveAttribute(
      'href',
      'https://wiki.example.com/api',
    );
    expect(cell('api', 'Reviewed')).toHaveTextContent(formatDate(REVIEWED_AT, 'en'));
    const risk = within(cell('api', 'Risk')).getByText('high');
    expect(enumTokensAround(risk)).toEqual(labelTokens('red'));
    expect(asked(server.computedCalls)).toEqual([
      { identifiers: ROWS, properties: COMPUTED_NAMES },
    ]);
    for (const name of COMPUTED_TITLES) {
      const header = screen.getByRole('columnheader', { name });
      expect(within(header).queryByRole('button')).toBeNull();
    }
  });

  it('are shown by a saved view', async () => {
    const config = { ...VIEW_CONFIG, columns: columns('identifier', 'computed:deploys', '-title') };
    const views = [savedView(MINE_ID, 'Latest', { config })];
    const server = withComputed(createTableServer({ views }));
    await openTable(`${PATH}?view=${MINE_ID}`, server);

    await expectCell('worker', 'Deploys', '1,234');
    expect(headers()).not.toContain('Risk');
    expect(asked(server.computedCalls)).toEqual([{ identifiers: ROWS, properties: ['deploys'] }]);
  });

  it('say that they are loading, with the rows there', async () => {
    let release: (response: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    await openTable(PATH, showing(['computed:deploys'], { respond: () => pending }));

    await expectCell('api', 'Deploys', 'Loading value');
    expect(cell('api', 'Title')).toHaveTextContent('Payments API');

    const items = [{ identifier: 'api', values: { deploys: { value: 7 } } }];
    release(Response.json({ items }));
    await expectCell('api', 'Deploys', '7');
    await expectCell('worker', 'Deploys', 'No value');
    expect(document.body).not.toHaveTextContent('Loading value');
  });

  it.each([
    ['not_ready', 'Being worked out…'],
    ['failed', 'Could not be worked out'],
    ['too_large', 'Too large to show'],
    ['not_allowed', 'You cannot see this value'],
  ] as const)('say why there is no value: %s', async (problem, text) => {
    const values = (entity: string): ComputedValues =>
      entity === 'api' ? { risk: { problem } } : {};
    await openTable(PATH, showing(['computed:risk'], { values }));

    await expectCell('api', 'Risk', text);
    expect(cell('api', 'Risk')).not.toHaveTextContent('No value');
    expect(cell('worker', 'Risk')).toHaveTextContent('No value');
  });

  it.each([
    [500, 'INTERNAL_SERVER_ERROR'],
    [404, 'CATALOG_NOT_FOUND'],
  ])('say that they could not be loaded with a %i', async (status, code) => {
    const respond = () => apiError(status, code);
    await openTable(PATH, showing(['computed:deploys'], { respond }));

    await expectCell('api', 'Deploys', 'Could not be loaded');
    await expectCell('worker', 'Deploys', 'Could not be loaded');
    expect(cell('worker', 'Title')).toHaveTextContent('Payments worker');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  });
});

describe('a value that is not ready', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  it('is asked for again every 3 seconds, until all are ready', async () => {
    const answers = [
      { deploys: { problem: 'not_ready' } },
      { deploys: { value: 5, stale: true } },
      { deploys: { value: 6 } },
    ] as const;
    const values = (entity: string, call: number) =>
      entity === 'api' ? (answers[call - 1] ?? answers[2]) : VALUES;
    const server = showing(['computed:deploys'], { values });
    await openTable(PATH, server);
    await expectCell('api', 'Deploys', 'Being worked out…');

    await pass(3000);
    await expectCell('api', 'Deploys', 'Updating…');
    expect(cell('api', 'Deploys')).toHaveTextContent('5');
    expect(cell('worker', 'Deploys')).not.toHaveTextContent('Updating…');

    await pass(3000);
    await expectCell('api', 'Deploys', '6');
    expect(cell('api', 'Deploys')).not.toHaveTextContent('Updating…');

    await pass(10_000);
    const [first = 0, second = 0, third = 0, ...more] = server.computedCalls.map(({ at }) => at);
    expect(more).toEqual([]);
    expect(second - first).toBeGreaterThanOrEqual(2900);
    expect(third - second).toBeGreaterThanOrEqual(2900);
  });

  it('is asked for at most 20 times', async () => {
    const values = () => ({ deploys: { problem: 'not_ready' } }) as const;
    const server = showing(['computed:deploys'], { values });
    await openTable(PATH, server);
    await expectCell('api', 'Deploys', 'Being worked out…');

    for (let turn = 0; turn < 26; turn += 1) await pass(3000);

    expect(server.computedCalls.length).toBeGreaterThanOrEqual(20);
    expect(server.computedCalls.length).toBeLessThanOrEqual(21);
  }, 20_000);

  it('is asked for at most 20 times, also when the next requests fail', async () => {
    let calls = 0;
    const respond = () => {
      calls += 1;
      if (calls > 1) return limitError('filter.duration');
      const values = { deploys: { problem: 'not_ready' } };
      return Response.json({ items: ROWS.map((identifier) => ({ identifier, values })) });
    };
    const server = showing(['computed:deploys'], { respond });
    await openTable(PATH, server);
    await expectCell('api', 'Deploys', 'Being worked out…');

    for (let turn = 0; turn < 26; turn += 1) await pass(3000);

    expect(server.computedCalls.length).toBeGreaterThanOrEqual(20);
    expect(server.computedCalls.length).toBeLessThanOrEqual(21);
  }, 20_000);
});

describe('the filter by a property that Tayzu works out', () => {
  const panel = () => screen.getByRole('dialog', { name: 'Filter' });
  const control = (role: string, name: string) =>
    within(within(panel()).getByRole('group', { name: 'Condition 1' })).getByRole(role, { name });
  const optionsOf = (select: HTMLElement) =>
    within(select)
      .getAllByRole<HTMLOptionElement>('option')
      .filter(({ value }) => value !== '')
      .map(({ textContent }) => textContent);
  const RULE = { property: 'deploys', operator: '>', value: 5 };
  const FILTER = { combinator: 'and', rules: [RULE] };

  async function openPanel(user: User): Promise<void> {
    await user.click(screen.getByRole('button', { name: /^Filter( \(\d+\))?$/ }));
    await screen.findByRole('dialog', { name: 'Filter' });
  }

  it('offers them in a group, with the operators of their type', async () => {
    const { user } = await openTable(PATH, withComputed(createTableServer()));
    await openPanel(user);
    await user.click(within(panel()).getByRole('button', { name: 'Add condition' }));

    const property = control('combobox', 'Property');
    expect(optionsOf(within(property).getByRole('group', { name: GROUP }))).toEqual(
      COMPUTED_TITLES,
    );
    const operators = {
      Deploys: ['is greater than', 'is less than'],
      Reviewed: ['is after', 'is within'],
      Contacts: ['contains', 'contains any of'],
      Risk: ['is one of', 'starts with'],
    };
    for (const [title, some] of Object.entries(operators)) {
      await user.selectOptions(property, title);
      expect(optionsOf(control('combobox', 'Operator'))).toEqual(expect.arrayContaining(some));
    }
    await user.selectOptions(property, 'Deploys');
    expect(optionsOf(control('combobox', 'Operator'))).not.toContain('contains');
  });

  it('A column: a view that they save keeps the column and the filter', async () => {
    const server = withComputed(createTableServer());
    const { user } = await openTable(PATH, server);
    await toggleColumn(user, 'Deploys');
    await openPanel(user);
    await user.click(within(panel()).getByRole('button', { name: 'Add condition' }));
    await user.selectOptions(control('combobox', 'Property'), 'Deploys');
    await user.selectOptions(control('combobox', 'Operator'), 'is greater than');
    await user.type(control('spinbutton', 'Value'), '5');
    await user.click(within(panel()).getByRole('button', { name: 'Apply' }));

    await waitFor(() => {
      expect(server.searches().at(-1)).toMatchObject({ query: FILTER });
    }, WAIT);
    await expectCell('api', 'Deploys', '1,234');

    await user.click(button('Save as new view'));
    const dialog = await screen.findByRole('dialog', { name: 'Save as new view' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Busy');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(server.calls('views.create')).toHaveLength(1);
    }, WAIT);
    const { config } = server.calls('views.create')[0]?.body as { config: typeof VIEW_CONFIG };
    expect(config.filter).toEqual(FILTER);
    expect(config.columns).toContainEqual({ id: 'computed:deploys', hidden: false });
    expect(config.columns).toContainEqual({ id: 'computed:risk', hidden: true });
  });

  it('draws the condition of a view again', async () => {
    const views = [savedView(MINE_ID, 'Busy', { config: { ...VIEW_CONFIG, filter: FILTER } })];
    const server = withComputed(createTableServer({ views }));
    const { user } = await openTable(`${PATH}?view=${MINE_ID}`, server, 'api');
    await openPanel(user);

    expect(control('combobox', 'Property')).toHaveDisplayValue('Deploys');
    expect(control('combobox', 'Operator')).toHaveDisplayValue('is greater than');
    expect(control('spinbutton', 'Value')).toHaveDisplayValue('5');
  });
});

it('says it in Spanish for a Spanish user', async () => {
  window.localStorage.setItem('tayzu.locale', 'es');
  const values = () =>
    ({ deploys: { problem: 'not_ready' }, risk: { problem: 'not_allowed' } }) as const;
  await renderCatalogApp(PATH, showing(['computed:deploys', 'computed:risk'], { values }));
  await screen.findByRole('link', { name: 'api' }, WAIT);

  expect(await screen.findAllByText('Calculando…', {}, WAIT)).toHaveLength(2);
  expect(screen.getAllByText('No puedes ver este valor')).toHaveLength(2);
});
