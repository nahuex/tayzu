/** `/workflows` (006 task 11.1, design D14; delta spec catalog-ui-core, "Nothing to launch"). */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { button, main } from '../__fixtures__/integrations-ui.js';
import {
  BROKEN,
  LIST_PATH,
  NEW_PATH,
  ROUTES,
  RUN_PATH,
  TIME,
  WORKFLOW_PATH,
  createWorkflowsServer,
  runFixture,
  workflowFixture,
} from '../__fixtures__/workflows-server.js';
import { formatDate } from '../lib/format.js';

async function open(options: Parameters<typeof createWorkflowsServer>[0] = {}) {
  const server = createWorkflowsServer(options);
  const app = await renderCatalogApp(LIST_PATH, server);
  await screen.findByRole('main');
  await main().findByRole('heading', { level: 1, name: 'Workflows' });
  return { ...app, server };
}

/** The item of a list that has `link`. */
function itemOf(link: HTMLElement): HTMLElement {
  const item = link.closest('li');
  if (item === null) throw new Error('The link is in no list');
  return item;
}

const card = async (title: string) => itemOf(await main().findByRole('link', { name: title }));

const runLinks = (): HTMLElement[] =>
  main()
    .queryAllByRole('link')
    .filter((link) => link.getAttribute('href')?.startsWith('/workflow-runs/'));

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the workflows', () => {
  it('shows a member what they can launch, and nothing for administrators', async () => {
    await open({ role: 'member' });

    const item = await card('Deploy a service');
    expect(main().getByRole('link', { name: 'Deploy a service' })).toHaveAttribute(
      'href',
      WORKFLOW_PATH,
    );
    expect(item).toHaveTextContent('Deploys and records it.');
    expect(item).not.toHaveTextContent(/Starts|Not published|Last problem/);
    expect(main().queryByRole('link', { name: 'New workflow' })).not.toBeInTheDocument();
  });

  it('shows an administrator how each one starts, and its last problem', async () => {
    const lastProblem = { trigger: 'changed', reason: 'condition_failed', at: TIME };
    await open({
      workflows: [
        workflowFixture({ triggerTypes: ['manual', 'event', 'schedule'], lastProblem }),
        workflowFixture({ identifier: 'draft', title: 'Draft', triggers: [] }),
      ],
    });

    const item = await card('Deploy a service');
    for (const text of ['by hand', 'when an entity changes', 'on a schedule']) {
      expect(item).toHaveTextContent(`Starts ${text}`);
    }
    expect(item).toHaveTextContent('Last problem');
    expect(item).not.toHaveTextContent('Not published');
    const draft = await card('Draft');
    expect(draft).toHaveTextContent('Not published');
    expect(draft).not.toHaveTextContent('Last problem');
    expect(main().getByRole('link', { name: 'New workflow' })).toHaveAttribute('href', NEW_PATH);
  });

  // 055 design D8.
  it('shows an administrator the ones that another workflow starts', async () => {
    await open({
      workflows: [workflowFixture({ triggers: [], triggerTypes: ['workflow', 'run'] })],
    });

    const item = await card('Deploy a service');
    expect(item).toHaveTextContent('Starts from another workflow');
    expect(item).toHaveTextContent('Starts when another workflow ends');
    expect(item).not.toHaveTextContent('Not published');
  });

  it('Nothing to launch: it says so to a member, and does not name any workflow', async () => {
    await open({ role: 'member', workflows: [workflowFixture({ triggers: [] })] });

    expect(await main().findByText('There are no workflows that you can run.')).toBeVisible();
    expect(screen.getByRole('main')).not.toHaveTextContent('Deploy a service');
    expect(main().queryByRole('link', { name: 'New workflow' })).not.toBeInTheDocument();
  });

  it('says to an administrator that there are none yet', async () => {
    await open({ workflows: [] });

    expect(await main().findByText('There are no workflows yet.')).toBeVisible();
    expect(main().getByRole('link', { name: 'New workflow' })).toBeVisible();
  });

  it('shows more of them', async () => {
    const user = userEvent.setup();
    await open({
      pageCap: 1,
      workflows: [workflowFixture(), workflowFixture({ identifier: 'second', title: 'Second' })],
    });
    await card('Deploy a service');
    expect(main().queryByRole('link', { name: 'Second' })).not.toBeInTheDocument();

    await user.click(button('Show more'));

    expect(await card('Second')).toBeVisible();
    expect(await card('Deploy a service')).toBeVisible();
    await waitFor(() => {
      expect(main().queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
    });
  });

  it('shows a title with markup as text', async () => {
    const title = '<img src="x" alt="deploy">';
    await open({ workflows: [workflowFixture({ title })] });

    expect(await card(title)).toHaveTextContent(title);
    expect(main().queryByRole('img', { name: 'deploy' })).not.toBeInTheDocument();
  });

  it('says that they could not be loaded', async () => {
    const server = createWorkflowsServer();
    server.fail(ROUTES.list, BROKEN);
    await renderCatalogApp(LIST_PATH, server);
    await screen.findByRole('main');

    expect(await main().findByRole('alert')).not.toBeEmptyDOMElement();
    expect(main().queryByText('There are no workflows yet.')).not.toBeInTheDocument();
  });
});

describe('the recent runs', () => {
  it('shows the state, the workflow, who or what started it, and when', async () => {
    await open({
      workflows: [],
      runs: [
        runFixture({ state: 'waiting' }),
        runFixture({ id: 'run-2', triggerType: 'schedule', launchedBy: null, state: 'failed' }),
      ],
    });

    expect(await main().findByRole('heading', { level: 2, name: 'Recent runs' })).toBeVisible();
    await waitFor(() => {
      expect(runLinks().map((link) => link.getAttribute('href'))).toEqual([
        RUN_PATH,
        '/workflow-runs/run-2',
      ]);
    });
    const [first, second] = runLinks().map(itemOf);
    for (const text of ['Deploy a service', 'Mia Moreno']) {
      expect(first).toHaveTextContent(text);
    }
    expect(within(first as HTMLElement).getByText('Waiting')).toBeVisible();
    expect(first).toHaveTextContent(formatDate(TIME, 'en'));
    expect(second).toHaveTextContent('Failed');
    expect(second).toHaveTextContent(/schedule/i);
  });

  // 055 design D8.
  it.each([
    ['workflow', 'Started by another workflow'],
    ['run', 'Started by the end of another run'],
  ] as const)('says what started one of type %s', async (triggerType, text) => {
    await open({ workflows: [], runs: [runFixture({ triggerType, launchedBy: null })] });

    await waitFor(() => {
      expect(runLinks()).toHaveLength(1);
    });
    expect(runLinks().map(itemOf)[0]).toHaveTextContent(text);
  });

  it('shows older ones', async () => {
    const user = userEvent.setup();
    await open({ workflows: [], pageCap: 1, runs: [runFixture(), runFixture({ id: 'run-2' })] });
    await waitFor(() => {
      expect(runLinks()).toHaveLength(1);
    });

    await user.click(button('Show older runs'));

    await waitFor(() => {
      expect(runLinks()).toHaveLength(2);
    });
    expect(main().queryByRole('button', { name: 'Show older runs' })).not.toBeInTheDocument();
  });

  it('says that nothing has run', async () => {
    await open();

    expect(await main().findByText('Nothing has run yet.')).toBeVisible();
  });
});
