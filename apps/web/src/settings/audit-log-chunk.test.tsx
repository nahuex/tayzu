/**
 * The code of the audit log is a chunk of its own, which only an administrator's browser loads
 * (015 task 4.1, design D4 and D6). The mock says when it is loaded, so this file has nothing else.
 */
import { cleanup, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { AUDIT_LOG_PATH, LIST, createAuditLogServer } from '../__fixtures__/audit-log-server.js';
import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';

const loaded = vi.hoisted(() => vi.fn());

vi.mock('./audit-log-page.js', async (importOriginal) => {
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

it('A member: the page is not found, nothing is asked, and only an administrator loads it', async () => {
  const server = createAuditLogServer({ role: 'member' });
  await renderCatalogApp(`${AUDIT_LOG_PATH}?kind=entity`, server);
  await screen.findByRole('heading', { level: 1, name: 'Page not found' });
  expect(server.sentTo(LIST)).toEqual([]);
  expect(loaded).not.toHaveBeenCalled();
  cleanup();

  await renderCatalogApp(AUDIT_LOG_PATH, createAuditLogServer());
  await screen.findByRole('heading', { level: 1, name: 'Audit log' });
  expect(loaded).toHaveBeenCalledOnce();
});
