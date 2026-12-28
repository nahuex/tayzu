/**
 * The filters over the runs, in `/workflows` and in the page of a workflow (007 task 7.4, design D5
 * and D9). The days are those of the browser: Madrid, on the day of 25 hours.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { button, main } from '../__fixtures__/integrations-ui.js';
import {
  LIST_PATH,
  ROUTES,
  WORKFLOW_PATH,
  createWorkflowsServer,
  runFixture,
} from '../__fixtures__/workflows-server.js';

const DAY = '2026-10-25';
const FROM = Date.parse('2026-10-24T22:00:00.000Z');
const TO = Date.parse('2026-10-25T23:00:00.000Z');

const RUNS = [
  runFixture({
    id: 'run-3',
    ...{ state: 'failed', triggerType: 'schedule', launchedBy: null },
    createdAt: '2026-10-25T22:30:00.000Z',
  }),
  runFixture({ id: 'run-2', createdAt: '2026-10-25T10:00:00.000Z' }),
  runFixture({ id: 'run-1', state: 'failed', createdAt: '2026-10-24T21:30:00.000Z' }),
];
const EVERY_RUN = ['run-3', 'run-2', 'run-1'];

const processEnv = (
  globalThis as unknown as { process: { env: Record<string, string | undefined> } }
).process.env;
let originalTimeZone: string | undefined;
let server: ReturnType<typeof createWorkflowsServer>;

async function open(path: string, options: Parameters<typeof createWorkflowsServer>[0] = {}) {
  server = createWorkflowsServer({ runs: RUNS, ...options });
  const app = await renderCatalogApp(path, server);
  await screen.findByRole('main');
  await main().findByRole('heading', { level: 1 });
  return app;
}

const filters = async () => within(await main().findByRole('group', { name: 'Filter the runs' }));

const runIds = (): readonly string[] =>
  main()
    .queryAllByRole('link')
    .map((link) => link.getAttribute('href') ?? '')
    .filter((href) => href.startsWith('/workflow-runs/'))
    .map((href) => href.slice('/workflow-runs/'.length));

const showsRuns = (ids: readonly string[]) =>
  waitFor(() => {
    expect(runIds()).toEqual(ids);
  });

/** The filters of the last request. */
function lastAsked(): Readonly<Record<string, string | number>> {
  const { from, to, ...rest } = Object.fromEntries(
    server.callsTo(ROUTES.listRuns).at(-1)?.search ?? [],
  );
  return {
    ...rest,
    ...(from !== undefined && { from: Date.parse(from) }),
    ...(to !== undefined && { to: Date.parse(to) }),
  };
}

const addressOf = (history: { location: { search: string } }) =>
  Object.fromEntries(new URLSearchParams(history.location.search));

beforeEach(() => {
  originalTimeZone = processEnv['TZ'];
  processEnv['TZ'] = 'Europe/Madrid';
  stubBrowser();
});

afterEach(() => {
  if (originalTimeZone === undefined) delete processEnv['TZ'];
  else processEnv['TZ'] = originalTimeZone;
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each([
  ['the workflows', LIST_PATH, {}, {}],
  ['a workflow', `${WORKFLOW_PATH}?again=run-1`, { workflow: 'deploy' }, { again: 'run-1' }],
] as const)('the runs of %s', (_what, path, scope, rest) => {
  it('are filtered from the page, and the address says it with nothing more to go back to', async () => {
    const user = userEvent.setup();
    const { history } = await open(path);
    await showsRuns(EVERY_RUN);
    expect(lastAsked()).toEqual(scope);
    const group = await filters();
    const state = group.getByRole('combobox', { name: 'State' });
    const trigger = group.getByRole('combobox', { name: 'Started by' });
    for (const [select, count] of [
      [state, 7],
      [trigger, 6],
    ] as const) {
      const options = within(select).getAllByRole('option');
      expect(options).toHaveLength(count);
      expect(options[0]).toHaveTextContent('Any');
      expect(select).toHaveDisplayValue('Any');
    }
    expect(main().queryByRole('button', { name: 'Clear the filters' })).not.toBeInTheDocument();
    const entries = history.length;

    await user.selectOptions(state, 'Failed');
    await showsRuns(['run-3', 'run-1']);
    fireEvent.change(group.getByLabelText('From'), { target: { value: DAY } });
    await showsRuns(['run-3']);
    fireEvent.change(group.getByLabelText('Until'), { target: { value: DAY } });
    await user.selectOptions(trigger, 'schedule');

    const chosen = { state: 'failed', from: DAY, to: DAY, trigger: 'schedule' };
    await waitFor(() => {
      expect(lastAsked()).toEqual({
        ...{ ...scope, state: 'failed', triggerType: 'schedule' },
        ...{ from: FROM, to: TO },
      });
    });
    await showsRuns(['run-3']);
    expect(addressOf(history)).toEqual({ ...rest, ...chosen });
    expect(history.length).toBe(entries);

    await user.click(button('Clear the filters'));
    await showsRuns(EVERY_RUN);
    expect(addressOf(history)).toEqual(rest);
    expect(history.length).toBe(entries);
    expect(state).toHaveDisplayValue('Any');
    expect(group.getByLabelText('From')).toHaveValue('');
    expect(main().queryByRole('button', { name: 'Clear the filters' })).not.toBeInTheDocument();
  });

  it('are filtered from the address, without what is wrong in it', async () => {
    const user = userEvent.setup();
    const query = `state=succeeded&trigger=bogus&mine=true&from=2026-02-30&to=${DAY}`;
    const { history } = await open(`${path}${path.includes('?') ? '&' : '?'}${query}`);

    await showsRuns(['run-2']);
    expect(lastAsked()).toEqual({ ...scope, state: 'succeeded', mine: 'true', to: TO });
    const group = await filters();
    expect(group.getByRole('combobox', { name: 'State' })).toHaveDisplayValue('Succeeded');
    expect(group.getByRole('combobox', { name: 'Started by' })).toHaveDisplayValue('Any');
    expect(group.getByLabelText('From')).toHaveValue('');
    expect(group.getByLabelText('Until')).toHaveValue(DAY);

    const mine = group.getByRole('checkbox', { name: 'Only mine' });
    expect(mine).toBeChecked();
    await user.click(mine);
    await waitFor(() => {
      expect(lastAsked()).toEqual({ ...scope, state: 'succeeded', to: TO });
    });
    expect(addressOf(history)).not.toHaveProperty('mine');
    await user.click(mine);
    await waitFor(() => {
      expect(addressOf(history)).toMatchObject({ mine: 'true', state: 'succeeded', to: DAY });
    });
  });

  it('say to a member that none matches, and have no "Only mine"', async () => {
    const user = userEvent.setup();
    await open(path, { role: 'member', runs: [] });
    expect(await main().findByText('Nothing has run yet.')).toBeVisible();
    const group = await filters();
    expect(group.queryByRole('checkbox')).not.toBeInTheDocument();

    await user.selectOptions(group.getByRole('combobox', { name: 'State' }), 'Cancelled');

    expect(await main().findByText('No run matches.')).toBeVisible();
    expect(main().queryByText('Nothing has run yet.')).not.toBeInTheDocument();
  });
});

it('keeps the filters for the older runs', async () => {
  const user = userEvent.setup();
  await open(`${LIST_PATH}?state=failed`, { pageCap: 1 });
  await showsRuns(['run-3']);

  await user.click(button('Show older runs'));

  await showsRuns(['run-3', 'run-1']);
  expect(lastAsked()).toEqual({ state: 'failed', cursor: '1' });
});
