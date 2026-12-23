/**
 * The code of the integrations pages is a chunk of its own, which only an administrator's
 * browser loads (004 design D12). The mock says when it is loaded, so this file has nothing else.
 */
import { cleanup, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import {
  CONNECTED_PATH,
  DETAIL_PATH,
  LIST_PATH,
  createIntegrationsServer,
} from '../__fixtures__/integrations-server.js';

const loaded = vi.hoisted(() => vi.fn());

vi.mock('./integrations-pages.js', async (importOriginal) => {
  loaded();
  return importOriginal();
});

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('is loaded for an administrator, and never for a member', async () => {
  const returned = `${CONNECTED_PATH}?state=signed&code=c0de&installation_id=42`;
  for (const path of [LIST_PATH, DETAIL_PATH, returned]) {
    const server = createIntegrationsServer({ role: 'member' });
    await renderCatalogApp(path, server);
    await screen.findByRole('heading', { level: 1, name: 'Page not found' });
    expect(server.integrationCalls()).toEqual([]);
    cleanup();
  }
  expect(loaded).not.toHaveBeenCalled();

  await renderCatalogApp(LIST_PATH, createIntegrationsServer());
  await screen.findByRole('heading', { level: 1, name: 'Integrations' });
  expect(loaded).toHaveBeenCalledOnce();
});
