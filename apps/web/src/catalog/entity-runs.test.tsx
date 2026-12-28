/**
 * The tab "Runs" of an entity (007 task 7.4, design D6 and D9; delta spec catalog-ui-core, "The runs of
 * an entity are on its page").
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { entityFixture, renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import {
  BROKEN,
  ROUTES,
  RUN_PATH,
  TIME,
  createWorkflowsServer,
  type EntityRunFixture,
} from '../__fixtures__/workflows-server.js';
import { formatDate } from '../lib/format.js';

const ENTITY_PATH = '/catalog/service/checkout';
const NONE = 'No workflow changed this entity.';

const createServer = (...entityRuns: readonly EntityRunFixture[]) =>
  createWorkflowsServer({
    role: 'member',
    entities: [entityFixture('service', 'checkout', 'Checkout API')],
    entityRuns,
  });

const findPanel = async () => within(await screen.findByRole('tabpanel', { name: 'Runs' }));

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('asks for the runs when it is opened, and links only those that the person can see', async () => {
  const user = userEvent.setup();
  const title = '<img src="x" alt="deploy">';
  const server = createServer(
    { workflowTitle: 'Deploy', changedAt: TIME, run: { id: 'run-1', state: 'cancelled' } },
    { workflowTitle: title, changedAt: TIME, run: null },
  );
  const { history } = await renderCatalogApp(ENTITY_PATH, server);
  const tab = await screen.findByRole('tab', { name: 'Runs' });
  expect(server.callsTo(ROUTES.entityRuns)).toEqual([]);

  await user.click(tab);

  const panel = await findPanel();
  const list = await panel.findByRole('list', { name: 'Runs that changed this entity' });
  const items = within(list).getAllByRole('listitem');
  expect(items).toHaveLength(2);
  const [seen, hidden] = items as [HTMLElement, HTMLElement];
  for (const item of items) {
    expect(item).toHaveTextContent(formatDate(TIME, 'en'));
    expect(item.querySelector('time')).toHaveAttribute('datetime', TIME);
  }
  expect(seen).toHaveTextContent('Deploy');
  expect(seen).toHaveTextContent('Cancelled');
  expect(within(seen).getByRole('link')).toHaveAttribute('href', RUN_PATH);
  expect(hidden).toHaveTextContent(title);
  expect(hidden.querySelector('a, img')).toBeNull();
  expect(history.location.search).toBe('?tab=runs');
  expect(server.callsTo(ROUTES.entityRuns)).toHaveLength(1);
});

it('One with none: it says so', async () => {
  await renderCatalogApp(`${ENTITY_PATH}?tab=runs`, createServer());

  expect(await (await findPanel()).findByText(NONE)).toBeVisible();
});

it('says that they could not be loaded', async () => {
  const server = createServer();
  server.fail(ROUTES.entityRuns, BROKEN);
  await renderCatalogApp(`${ENTITY_PATH}?tab=runs`, server);

  const panel = await findPanel();
  await waitFor(() => {
    expect(panel.getByRole('alert')).toHaveTextContent(
      'The runs could not be loaded. Try again later.',
    );
  });
  expect(panel.queryByText(NONE)).not.toBeInTheDocument();
});
