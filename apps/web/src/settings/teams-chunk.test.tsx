/**
 * The code of the teams pages is a chunk of its own, which only an administrator's browser
 * loads (053 design D7). The mock says when it is loaded, so this file has nothing else.
 */
import { cleanup, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { createTeamsServer } from '../__fixtures__/teams-server.js';

const loaded = vi.hoisted(() => vi.fn());

vi.mock('./teams-pages.js', async (importOriginal) => {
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
  for (const path of ['/settings/teams', '/settings/teams/payments']) {
    await renderCatalogApp(path, createTeamsServer({ role: 'member' }));
    await screen.findByRole('heading', { level: 1, name: 'Page not found' });
    cleanup();
  }
  expect(loaded).not.toHaveBeenCalled();

  await renderCatalogApp('/settings/teams', createTeamsServer());
  await screen.findByRole('heading', { level: 1, name: 'Teams' });
  expect(loaded).toHaveBeenCalledOnce();
});
