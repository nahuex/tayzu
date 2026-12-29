/** `/scorecards` (012 task 5.5, design D8). */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { button, main } from '../__fixtures__/integrations-ui.js';
import {
  BROKEN,
  DEFINITION,
  LEVELS,
  LIST_PATH,
  NEW_PATH,
  ROUTES,
  SCORECARD_PATH,
  createScorecardsServer,
  scorecardFixture,
} from '../__fixtures__/scorecards-server.js';

const SECURITY = scorecardFixture({
  identifier: 'security',
  title: 'Security',
  rules: DEFINITION.rules.slice(0, 1),
});

async function open(options: Parameters<typeof createScorecardsServer>[0] = {}) {
  const server = createScorecardsServer(options);
  await renderCatalogApp(LIST_PATH, server);
  await screen.findByRole('heading', { level: 1, name: 'Scorecards' });
  return server;
}

/** The item of a list that has the link named `title`. */
async function itemOf(title: string): Promise<HTMLElement> {
  const item = (await main().findByRole('link', { name: title })).closest('li');
  if (item === null) throw new Error('The link is in no list');
  return item;
}

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('shows them by blueprint, with their levels and how many rules they have', async () => {
  await open({
    scorecards: [
      // Nobody knows the title of this one.
      scorecardFixture({ blueprint: 'legacy', identifier: 'old', title: 'Old rules' }),
      scorecardFixture(),
      SECURITY,
    ],
  });
  await main().findByRole('region', { name: 'Service' });

  expect(
    main()
      .getAllByRole('heading', { level: 2 })
      .map(({ textContent }) => textContent),
  ).toEqual(['legacy', 'Service']);
  const service = within(main().getByRole('region', { name: 'Service' }));
  expect(service.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
    SCORECARD_PATH,
    '/scorecards/service/security',
  ]);
  const item = await itemOf('Production readiness');
  for (const { title } of LEVELS) expect(within(item).getByText(title)).toBeVisible();
  expect(item).toHaveTextContent('2 rules');
  expect(await itemOf('Security')).toHaveTextContent(/1 rule(?!s)/);
  expect(main().getByRole('link', { name: 'New scorecard' })).toHaveAttribute('href', NEW_PATH);
});

it('says that there are none, and offers a new one only to who may write it', async () => {
  await open({ scorecards: [], canWrite: false });

  expect(await main().findByText('There are no scorecards yet.')).toBeVisible();
  expect(main().queryByRole('link', { name: 'New scorecard' })).not.toBeInTheDocument();
});

it('shows more of them, below the same blueprint', async () => {
  const user = userEvent.setup();
  const server = await open({ pageCap: 1, scorecards: [scorecardFixture(), SECURITY] });
  await itemOf('Production readiness');
  expect(main().queryByRole('link', { name: 'Security' })).not.toBeInTheDocument();

  await user.click(button('Show more'));

  expect(await itemOf('Security')).toBeVisible();
  expect(await itemOf('Production readiness')).toBeVisible();
  expect(main().getAllByRole('region', { name: 'Service' })).toHaveLength(1);
  await waitFor(() => {
    expect(main().queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
  });
  expect(server.callsTo(ROUTES.list).map(({ search }) => search.get('cursor'))).toContain('1');
});

it('says that they could not be loaded', async () => {
  const server = createScorecardsServer();
  server.fail(ROUTES.list, BROKEN);
  await renderCatalogApp(LIST_PATH, server);

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The scorecards could not be loaded. Try again later.',
  );
  expect(main().queryByText('There are no scorecards yet.')).not.toBeInTheDocument();
});

describe('the exceptions that wait for the person (057 D6)', () => {
  const waitingFor = (scorecard: string, count: number) => ({
    blueprint: 'service',
    scorecard,
    count,
  });

  it('says how many there are of each scorecard: one, several or none', async () => {
    const other = scorecardFixture({ identifier: 'costs', title: 'Costs' });
    await open({
      scorecards: [scorecardFixture(), SECURITY, other],
      waiting: [waitingFor('production-readiness', 1), waitingFor('security', 3)],
    });

    expect(await main().findByText('1 exception waits for you')).toBeVisible();
    expect(await itemOf('Production readiness')).toHaveTextContent('1 exception waits for you');
    expect(await itemOf('Security')).toHaveTextContent('3 exceptions wait for you');
    expect(await itemOf('Costs')).not.toHaveTextContent('for you');
  });

  it('are of the scorecard of that blueprint, and not of another with the same name', async () => {
    await open({
      scorecards: [scorecardFixture({ blueprint: 'library', title: 'Libraries' }), SECURITY],
      waiting: [waitingFor('production-readiness', 2), waitingFor('security', 1)],
    });

    expect(await main().findByText('1 exception waits for you')).toBeVisible();
    expect(await itemOf('Libraries')).not.toHaveTextContent('for you');
  });

  it('do not break the page when they cannot be loaded', async () => {
    const server = createScorecardsServer();
    server.fail(ROUTES.waiting, BROKEN);
    await renderCatalogApp(LIST_PATH, server);
    await screen.findByRole('heading', { level: 1, name: 'Scorecards' });

    expect(await itemOf('Production readiness')).toHaveTextContent('2 rules');
    await waitFor(() => {
      expect(server.callsTo(ROUTES.waiting)).not.toEqual([]);
    });
    expect(await itemOf('Production readiness')).toBeVisible();
    expect(main().queryByText(/for you/)).not.toBeInTheDocument();
    expect(main().getByRole('link', { name: 'New scorecard' })).toBeVisible();
  });

  it('are said in Spanish', async () => {
    window.localStorage.setItem('tayzu.locale', 'es');
    await open({
      scorecards: [scorecardFixture(), SECURITY],
      waiting: [waitingFor('production-readiness', 1), waitingFor('security', 3)],
    });

    expect(await main().findByText('1 excepción te espera')).toBeVisible();
    expect(await itemOf('Security')).toHaveTextContent('3 excepciones te esperan');
  });
});
