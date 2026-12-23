/**
 * `/settings/integrations/github/connected`, where GitHub sends the browser back (004 task 10.1,
 * design D2 and D12).
 *
 * Decisions this test pins:
 *
 * - `state`, `code` and `installation_id` leave the address, and its entry of the history, before
 *   the request is sent. It is sent once, also in React's strict mode.
 * - Something missing, a refusal and any other failure have one text, which never says why, in an
 *   alert, and "Start again" is a link to the list.
 */
import type { RouterHistory } from '@tanstack/react-router';
import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import {
  CONNECTED_PATH,
  DETAIL_PATH,
  LIST_PATH,
  NOT_AVAILABLE,
  ROUTES,
  createIntegrationsServer,
} from '../__fixtures__/integrations-server.js';
import { en, es, main } from '../__fixtures__/integrations-ui.js';

/** Digits only: a number would lose the last ones. */
const CODE = '12345678901234567890';
const STATE = 'signed.state-1';
const RETURNED = `${CONNECTED_PATH}?code=${CODE}&installation_id=0042&setup_action=install&state=${STATE}`;

let server: ReturnType<typeof createIntegrationsServer>;

beforeEach(() => {
  stubBrowser();
  window.sessionStorage.clear();
  server = createIntegrationsServer({ integrations: [] });
});

afterEach(() => {
  for (const secret of [SERVER_TEXT, CODE, STATE]) {
    expect(document.body).not.toHaveTextContent(secret);
  }
  expect(server.urls().filter((url) => url.includes(CODE) || url.includes(STATE))).toEqual([]);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const start = async (path: string, strict = false) => {
  const app = await renderCatalogApp(path, server, { strict });
  await screen.findByRole('main');
  return app;
};

async function expectStartAgain(): Promise<void> {
  expect(await main().findByRole('link', { name: en('connected.startAgain') })).toHaveAttribute(
    'href',
    LIST_PATH,
  );
}

describe('coming back from GitHub', () => {
  it.each([false, true])(
    'clears the address, sends its parameters once and goes to the detail (strict mode: %s)',
    async (strict) => {
      const addresses: (readonly [string, number])[] = [];
      const opened: { history?: RouterHistory } = {};
      server = createIntegrationsServer({
        integrations: [],
        onCall: (call) => {
          if (call !== ROUTES.finish || opened.history === undefined) return;
          addresses.push([opened.history.location.href, opened.history.length]);
        },
      });
      const release = server.hold(ROUTES.finish);
      const { history } = await renderCatalogApp(RETURNED, server, { strict });
      opened.history = history;
      await screen.findByRole('main');

      expect(await main().findByText(en('connected.working'))).toBeVisible();
      await waitFor(() => {
        expect(server.callsTo(ROUTES.finish)).toHaveLength(1);
      });
      // One entry: going back does not find the one with the parameters.
      expect(addresses).toEqual([[CONNECTED_PATH, 1]]);
      release();

      expect(await main().findByRole('heading', { level: 1, name: 'GitHub' })).toBeVisible();
      expect(history.location.pathname).toBe(DETAIL_PATH);
      expect(server.callsTo(ROUTES.finish).map(({ body }) => body)).toEqual([
        { state: STATE, code: CODE, installationId: '0042' },
      ]);
      const stored = [window.localStorage, window.sessionStorage].map((storage) =>
        JSON.stringify(Object.entries(storage)),
      );
      expect(stored.join()).not.toContain(CODE);
      expect(stored.join()).not.toContain(STATE);
    },
  );

  it('says that an owner must approve the App that the person asked for', async () => {
    const { history } = await start(`${CONNECTED_PATH}?setup_action=request&state=${STATE}`);

    const text = await main().findByText(en('connected.requested'));
    expect(text).toHaveTextContent(/owner/i);
    expect(main().queryByRole('alert')).not.toBeInTheDocument();
    expect(history.location.href).not.toContain(STATE);
    expect(server.callsTo(ROUTES.finish)).toEqual([]);
  });

  it.each(['state', 'code', 'installation_id'])(
    'offers to start again without the parameter %s',
    async (missing) => {
      const [path = '', query] = RETURNED.split('?');
      const params = new URLSearchParams(query);
      params.delete(missing);
      const { history } = await start(`${path}?${params.toString()}`);

      expect(await main().findByRole('alert')).toHaveTextContent(en('connected.failed'));
      await expectStartAgain();
      expect(history.location.href).toBe(CONNECTED_PATH);
      expect(server.callsTo(ROUTES.finish)).toEqual([]);
    },
  );

  it.each([
    ['connected.failed', { status: 403, code: 'INTEGRATION_CONNECTION_REFUSED' }],
    ['connected.failed', { status: 500, code: 'INTERNAL_SERVER_ERROR' }],
    ['notAvailable', NOT_AVAILABLE],
  ])('says %s after the answer %o, and sends nothing again', async (key, failure) => {
    server.fail(ROUTES.finish, failure);
    await start(RETURNED);

    expect(await main().findByRole('alert')).toHaveTextContent(en(key));
    if (key === 'connected.failed') await expectStartAgain();
    expect(server.callsTo(ROUTES.finish)).toHaveLength(1);
  });

  it('says that the limit of connected accounts is reached, and offers to start again', async () => {
    server.fail(ROUTES.finish, {
      status: 422,
      code: 'CATALOG_LIMIT_EXCEEDED',
      data: { details: { limit: 'integrations.connections' } },
    });
    await start(RETURNED);

    expect(await main().findByRole('alert')).toHaveTextContent(en('connected.limit'));
    await expectStartAgain();
    expect(server.callsTo(ROUTES.finish)).toHaveLength(1);
  });
});

it('is in Spanish for a Spanish user', async () => {
  window.localStorage.setItem('tayzu.locale', 'es');
  await start(CONNECTED_PATH);

  expect(await main().findByRole('alert')).toHaveTextContent(es('connected.failed'));
  expect(main().getByRole('link', { name: es('connected.startAgain') })).toBeVisible();
});

it('says the limit of connected accounts in Spanish', async () => {
  window.localStorage.setItem('tayzu.locale', 'es');
  server.fail(ROUTES.finish, {
    status: 422,
    code: 'CATALOG_LIMIT_EXCEEDED',
    data: { details: { limit: 'integrations.connections' } },
  });
  await start(RETURNED);

  expect(await main().findByRole('alert')).toHaveTextContent(es('connected.limit'));
  expect(main().getByRole('link', { name: es('connected.startAgain') })).toBeVisible();
});
