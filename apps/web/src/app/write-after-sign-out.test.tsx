/**
 * A save whose answer arrives after the session ended (047 task 14.3, the security review).
 *
 * Signing out clears the query cache, because the next one to sign in in the same tab may be
 * someone else, of another organization. A write that is still on its way must not put its
 * answer back: no entry of `views`, `layouts`, `appearance`, `teams`, `integrations` or
 * `entities` has data afterwards.
 */
import type { QueryClient } from '@tanstack/react-query';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  blueprintFixture,
  entityFixture,
  renderCatalogApp,
  stubBrowser,
} from '../__fixtures__/catalog-app.js';
import { createCustomizationServer, localeText } from '../__fixtures__/customization-server.js';
import {
  DETAIL_PATH,
  ROUTES,
  createIntegrationsServer,
} from '../__fixtures__/integrations-server.js';
import {
  LAYOUT,
  MINE_ID,
  WAIT,
  button,
  createTableServer,
  openColumns,
  savedView,
  settle,
  toggleColumn,
  type User,
} from '../__fixtures__/table-customization.js';
import { createTeamsServer } from '../__fixtures__/teams-server.js';

beforeEach(() => {
  stubBrowser();
  window.sessionStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const tableServer = () =>
  createTableServer({
    layout: { layout: LAYOUT, version: 3, canUpdate: true },
    views: [savedView(MINE_ID, 'Latest')],
  });

const appearanceServer = () =>
  createCustomizationServer({
    catalog: {
      blueprints: [blueprintFixture('service', 'Service')],
      entities: [entityFixture('service', 'api', 'Payments API')],
    },
    appearance: { displayName: 'Acme Platform', version: 3, canUpdate: true },
  });

/** `server`, which makes the change of `call` (`METHOD /path`) but keeps its answer back. */
function holding(server: Pick<ReturnType<typeof tableServer>, 'fetch'>, call: string) {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const held: Response[] = [];
  const fetch = async (input: Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const response = await server.fetch(request.clone());
    if (`${request.method} ${new URL(request.url).pathname}` === call) {
      held.push(response);
      await released;
    }
    return response;
  };
  return { fetch, held, release };
}

/** The customization and the entities in the cache: the key of every entry that has data. */
function cachedCustomization(queryClient: QueryClient): readonly unknown[] {
  return queryClient
    .getQueryCache()
    .getAll()
    .filter(({ state }) => state.data !== undefined)
    .map(({ queryKey }) => queryKey)
    .filter(([resource]) =>
      ['views', 'layouts', 'appearance', 'teams', 'integrations', 'entities'].includes(
        String(resource),
      ),
    );
}

async function saveView(user: User): Promise<void> {
  await screen.findByRole('link', { name: 'worker' }, WAIT);
  await toggleColumn(user, 'Language');
  await user.click(button('Update view'));
}

async function saveLayout(user: User): Promise<void> {
  await screen.findByRole('link', { name: 'worker' }, WAIT);
  const panel = await openColumns(user);
  await user.click(within(panel).getByRole('checkbox', { name: 'Language' }));
  await user.click(button('Save for everyone'));
  // Close the panel, which covers the user menu.
  await user.keyboard('{Escape}');
}

async function saveAppearance(user: User): Promise<void> {
  const main = await screen.findByRole('main');
  await user.type(await within(main).findByLabelText('Display name', {}, WAIT), ' 2');
  await user.click(within(main).getByRole('button', { name: 'Save' }));
}

async function saveTeam(user: User): Promise<void> {
  const main = await screen.findByRole('main');
  await user.type(await within(main).findByLabelText('Title', {}, WAIT), ' 2');
  await user.click(within(main).getByRole('button', { name: 'Save' }));
}

/** Its text is not saved yet when the person signs out, which is never asked about (004 D12). */
async function saveMapping(user: User): Promise<void> {
  const main = await screen.findByRole('main');
  await user.type(await within(main).findByRole('textbox', {}, WAIT), '{Enter}# mine');
  await user.click(
    within(main).getByRole('button', {
      name: localeText('en', 'common', 'integrations.mapping.save'),
    }),
  );
}

describe('a save that is answered after signing out', () => {
  it.each([
    {
      what: 'a saved view',
      path: `/catalog/service?view=${MINE_ID}`,
      server: tableServer,
      call: `PUT /v1/views/${MINE_ID}`,
      save: saveView,
    },
    {
      what: 'a layout',
      path: '/catalog/service',
      server: tableServer,
      call: 'PUT /v1/blueprints/service/layout',
      save: saveLayout,
    },
    {
      what: 'the appearance',
      path: '/settings/appearance',
      server: appearanceServer,
      call: 'PUT /v1/appearance',
      save: saveAppearance,
    },
    {
      what: 'a team',
      path: '/settings/teams/payments',
      server: createTeamsServer,
      call: 'PUT /v1/teams/payments',
      save: saveTeam,
    },
    {
      what: 'a mapping',
      path: DETAIL_PATH,
      server: () => createIntegrationsServer({ verified: true }),
      call: ROUTES.updateMapping,
      save: saveMapping,
    },
  ])('puts nothing of $what back in the cache', async ({ path, server, call, save }) => {
    const user = userEvent.setup();
    const { fetch, held, release } = holding(server(), call);
    const { history, queryClient } = await renderCatalogApp(path, { fetch });
    await save(user);
    await waitFor(() => {
      expect(held).toHaveLength(1);
    }, WAIT);
    expect(held[0]?.status).toBe(200);
    expect(cachedCustomization(queryClient)).not.toEqual([]);

    await user.click(screen.getByRole('button', { name: 'User menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
    await waitFor(() => {
      expect(history.location.pathname).toBe('/sign-in');
      expect(screen.queryByRole('banner')).not.toBeInTheDocument();
    }, WAIT);
    expect(cachedCustomization(queryClient)).toEqual([]);

    release();
    await settle();

    expect(cachedCustomization(queryClient)).toEqual([]);
    expect(history.location.pathname).toBe('/sign-in');
    expect(await screen.findByRole('main', {}, WAIT)).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
