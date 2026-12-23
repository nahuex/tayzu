/**
 * The table page and the saved views (047 tasks 12.1 to 12.4, design D5 and D8; spec "The
 * catalog pages follow the layout and the active view").
 *
 * Decisions this test pins:
 *
 * - The view of the URL is looked for among the caller's views of this blueprint. One that is
 *   not there (someone else's, of another blueprint, deleted or malformed) falls back to the
 *   layout with one `status` notice. Whether it stays in the URL is left open.
 * - The selector is a combobox named "View" with the option "Default" and the groups "My
 *   views" and "Shared views". The active view is the selected option, and a `status` says
 *   "View: <name>" after a change. Choosing a view leaves only `view` in the URL, so its own
 *   sort and page size apply.
 * - The actions on views are buttons of the page. "Save as new view", "Rename view" and
 *   "Share a copy" open a dialog of the same name with a "Name" field, filled with the current
 *   name for the last two. A refused write keeps the dialog and what was typed.
 * - A sort or a page size that differs from the active view is a change of it, like a column.
 * - A newer version of the active view that a background read brings is shown when there is
 *   nothing to lose. With unsaved changes it is not, and updating sends their first version.
 * - The saved columns are every column, hidden ones included.
 * - "Share with everyone" and "Share a copy" depend on `layouts.get`'s `canUpdate`, and never
 *   on the caller's role: the signed-in user is always a member.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import {
  AUTHORED,
  CREATED_ID,
  FOREIGN_ID,
  LAYOUT,
  LAYOUT_HEADERS,
  MINE_ID,
  OTHER_BLUEPRINT_ID,
  SHARED_ID,
  TEXT,
  VIEW_CONFIG,
  VIEW_HEADERS,
  WAIT,
  apiError,
  button,
  columns,
  createTableServer,
  expectAlert,
  expectAnnounced,
  expectHeaders,
  headers,
  isOffered,
  json,
  openTable,
  savedView,
  settle,
  toggleColumn,
  type User,
} from '../__fixtures__/table-customization.js';

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const STORED = { layout: LAYOUT, version: 3 };
const MINE = savedView(MINE_ID, 'Latest');
const SHARED = savedView(SHARED_ID, 'Team board', { visibility: 'shared', canUpdate: false });
const VIEW_QUERY = { sort: 'updatedAt', order: 'desc', pageSize: '25' };

/** The connection comes back: the app reads what it shows again, in the background. */
function reconnect(): void {
  act(() => {
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
  });
}

function selector(): HTMLElement {
  return screen.getByRole('combobox', { name: 'View' });
}

async function expectActiveView(name: string): Promise<void> {
  await waitFor(() => {
    expect(within(selector()).getByRole('option', { name, selected: true })).toBeInTheDocument();
  }, WAIT);
}

function optionsOf(group: string): string[] {
  return within(within(selector()).getByRole('group', { name: group }))
    .getAllByRole('option')
    .map((option) => option.textContent.trim());
}

/** Opens the dialog of an action on views, and answers it with its "Name" field. */
async function openNameDialog(user: User, action: string) {
  await user.click(button(action));
  const dialog = await screen.findByRole('dialog', { name: action });
  return { dialog, name: within(dialog).getByRole('textbox', { name: 'Name' }) };
}

describe('the view in the URL (12.1)', () => {
  it('A link with a view', async () => {
    // GIVEN a shared view that sorts by update time, over a layout with another sort.
    const server = createTableServer({ layout: STORED, views: [MINE, SHARED] });

    // WHEN another user of the tenant opens the table's URL with that view.
    const { urlSearch } = await openTable(`/catalog/service?view=${SHARED_ID}`, server);

    // THEN the table shows that view's columns and sort.
    await expectHeaders(VIEW_HEADERS);
    expect(server.entityQueries()).toEqual([VIEW_QUERY]);
    expect(screen.getByRole('columnheader', { name: 'Updated' })).toHaveAttribute(
      'aria-sort',
      'descending',
    );
    expect(urlSearch()).toEqual({ view: SHARED_ID });
  });

  it('requests the entities once, and only when the view of the URL is known', async () => {
    let release: (response: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const server = createTableServer({
      views: [MINE],
      override: (operation) => (operation === 'views.list' ? pending : undefined),
    });
    await renderCatalogApp(`/catalog/service?view=${MINE_ID}`, server);
    await waitFor(() => {
      expect(server.calls('views.list')).toHaveLength(1);
    }, WAIT);
    await settle();
    expect(server.entityQueries()).toEqual([]);

    release(json(200, { items: [MINE] }));

    await screen.findByRole('link', { name: 'worker' }, WAIT);
    await settle();
    expect(server.entityQueries()).toEqual([VIEW_QUERY]);
  });

  it.each([
    ["A link with someone else's personal view", FOREIGN_ID],
    ['A link with a view of another blueprint', OTHER_BLUEPRINT_ID],
    ['A link with a malformed view', 'not-a-uuid'],
  ])('%s uses the layout and says that the view does not exist', async (_name, id) => {
    const server = createTableServer({
      layout: STORED,
      views: [
        MINE,
        savedView(OTHER_BLUEPRINT_ID, 'Releases', {
          blueprint: 'deployment',
          visibility: 'shared',
        }),
      ],
    });
    await openTable(`/catalog/service?view=${id}`, server);

    await expectAnnounced(TEXT['table.notice.viewNotFound']);
    await expectHeaders(LAYOUT_HEADERS);
    expect(server.entityQueries()).toEqual([{ sort: 'title', order: 'desc', pageSize: '50' }]);
    await expectActiveView('Default');
    expect(document.body.textContent).not.toContain('Releases');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('works with a view in the URL when the views cannot be read', async () => {
    const server = createTableServer({
      views: [MINE],
      override: (operation) =>
        operation === 'views.list' ? apiError(500, 'INTERNAL_SERVER_ERROR') : undefined,
    });
    await openTable(`/catalog/service?view=${MINE_ID}`, server);

    await expectAnnounced(TEXT['table.notice.viewsUnavailable']);
    expect(headers()).toEqual(AUTHORED);
    // Nobody knows whether it exists.
    expect(screen.queryByText(TEXT['table.notice.viewNotFound'])).toBeNull();
  });

  it('puts the sort and the page size of the URL before those of the view', async () => {
    const server = createTableServer({ layout: STORED, views: [MINE] });
    const { urlSearch } = await openTable(
      `/catalog/service?view=${MINE_ID}&sort=identifier&order=asc&pageSize=50`,
      server,
    );

    await expectHeaders(VIEW_HEADERS);
    expect(server.entityQueries()).toEqual([{ sort: 'identifier', order: 'asc', pageSize: '50' }]);
    // They are defaults of the page, but the user chose them.
    expect(urlSearch()).toEqual({
      view: MINE_ID,
      sort: 'identifier',
      order: 'asc',
      pageSize: '50',
    });
  });

  it('keeps the view, and a chosen default, in the URL when the user sorts and sizes the page', async () => {
    const server = createTableServer({ views: [MINE] });
    const { user, urlSearch } = await openTable(`/catalog/service?view=${MINE_ID}`, server);

    await user.click(button('Identifier'));
    await waitFor(() => {
      expect(urlSearch()).toEqual({ view: MINE_ID, sort: 'identifier', order: 'asc' });
    });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Rows per page' }), '50');
    await waitFor(() => {
      expect(urlSearch()).toEqual({
        view: MINE_ID,
        sort: 'identifier',
        order: 'asc',
        pageSize: '50',
      });
    });
    expect(server.entityQueries().at(-1)).toEqual({
      sort: 'identifier',
      order: 'asc',
      pageSize: '50',
    });
  });

  it('shows a stored page size that the app does not offer as one more option', async () => {
    const view = savedView(MINE_ID, 'Latest', { config: { ...VIEW_CONFIG, pageSize: 30 } });
    const server = createTableServer({ views: [view] });
    await openTable(`/catalog/service?view=${MINE_ID}`, server);

    const sizes = screen.getByRole('combobox', { name: 'Rows per page' });
    expect(within(sizes).getByRole('option', { name: '30', selected: true })).toBeInTheDocument();
    const offered = within(sizes)
      .getAllByRole('option')
      .map((option) => Number(option.textContent));
    expect(offered.sort((a, b) => a - b)).toEqual([25, 30, 50, 100]);
    expect(server.entityQueries()).toEqual([{ ...VIEW_QUERY, pageSize: '30' }]);
  });

  it('starts on the first page when the view changes', async () => {
    const server = createTableServer({ views: [MINE], paged: true });
    const { user, urlSearch } = await openTable('/catalog/service', server);
    await user.click(button('Next'));
    await waitFor(() => {
      expect(urlSearch()).toEqual({ cursor: 'second-page' });
    });

    await user.selectOptions(selector(), 'Latest');

    await waitFor(() => {
      expect(urlSearch()).toEqual({ view: MINE_ID });
    });
    await expectHeaders(VIEW_HEADERS);
    await waitFor(() => {
      expect(server.entityQueries().at(-1)).toEqual(VIEW_QUERY);
    });
    expect(button('Previous')).toBeDisabled();
  });
});

describe('the view selector (12.2)', () => {
  it('shows the personal and the shared views apart, and which one is active', async () => {
    await openTable('/catalog/service', createTableServer({ views: [SHARED, MINE] }));

    expect(optionsOf('My views')).toEqual(['Latest']);
    expect(optionsOf('Shared views')).toEqual(['Team board']);
    expect(within(selector()).getAllByRole('option')).toHaveLength(3);
    await expectActiveView('Default');
  });

  it('changes the view, announces it and goes back to the default', async () => {
    const server = createTableServer({ layout: STORED, views: [MINE, SHARED] });
    const { user, urlSearch } = await openTable(
      '/catalog/service?sort=identifier&order=asc&pageSize=100',
      server,
    );

    await user.selectOptions(selector(), 'Team board');
    await expectAnnounced('View: Team board');
    await expectActiveView('Team board');
    expect(urlSearch()).toEqual({ view: SHARED_ID });
    await expectHeaders(VIEW_HEADERS);
    await waitFor(() => {
      expect(server.entityQueries().at(-1)).toEqual(VIEW_QUERY);
    });

    await user.selectOptions(selector(), 'Default');
    await expectAnnounced('View: Default');
    await expectActiveView('Default');
    expect(urlSearch()).toEqual({});
    await expectHeaders(LAYOUT_HEADERS);
  });
});

describe('saving views (12.3)', () => {
  const WITHOUT_LANGUAGE = {
    ...VIEW_CONFIG,
    columns: columns(
      'identifier',
      'updatedAt',
      'title',
      '-property:language',
      '-property:tier',
      '-property:url',
    ),
  };

  it('saves what is shown as a new personal view, and opens it', async () => {
    const server = createTableServer();
    const { user, urlSearch } = await openTable(
      '/catalog/service?sort=title&order=desc&pageSize=100',
      server,
    );
    await toggleColumn(user, 'URL');

    const { dialog, name } = await openNameDialog(user, 'Save as new view');
    await user.type(name, 'By title');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await expectActiveView('By title');
    expect(optionsOf('My views')).toEqual(['By title']);
    expect(urlSearch().view).toBe(CREATED_ID);
    expect(server.calls('views.create').map(({ target, body }) => ({ target, body }))).toEqual([
      {
        target: 'service',
        body: {
          visibility: 'personal',
          name: 'By title',
          config: {
            formatVersion: 1,
            columns: columns(
              'identifier',
              'title',
              'property:tier',
              'property:language',
              '-property:url',
              'updatedAt',
            ),
            sort: { field: 'title', order: 'desc' },
            pageSize: 100,
          },
        },
      },
    ]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(headers()).toEqual(['Identifier', 'Title', 'Tier', 'Language', 'Updated']);
  });

  it.each([
    ['the limit of views', 422, 'CATALOG_LIMIT_EXCEEDED', undefined, 'table.views.error.limit'],
    ['a taken name', 409, 'CATALOG_ALREADY_EXISTS', undefined, 'table.views.error.nameTaken'],
    ['an invalid name', 400, 'CATALOG_VALIDATION_FAILED', '/name', 'table.views.error.invalidName'],
    ['a refusal', 403, 'AUTH_FORBIDDEN', undefined, 'table.views.error.forbidden'],
    ['a failure', 500, 'INTERNAL_SERVER_ERROR', undefined, 'table.views.error.server'],
  ] as const)(
    'explains %s, and keeps the dialog and the name',
    async (_name, status, code, path, message) => {
      const server = createTableServer({
        override: (operation) =>
          operation === 'views.create' ? apiError(status, code, path) : undefined,
      });
      const { user } = await openTable('/catalog/service', server);
      const { dialog, name } = await openNameDialog(user, 'Save as new view');
      await user.type(name, 'Latest');

      await user.click(within(dialog).getByRole('button', { name: 'Save' }));

      await expectAlert(TEXT[message]);
      expect(name).toBeInTheDocument();
      expect(name).toHaveValue('Latest');
      expect(server.calls('views.create')).toHaveLength(1);
    },
  );

  it('updates the active view with the changed columns, over the version read', async () => {
    const server = createTableServer({ views: [MINE] });
    const { user } = await openTable(`/catalog/service?view=${MINE_ID}`, server);
    await expectHeaders(VIEW_HEADERS);
    expect(isOffered('Update view')).toBe(false);
    await toggleColumn(user, 'Language');
    await expectHeaders(['Identifier', 'Updated', 'Title']);

    await user.click(button('Update view'));

    await waitFor(() => {
      expect(server.calls('views.update').map(({ target, body }) => ({ target, body }))).toEqual([
        {
          target: MINE_ID,
          body: { name: 'Latest', config: WITHOUT_LANGUAGE, expectedVersion: 4 },
        },
      ]);
    });
    await waitFor(() => {
      expect(isOffered('Update view')).toBe(false);
    });
    expect(headers()).toEqual(['Identifier', 'Updated', 'Title']);
    await expectActiveView('Latest');
  });

  it('counts another sort as a change of the view', async () => {
    const server = createTableServer({ views: [MINE] });
    const { user } = await openTable(`/catalog/service?view=${MINE_ID}`, server);
    await user.click(button('Title'));
    await waitFor(() => {
      expect(isOffered('Update view')).toBe(true);
    });

    await user.click(button('Update view'));

    await waitFor(() => {
      expect(server.calls('views.update')[0]?.body).toEqual({
        name: 'Latest',
        config: { ...VIEW_CONFIG, sort: { field: 'title', order: 'asc' } },
        expectedVersion: 4,
      });
    });
    await waitFor(() => {
      expect(isOffered('Update view')).toBe(false);
    });
  });

  it('offers only a new view for one the user may not change', async () => {
    const server = createTableServer({ views: [SHARED] });
    const { user } = await openTable(`/catalog/service?view=${SHARED_ID}`, server);
    await toggleColumn(user, 'Language');
    await expectHeaders(['Identifier', 'Updated', 'Title']);

    expect(isOffered('Save as new view')).toBe(true);
    for (const name of ['Update view', 'Rename view', 'Delete view']) {
      expect(isOffered(name), name).toBe(false);
    }
  });

  it('explains a version conflict of a view and keeps the changes', async () => {
    const server = createTableServer({
      views: [MINE],
      override: (operation) =>
        operation === 'views.update' ? apiError(409, 'CATALOG_VERSION_CONFLICT') : undefined,
    });
    const { user } = await openTable(`/catalog/service?view=${MINE_ID}`, server);
    await toggleColumn(user, 'Language');

    await user.click(button('Update view'));

    await expectAlert(TEXT['table.views.error.conflict']);
    await settle();
    expect(headers()).toEqual(['Identifier', 'Updated', 'Title']);
    expect(server.calls('views.update')).toHaveLength(1);
  });

  /** `MINE`, which somebody changes in another tab: `change` is what the next reads answer. */
  function serverWithChangingView(update?: () => Response) {
    let current = MINE;
    const server = createTableServer({
      views: [MINE],
      override: (operation) => {
        if (operation === 'views.list') return json(200, { items: [current] });
        if (operation === 'views.get') return json(200, current);
        return operation === 'views.update' ? update?.() : undefined;
      },
    });
    const change = (): void => {
      const shown = columns(
        'identifier',
        'title',
        'property:language',
        '-updatedAt',
        '-property:tier',
        '-property:url',
      );
      current = { ...MINE, version: 5, config: { ...VIEW_CONFIG, columns: shown } };
    };
    return { server, change };
  }

  it('keeps unsaved changes when a background read brings a newer view, and updates over the version they started from', async () => {
    const { server, change } = serverWithChangingView(() =>
      apiError(409, 'CATALOG_VERSION_CONFLICT'),
    );
    const { user } = await openTable(`/catalog/service?view=${MINE_ID}`, server);
    await toggleColumn(user, 'Language');
    await expectHeaders(['Identifier', 'Updated', 'Title']);

    const reads = server.calls('views.list').length;
    change();
    reconnect();
    await waitFor(() => {
      expect(server.calls('views.list').length).toBeGreaterThan(reads);
    });
    await settle();

    expect(headers()).toEqual(['Identifier', 'Updated', 'Title']);
    await user.click(button('Update view'));
    await expectAlert(TEXT['table.views.error.conflict']);
    expect(server.calls('views.update').map(({ body }) => body)).toEqual([
      { name: 'Latest', config: WITHOUT_LANGUAGE, expectedVersion: 4 },
    ]);
    expect(headers()).toEqual(['Identifier', 'Updated', 'Title']);
  });

  it('shows a newer view from a background read when nothing is unsaved, and updates over its version', async () => {
    const { server, change } = serverWithChangingView();
    const { user } = await openTable(`/catalog/service?view=${MINE_ID}`, server);
    await expectHeaders(VIEW_HEADERS);

    change();
    reconnect();

    await expectHeaders(['Identifier', 'Title', 'Language']);
    await toggleColumn(user, 'Language');
    await user.click(button('Update view'));
    await waitFor(() => {
      expect(server.calls('views.update').map(({ body }) => body)).toMatchObject([
        { expectedVersion: 5 },
      ]);
    });
  });

  it('renames the active view and leaves its configuration as it was', async () => {
    const server = createTableServer({ views: [MINE] });
    const { user, urlSearch } = await openTable(`/catalog/service?view=${MINE_ID}`, server);

    const { dialog, name } = await openNameDialog(user, 'Rename view');
    expect(name).toHaveValue('Latest');
    await user.clear(name);
    await user.type(name, 'Newest');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await expectActiveView('Newest');
    expect(optionsOf('My views')).toEqual(['Newest']);
    expect(server.calls('views.update').map(({ body }) => body)).toEqual([
      { name: 'Newest', config: VIEW_CONFIG, expectedVersion: 4 },
    ]);
    expect(urlSearch()).toEqual({ view: MINE_ID });
  });

  it('explains a name that is taken when renaming', async () => {
    const server = createTableServer({
      views: [MINE],
      override: (operation) =>
        operation === 'views.update' ? apiError(409, 'CATALOG_ALREADY_EXISTS') : undefined,
    });
    const { user } = await openTable(`/catalog/service?view=${MINE_ID}`, server);
    const { dialog, name } = await openNameDialog(user, 'Rename view');
    await user.type(name, ' 2');

    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await expectAlert(TEXT['table.views.error.nameTaken']);
    expect(name).toHaveValue('Latest 2');
  });

  it('deletes the active view after a confirmation, and drops it from the URL', async () => {
    const server = createTableServer({ layout: STORED, views: [MINE] });
    const { user, urlSearch } = await openTable(`/catalog/service?view=${MINE_ID}`, server);

    await user.click(button('Delete view'));
    const confirmation = await screen.findByRole('dialog', { name: 'Delete this view?' });
    expect(server.writes()).toEqual([]);
    await user.click(within(confirmation).getByRole('button', { name: 'Delete' }));

    await expectActiveView('Default');
    expect(urlSearch()).toEqual({});
    await expectHeaders(LAYOUT_HEADERS);
    expect(server.writes()).toMatchObject([{ operation: 'views.delete', target: MINE_ID }]);
    expect(within(selector()).queryByRole('option', { name: 'Latest' })).toBeNull();
    // The user deleted it, so its absence is not a problem to report.
    expect(screen.queryByText(TEXT['table.notice.viewNotFound'])).toBeNull();
  });
});

describe('sharing a view (12.4)', () => {
  const MAY = { canUpdate: true };

  it('shares a copy of a personal view and keeps the original', async () => {
    const server = createTableServer({ layout: MAY, views: [MINE] });
    const { user } = await openTable(`/catalog/service?view=${MINE_ID}`, server);

    const { dialog, name } = await openNameDialog(user, 'Share a copy');
    expect(name).toHaveValue('Latest');
    await user.click(within(dialog).getByRole('button', { name: 'Share' }));

    await waitFor(() => {
      expect(optionsOf('Shared views')).toEqual(['Latest']);
    }, WAIT);
    expect(optionsOf('My views')).toEqual(['Latest']);
    expect(server.writes()).toEqual([
      {
        operation: 'views.create',
        target: 'service',
        search: {},
        body: { visibility: 'shared', name: 'Latest', config: VIEW_CONFIG },
      },
    ]);
  });

  it('saves a new view as shared when the user chooses it', async () => {
    const server = createTableServer({ layout: MAY });
    const { user } = await openTable('/catalog/service', server);
    const { dialog, name } = await openNameDialog(user, 'Save as new view');
    const shared = within(dialog).getByRole('checkbox', { name: 'Share with everyone' });
    expect(shared).not.toBeChecked();

    await user.type(name, 'Team');
    await user.click(shared);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(optionsOf('Shared views')).toEqual(['Team']);
    }, WAIT);
    expect(server.calls('views.create')[0]?.body).toMatchObject({
      visibility: 'shared',
      name: 'Team',
    });
  });

  it('offers neither to who may not share', async () => {
    const server = createTableServer({ views: [MINE] });
    const { user } = await openTable(`/catalog/service?view=${MINE_ID}`, server);
    expect(isOffered('Rename view')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Share a copy' })).toBeNull();

    const { dialog } = await openNameDialog(user, 'Save as new view');

    expect(within(dialog).queryByRole('checkbox')).toBeNull();
  });

  it('offers no copy of a view that is already shared', async () => {
    const server = createTableServer({
      layout: MAY,
      views: [savedView(SHARED_ID, 'Team board', { visibility: 'shared' })],
    });
    await openTable(`/catalog/service?view=${SHARED_ID}`, server);

    expect(isOffered('Rename view')).toBe(true);
    expect(isOffered('Share a copy')).toBe(false);
  });
});
