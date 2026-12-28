/**
 * Cancelling a run, trying it again and running it again (007 tasks 7.2 and 7.3, design D1 to D3 and
 * D9; delta spec catalog-ui-core, "A run is managed from its page"). axe runs in the browser of the
 * end-to-end tests; here are the names, the focus and what a screen reader hears.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import {
  button,
  eventually,
  findButton,
  main,
  pass,
  stopTime,
} from '../__fixtures__/integrations-ui.js';
import {
  BROKEN,
  NEW_RUN_PATH,
  NOT_FOUND,
  NOT_RETRYABLE,
  ROUTES,
  RUN_PATH,
  TIME,
  WORKFLOW_PATH,
  createWorkflowsServer,
  inputFixture,
  limited,
  nodeFixture,
  runFixture,
  triggerFixture,
  workflowFixture,
  type RunFixture,
} from '../__fixtures__/workflows-server.js';
import { formatDate } from '../lib/format.js';

const CANCEL = 'Cancel the run';
const CANCEL_TITLE = 'Cancel the run of Deploy a service?';
const RETRY = 'Try again';
const RETRY_TITLE = 'Try Deploy a service again?';
const TWICE = 'Its request may have arrived. The receiver can get it twice.';
const AGAIN_PATH = `${WORKFLOW_PATH}?again=run-1`;

/** One that failed while a request went out, with an approval that was open. */
const FAILED: Partial<RunFixture> = {
  state: 'failed',
  reason: 'request_timeout',
  failedNode: 'notify',
  retry: {
    refusal: null,
    steps: [
      { node: 'notify', mayRepeatRequest: true },
      { node: 'approval', mayRepeatRequest: false },
    ],
  },
  nodes: [
    nodeFixture({ node: 'check', title: 'Check', type: 'CONDITION' }),
    nodeFixture({ state: 'failed', reason: 'request_timeout' }),
    nodeFixture({ node: 'approval', title: 'Approval', type: 'INPUT', state: 'failed' }),
  ],
};
const RUNNING = { state: 'running', finishedAt: null, canCancel: true } as const;

let server: ReturnType<typeof createWorkflowsServer>;

async function open(
  run: Partial<RunFixture>,
  options: Parameters<typeof createWorkflowsServer>[0] = {},
) {
  server = createWorkflowsServer({ role: 'member', runs: [runFixture(run)], ...options });
  const app = await renderCatalogApp(RUN_PATH, server);
  await screen.findByRole('main');
  await main().findByRole('heading', { level: 1, name: /Deploy a service/ });
  return app;
}

/** The page, also while a dialog hides it from a screen reader. */
const page = (): HTMLElement => screen.getByRole('main', { hidden: true });
const heading = (): HTMLElement => main().getByRole('heading', { level: 1 });
const noDialog = (): void => {
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
};

/** As a click of a person, which also moves the focus. For when the time is stopped. */
function press(target: HTMLElement): void {
  act(() => {
    target.focus();
  });
  fireEvent.click(target);
}

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  vi.useRealTimers();
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Cancel it', () => {
  it('asks, says "Cancelling" and then "Cancelled" in the same place, and stops asking', async () => {
    await open(RUNNING);
    stopTime();
    const live = main().getByRole('status');
    expect(live).toHaveTextContent('Running');

    press(button(CANCEL));
    const dialog = within(
      await eventually(() => screen.getByRole('dialog', { name: CANCEL_TITLE })),
    );
    expect(dialog.getByRole('button', { name: 'Close' })).toBeVisible();
    expect(server.callsTo(ROUTES.cancelRun)).toEqual([]);
    press(dialog.getByRole('button', { name: CANCEL }));

    await eventually(noDialog);
    await eventually(() => {
      expect(live).toHaveTextContent(/^Cancelling$/);
    });
    expect(server.callsTo(ROUTES.cancelRun)).toHaveLength(1);
    expect(main().queryByRole('button', { name: CANCEL })).not.toBeInTheDocument();
    await eventually(() => {
      expect(heading()).toHaveFocus();
    });

    server.setRun('run-1', { state: 'cancelled', finishedAt: TIME });
    await pass(6);
    // The same element, or a screen reader would not say it.
    expect(live).toBeInTheDocument();
    expect(live).toHaveTextContent(/^Cancelled$/);
    expect(page()).toHaveTextContent('Cancelled by Mia Moreno');
    const reads = server.callsTo(ROUTES.getRun).length;
    await pass(12);
    expect(server.callsTo(ROUTES.getRun)).toHaveLength(reads);
  });

  it('stays in the question when it ended before, with the page read again behind', async () => {
    const user = userEvent.setup();
    await open(RUNNING);
    await user.click(button(CANCEL));
    const dialog = within(await screen.findByRole('dialog', { name: CANCEL_TITLE }));
    server.setRun('run-1', { state: 'succeeded', canCancel: false, finishedAt: TIME });

    await user.click(dialog.getByRole('button', { name: CANCEL }));

    expect(await dialog.findByRole('alert')).toHaveTextContent('It ended before.');
    await waitFor(() => {
      expect(page()).toHaveTextContent('Succeeded');
    });
    expect(dialog.getByRole('alert')).toBeVisible();
    await user.click(dialog.getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(heading()).toHaveFocus();
    });
    expect(main().queryByRole('button', { name: CANCEL })).not.toBeInTheDocument();
  });
});

describe('A step that may have arrived', () => {
  it('names the steps, says which request can arrive twice, and tries again', async () => {
    const user = userEvent.setup();
    await open(FAILED);
    const live = main()
      .getAllByRole('status')
      .find(({ textContent }) => textContent === 'Failed');
    expect(live).toBeDefined();
    await user.click(button(RETRY));

    const dialog = within(await screen.findByRole('dialog', { name: RETRY_TITLE }));
    expect(dialog.getByText('These steps are repeated:')).toBeVisible();
    const steps = dialog.getAllByRole('listitem');
    expect(steps).toHaveLength(2);
    expect(steps[0]).toHaveTextContent('Notify');
    expect(steps[0]).toHaveTextContent(TWICE);
    expect(steps[1]).toHaveTextContent('Approval');
    expect(steps[1]).not.toHaveTextContent(TWICE);

    await user.click(dialog.getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(button(RETRY)).toHaveFocus();
    });
    expect(server.callsTo(ROUTES.retryRun)).toEqual([]);

    await user.click(button(RETRY));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: RETRY }),
    );
    await waitFor(noDialog);
    await waitFor(() => {
      expect(live).toHaveTextContent('In the queue');
    });
    expect(server.callsTo(ROUTES.retryRun)).toHaveLength(1);
    expect(page()).toHaveTextContent('Tried again once');
    await waitFor(() => {
      expect(heading()).toHaveFocus();
    });
  });

  it('has no button when it cannot be done, and says why', async () => {
    const refused = (refusal: NonNullable<RunFixture['retry']>['refusal']) => ({
      retry: { refusal, steps: [] },
    });
    const { queryClient } = await open({ ...FAILED, retries: 3, ...refused('not_failed') });
    expect(page()).toHaveTextContent('Tried again 3 times');
    // It comes with the workflow, after the run.
    await main().findByRole('link', { name: 'Run again' });
    const before = page().textContent;

    for (const [refusal, text] of [
      ['old_version', /It cannot be tried again: the workflow has a newer version\./],
      ['called_by_another', /Another run called this one\. Try that one again\./],
      // They only have to say something.
      ['not_possible', /./],
      ['not_published', /./],
      ['too_many', /./],
      ['too_late', /./],
      ['not_concluded', /./],
      ['called_run_open', /./],
    ] as const) {
      server.setRun('run-1', refused('not_failed'));
      await act(() => queryClient.invalidateQueries());
      await waitFor(() => {
        expect(page().textContent).toBe(before);
      });
      server.setRun('run-1', refused(refusal));
      await act(() => queryClient.invalidateQueries());
      await waitFor(() => {
        expect(page().textContent, refusal).not.toBe(before);
      });
      expect(page()).toHaveTextContent(text);
      expect(page()).not.toHaveTextContent(refusal);
      expect(main().queryByRole('button', { name: RETRY })).not.toBeInTheDocument();
    }
  });
});

it.each([
  [CANCEL, 'It could not be cancelled. Try again later.', BROKEN],
  [RETRY, 'It cannot be tried again any more.', NOT_RETRYABLE],
  [
    RETRY,
    'Too many runs are waiting. Try again in some minutes.',
    { status: 409, code: 'WORKFLOW_QUEUE_FULL' },
  ],
  [
    RETRY,
    'Too many workflows were started. Wait a minute.',
    limited('workflows.launchesPerMinute'),
  ],
  [RETRY, 'It could not be started. Try again later.', BROKEN],
])('%s: a refusal says "%s", and the page reads again', async (name, text, failure) => {
  const user = userEvent.setup();
  await open(name === CANCEL ? RUNNING : FAILED);
  server.fail(name === CANCEL ? ROUTES.cancelRun : ROUTES.retryRun, failure);
  await user.click(button(name));
  const dialog = within(await screen.findByRole('dialog'));
  const reads = server.callsTo(ROUTES.getRun).length;

  await user.click(dialog.getByRole('button', { name }));

  expect(await dialog.findByRole('alert')).toHaveTextContent(text);
  await waitFor(() => {
    expect(server.callsTo(ROUTES.getRun).length).toBeGreaterThan(reads);
  });
  expect(dialog.getByRole('button', { name })).toBeVisible();
});

describe('The same inputs', () => {
  it('has a link for a run of a form that ended', async () => {
    await open({ state: 'cancelled' });

    expect(await main().findByRole('link', { name: 'Run again' })).toHaveAttribute(
      'href',
      AGAIN_PATH,
    );
    for (const name of [CANCEL, RETRY]) {
      expect(main().queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });

  it.each([
    ['goes on', { state: 'waiting', finishedAt: null }],
    ['no form started', { triggerType: 'event', launchedBy: null }],
    ['has a form that is gone', { trigger: 'old' }],
  ] as const)('has no link for one that %s', async (_what, run) => {
    await open(run);
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(main().queryByRole('link', { name: 'Run again' })).not.toBeInTheDocument();
  });

  it('fills in what fits, leaves the rest empty, and launches nothing until "Run"', async () => {
    const user = userEvent.setup();
    const field = (identifier: string, definition = {}, change = {}) =>
      inputFixture(identifier, identifier, { definition, ...change });
    const number = { type: 'number' };
    const texts = { type: 'array', items: { type: 'string' } };
    const inputs = [
      // These fit.
      field('name'),
      field('count', number),
      field('tier', { enum: ['test', 'production'] }),
      field('dry', { type: 'boolean', default: true }),
      field('when', { format: 'date-time' }),
      field('tags', texts),
      field('options', { type: 'object' }),
      field('owner', {}, { reference: { type: 'user' } }),
      // These do not any more.
      field('replicas', { ...number, default: 2 }),
      field('zone', { enum: ['a', 'b'], default: 'a' }),
      field('flag', { type: 'boolean' }),
      field('ports', { type: 'array', items: number }),
      field('settings', { type: 'object' }),
      field('title'),
      field('team', {}, { reference: { type: 'team' } }),
      // The run does not have these.
      field('note'),
      field('region', { default: 'eu' }),
    ];
    const fits = {
      name: 'checkout',
      count: 0,
      tier: 'production',
      dry: false,
      when: '2026-11-01T10:30:00.000Z',
      tags: ['a', 'b'],
      options: { deep: [1] },
      owner: 'ana@example.com',
    };
    const triggerOutput = {
      ...fits,
      ...{ replicas: 'many', zone: 'c', flag: 'yes', ports: [1, 'x'], settings: [1], title: 5 },
      ...{ team: ['payments'], gone: 'x' },
    };
    const other = triggerFixture({
      identifier: 'other',
      title: 'Another',
      inputs: [inputFixture('name', 'other name')],
    });
    server = createWorkflowsServer({
      role: 'member',
      workflows: [workflowFixture({ triggers: [triggerFixture({ inputs }), other] })],
      runs: [runFixture({ triggerOutput })],
    });
    const { history } = await renderCatalogApp(AGAIN_PATH, server);

    const date = formatDate(TIME, 'en');
    const note = `It has the values of the run of ${date}. A value that does not fit any more is empty.`;
    expect(await screen.findByText(note)).toBeVisible();
    const control = (name: string) => main().getByLabelText<HTMLInputElement>(name);
    expect(control('name')).toHaveValue('checkout');
    expect(control('count')).toHaveValue(0);
    expect(control('tier')).toHaveValue('production');
    expect(control('dry')).not.toBeChecked();
    expect(control('tags')).toHaveValue('a\nb');
    expect(control('replicas')).toHaveValue(null);
    for (const name of ['zone', 'ports', 'settings', 'title', 'note', 'other name']) {
      expect(control(name), name).toHaveValue('');
    }
    expect(control('flag')).not.toBeChecked();
    expect(control('region')).toHaveValue('eu');
    expect(server.sentTo(ROUTES.run)).toEqual([]);

    const form = control('name').closest('form');
    await user.click(within(form as HTMLElement).getByRole('button', { name: 'Run' }));
    await waitFor(() => {
      expect(history.location.pathname).toBe(NEW_RUN_PATH);
    });
    expect(server.sentTo(ROUTES.run)).toEqual([
      { trigger: 'form', inputs: { ...fits, region: 'eu' } },
    ]);
  });

  it('says that the run could not be loaded, with the form as always', async () => {
    const inputs = [inputFixture('region', 'Region', { definition: { default: 'eu' } })];
    server = createWorkflowsServer({
      role: 'member',
      workflows: [workflowFixture({ triggers: [triggerFixture({ inputs })] })],
    });
    server.fail(ROUTES.getRun, NOT_FOUND);
    await renderCatalogApp(AGAIN_PATH, server);

    expect(
      await screen.findByText('The run could not be loaded. Try again later.'),
    ).toBeInTheDocument();
    expect(await findButton('Run')).toBeEnabled();
    expect(main().getByRole('textbox', { name: 'Region' })).toHaveValue('eu');
    expect(page()).not.toHaveTextContent('It has the values');
  });
});
