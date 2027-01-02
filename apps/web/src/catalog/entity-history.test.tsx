/**
 * The tab "History" of an entity (015 task 4.2, design D4, D6, Q5 and Q16; spec audit-log, "The
 * history of an entity"). That it is after the tabs of the pages is in `entity-pages.test.tsx`.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEPLOY,
  createAuditLogServer,
  historyOf,
  recordFixture,
} from '../__fixtures__/audit-log-server.js';
import {
  blueprintFixture,
  entityFixture,
  renderCatalogApp,
  stubBrowser,
} from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';

const WAIT = { timeout: 4000 };
const ENTITY_PATH = '/catalog/service/checkout';
const PERSON_PATH = '/catalog/_user/bo';
const HISTORY = historyOf('service', 'checkout');
const PERSON_HISTORY = historyOf('_user', 'bo');
const EMPTY = 'There are no changes yet.';

const TIER = recordFixture();
const BY_WORKFLOW = recordFixture({
  ...{ action: 'created', actor: DEPLOY, before: null },
  occurredAt: '2026-12-01T09:30:00.000Z',
});

const createServer = (given: Parameters<typeof createAuditLogServer>[0] = {}) =>
  createAuditLogServer({
    role: 'member',
    catalog: {
      blueprints: [blueprintFixture('service', 'Service'), blueprintFixture('_user', 'User')],
      entities: [
        entityFixture('service', 'checkout', 'Checkout API'),
        entityFixture('_user', 'bo', 'Bo Byte'),
      ],
    },
    records: [TIER, BY_WORKFLOW],
    ...given,
  });

const findPanel = async (name = 'History') =>
  within(await screen.findByRole('tabpanel', { name }, WAIT));

const itemsOf = (panel: Awaited<ReturnType<typeof findPanel>>): readonly HTMLElement[] => {
  const list = panel.queryByRole('list', { name: 'Changes' });
  return list === null ? [] : ([...list.children] as HTMLElement[]);
};

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('Who changed the tier: a member opens the last tab, and it asks only then', async () => {
  const user = userEvent.setup();
  const server = createServer();
  const { history } = await renderCatalogApp(ENTITY_PATH, server);
  const tab = await screen.findByRole('tab', { name: 'History' });
  expect(screen.getAllByRole('tab').at(-1)).toBe(tab);
  expect(server.sentTo(HISTORY)).toEqual([]);

  await user.click(tab);

  const panel = await findPanel();
  await waitFor(() => {
    expect(itemsOf(panel)).toHaveLength(2);
  });
  expect(history.location.search).toBe('?tab=history');
  expect(server.sentTo(HISTORY)).toHaveLength(1);
  const [tier, created] = itemsOf(panel) as [HTMLElement, HTMLElement];
  expect(tier).toHaveTextContent('Changed');
  expect(tier).toHaveTextContent('Ana Admin');
  expect(tier.querySelector('time')).toHaveAttribute('datetime', TIER.occurredAt);
  expect(created).toHaveTextContent('Created');
  expect(created).toHaveTextContent('Workflow deploy');
  expect(panel.queryByRole('group', { name: 'Filters' })).not.toBeInTheDocument();
  expect(panel.queryByRole('combobox')).not.toBeInTheDocument();
  expect(panel.queryByRole('button', { name: /^Only what/ })).not.toBeInTheDocument();

  await user.click(within(tier).getByRole('button', { name: 'Show what changed' }));
  expect(within(tier).getByRole('row', { name: /properties\.tier.*silver.*gold/ })).toBeVisible();
});

it('loads the next page under the first', async () => {
  const user = userEvent.setup();
  const server = createServer({ pageCap: 1 });
  await renderCatalogApp(`${ENTITY_PATH}?tab=history`, server);
  const panel = await findPanel();

  await user.click(await panel.findByRole('button', { name: 'Load more' }, WAIT));

  await waitFor(() => {
    expect(itemsOf(panel)).toHaveLength(2);
  });
  expect(itemsOf(panel)[1]).toHaveTextContent('Workflow deploy');
  expect(server.sentTo(HISTORY).at(-1)).toMatchObject({ cursor: '1' });
  expect(panel.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
});

it('says that there is none', async () => {
  await renderCatalogApp(`${ENTITY_PATH}?tab=history`, createServer({ records: [] }));

  expect(await (await findPanel()).findByText(EMPTY, {}, WAIT)).toBeVisible();
});

it('says that it could not be loaded', async () => {
  const server = createServer();
  server.fail(HISTORY);
  await renderCatalogApp(`${ENTITY_PATH}?tab=history`, server);

  const panel = await findPanel();
  expect(await panel.findByRole('alert', {}, WAIT)).not.toBeEmptyDOMElement();
  expect(panel.queryByText(EMPTY)).not.toBeInTheDocument();
});

it('has its name in Spanish', async () => {
  window.localStorage.setItem('tayzu.locale', 'es');
  await renderCatalogApp(`${ENTITY_PATH}?tab=history`, createServer());

  const panel = await findPanel('Historial');
  await waitFor(() => {
    expect(panel.getAllByRole('listitem')).toHaveLength(2);
  });
  expect(panel.queryByText('Show what changed')).not.toBeInTheDocument();
});

describe('A person', () => {
  it('has no history for a member, who gets the details', async () => {
    const server = createServer();
    await renderCatalogApp(`${PERSON_PATH}?tab=history`, server);

    await findPanel('Details');
    expect(screen.queryByRole('tab', { name: 'History' })).not.toBeInTheDocument();
    expect(server.sentTo(PERSON_HISTORY)).toEqual([]);
  });

  it('has it for an administrator', async () => {
    const server = createServer({ role: 'admin' });
    await renderCatalogApp(`${PERSON_PATH}?tab=history`, server);

    const panel = await findPanel();
    await waitFor(() => {
      expect(itemsOf(panel)).toHaveLength(2);
    });
    expect(screen.getAllByRole('tab').at(-1)).toHaveAccessibleName('History');
    expect(server.sentTo(PERSON_HISTORY)).toHaveLength(1);
  });
});
