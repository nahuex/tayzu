/**
 * The table page and the blueprint's layout (047 tasks 11.2 to 11.4, design D4 and D8; spec
 * "The catalog pages follow the layout and the active view").
 *
 * Decisions this test pins:
 *
 * - `entities.list` is sent once, when the layout is known. A layout or a list of views that
 *   cannot be read (after the query client's one retry) leaves the table in the authored
 *   order, with a `status` notice and never an alert.
 * - "Columns" opens a `dialog` named "Columns". It lists every column, hidden ones included,
 *   each with a checkbox named by its header and the two move buttons. The table stays in the
 *   document behind it. A position counts every column of the panel.
 * - "Save for everyone", "Reset layout" and "Discard changes" can be reached while the panel
 *   is open; inside it or not is left open. So is whether a control that does nothing now is
 *   absent or disabled, except for who may not change the layout: there it is absent.
 * - Saving sends the effective sort, also when it comes from the URL.
 * - A newer layout that a background read brings is shown when there is nothing to lose. With
 *   unsaved changes it is not, and saving still sends the version they started from.
 * - After a conflict nothing is lost: "Load the new version" is what drops the changes.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import {
  AUTHORED,
  LAYOUT,
  LAYOUT_HEADERS,
  MINE_ID,
  TEXT,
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
  openColumns,
  openTable,
  savedView,
  settle,
  toggleColumn,
  type User,
} from '../__fixtures__/table-customization.js';

const LOCALES: Record<string, unknown> = import.meta.glob('../i18n/locales/*/catalog.json', {
  eager: true,
  import: 'default',
});

function localeText(locale: string, key: string): unknown {
  return key
    .split('.')
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      LOCALES[`../i18n/locales/${locale}/catalog.json`],
    );
}

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const STORED = { layout: LAYOUT, version: 3 };
/** The connection comes back: the app reads what it shows again, in the background. */
function reconnect(): void {
  act(() => {
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
  });
}

const DEFAULT_SORT = { sort: 'identifier', order: 'asc', pageSize: '50' };

describe('the texts of the customized table', () => {
  it.each(Object.entries(TEXT))('has %s in both languages', (key, english) => {
    expect(localeText('en', key)).toBe(english);
    const spanish = localeText('es', key);
    expect(spanish).toEqual(expect.stringMatching(/\S/));
    expect(spanish).not.toBe(english);
  });
});

describe('the table follows the layout (11.2)', () => {
  it('A layout hides a column', async () => {
    // GIVEN a layout that hides `url` and puts `tier` first, by title descending.
    const server = createTableServer({ layout: STORED });

    // WHEN a user opens the table with no view.
    const { urlSearch } = await openTable('/catalog/service', server);

    // THEN `tier` is the first column and `url` is not shown.
    await expectHeaders(LAYOUT_HEADERS);
    expect(server.entityQueries()).toEqual([{ sort: 'title', order: 'desc', pageSize: '50' }]);
    expect(screen.getByRole('columnheader', { name: 'Title' })).toHaveAttribute(
      'aria-sort',
      'descending',
    );
    expect(urlSearch()).toEqual({});
  });

  it('requests the entities once, and only when the layout is known', async () => {
    let release: (response: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const server = createTableServer({
      override: (operation) => (operation === 'layouts.get' ? pending : undefined),
    });
    await renderCatalogApp('/catalog/service', server);
    await waitFor(() => {
      expect(server.calls('layouts.get')).toHaveLength(1);
    }, WAIT);
    await settle();
    expect(server.entityQueries()).toEqual([]);

    release(json(200, { ...STORED, canUpdate: false }));

    await screen.findByRole('link', { name: 'worker' }, WAIT);
    await settle();
    expect(server.entityQueries()).toEqual([{ sort: 'title', order: 'desc', pageSize: '50' }]);
  });

  it('reads a sort with no order in the URL as ascending, whatever the order of the layout', async () => {
    const server = createTableServer({ layout: STORED });
    await openTable('/catalog/service?sort=title', server);

    await expectHeaders(LAYOUT_HEADERS);
    expect(server.entityQueries()).toEqual([{ sort: 'title', order: 'asc', pageSize: '50' }]);
  });

  it.each([
    ['layouts.get', 'table.notice.layoutUnavailable'],
    ['views.list', 'table.notice.viewsUnavailable'],
  ] as const)(
    'works in the authored order, and says so, when %s fails',
    async (failing, notice) => {
      const server = createTableServer({
        override: (operation) =>
          operation === failing ? apiError(500, 'INTERNAL_SERVER_ERROR') : undefined,
      });
      await openTable('/catalog/service', server);

      await expectAnnounced(TEXT[notice]);
      expect(headers()).toEqual(AUTHORED);
      expect(server.entityQueries()).toEqual([DEFAULT_SORT]);
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );
});

describe('the column panel (11.3)', () => {
  /** Tabs until `name` has the focus, as a person with no pointer does. */
  async function tabTo(user: User, role: 'button' | 'checkbox', name: string): Promise<void> {
    for (let presses = 0; presses < 80; presses += 1) {
      if (document.activeElement === screen.queryByRole(role, { name })) return;
      await user.tab();
    }
    expect(screen.getByRole(role, { name })).toHaveFocus();
  }

  it('lists every column with its state, and disables what cannot be done', async () => {
    const { user } = await openTable('/catalog/service', createTableServer({ layout: STORED }));

    const panel = await openColumns(user);

    const checkboxes = within(panel).getAllByRole('checkbox');
    expect(checkboxes).toHaveLength(6);
    const inOrder = ['Tier', 'Identifier', 'Title', 'Language', 'URL', 'Updated'];
    expect(inOrder.map((name) => within(panel).getByRole('checkbox', { name }))).toEqual(
      checkboxes,
    );
    for (const name of inOrder) {
      const checkbox = within(panel).getByRole('checkbox', { name });
      if (name === 'URL') expect(checkbox).not.toBeChecked();
      else expect(checkbox).toBeChecked();
      if (name === 'Identifier') expect(checkbox).toBeDisabled();
      else expect(checkbox).toBeEnabled();

      const up = within(panel).getByRole('button', { name: `Move ${name} up` });
      const down = within(panel).getByRole('button', { name: `Move ${name} down` });
      if (name === 'Tier') expect(up).toBeDisabled();
      else expect(up).toBeEnabled();
      if (name === 'Updated') expect(down).toBeDisabled();
      else expect(down).toBeEnabled();
    }
  });

  it('Reorder with the keyboard', async () => {
    const server = createTableServer();
    const { user } = await openTable('/catalog/service', server);

    // WHEN a user opens the column menu and moves `language` up with the keyboard.
    await tabTo(user, 'button', 'Columns');
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog', { name: 'Columns' });
    await tabTo(user, 'button', 'Move Language up');
    await user.keyboard('{Enter}');

    // THEN the column moves, and the new position is announced to assistive technology.
    await expectAnnounced('Language, position 3 of 6');
    expect(button('Move Language up')).toHaveFocus();
    await user.keyboard('{Enter}');
    await expectAnnounced('Language, position 2 of 6');
    expect(button('Move Language up')).toHaveFocus();
    await expectHeaders(['Identifier', 'Language', 'Title', 'Tier', 'URL', 'Updated']);

    // At the end the button is disabled, so the focus goes to the other one.
    await user.keyboard('{Enter}');
    await expectAnnounced('Language, position 1 of 6');
    expect(button('Move Language up')).toBeDisabled();
    expect(button('Move Language down')).toHaveFocus();
    await user.keyboard('{Enter}');
    await expectAnnounced('Language, position 2 of 6');
    expect(button('Move Language down')).toHaveFocus();
    expect(server.writes()).toEqual([]);
  });

  it('shows and hides a column with the keyboard, and Escape returns the focus to the button', async () => {
    const { user } = await openTable('/catalog/service', createTableServer({ layout: STORED }));

    await tabTo(user, 'button', 'Columns');
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog', { name: 'Columns' });
    await tabTo(user, 'checkbox', 'Language');
    await user.keyboard(' ');
    await expectHeaders(['Tier', 'Identifier', 'Title', 'Updated']);
    await tabTo(user, 'checkbox', 'URL');
    await user.keyboard(' ');
    await expectHeaders(['Tier', 'Identifier', 'Title', 'URL', 'Updated']);

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(button('Columns')).toHaveFocus();
    // Closing the panel keeps the changes.
    expect(headers()).toEqual(['Tier', 'Identifier', 'Title', 'URL', 'Updated']);
  });

  it('keeps the changes in memory only, and discards them', async () => {
    const server = createTableServer({ layout: STORED });
    const { user, urlSearch } = await openTable('/catalog/service', server);
    await toggleColumn(user, 'Language');
    await expectHeaders(['Tier', 'Identifier', 'Title', 'Updated']);
    expect(urlSearch()).toEqual({});

    await openColumns(user);
    await user.click(button('Discard changes'));

    await expectHeaders(LAYOUT_HEADERS);
    expect(isOffered('Discard changes')).toBe(false);
    expect(server.writes()).toEqual([]);
  });

  it('forgets the changes when the blueprint changes', async () => {
    const { user } = await openTable('/catalog/service', createTableServer({ layout: STORED }));
    await toggleColumn(user, 'Language');
    await expectHeaders(['Tier', 'Identifier', 'Title', 'Updated']);
    const nav = screen.getByRole('navigation', { name: 'Catalog' });

    await user.click(within(nav).getByRole('link', { name: 'Deployment' }));
    await screen.findByRole('table', { name: 'Deployment' }, WAIT);
    await expectHeaders(['Identifier', 'Title', 'Stage', 'Updated'], 'Deployment');
    await user.click(within(nav).getByRole('link', { name: 'Service' }));
    await screen.findByRole('table', { name: 'Service' }, WAIT);

    await expectHeaders(LAYOUT_HEADERS);
  });

  it('forgets the changes when the view changes', async () => {
    const { user } = await openTable(
      '/catalog/service',
      createTableServer({ layout: STORED, views: [savedView(MINE_ID, 'Latest')] }),
    );
    await toggleColumn(user, 'Language');
    await expectHeaders(['Tier', 'Identifier', 'Title', 'Updated']);

    const selector = screen.getByRole('combobox', { name: 'View' });
    await user.selectOptions(selector, 'Latest');
    await expectHeaders(VIEW_HEADERS);
    await user.selectOptions(selector, 'Default');

    await expectHeaders(LAYOUT_HEADERS);
  });
});

describe('saving the layout (11.4)', () => {
  const MAY = { ...STORED, canUpdate: true };
  const WITHOUT_LANGUAGE = columns(
    'property:tier',
    'identifier',
    'title',
    '-property:language',
    '-property:url',
    'updatedAt',
  );

  /** Hides `language`, and leaves the panel open. */
  async function hideLanguage(user: User): Promise<void> {
    const panel = await openColumns(user);
    await user.click(within(panel).getByRole('checkbox', { name: 'Language' }));
  }

  it('has no control to save or to reset it for who may not change it', async () => {
    const { user } = await openTable('/catalog/service', createTableServer({ layout: STORED }));
    await hideLanguage(user);

    expect(isOffered('Discard changes')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save for everyone', hidden: true })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset layout', hidden: true })).toBeNull();
  });

  it('saves the columns and the current sort over the version read, and keeps the details', async () => {
    const server = createTableServer({ layout: MAY });
    const { user } = await openTable('/catalog/service', server);
    await hideLanguage(user);

    await user.click(button('Save for everyone'));

    await waitFor(() => {
      expect(server.calls('layouts.set')).toHaveLength(1);
    });
    expect(server.calls('layouts.set')[0]).toMatchObject({ target: 'service' });
    expect(server.calls('layouts.set')[0]?.body).toEqual({
      layout: {
        table: { columns: WITHOUT_LANGUAGE, sort: { field: 'title', order: 'desc' } },
        details: LAYOUT.details,
      },
      expectedVersion: 3,
    });
    await waitFor(() => {
      expect(isOffered('Discard changes')).toBe(false);
    });
    expect(headers()).toEqual(['Tier', 'Identifier', 'Title', 'Updated']);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('saves the first layout with no version, and with the sort of the URL', async () => {
    const server = createTableServer({ layout: { canUpdate: true } });
    const { user } = await openTable('/catalog/service?sort=updatedAt&order=desc', server);
    await hideLanguage(user);

    await user.click(button('Save for everyone'));

    await waitFor(() => {
      expect(server.calls('layouts.set')).toHaveLength(1);
    });
    const body = server.calls('layouts.set')[0]?.body;
    expect(body).not.toHaveProperty('expectedVersion');
    expect(body).toHaveProperty('layout.table', {
      columns: columns(
        'identifier',
        'title',
        'property:tier',
        '-property:language',
        'property:url',
        'updatedAt',
      ),
      sort: { field: 'updatedAt', order: 'desc' },
    });
  });

  it('explains a version conflict, keeps the changes and loads the new version when asked', async () => {
    const server = createTableServer({
      layout: MAY,
      override: (operation) =>
        operation === 'layouts.set' ? apiError(409, 'CATALOG_VERSION_CONFLICT') : undefined,
    });
    const { user } = await openTable('/catalog/service', server);
    await hideLanguage(user);
    server.changeLayout({
      ...LAYOUT,
      table: { columns: columns('identifier', 'property:url', '-title', '-property:tier') },
    });

    await user.click(button('Save for everyone'));

    await expectAlert(TEXT['table.layout.error.conflict']);
    await settle();
    expect(headers()).toEqual(['Tier', 'Identifier', 'Title', 'Updated']);

    await user.click(button('Load the new version'));

    await expectHeaders(['Identifier', 'URL', 'Language', 'Updated']);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(server.calls('layouts.set')).toHaveLength(1);
  });

  it.each([
    [403, 'AUTH_FORBIDDEN', 'table.layout.error.forbidden'],
    [500, 'INTERNAL_SERVER_ERROR', 'table.layout.error.server'],
  ] as const)('explains a %i answer and keeps the changes', async (status, code, message) => {
    const server = createTableServer({
      layout: MAY,
      override: (operation) => (operation === 'layouts.set' ? apiError(status, code) : undefined),
    });
    const { user } = await openTable('/catalog/service', server);
    await hideLanguage(user);

    await user.click(button('Save for everyone'));

    await expectAlert(TEXT[message]);
    expect(headers()).toEqual(['Tier', 'Identifier', 'Title', 'Updated']);
    expect(server.calls('layouts.set')).toHaveLength(1);
  });

  const NEWER = {
    ...LAYOUT,
    table: {
      ...LAYOUT.table,
      columns: columns(
        'identifier',
        'property:url',
        'property:language',
        '-title',
        '-property:tier',
        '-updatedAt',
      ),
    },
  };

  it('keeps unsaved changes when a background read brings a newer layout, and saves over the version they started from', async () => {
    const server = createTableServer({
      layout: MAY,
      override: (operation) =>
        operation === 'layouts.set' ? apiError(409, 'CATALOG_VERSION_CONFLICT') : undefined,
    });
    const { user } = await openTable('/catalog/service', server);
    await hideLanguage(user);
    await expectHeaders(['Tier', 'Identifier', 'Title', 'Updated']);

    const reads = server.calls('layouts.get').length;
    server.changeLayout(NEWER);
    reconnect();
    await waitFor(() => {
      expect(server.calls('layouts.get').length).toBeGreaterThan(reads);
    });
    await settle();

    expect(headers()).toEqual(['Tier', 'Identifier', 'Title', 'Updated']);
    await user.click(button('Save for everyone'));
    await expectAlert(TEXT['table.layout.error.conflict']);
    expect(server.calls('layouts.set').map(({ body }) => body)).toMatchObject([
      { layout: { table: { columns: WITHOUT_LANGUAGE } }, expectedVersion: 3 },
    ]);
    expect(headers()).toEqual(['Tier', 'Identifier', 'Title', 'Updated']);
  });

  it('shows a newer layout from a background read when nothing is unsaved, and saves over its version', async () => {
    const server = createTableServer({ layout: MAY });
    const { user } = await openTable('/catalog/service', server);
    await expectHeaders(LAYOUT_HEADERS);

    server.changeLayout(NEWER);
    reconnect();

    await expectHeaders(['Identifier', 'URL', 'Language']);
    await hideLanguage(user);
    await user.click(button('Save for everyone'));
    await waitFor(() => {
      expect(server.calls('layouts.set').map(({ body }) => body)).toMatchObject([
        { expectedVersion: 4 },
      ]);
    });
  });

  it('resets the layout after a confirmation', async () => {
    const server = createTableServer({ layout: MAY });
    const { user } = await openTable('/catalog/service', server);
    await openColumns(user);

    await user.click(button('Reset layout'));
    const confirmation = await screen.findByRole('dialog', { name: 'Reset the layout?' });
    expect(server.writes()).toEqual([]);
    await user.click(within(confirmation).getByRole('button', { name: 'Reset' }));

    await expectHeaders(AUTHORED);
    expect(server.calls('layouts.reset')).toEqual([
      { operation: 'layouts.reset', target: 'service', search: {}, body: undefined },
    ]);
    expect(server.entityQueries().at(-1)).toEqual(DEFAULT_SORT);
  });
});
