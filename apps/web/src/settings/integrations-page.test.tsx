/**
 * `/settings/integrations` (004 task 10.1, design D2, D9 and D12; delta spec catalog-ui-core,
 * "The settings have an Integrations page").
 *
 * Decisions this test pins:
 *
 * - The level-1 heading is "Integrations". An integration is a link to its page, whose name has
 *   the account, with its state and its last sync.
 * - "Connect GitHub" is a button on the page. It asks for the verification, as every high-risk
 *   action, and then the browser leaves through `navigateToExternal`, only for `https://github.com`.
 * - A refusal is an alert on the page.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import {
  DETAIL_PATH,
  INSTALL_URL,
  LIST_PATH,
  NOT_AVAILABLE,
  ROUTES,
  RUN_TIME,
  createIntegrationsServer,
  integrationFixture,
  runFixture,
} from '../__fixtures__/integrations-server.js';
import {
  button,
  cancelVerification,
  en,
  es,
  findButton,
  main,
  verify,
} from '../__fixtures__/integrations-ui.js';
import { formatDate } from '../lib/format.js';
import { navigateToExternal } from '../lib/navigate-away.js';

vi.mock('../lib/navigate-away.js', () => ({ navigateToExternal: vi.fn() }));

const leave = vi.mocked(navigateToExternal);

async function open(options: Parameters<typeof createIntegrationsServer>[0] = {}) {
  const server = createIntegrationsServer(options);
  const app = await renderCatalogApp(LIST_PATH, server);
  await screen.findByRole('main');
  await main().findByRole('heading', { level: 1, name: 'Integrations' });
  return { ...app, server };
}

beforeEach(() => {
  stubBrowser();
  window.sessionStorage.clear();
  leave.mockReset();
});

afterEach(() => {
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the list of integrations', () => {
  it.each(['admin', 'owner'] as const)('opens from the user menu of an %s', async (role) => {
    const user = userEvent.setup();
    const { history } = await renderCatalogApp('/', createIntegrationsServer({ role }));
    await user.click(await screen.findByRole('button', { name: 'User menu' }));

    await user.click(await screen.findByRole('menuitem', { name: 'Integrations' }));

    expect(
      await main().findByRole('heading', { level: 1, name: 'Integrations' }),
    ).toBeInTheDocument();
    expect(history.location.pathname).toBe(LIST_PATH);
  });

  it('A member opens the address: the page is not found, and the user menu does not offer it', async () => {
    await renderCatalogApp(LIST_PATH, createIntegrationsServer({ role: 'member' }));

    await screen.findByRole('main');
    expect(await main().findByRole('heading', { name: 'Page not found' })).toBeVisible();
    await userEvent.setup().click(screen.getByRole('button', { name: 'User menu' }));
    await screen.findByRole('menuitem', { name: 'Sign out' });
    expect(screen.queryByRole('menuitem', { name: en('title') })).not.toBeInTheDocument();
  });

  it('offers to connect GitHub when nothing is connected', async () => {
    await open({ integrations: [] });

    expect(await findButton('Connect GitHub')).toBeEnabled();
    expect(main().queryByText(en('notAvailable'))).not.toBeInTheDocument();
  });

  it('says that GitHub is not available, and does not offer it', async () => {
    await open({ integrations: [], available: false });

    expect(await main().findByText(en('notAvailable'))).toBeVisible();
    expect(main().queryByRole('button', { name: en('connect.open') })).not.toBeInTheDocument();
  });

  it('shows the account, the state and the last sync of a connected one', async () => {
    await open({
      integrations: [
        integrationFixture({
          state: 'needs_attention',
          runs: [runFixture({ state: 'with_problems' })],
        }),
      ],
    });

    const link = await main().findByRole('link', { name: /acme-corp/ });
    expect(link).toHaveAttribute('href', DETAIL_PATH);
    const page = screen.getByRole('main');
    expect(page).toHaveTextContent(en('state.needs_attention'));
    expect(page).toHaveTextContent(en('run.state.with_problems'));
    expect(page).toHaveTextContent(formatDate(RUN_TIME, 'en'));
  });

  it('says that a connected one has no sync', async () => {
    await open({ integrations: [integrationFixture({ runs: [] })] });

    await main().findByRole('link', { name: /acme-corp/ });
    expect(screen.getByRole('main')).toHaveTextContent(en('neverSynced'));
  });

  it('shows the name of the account as text', async () => {
    const accountName = '<img src="x" alt="acme">';
    await open({ integrations: [integrationFixture({ accountName })] });

    await main().findByRole('link', { name: /acme/ });
    expect(screen.getByRole('main')).toHaveTextContent(accountName);
    expect(main().queryByRole('img', { name: 'acme' })).not.toBeInTheDocument();
  });

  it('says that the integrations could not be loaded', async () => {
    const server = createIntegrationsServer();
    server.fail(ROUTES.list, { status: 403, code: 'AUTH_FORBIDDEN' });
    await renderCatalogApp(LIST_PATH, server);
    await screen.findByRole('main');
    expect(await main().findByRole('alert')).toHaveTextContent(en('error.forbidden'));
  });
});

describe('connecting GitHub', () => {
  it('leaves for GitHub after the verification', async () => {
    const user = userEvent.setup();
    const { server } = await open({ integrations: [] });

    await user.click(await findButton(en('connect.open')));
    await verify(user);

    await waitFor(() => {
      expect(leave.mock.calls).toEqual([[INSTALL_URL]]);
    });
    // The first one was refused until the verification.
    expect(server.callsTo(ROUTES.start)).toHaveLength(2);
  });

  it('does nothing when the verification is cancelled', async () => {
    const user = userEvent.setup();
    const { server } = await open({ integrations: [] });

    await user.click(await findButton(en('connect.open')));
    await cancelVerification(user);

    await waitFor(() => {
      expect(button(en('connect.open'))).toBeEnabled();
    });
    expect(server.callsTo(ROUTES.start)).toHaveLength(1);
    expect(leave).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([
    'javascript:alert(1)//https://github.com/',
    'http://github.com/apps/tayzu/installations/new',
    'https://github.com.evil.example/apps/tayzu',
    'https://github.com@evil.example/apps/tayzu',
    'https://evil.example/https://github.com/',
    'https://evil.example\\@github.com/',
    '//github.com/apps/tayzu',
    '/apps/tayzu',
    '',
  ])('does not leave for %j', async (installUrl) => {
    const user = userEvent.setup();
    await open({ integrations: [], verified: true, installUrl });

    await user.click(await findButton(en('connect.open')));

    expect(await main().findByRole('alert')).toHaveTextContent(en('connect.error.server'));
    expect(leave).not.toHaveBeenCalled();
  });

  it.each([
    ['notAvailable', NOT_AVAILABLE],
    ['error.forbidden', { status: 403, code: 'AUTH_FORBIDDEN' }],
    ['error.rateLimited', { status: 429, code: 'AUTH_RATE_LIMITED' }],
    ['connect.error.server', { status: 500, code: 'INTERNAL_SERVER_ERROR' }],
  ])('says %s', async (key, failure) => {
    const user = userEvent.setup();
    const { server } = await open({ integrations: [] });
    server.fail(ROUTES.start, failure);

    await user.click(await findButton(en('connect.open')));

    expect(await main().findByRole('alert')).toHaveTextContent(en(key));
    expect(leave).not.toHaveBeenCalled();
  });
});

it('is in Spanish for a Spanish user', async () => {
  window.localStorage.setItem('tayzu.locale', 'es');
  const user = userEvent.setup();
  const server = createIntegrationsServer({ integrations: [] });
  await renderCatalogApp(LIST_PATH, server);
  await screen.findByRole('main');

  expect(await main().findByRole('heading', { level: 1, name: 'Integraciones' })).toBeVisible();
  server.fail(ROUTES.start, NOT_AVAILABLE);
  await user.click(await findButton('Conectar GitHub'));
  expect(await main().findByRole('alert')).toHaveTextContent(es('notAvailable'));

  await user.click(screen.getByRole('button', { name: 'Menú de usuario' }));
  const menu = within(await screen.findByRole('menu'));
  expect(menu.getByRole('menuitem', { name: 'Integraciones' })).toBeVisible();
});
