/**
 * The pages of the scorecards together (012 task 5.5, design D8): they are a chunk of their own, and
 * they are in both languages. The mock says when the chunk is loaded.
 */
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { main } from '../__fixtures__/integrations-ui.js';
import {
  ENTITY_PATH,
  LIST_PATH,
  SCORECARD_PATH,
  createScorecardsServer,
} from '../__fixtures__/scorecards-server.js';

const loaded = vi.hoisted(() => vi.fn());

vi.mock('./scorecards-pages.js', async (importOriginal) => {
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

it('is loaded only for its pages', async () => {
  await renderCatalogApp(ENTITY_PATH, createScorecardsServer());
  await screen.findByRole('heading', { level: 1, name: 'Payments' });
  expect(loaded).not.toHaveBeenCalled();
  cleanup();

  await renderCatalogApp(LIST_PATH, createScorecardsServer());
  await screen.findByRole('heading', { level: 1, name: 'Scorecards' });
  expect(loaded).toHaveBeenCalledOnce();
});

it('is in Spanish for a Spanish user', async () => {
  window.localStorage.setItem('tayzu.locale', 'es');
  await renderCatalogApp(SCORECARD_PATH, createScorecardsServer());
  await screen.findByRole('main');

  const levels = within(await main().findByRole('region', { name: 'Niveles' }));
  expect(levels.getByText('40 entidades, de las que puedes ver')).toBeVisible();
  // The percentages too.
  expect(levels.getAllByRole('listitem')[1]).toHaveTextContent(/23 \(57,5\s?%\)/);
  const rules = within(main().getByRole('region', { name: 'Reglas' }));
  expect(rules.getByText('Cumplen 28 de 40')).toBeVisible();
  expect(rules.getByRole('link', { name: '12 no cumplen: Has an owner' })).toBeVisible();
  const definition = within(main().getByRole('region', { name: 'Definición' }));
  expect(definition.getByRole('textbox', { name: 'Definición (JSON)' })).toBeVisible();
  expect(definition.getByRole('button', { name: 'Guardar' })).toBeVisible();
});
