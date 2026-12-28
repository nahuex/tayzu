/**
 * The scorecards as columns of the table (012 task 5.4, design D8; spec catalog-ui-core,
 * "Scorecards in the app"). Their conditions in the filter panel are in
 * `filter-scorecards.test.tsx`.
 *
 * Decisions this test pins:
 *
 * - `scorecards.list` is sent once, and neither the rows nor the other columns wait for it. Its
 *   columns are not a change that the user made.
 * - `scorecards.levels` is sent after the rows, with their identifiers, and only while a
 *   scorecard column is shown. Its failure is said in its cells only: no alert and no notice.
 * - While the list is not known, what is saved keeps the stored ids of scorecards, each in its
 *   place. Whether the panel lists them meanwhile is left open.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { stubBrowser } from '../__fixtures__/catalog-app.js';
import {
  AUTHORED,
  LAYOUT,
  LEVELS,
  MINE_ID,
  SCORECARDS,
  SERVER_TEXT,
  VIEW_CONFIG,
  WAIT,
  apiError,
  button,
  columns,
  createTableServer,
  expectAnnounced,
  expectHeaders,
  headers,
  isOffered,
  json,
  openColumns,
  openTable,
  savedView,
  settle,
  toggleColumn,
  type Operation,
  type TableServer,
} from '../__fixtures__/table-customization.js';

const READINESS = 'Production readiness';
const DOCS = 'Documentation';
const WITH_SCORECARDS = [...AUTHORED, READINESS, DOCS];
const UNAVAILABLE = 'The scorecards could not be loaded, so their columns are not shown.';

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** An `override` that holds the answer to `held` until `release`. */
function holding(held: Operation) {
  let release: (response: Response) => void = () => undefined;
  const pending = new Promise<Response>((resolve) => {
    release = resolve;
  });
  return {
    override: (operation: Operation) => (operation === held ? pending : undefined),
    release: (body: unknown) => {
      release(json(200, body));
    },
  };
}

const failing = (failed: Operation, status: number, code: string) => (operation: Operation) =>
  operation === failed ? apiError(status, code) : undefined;

/** The cell of `entity` under the header `column`. */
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

/** The entities that each `scorecards.levels` asked for. */
const askedLevels = (server: TableServer): unknown[] =>
  server.calls('scorecards.levels').map(({ target, body }) => ({ target, body }));

const levelsOf = (...entities: string[]) => ({ target: 'service', body: { entities } });

describe('the columns of the scorecards', () => {
  it('shows the level of each entity, after the other columns, and cannot sort by it', async () => {
    const levels = LEVELS.map((item) =>
      item.entity === 'api' ? { ...item, levels: item.levels.slice(0, 1) } : item,
    );
    const server = createTableServer({ scorecards: SCORECARDS, levels });
    await openTable('/catalog/service', server);

    await expectHeaders(WITH_SCORECARDS);
    await expectCell('api', READINESS, 'Gold');
    await expectCell('worker', READINESS, 'Basic');
    await expectCell('worker', DOCS, 'No level');
    // A scorecard that the answer does not have is not the same as no level.
    await expectCell('api', DOCS, 'Not available');
    for (const name of [READINESS, DOCS]) {
      const header = screen.getByRole('columnheader', { name });
      expect(within(header).queryByRole('button')).toBeNull();
      expect(header).not.toHaveAttribute('aria-sort');
    }
    expect(server.calls('scorecards.list').map(({ search }) => search)).toEqual([
      { blueprint: 'service', pageSize: '100' },
    ]);
    expect(askedLevels(server)).toEqual([levelsOf('api', 'worker')]);
  });

  it('shows the rows and the other columns while the list is pending', async () => {
    const list = holding('scorecards.list');
    const server = createTableServer({ override: list.override });
    await openTable('/catalog/service', server);
    await settle();
    expect(headers()).toEqual(AUTHORED);
    expect(cell('api', 'Title')).toHaveTextContent('Payments API');
    expect(askedLevels(server)).toEqual([]);

    list.release({ items: SCORECARDS, canCreate: false });

    await expectHeaders(WITH_SCORECARDS);
    await expectCell('api', READINESS, 'Gold');
    expect(isOffered('Discard changes')).toBe(false);
    expect(server.entityQueries()).toHaveLength(1);
  });

  it('The table does not wait: the levels take long', async () => {
    const levels = holding('scorecards.levels');
    const server = createTableServer({ scorecards: SCORECARDS, override: levels.override });
    await openTable('/catalog/service', server);

    await expectHeaders(WITH_SCORECARDS);
    for (const entity of ['api', 'worker']) {
      await expectCell(entity, READINESS, 'Loading...');
      await expectCell(entity, DOCS, 'Loading...');
    }
    expect(cell('api', 'Title')).toHaveTextContent('Payments API');

    levels.release({ items: LEVELS });
    await expectCell('api', READINESS, 'Gold');
    await expectCell('worker', DOCS, 'No level');
    expect(document.body).not.toHaveTextContent('Loading...');
  });

  // A 404 of the levels is not the one of the blueprint, which shows the not-found page.
  it.each([
    [500, 'INTERNAL_SERVER_ERROR'],
    [404, 'CATALOG_NOT_FOUND'],
  ])('The table does not wait: the levels fail with a %i', async (status, code) => {
    const server = createTableServer({
      scorecards: SCORECARDS,
      override: failing('scorecards.levels', status, code),
    });
    await openTable('/catalog/service', server);

    await expectHeaders(WITH_SCORECARDS);
    for (const entity of ['api', 'worker']) {
      await expectCell(entity, READINESS, 'Not available');
      await expectCell(entity, DOCS, 'Not available');
    }
    expect(cell('worker', 'Title')).toHaveTextContent('Payments worker');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.body).not.toHaveTextContent(UNAVAILABLE);
    expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  });

  it('says that the list failed, and shows the rest of the table', async () => {
    const server = createTableServer({
      override: failing('scorecards.list', 500, 'INTERNAL_SERVER_ERROR'),
    });
    await openTable('/catalog/service', server);

    await expectAnnounced(UNAVAILABLE);
    expect(headers()).toEqual(AUTHORED);
    expect(cell('api', 'Title')).toHaveTextContent('Payments API');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.body).not.toHaveTextContent(SERVER_TEXT);
    expect(askedLevels(server)).toEqual([]);
  });

  it('asks for the levels of the rows that the filter leaves', async () => {
    const server = createTableServer({ scorecards: SCORECARDS });
    const filter = {
      combinator: 'and',
      rules: [{ property: 'tier', operator: '=', value: 'low' }],
    };
    const hash = `#filter=${encodeURIComponent(JSON.stringify(filter))}`;
    const { user } = await openTable(`/catalog/service${hash}`, server, 'api');
    await expectCell('api', READINESS, 'Gold');
    expect(askedLevels(server)).toEqual([levelsOf('api')]);

    await user.click(button('Filter (1)'));
    const panel = await screen.findByRole('dialog', { name: 'Filter' });
    await user.click(within(panel).getByRole('button', { name: 'Clear' }));

    await waitFor(() => {
      expect(askedLevels(server)).toEqual([levelsOf('api'), levelsOf('api', 'worker')]);
    }, WAIT);
  });

  it('asks for no levels when the blueprint has no scorecards', async () => {
    const server = createTableServer();
    await openTable('/catalog/service', server);
    await waitFor(() => {
      expect(server.calls('scorecards.list')).toHaveLength(1);
    }, WAIT);
    await settle();
    expect(headers()).toEqual(AUTHORED);
    expect(askedLevels(server)).toEqual([]);
  });
});

describe('the scorecards in a layout and in a view', () => {
  const layoutOf = (...ids: string[]) => ({
    layout: { ...LAYOUT, table: { ...LAYOUT.table, columns: columns(...ids) } },
    version: 3,
    canUpdate: true,
  });
  const viewOf = (...ids: string[]) =>
    savedView(MINE_ID, 'Latest', { config: { ...VIEW_CONFIG, columns: columns(...ids) } });
  const VIEW_PATH = `/catalog/service?view=${MINE_ID}`;

  it('asks for the levels only once a scorecard is shown', async () => {
    const hidden = ['identifier', '-scorecard:readiness', '-scorecard:docs'];
    const server = createTableServer({ scorecards: SCORECARDS, layout: layoutOf(...hidden) });
    const { user } = await openTable('/catalog/service', server);
    const panel = await openColumns(user);
    expect(await within(panel).findByRole('checkbox', { name: READINESS })).not.toBeChecked();
    await settle();
    expect(headers()).not.toContain(READINESS);
    expect(headers()).not.toContain(DOCS);
    expect(askedLevels(server)).toEqual([]);

    await user.click(within(panel).getByRole('checkbox', { name: DOCS }));
    await user.keyboard('{Escape}');

    await expectCell('api', DOCS, 'Poor');
    expect(headers()).not.toContain(READINESS);
    expect(askedLevels(server)).toEqual([levelsOf('api', 'worker')]);
  });

  it('follows the layout, and saves a scorecard that was moved and one that was hidden', async () => {
    const stored = ['identifier', 'scorecard:docs', 'scorecard:gone', 'title'];
    const rest = ['property:tier', '-property:language', '-property:url', 'updatedAt'];
    const server = createTableServer({
      scorecards: SCORECARDS,
      layout: layoutOf(...stored, ...rest),
    });
    const { user } = await openTable('/catalog/service', server);
    // One that the layout does not name comes last, as any new column.
    await expectHeaders(['Identifier', DOCS, 'Title', 'Tier', 'Updated', READINESS]);

    const panel = await openColumns(user);
    await user.click(within(panel).getByRole('button', { name: `Move ${READINESS} up` }));
    await expectAnnounced(`${READINESS}, position 7 of 8`);
    await user.click(within(panel).getByRole('checkbox', { name: DOCS }));
    await expectHeaders(['Identifier', 'Title', 'Tier', READINESS, 'Updated']);
    await user.click(button('Save for everyone'));

    await waitFor(() => {
      expect(server.calls('layouts.set')).toHaveLength(1);
    });
    expect(server.calls('layouts.set')[0]?.body).toHaveProperty(
      'layout.table.columns',
      columns(
        ...['identifier', '-scorecard:docs', 'title', 'property:tier', '-property:language'],
        ...['-property:url', 'scorecard:readiness', 'updatedAt'],
      ),
    );
  });

  it('follows the view, and saves in it a scorecard that was hidden', async () => {
    const ids = ['scorecard:readiness', 'identifier', 'title', '-property:tier'];
    const rest = ['-property:language', '-property:url', '-updatedAt'];
    const server = createTableServer({
      scorecards: SCORECARDS,
      views: [viewOf(...ids, '-scorecard:docs', ...rest)],
    });
    const { user } = await openTable(VIEW_PATH, server);
    await expectHeaders([READINESS, 'Identifier', 'Title']);

    await toggleColumn(user, READINESS);
    await expectHeaders(['Identifier', 'Title']);
    await user.click(button('Update view'));

    await waitFor(() => {
      expect(server.calls('views.update')).toHaveLength(1);
    });
    expect(server.calls('views.update')[0]?.body).toHaveProperty(
      'config.columns',
      columns(...ids.map((id) => id.replace(/^s/, '-s')), '-scorecard:docs', ...rest),
    );
  });

  const STORED = ['scorecard:docs', 'identifier', 'title', '-scorecard:readiness'];
  const OTHERS = ['property:tier', 'property:url', 'updatedAt'];

  it('keeps the stored scorecards in the layout that is saved after the list failed', async () => {
    const server = createTableServer({
      layout: layoutOf(...STORED, 'property:language', ...OTHERS),
      override: failing('scorecards.list', 500, 'INTERNAL_SERVER_ERROR'),
    });
    const { user } = await openTable('/catalog/service', server);
    await expectAnnounced(UNAVAILABLE);
    await expectHeaders(['Identifier', 'Title', 'Language', 'Tier', 'URL', 'Updated']);

    const panel = await openColumns(user);
    await user.click(within(panel).getByRole('checkbox', { name: 'Language' }));
    await user.click(button('Save for everyone'));

    await waitFor(() => {
      expect(server.calls('layouts.set')).toHaveLength(1);
    });
    expect(server.calls('layouts.set')[0]?.body).toHaveProperty(
      'layout.table.columns',
      columns(...STORED, '-property:language', ...OTHERS),
    );
  });

  it('keeps the stored scorecards in the view that is saved while the list is pending', async () => {
    const server = createTableServer({
      views: [viewOf(...STORED, 'property:language', ...OTHERS)],
      override: holding('scorecards.list').override,
    });
    const { user } = await openTable(VIEW_PATH, server);

    await toggleColumn(user, 'Language');
    await user.click(button('Update view'));

    await waitFor(() => {
      expect(server.calls('views.update')).toHaveLength(1);
    });
    expect(server.calls('views.update')[0]?.body).toHaveProperty(
      'config.columns',
      columns(...STORED, '-property:language', ...OTHERS),
    );
  });
});
