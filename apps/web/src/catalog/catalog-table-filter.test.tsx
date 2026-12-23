/**
 * The filter of the table: in the link, in the requests, in its states and in the saved views
 * (005 tasks 9.1, 9.2, 9.6 and 9.7, design D7 and Q10; spec "The catalog table can be
 * filtered" and "Users save table views"). The editor has its own tests in
 * `filter-menu.test.tsx`.
 *
 * Decisions this test pins:
 *
 * - The link is read decoded, so how it is encoded is left open. Without a view, whether "no
 *   filter" is `#filter=` or no fragment is left open too.
 * - A refused filter is one `alert`, with the buttons "Edit filter" and "Remove filter". The
 *   view selector, "Filter" and "Columns" can be used meanwhile.
 * - A malformed filter is carried through sign-in as it is: dropped, it would show every entity.
 * - While the link has a filter that cannot be read, "Update view" and "Save as new view" are not
 *   offered: they would save a view with no filter.
 * - A save that is refused because of the filter says so, and not that the name or the number of
 *   views is wrong.
 * - "Discard changes" with no view keeps the filter, as it keeps the page size.
 */
import type { RouterHistory } from '@tanstack/react-router';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import {
  CREATED_ID,
  MINE_ID,
  SERVER_TEXT,
  SHARED_ID,
  VIEW_CONFIG,
  VIEW_HEADERS,
  WAIT,
  apiError,
  button,
  createTableServer,
  expectAlert,
  expectHeaders,
  isOffered,
  json,
  limitError,
  openColumns,
  openTable,
  savedView,
  settle,
  toggleColumn,
  type TableServer,
  type User,
} from '../__fixtures__/table-customization.js';

/** The English text of every new `catalog` key. */
const TEXT = {
  'table.filter.empty': 'No entities match the filter.',
  'table.filter.edit': 'Edit filter',
  'table.filter.drop': 'Remove filter',
  'table.filter.retry': 'Try again',
  'table.filter.refused.invalid': 'The filter is not valid, so no entities are shown.',
  'table.filter.refused.slow': 'The filter takes too long. Make it narrower and try again.',
  'table.filter.refused.busy': 'Too many searches are running. Wait a moment and try again.',
  'table.filter.refused.tooLong':
    'The filter is too long for a link. Remove some values or a condition.',
  'table.filter.save.invalid': 'The filter is not valid, so the view was not saved.',
  'table.filter.shared': 'Everyone who can see this blueprint will see the values of the filter.',
} as const;

/** Texts of the editor that the page uses again. */
const MISSING = '"lifecycle" no longer exists.';
const NOT_VALID = 'The condition on "Tier" is not valid.';
const TOO_LARGE = 'The filter is too large. Remove some values or a condition.';

const LOCALES: Record<string, unknown> = import.meta.glob('../i18n/locales/*/catalog.json', {
  eager: true,
  import: 'default',
});

function localeText(locale: 'en' | 'es', key: string): unknown {
  return key
    .split('.')
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      LOCALES[`../i18n/locales/${locale}/catalog.json`],
    );
}

const TIME_ZONE = 'America/Montevideo';
const processEnv = (
  globalThis as unknown as { process: { env: Record<string, string | undefined> } }
).process.env;
let originalTimeZone: string | undefined;

beforeEach(() => {
  originalTimeZone = processEnv['TZ'];
  processEnv['TZ'] = TIME_ZONE;
  stubBrowser();
});

afterEach(() => {
  if (originalTimeZone === undefined) delete processEnv['TZ'];
  else processEnv['TZ'] = originalTimeZone;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Data

const and = (...rules: unknown[]) => ({ combinator: 'and', rules });
const tierIn = (...value: string[]) => ({ property: 'tier', operator: 'in', value });
const CRITICAL = and(tierIn('critical'));
const LOW = and(tierIn('low'));
/** Every character that a link could lose, and an email. */
const TRICKY = and({
  property: 'language',
  operator: '=',
  value: '100% #1 & "ñ" \\ mia@example.com',
});
/** `lifecycle` is not a property of the blueprint. */
const STALE = and(tierIn('critical'), { property: 'lifecycle', operator: '=', value: 'old' });
/** More than 2,000 characters of JSON, and inside the limits of the language. */
const LONG_VALUES = Array.from({ length: 40 }, (_, index) => String(index).padStart(60, 'x'));
const LONG = and({ property: 'language', operator: 'in', value: LONG_VALUES });

const FIRST_PAGE = { sort: 'identifier', order: 'asc', pageSize: 50, timeZone: TIME_ZONE };
const VIEW_PAGE = { sort: 'updatedAt', order: 'desc', pageSize: 25, timeZone: TIME_ZONE };

const FILTERED_CONFIG = { ...VIEW_CONFIG, filter: CRITICAL };
const MINE = savedView(MINE_ID, 'Latest', { config: FILTERED_CONFIG });
const SHARED = savedView(SHARED_ID, 'Team board', { visibility: 'shared', canUpdate: false });
const MINE_PATH = `/catalog/service?view=${MINE_ID}`;

const hashOf = (filter: unknown): string =>
  `#filter=${encodeURIComponent(typeof filter === 'string' ? filter : JSON.stringify(filter))}`;

const refusedAt = (path: string) => apiError(400, 'CATALOG_VALIDATION_FAILED', path);

/** `api` is critical and `worker` is low. */
const byTier = (query: unknown): string[] =>
  JSON.stringify(query).includes('low') ? ['worker'] : ['api'];

// ---------------------------------------------------------------------------
// Reading and driving the page

const fragment = ({ location }: RouterHistory): string => decodeURIComponent(location.hash);

/** The filter of the link: `undefined` for no fragment, and `null` for `#filter=`. */
function linkFilter(history: RouterHistory): unknown {
  const text = fragment(history);
  if (text === '') return undefined;
  expect(text).toMatch(/^#filter=/);
  const written = text.slice('#filter='.length);
  return written === '' ? null : (JSON.parse(written) as unknown);
}

const queryOf = ({ location }: RouterHistory): Record<string, string> =>
  Object.fromEntries(new URLSearchParams(location.search));

async function expectLinkFilter(history: RouterHistory, filter: unknown): Promise<void> {
  await waitFor(() => {
    expect(linkFilter(history)).toEqual(filter);
  }, WAIT);
}

const findRow = (identifier: string) => screen.findByRole('link', { name: identifier }, WAIT);
const row = (identifier: string) => screen.queryByRole('link', { name: identifier, hidden: true });
const filterButton = () => screen.getByRole('button', { name: /^Filter( \(\d+\))?$/ });
const selector = () => screen.getByRole('combobox', { name: 'View' });

/** Opens a table that has no rows to wait for. */
async function openWithoutRows(path: string, server: Pick<TableServer, 'fetch'>) {
  const user = userEvent.setup();
  const { history } = await renderCatalogApp(path, server);
  await screen.findByRole('heading', { name: 'Service' }, WAIT);
  return { user, history };
}

/** No entity is on the page, and the whole list was never asked for. */
async function expectNothingShown(server: TableServer): Promise<void> {
  await settle();
  expect(row('api')).toBeNull();
  expect(row('worker')).toBeNull();
  expect(server.entityQueries()).toEqual([]);
}

function expectUsableToolbar(): void {
  expect(selector()).toBeEnabled();
  expect(filterButton()).toBeEnabled();
  expect(button('Columns')).toBeEnabled();
}

async function openFilter(user: User): Promise<HTMLElement> {
  await user.click(filterButton());
  return screen.findByRole('dialog', { name: 'Filter' });
}

/** Changes the one condition of `CRITICAL` to `LOW` in the panel. */
async function changeToLow(user: User): Promise<void> {
  const panel = await openFilter(user);
  await user.click(within(panel).getByRole('checkbox', { name: 'critical' }));
  await user.click(within(panel).getByRole('checkbox', { name: 'low' }));
  await user.click(within(panel).getByRole('button', { name: 'Apply' }));
}

async function clearFilter(user: User): Promise<void> {
  const panel = await openFilter(user);
  await user.click(within(panel).getByRole('button', { name: 'Clear' }));
}

async function expectUpdateOffered(offered: boolean): Promise<void> {
  await waitFor(() => {
    expect(isOffered('Update view')).toBe(offered);
  }, WAIT);
}

describe('the texts', () => {
  it('has every text in both languages', () => {
    for (const [key, text] of Object.entries(TEXT)) {
      expect(localeText('en', key), key).toBe(text);
      expect(localeText('es', key), key).toEqual(expect.stringMatching(/\S/));
      expect(localeText('es', key), key).not.toBe(text);
    }
  });

  it('says in Spanish that the filter is not valid', async () => {
    window.localStorage.setItem('tayzu.locale', 'es');
    await openWithoutRows(`/catalog/service${hashOf('{')}`, createTableServer());

    await expectAlert(String(localeText('es', 'table.filter.refused.invalid')));
    expect(button(String(localeText('es', 'table.filter.edit')))).toBeEnabled();
    expect(button(String(localeText('es', 'table.filter.drop')))).toBeEnabled();
  });
});

describe('the filter and the requests (9.2)', () => {
  it('Filter by an enum', async () => {
    // GIVEN a blueprint with an enum `tier`, on its second page.
    const server = createTableServer({ paged: true });
    const { user, history } = await openTable('/catalog/service', server);
    await user.click(button('Next'));
    await waitFor(() => {
      expect(queryOf(history)).toEqual({ cursor: 'second-page' });
    });

    // WHEN a user adds the condition `tier` is one of `critical`.
    const panel = await openFilter(user);
    await user.click(within(panel).getByRole('button', { name: 'Add condition' }));
    await user.selectOptions(within(panel).getByRole('combobox', { name: 'Property' }), 'Tier');
    await user.selectOptions(
      within(panel).getByRole('combobox', { name: 'Operator' }),
      'is one of',
    );
    await user.click(within(panel).getByRole('checkbox', { name: 'critical' }));
    await user.click(within(panel).getByRole('button', { name: 'Apply' }));

    // THEN the table shows only those entities, from the first page.
    await waitFor(() => {
      expect(row('worker')).toBeNull();
      expect(row('api')).not.toBeNull();
    }, WAIT);
    expect(server.searches()).toEqual([{ query: CRITICAL, ...FIRST_PAGE }]);
    expect(queryOf(history)).toEqual({});
    await expectLinkFilter(history, CRITICAL);
    expect(filterButton()).toHaveTextContent('Filter (1)');
    expect(button('Previous')).toBeDisabled();
  });

  it('A shared link', async () => {
    // GIVEN a URL with a filter by "my teams".
    const mine = and({
      property: '$team',
      operator: 'in',
      value: { context: 'userTeams', property: '$identifier' },
    });
    const server = createTableServer();

    // WHEN a user of another team opens it.
    await openTable(`/catalog/service${hashOf(mine)}`, server, 'api');

    // THEN they see the entities of their own teams: the server is asked for the caller's.
    expect(server.searches()).toEqual([{ query: mine, ...FIRST_PAGE }]);
    expect(server.entityQueries()).toEqual([]);
    expect(row('worker')).toBeNull();
  });

  it.each(['', '#section', '#filter='])('uses the list, as before, with %j', async (hash) => {
    const server = createTableServer();
    await openTable(`/catalog/service${hash}`, server);
    await settle();

    expect(server.entityQueries()).toEqual([{ sort: 'identifier', order: 'asc', pageSize: '50' }]);
    expect(server.searches()).toEqual([]);
    expect(filterButton()).toHaveTextContent(/^Filter$/);
  });

  it('keeps the filter through a sort, a page size and the pages', async () => {
    const server = createTableServer({ paged: true });
    const { user, history } = await openTable(`/catalog/service${hashOf(TRICKY)}`, server, 'api');
    const sorted = { query: TRICKY, ...FIRST_PAGE, sort: 'title' };

    await user.click(button('Title'));
    await waitFor(() => {
      expect(server.searches().at(-1)).toEqual(sorted);
    });
    await expectLinkFilter(history, TRICKY);

    await user.selectOptions(screen.getByRole('combobox', { name: 'Rows per page' }), '100');
    await waitFor(() => {
      expect(server.searches().at(-1)).toEqual({ ...sorted, pageSize: 100 });
    });
    await expectLinkFilter(history, TRICKY);

    await waitFor(() => {
      expect(button('Next')).toBeEnabled();
    });
    await user.click(button('Next'));
    await waitFor(() => {
      expect(server.searches().at(-1)).toEqual({
        ...sorted,
        pageSize: 100,
        cursor: 'second-page',
      });
    });
    await expectLinkFilter(history, TRICKY);

    await user.click(button('Previous'));
    await waitFor(() => {
      expect(queryOf(history)).toEqual({ sort: 'title', order: 'asc', pageSize: '100' });
    });
    await expectLinkFilter(history, TRICKY);
    expect(server.entityQueries()).toEqual([]);
  });

  it('drops a cursor it did not reach, and keeps the filter', async () => {
    const server = createTableServer();
    const { history } = await openTable(
      `/catalog/service?cursor=from-elsewhere${hashOf(TRICKY)}`,
      server,
      'api',
    );

    await waitFor(() => {
      expect(queryOf(history)).toEqual({});
    });
    await expectLinkFilter(history, TRICKY);
    expect(server.searches()).toEqual([{ query: TRICKY, ...FIRST_PAGE }]);
    expect(server.entityQueries()).toEqual([]);
  });

  it('starts again on the first page of the filter when the server refuses the cursor', async () => {
    const server = createTableServer({
      paged: true,
      override: (operation, { body }) =>
        operation === 'entities.query' && (body as { cursor?: string }).cursor !== undefined
          ? refusedAt('/cursor')
          : undefined,
    });
    const { user, history } = await openTable(`/catalog/service${hashOf(CRITICAL)}`, server, 'api');

    await user.click(button('Next'));

    await waitFor(() => {
      expect(server.searches()).toContainEqual({
        query: CRITICAL,
        ...FIRST_PAGE,
        cursor: 'second-page',
      });
      expect(queryOf(history)).toEqual({});
    }, WAIT);
    expect(await findRow('api')).toBeInTheDocument();
    await expectLinkFilter(history, CRITICAL);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(server.entityQueries()).toEqual([]);
  });

  it('goes back and forward between filters', async () => {
    const server = createTableServer({ matches: byTier });
    const { user, history } = await openTable(`/catalog/service${hashOf(CRITICAL)}`, server, 'api');
    await changeToLow(user);
    expect(await findRow('worker')).toBeInTheDocument();
    await expectLinkFilter(history, LOW);

    act(() => {
      history.back();
    });
    expect(await findRow('api')).toBeInTheDocument();
    await expectLinkFilter(history, CRITICAL);
    expect(row('worker')).toBeNull();

    act(() => {
      history.forward();
    });
    expect(await findRow('worker')).toBeInTheDocument();
    await expectLinkFilter(history, LOW);
    expect(row('api')).toBeNull();
  });

  it('refuses to apply a filter that is too long for a link, and changes nothing', async () => {
    const server = createTableServer();
    const { user, history } = await openTable(`/catalog/service${hashOf(CRITICAL)}`, server, 'api');
    const panel = await openFilter(user);
    await user.click(within(panel).getByRole('button', { name: 'Add condition' }));
    const added = within(within(panel).getByRole('group', { name: 'Condition 2' }));
    await user.selectOptions(added.getByRole('combobox', { name: 'Property' }), 'Language');
    await user.selectOptions(added.getByRole('combobox', { name: 'Operator' }), 'is one of');
    fireEvent.change(added.getByRole('textbox', { name: 'Values, one per line' }), {
      target: { value: LONG_VALUES.join('\n') },
    });

    await user.click(within(panel).getByRole('button', { name: 'Apply' }));

    await expectAlert(TEXT['table.filter.refused.tooLong']);
    await settle();
    expect(linkFilter(history)).toEqual(CRITICAL);
    expect(server.searches()).toHaveLength(1);
    expect(server.entityQueries()).toEqual([]);
    expect(row('api')).not.toBeNull();
  });
});

describe('the states of a filter (9.6)', () => {
  it('says that the filter matches nothing, and not that the catalog is empty', async () => {
    const server = createTableServer({ matches: () => [] });
    await openWithoutRows(`/catalog/service${hashOf(CRITICAL)}`, server);

    expect(await screen.findByText(TEXT['table.filter.empty'], {}, WAIT)).toBeInTheDocument();
    expect(screen.queryByText('No entities yet.')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expectUsableToolbar();
  });

  it.each([
    ['is not JSON', '{"combinator":'],
    ['has an unsafe key', '{"combinator":"and","rules":[{"__proto__":{}}]}'],
    ['is too long', JSON.stringify(LONG)],
  ])('A malformed filter in the URL: one that %s', async (_name, written) => {
    // WHEN a user opens a URL whose filter is not valid JSON or is too long.
    const server = createTableServer({ views: [MINE] });
    const { user, history } = await openWithoutRows(`${MINE_PATH}${hashOf(written)}`, server);

    // THEN the table shows no entity and says that the filter is not valid.
    await expectAlert(TEXT['table.filter.refused.invalid']);
    await expectNothingShown(server);
    expect(server.searches()).toEqual([]);
    expectUsableToolbar();

    // Nothing that can be saved is shown.
    expect(isOffered('Update view')).toBe(false);
    expect(isOffered('Save as new view')).toBe(false);

    await user.click(button(TEXT['table.filter.edit']));
    const panel = await screen.findByRole('dialog', { name: 'Filter' });
    expect(within(panel).queryAllByRole('group', { name: /^Condition/ })).toEqual([]);
    await user.keyboard('{Escape}');

    // No filter, over a view that has one.
    await user.click(button(TEXT['table.filter.drop']));
    expect(await findRow('worker')).toBeInTheDocument();
    await expectLinkFilter(history, null);
    expect(server.searches()).toEqual([]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('A property that no longer exists', async () => {
    // GIVEN a link with a filter on a property removed from the blueprint.
    const server = createTableServer({
      override: (operation) =>
        operation === 'entities.query' ? refusedAt('/query/rules/1/property') : undefined,
    });

    // WHEN a user opens it.
    const { user, history } = await openWithoutRows(`/catalog/service${hashOf(STALE)}`, server);

    // THEN the table shows no entity, names the problem, and offers to edit or remove the filter.
    await expectAlert(TEXT['table.filter.refused.invalid']);
    await expectAlert(MISSING);
    await expectNothingShown(server);
    expectUsableToolbar();
    expect(linkFilter(history)).toEqual(STALE);

    await user.click(button(TEXT['table.filter.edit']));
    const panel = await screen.findByRole('dialog', { name: 'Filter' });
    expect(within(panel).getByRole('group', { name: 'Condition 2' })).toHaveTextContent(MISSING);
    await user.keyboard('{Escape}');

    await user.click(button(TEXT['table.filter.drop']));
    expect(await findRow('worker')).toBeInTheDocument();
    expect(linkFilter(history) ?? null).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['/query/rules/0/value', NOT_VALID],
    // About the whole filter, so there is no condition to name.
    ['/query', undefined],
  ])('says why when only the server refuses the filter, at %s', async (path, problem) => {
    const server = createTableServer({
      override: (operation) => (operation === 'entities.query' ? refusedAt(path) : undefined),
    });
    await openWithoutRows(`/catalog/service${hashOf(CRITICAL)}`, server);

    await expectAlert(TEXT['table.filter.refused.invalid']);
    if (problem === undefined) {
      expect(screen.getByRole('alert')).not.toHaveTextContent('The condition on');
    } else {
      await expectAlert(problem);
    }
    await expectNothingShown(server);
    expect(server.searches()).toHaveLength(1);
    expectUsableToolbar();
  });

  it.each([
    ['filter.duration', TEXT['table.filter.refused.slow']],
    ['filter.maxBytes', TOO_LARGE],
    ['filter.maxHops', TOO_LARGE],
  ])('explains the limit %s', async (limit, message) => {
    const server = createTableServer({
      override: (operation) => (operation === 'entities.query' ? limitError(limit) : undefined),
    });
    await openWithoutRows(`/catalog/service${hashOf(CRITICAL)}`, server);

    await expectAlert(message);
    await expectNothingShown(server);
    // The same search would only cost the same again.
    expect(server.searches()).toHaveLength(1);
    expectUsableToolbar();
  });

  it('offers to try again when too many searches are running', async () => {
    let isBusy = true;
    const server = createTableServer({
      override: (operation) =>
        operation === 'entities.query' && isBusy ? limitError('filter.concurrency') : undefined,
    });
    const { user, history } = await openWithoutRows(`/catalog/service${hashOf(CRITICAL)}`, server);
    await expectAlert(TEXT['table.filter.refused.busy']);
    await expectNothingShown(server);
    expectUsableToolbar();
    isBusy = false;

    await user.click(button(TEXT['table.filter.retry']));

    expect(await findRow('api')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(server.searches()).toHaveLength(2);
    expect(linkFilter(history)).toEqual(CRITICAL);
  });
});

describe('the filter in the views (9.7)', () => {
  const MAY = { canUpdate: true };

  it('A view with a filter', async () => {
    const shared = { ...SHARED, config: FILTERED_CONFIG };
    let release: (response: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const server = createTableServer({
      views: [shared],
      override: (operation) => (operation === 'views.list' ? pending : undefined),
    });
    const { history } = await renderCatalogApp(`/catalog/service?view=${SHARED_ID}`, server);
    await waitFor(() => {
      expect(server.calls('views.list')).toHaveLength(1);
    }, WAIT);
    await expectNothingShown(server);

    release(json(200, { items: [shared] }));

    expect(await findRow('api')).toBeInTheDocument();
    await expectHeaders(VIEW_HEADERS);
    expect(server.searches()).toEqual([{ query: CRITICAL, ...VIEW_PAGE }]);
    expect(server.entityQueries()).toEqual([]);
    expect(filterButton()).toHaveTextContent('Filter (1)');
    expect(linkFilter(history)).toBeUndefined();
  });

  it('opens a view whose filter is too long for a link', async () => {
    const view = savedView(MINE_ID, 'Latest', { config: { ...VIEW_CONFIG, filter: LONG } });
    const server = createTableServer({ views: [view] });
    await openTable(MINE_PATH, server, 'api');
    expect(server.searches()).toEqual([{ query: LONG, ...VIEW_PAGE }]);
  });

  it('saves a changed filter in the view', async () => {
    const server = createTableServer({ views: [MINE], matches: byTier });
    const { user } = await openTable(MINE_PATH, server, 'api');
    await expectUpdateOffered(false);
    await changeToLow(user);
    expect(await findRow('worker')).toBeInTheDocument();
    await expectUpdateOffered(true);

    await user.click(button('Update view'));

    await waitFor(() => {
      expect(server.calls('views.update').map(({ body }) => body)).toEqual([
        { name: 'Latest', config: { ...VIEW_CONFIG, filter: LOW }, expectedVersion: 4 },
      ]);
    });
    // The stored filter comes back with its keys in another order.
    await expectUpdateOffered(false);
    expect(row('worker')).not.toBeNull();
    expect(row('api')).toBeNull();
  });

  it('saves a view without the filter that was removed', async () => {
    const server = createTableServer({ views: [MINE] });
    const { user, history } = await openTable(MINE_PATH, server, 'api');
    await clearFilter(user);
    expect(await findRow('worker')).toBeInTheDocument();
    await expectLinkFilter(history, null);
    await expectUpdateOffered(true);

    await user.click(button('Update view'));

    await waitFor(() => {
      expect(server.calls('views.update').map(({ body }) => body)).toEqual([
        { name: 'Latest', config: VIEW_CONFIG, expectedVersion: 4 },
      ]);
    });
    await expectUpdateOffered(false);
    expect(row('worker')).not.toBeNull();
  });

  it("brings the view's filter back when the changes are discarded", async () => {
    const server = createTableServer({ views: [MINE], matches: byTier });
    const { user, history } = await openTable(MINE_PATH, server, 'api');
    await changeToLow(user);
    expect(await findRow('worker')).toBeInTheDocument();

    const panel = await openColumns(user);
    await user.click(within(panel).getByRole('button', { name: 'Discard changes' }));

    await waitFor(() => {
      expect(row('api')).not.toBeNull();
      expect(row('worker')).toBeNull();
    }, WAIT);
    await expectLinkFilter(history, undefined);
    await expectUpdateOffered(false);
    expect(server.writes()).toEqual([]);
  });

  it.each([
    ['Save as new view', 'Save', { visibility: 'shared', name: 'Low' }],
    ['Share a copy', 'Share', { visibility: 'shared', name: 'LatestLow' }],
  ])('sends the filter shown with "%s", and says who sees it', async (action, confirm, sent) => {
    const server = createTableServer({ layout: MAY, views: [MINE], matches: byTier });
    const { user, history } = await openTable(`${MINE_PATH}${hashOf(LOW)}`, server, 'worker');
    await user.click(button(action));
    const dialog = await screen.findByRole('dialog', { name: action });
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Low');
    if (action === 'Save as new view') {
      // Nobody else sees a personal view.
      expect(dialog).not.toHaveTextContent(TEXT['table.filter.shared']);
      await user.click(within(dialog).getByRole('checkbox', { name: 'Share with everyone' }));
    }
    expect(dialog).toHaveTextContent(TEXT['table.filter.shared']);

    await user.click(within(dialog).getByRole('button', { name: confirm }));

    await waitFor(() => {
      expect(queryOf(history)).toEqual({ view: CREATED_ID });
    }, WAIT);
    await expectLinkFilter(history, undefined);
    expect(server.writes().map(({ body }) => body)).toEqual([
      { ...sent, config: { ...VIEW_CONFIG, filter: LOW } },
    ]);
    expect(await findRow('worker')).toBeInTheDocument();
    await expectUpdateOffered(false);
  });

  it('says nothing about a filter when what is shared has none', async () => {
    const server = createTableServer({ layout: MAY, views: [MINE] });
    const { user } = await openTable(`${MINE_PATH}#filter=`, server);
    await user.click(button('Share a copy'));
    const dialog = await screen.findByRole('dialog', { name: 'Share a copy' });
    expect(dialog).not.toHaveTextContent(TEXT['table.filter.shared']);
  });

  it.each([
    ['Team board', { view: SHARED_ID }],
    ['Default', {}],
  ])('drops the filter of the link when "%s" is opened', async (name, query) => {
    const server = createTableServer({ views: [MINE, SHARED], matches: byTier });
    const { user, history } = await openTable(`${MINE_PATH}${hashOf(CRITICAL)}`, server, 'api');

    await user.selectOptions(selector(), name);

    // Neither has a filter, so both entities are there.
    expect(await findRow('worker')).toBeInTheDocument();
    expect(queryOf(history)).toEqual(query);
    await expectLinkFilter(history, undefined);
  });

  it('renames a view with its stored filter as it is, and keeps the one shown', async () => {
    const config = { ...VIEW_CONFIG, filter: STALE };
    const server = createTableServer({ views: [savedView(MINE_ID, 'Latest', { config })] });
    const { user, history } = await openTable(`${MINE_PATH}${hashOf(LOW)}`, server, 'api');
    await user.click(button('Rename view'));
    const dialog = await screen.findByRole('dialog', { name: 'Rename view' });
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), ' 2');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(server.calls('views.update').map(({ body }) => body)).toEqual([
        { name: 'Latest 2', config, expectedVersion: 4 },
      ]);
    });
    await expectUpdateOffered(true);
    expect(linkFilter(history)).toEqual(LOW);
  });

  it('is not a change of the layout without a view', async () => {
    const server = createTableServer({ layout: MAY });
    const { user, history } = await openTable(`/catalog/service${hashOf(CRITICAL)}`, server, 'api');
    await openColumns(user);
    expect(isOffered('Save for everyone')).toBe(false);
    expect(isOffered('Discard changes')).toBe(false);
    await user.keyboard('{Escape}');

    await toggleColumn(user, 'URL');
    await openColumns(user);
    await user.click(button('Discard changes'));
    await user.keyboard('{Escape}');
    await toggleColumn(user, 'URL');
    await openColumns(user);
    await user.click(button('Save for everyone'));

    await waitFor(() => {
      expect(server.writes()).toHaveLength(1);
    });
    expect(JSON.stringify(server.writes()[0]?.body)).not.toContain('filter');
    expect(linkFilter(history)).toEqual(CRITICAL);
    expect(row('worker')).toBeNull();
    expect(server.entityQueries()).toEqual([]);
  });

  it('shows no entity when the stored filter is no longer valid', async () => {
    const config = { ...VIEW_CONFIG, filter: STALE };
    const server = createTableServer({
      views: [savedView(MINE_ID, 'Latest', { config })],
      override: (operation) =>
        operation === 'entities.query' ? refusedAt('/query/rules/1/property') : undefined,
    });
    const { user, history } = await openWithoutRows(MINE_PATH, server);
    await expectAlert(TEXT['table.filter.refused.invalid']);
    await expectAlert(MISSING);
    await expectNothingShown(server);
    expectUsableToolbar();

    await user.click(button(TEXT['table.filter.drop']));

    expect(await findRow('worker')).toBeInTheDocument();
    await expectLinkFilter(history, null);
    await expectUpdateOffered(true);
  });

  it.each([
    [
      'is not valid',
      () => refusedAt('/config/filter/rules/0/value'),
      TEXT['table.filter.save.invalid'],
    ],
    ['is too large', () => limitError('filter.maxBytes'), TOO_LARGE],
  ])('A filter that is not valid: the save says that it %s', async (_name, refuse, message) => {
    const server = createTableServer({
      views: [MINE],
      override: (operation) => (operation === 'views.update' ? refuse() : undefined),
    });
    const { user } = await openTable(`${MINE_PATH}${hashOf(LOW)}`, server, 'api');
    await expectUpdateOffered(true);

    await user.click(button('Update view'));

    await expectAlert(message);
    await expectUpdateOffered(true);
  });
});

describe('the filter through sign-in and the gate pages (9.1)', () => {
  type Session = 'none' | 'signed-out' | 'password_change_required' | 'mfa_enrolment_required';

  /** `server` with a session that can end, and the calls that change it. */
  function withSession(server: TableServer, initial: Session) {
    let session = initial;
    const fetch = async (input: Request, init?: RequestInit): Promise<Response> => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      switch (pathname) {
        case '/api/auth/sign-in/email':
        case '/api/auth/change-password':
        case '/api/auth/two-factor/verify-totp':
          session = 'none';
          return json(200, {});
        case '/api/auth/two-factor/enable':
          return json(200, { totpURI: 'otpauth://totp/Tayzu:mia?secret=ABC', backupCodes: ['a'] });
        case '/api/auth/sign-out':
          session = 'signed-out';
          return json(200, {});
      }
      if (session === 'signed-out') return apiError(401, 'CATALOG_CONTEXT_REQUIRED');
      const response = await server.fetch(request);
      if (pathname !== '/v1/me') return response;
      return json(200, { ...((await response.json()) as object), gate: session });
    };
    return {
      fetch,
      end: (): void => {
        session = 'signed-out';
      },
    };
  }

  async function expectPath(history: RouterHistory, path: string): Promise<void> {
    await waitFor(() => {
      expect(history.location.pathname).toBe(path);
    }, WAIT);
  }

  async function signIn(user: User): Promise<void> {
    await user.type(await screen.findByLabelText('Email', {}, WAIT), 'mia@example.com');
    await user.type(screen.getByLabelText('Password'), 'Account-Password-2026!');
    await user.click(button('Sign in'));
  }

  it.each([
    ['a filter', hashOf(TRICKY)],
    ['no filter over a view', '#filter='],
    ['a malformed filter', hashOf('{"combinator":')],
  ])('keeps %s in the fragment of the sign-in page, and gives it back', async (_name, hash) => {
    const server = createTableServer({ views: [MINE] });
    const user = userEvent.setup();
    const path = `${MINE_PATH}&sort=title`;
    const { history } = await renderCatalogApp(`${path}${hash}`, withSession(server, 'signed-out'));

    await expectPath(history, '/sign-in');
    // The query of a link is in the access logs.
    expect(queryOf(history)).toEqual({ returnTo: path });
    expect(fragment(history)).toBe(decodeURIComponent(hash));

    await signIn(user);

    await expectPath(history, '/catalog/service');
    expect(queryOf(history)).toEqual({ view: MINE_ID, sort: 'title' });
    expect(fragment(history)).toBe(decodeURIComponent(hash));
    await screen.findByRole('heading', { name: 'Service' }, WAIT);
  });

  it('keeps the filter when the session ends while the table is open', async () => {
    const server = createTableServer();
    const session = withSession(server, 'none');
    const { user, history } = await openTable(`/catalog/service${hashOf(TRICKY)}`, session, 'api');
    session.end();
    await user.click(button('Title'));

    await expectPath(history, '/sign-in');
    expect(queryOf(history)).toEqual({ returnTo: '/catalog/service?sort=title&order=asc' });
    expect(linkFilter(history)).toEqual(TRICKY);

    await signIn(user);

    expect(await findRow('api')).toBeInTheDocument();
    expect(linkFilter(history)).toEqual(TRICKY);
    expect(server.entityQueries()).toEqual([]);
  });

  it('keeps the filter through the change of a temporary password', async () => {
    const server = createTableServer();
    const user = userEvent.setup();
    const { history } = await renderCatalogApp(
      `/catalog/service${hashOf(TRICKY)}`,
      withSession(server, 'password_change_required'),
    );
    await expectPath(history, '/change-password');
    expect(queryOf(history)).toEqual({ returnTo: '/catalog/service' });
    expect(linkFilter(history)).toEqual(TRICKY);

    await user.type(await screen.findByLabelText('Current password', {}, WAIT), 'Temporary-1!');
    await user.type(screen.getByLabelText('New password'), 'Account-Password-2026!');
    await user.type(screen.getByLabelText('Confirm new password'), 'Account-Password-2026!');
    await user.click(button('Change password'));

    expect(await findRow('api')).toBeInTheDocument();
    expect(linkFilter(history)).toEqual(TRICKY);
  });

  it('keeps the filter through the enrolment of a second factor', async () => {
    const server = createTableServer();
    const user = userEvent.setup();
    const { history } = await renderCatalogApp(
      `/catalog/service${hashOf(TRICKY)}`,
      withSession(server, 'mfa_enrolment_required'),
    );
    await expectPath(history, '/mfa/enrol');
    expect(queryOf(history)).toEqual({ returnTo: '/catalog/service' });
    expect(linkFilter(history)).toEqual(TRICKY);

    await user.type(await screen.findByLabelText('Password', {}, WAIT), 'Account-Password-2026!');
    await user.click(button('Continue'));
    await user.click(await screen.findByRole('checkbox', {}, WAIT));
    await user.click(button('Continue'));
    await user.type(await screen.findByLabelText('Authentication code', {}, WAIT), '246810');
    await user.click(button('Verify'));

    expect(await findRow('api')).toBeInTheDocument();
    expect(linkFilter(history)).toEqual(TRICKY);
  });

  it.each([
    '/catalog/service#section',
    `/catalog/service/api${hashOf(CRITICAL)}`,
    `/search${hashOf(CRITICAL)}`,
  ])('drops the fragment of %s, which is not a filter of the table', async (path) => {
    const { history } = await renderCatalogApp(
      path,
      withSession(createTableServer(), 'signed-out'),
    );
    await expectPath(history, '/sign-in');
    expect(fragment(history)).toBe('');
  });

  it('leaves no filter behind when the user signs out', async () => {
    const session = withSession(createTableServer(), 'none');
    const { user, history } = await openTable(`/catalog/service${hashOf(TRICKY)}`, session, 'api');
    await user.click(button('User menu'));
    await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));

    await expectPath(history, '/sign-in');
    expect(fragment(history)).toBe('');
    expect(document.body.textContent).not.toContain(SERVER_TEXT);
  });
});
