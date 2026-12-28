/**
 * The pages of the workflows together (006 task 11.5, design D14): they are a chunk of their own, the
 * ones for administrators exist for nobody else, and they are in both languages. The mock says when
 * the chunk is loaded. axe runs in the browser of the end-to-end tests, as for the other pages.
 */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { main } from '../__fixtures__/integrations-ui.js';
import {
  LIST_PATH,
  NEW_PATH,
  NEW_RUN_PATH,
  ROUTES,
  RUN_PATH,
  SECRETS_PATH,
  WORKFLOW_PATH,
  createWorkflowsServer,
  nodeFixture,
  runFixture,
  waitingFixture,
} from '../__fixtures__/workflows-server.js';

const loaded = vi.hoisted(() => vi.fn());

vi.mock('./workflows-pages.js', async (importOriginal) => {
  loaded();
  return importOriginal();
});

const LOCALE_FILES: Record<string, unknown> = import.meta.glob('../i18n/locales/*/workflows.json', {
  eager: true,
  import: 'default',
});

/** Every text of a locale file, by its path. */
function textsOf(node: unknown, path = ''): readonly (readonly [string, string])[] {
  if (typeof node === 'string') return [[path, node]];
  return Object.entries((node ?? {}) as Record<string, unknown>).flatMap(([key, child]) =>
    textsOf(child, `${path}.${key}`),
  );
}

/** What says in Spanish the same as `english`: it can have more than one key. */
function inSpanish(english: string): readonly string[] {
  const spanish = new Map(textsOf(LOCALE_FILES['../i18n/locales/es/workflows.json']));
  const found = textsOf(LOCALE_FILES['../i18n/locales/en/workflows.json'])
    .filter(([, text]) => text === english)
    .map(([path]) => spanish.get(path) ?? '');
  if (found.length === 0) throw new Error(`Missing text: ${english}`);
  return found;
}

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('is loaded only for its pages, and those of administrators are not found for a member', async () => {
  for (const path of [NEW_PATH, SECRETS_PATH]) {
    const server = createWorkflowsServer({ role: 'member' });
    await renderCatalogApp(path, server);
    await screen.findByRole('heading', { level: 1, name: 'Page not found' });
    expect(server.callsTo(ROUTES.listSecrets)).toEqual([]);
    cleanup();
  }
  expect(loaded).not.toHaveBeenCalled();

  await renderCatalogApp(LIST_PATH, createWorkflowsServer({ role: 'member' }));
  await screen.findByRole('heading', { level: 1, name: 'Workflows' });
  expect(loaded).toHaveBeenCalledOnce();
});

it('launches with only the keyboard, and the focus goes back when a dialog closes', async () => {
  const user = userEvent.setup();
  const { history } = await renderCatalogApp(
    WORKFLOW_PATH,
    createWorkflowsServer({ role: 'member' }),
  );
  const run = await screen.findByRole('button', { name: 'Run' });
  for (let count = 0; count < 30 && document.activeElement !== run; count += 1) await user.tab();
  expect(run).toHaveFocus();

  await user.keyboard('{Enter}');
  const dialog = await screen.findByRole('dialog');
  expect(dialog).toContainElement(document.activeElement as HTMLElement);
  await user.keyboard('{Escape}');
  await waitFor(() => {
    expect(run).toHaveFocus();
  });

  await user.keyboard('{Enter}');
  const confirm = within(await screen.findByRole('dialog')).getByRole('button', { name: 'Run' });
  for (let count = 0; count < 5 && document.activeElement !== confirm; count += 1) {
    await user.tab();
  }
  await user.keyboard('{Enter}');
  await waitFor(() => {
    expect(history.location.pathname).toBe(NEW_RUN_PATH);
  });
});

it.each([
  [LIST_PATH, ['Waiting for you', 'Recent runs', 'New workflow', 'Failed']],
  [LIST_PATH, ['Any', 'Started by', 'From', 'Until', 'Only mine']],
  [WORKFLOW_PATH, ['Runs', 'Definition', 'Save', 'Run', 'Delete']],
  [NEW_PATH, ['Create']],
  [RUN_PATH, ['Steps', 'Inputs', 'Output', 'Send a request', 'Started by a schedule']],
  [RUN_PATH, ['Ask people', 'Who can answer', 'The run that called it']],
  [RUN_PATH, ['Try again', 'Tried again once', 'Log', 'It wrote:']],
  [SECRETS_PATH, ['Add a secret', 'Signature', 'Create the key']],
])('%s is in Spanish for a Spanish user', async (path, english) => {
  window.localStorage.setItem('tayzu.locale', 'es');
  const run = runFixture({
    state: 'failed',
    reason: 'timeout',
    triggerType: 'schedule',
    launchedBy: null,
    calledBy: 'run-0',
    retries: 1,
    retry: { refusal: null, steps: [{ node: 'notify', mayRepeatRequest: true }] },
    nodes: [
      nodeFixture({
        state: 'failed',
        reason: 'timeout',
        links: ['https://ci.example.com/runs/42'],
        entity: { blueprint: 'service', identifier: 'checkout' },
      }),
      nodeFixture({
        node: 'approval',
        type: 'INPUT',
        asks: {
          description: 'It goes to production.',
          buttons: [],
          responders: { roles: ['admin'], users: [], teams: [] },
          allowLauncher: false,
        },
      }),
    ],
  });
  const waiting = [waitingFixture()];
  await renderCatalogApp(path, createWorkflowsServer({ runs: [run], waiting }));
  await screen.findByRole('main');
  await main().findByRole('heading', { level: 1 });

  await waitFor(() => {
    const page = screen.getByRole('main').textContent;
    for (const text of english) {
      const spanish = inSpanish(text);
      expect(spanish).not.toContain(text);
      expect(
        spanish.some((translated) => page.includes(translated)),
        text,
      ).toBe(true);
    }
  });
});

// 055 task 7.3.
it('Somebody approves in Spanish', async () => {
  window.localStorage.setItem('tayzu.locale', 'es');
  const user = userEvent.setup();
  const waiting = [waitingFixture()];
  await renderCatalogApp(LIST_PATH, createWorkflowsServer({ role: 'member', waiting }));

  await user.click(await screen.findByRole('button', { name: 'Approve' }));

  const [saved] = inSpanish('Your answer was saved.');
  await waitFor(() => {
    expect(
      main()
        .getAllByRole('status')
        .map(({ textContent }) => textContent),
    ).toContain(saved);
  });
  expect(main().queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
});
