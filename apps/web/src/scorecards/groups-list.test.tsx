/**
 * The tab "Groups" of `/scorecards` (013 task 6.3, design D9; delta spec catalog-ui-core, "The page
 * of a group of scorecards"), and the groups in Spanish.
 */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { main } from '../__fixtures__/integrations-ui.js';
import {
  EACH_OWN,
  GROUPS_PATH,
  GROUP_PATH,
  GROUP_ROUTES,
  NEW_GROUP_PATH,
  SHARED,
  createGroupsServer,
  summaryRoute,
} from '../__fixtures__/scorecard-groups-server.js';
import { BROKEN, LEVELS, LIST_PATH, NEW_PATH, limited } from '../__fixtures__/scorecards-server.js';

async function open(path: string, options: Parameters<typeof createGroupsServer>[0] = {}) {
  const app = await renderCatalogApp(path, createGroupsServer(options));
  await screen.findByRole('heading', { level: 1, name: 'Scorecards' });
  return app;
}

const tab = (name: string): HTMLElement => main().getByRole('tab', { name });

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('opens the scorecards first, and each tab has its own address', async () => {
  const user = userEvent.setup();
  const { history } = await open(LIST_PATH);

  expect(
    main()
      .getAllByRole('tab')
      .map(({ textContent }) => textContent),
  ).toEqual(['Scorecards', 'Groups']);
  expect(tab('Scorecards')).toHaveAttribute('aria-selected', 'true');
  const scorecards = within(main().getByRole('tabpanel', { name: 'Scorecards' }));
  expect(await scorecards.findByRole('link', { name: 'Production readiness' })).toBeVisible();
  expect(scorecards.getByRole('link', { name: 'New scorecard' })).toHaveAttribute('href', NEW_PATH);
  expect(main().queryByRole('link', { name: 'New group' })).not.toBeInTheDocument();

  await user.click(tab('Groups'));

  expect(await main().findByRole('link', { name: 'Readiness' })).toBeVisible();
  expect(tab('Groups')).toHaveAttribute('aria-selected', 'true');
  expect(main().queryByRole('link', { name: 'New scorecard' })).not.toBeInTheDocument();
  expect(history.location.href).toBe(GROUPS_PATH);

  await user.click(tab('Scorecards'));

  expect(await main().findByRole('link', { name: 'Production readiness' })).toBeVisible();
  expect(history.location.href).toBe(LIST_PATH);
});

it('shows each group with its levels and its blueprints', async () => {
  await open(GROUPS_PATH, {
    groups: [
      // Nobody knows the title of `legacy`.
      { ...SHARED, blueprints: ['service', 'legacy'] },
      { ...EACH_OWN, identifier: 'security', title: 'Security', levels: LEVELS.slice(0, 2) },
    ],
  });

  const panel = within(main().getByRole('tabpanel', { name: 'Groups' }));
  const itemOf = async (title: string): Promise<HTMLElement> => {
    const item = (await panel.findByRole('link', { name: title })).closest('li');
    if (item === null) throw new Error('The link is in no list');
    return item;
  };
  const readiness = await itemOf('Readiness');
  const security = await itemOf('Security');
  expect(panel.getByRole('link', { name: 'Readiness' })).toHaveAttribute('href', GROUP_PATH);
  expect(panel.getByRole('link', { name: 'Security' })).toHaveAttribute(
    'href',
    '/scorecard-groups/security',
  );
  for (const { title } of LEVELS) expect(within(readiness).getByText(title)).toBeVisible();
  expect(within(security).queryByText('Gold')).not.toBeInTheDocument();
  await waitFor(() => {
    expect(readiness).toHaveTextContent('Service, legacy');
  });
  expect(security).toHaveTextContent('Service, Library');
  expect(panel.getByRole('link', { name: 'New group' })).toHaveAttribute('href', NEW_GROUP_PATH);
});

it('says that there are none, and offers a new one only to who may write it', async () => {
  await open(GROUPS_PATH, { groups: [], canWrite: false });

  expect(await main().findByText('There are no groups yet.')).toBeVisible();
  expect(main().queryByRole('link', { name: 'New group' })).not.toBeInTheDocument();
});

it('says that they could not be loaded', async () => {
  const server = createGroupsServer();
  server.fail(GROUP_ROUTES.list, BROKEN);
  await renderCatalogApp(GROUPS_PATH, server);

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The groups could not be loaded. Try again later.',
  );
  expect(main().queryByText('There are no groups yet.')).not.toBeInTheDocument();
});

it('is in Spanish for a Spanish user', async () => {
  window.localStorage.setItem('tayzu.locale', 'es');
  await renderCatalogApp(GROUPS_PATH, createGroupsServer());
  await screen.findByRole('main');
  expect(await main().findByRole('tab', { name: 'Grupos' })).toBeVisible();
  expect(await main().findByRole('link', { name: 'Nuevo grupo' })).toBeVisible();
  cleanup();

  const server = createGroupsServer();
  server.fail(summaryRoute('service'), limited('filter.duration'));
  await renderCatalogApp(GROUP_PATH, server);
  await screen.findByRole('main');
  expect(await main().findByText('Falta en el total: Service.')).toBeVisible();
});
