/**
 * `/workflow-runs/$run` (006 task 11.2, design D14; delta spec catalog-ui-core, "Launch and follow"
 * and "A run that failed"). The people that a run asks and the runs that it calls are of 055 task
 * 7.4 (design D8; delta spec catalog-ui-core, "The answers of a run"). The steps that did not start
 * are of 008 task 5.3.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { button, eventually, main, pass, stopTime } from '../__fixtures__/integrations-ui.js';
import {
  NEW_RUN_PATH,
  NOT_FOUND,
  ROUTES,
  RUN_PATH,
  TIME,
  WORKFLOW_PATH,
  createWorkflowsServer,
  inputFixture,
  nodeFixture,
  runFixture,
  triggerFixture,
  workflowFixture,
  type NodeFixture,
  type RunFixture,
} from '../__fixtures__/workflows-server.js';
import { formatDate } from '../lib/format.js';

let server: ReturnType<typeof createWorkflowsServer>;

async function render(run: Partial<RunFixture> = {}) {
  server = createWorkflowsServer({ role: 'member', runs: [runFixture(run)] });
  return renderCatalogApp(RUN_PATH, server);
}

async function open(run: Partial<RunFixture> = {}) {
  const app = await render(run);
  await screen.findByRole('main');
  await main().findByRole('heading', { level: 1, name: /Deploy a service/ });
  return app;
}

/** The item of the step that is called `name`. */
function step(name: string): HTMLElement {
  const item = main().getByText(name).closest('li');
  if (item === null) throw new Error(`No step is called ${name}`);
  return item;
}

/** The live region that has `text`. */
function liveRegion(text: string): HTMLElement {
  const found = main()
    .getAllByRole('status')
    .find((status) => status.textContent.includes(text));
  if (found === undefined) throw new Error(`No live region with ${text}`);
  return found;
}

/** The JSON of the closed `details` that is called `name`. */
function detailsOf(scope: HTMLElement, name: string): HTMLDetailsElement {
  const details = within(scope).getByText(name, { selector: 'summary' }).closest('details');
  if (details === null) throw new Error(`No details are called ${name}`);
  return details;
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

describe('Launch and follow', () => {
  it('a member fills in the form, launches it, and sees each node until the run ends', async () => {
    const inputs = [inputFixture('service', 'Service')];
    server = createWorkflowsServer({
      role: 'member',
      workflows: [workflowFixture({ triggers: [triggerFixture({ inputs })] })],
    });
    const { history } = await renderCatalogApp(WORKFLOW_PATH, server);
    stopTime();
    fireEvent.change(await eventually(() => main().getByRole('textbox', { name: 'Service' })), {
      target: { value: 'checkout' },
    });
    fireEvent.click(button('Run'));

    const live = await eventually(() => liveRegion('In the queue'));
    expect(history.location.pathname).toBe(NEW_RUN_PATH);

    const check = nodeFixture({ node: 'check', title: 'Check', type: 'CONDITION', outlet: 'yes' });
    const notify = nodeFixture({ state: 'started', finishedAt: null });
    server.setRun('run-new-1', { state: 'running', startedAt: TIME, nodes: [check, notify] });
    await pass(6);
    expect(live).toHaveTextContent('Running');
    expect(step('Check')).toHaveTextContent('Succeeded');
    expect(step('Notify')).toHaveTextContent('Running');

    server.setRun('run-new-1', {
      state: 'waiting',
      nodes: [check, nodeFixture({ state: 'waiting', finishedAt: null })],
    });
    await pass(6);
    expect(live).toHaveTextContent(/^Waiting$/);
    expect(step('Notify')).toHaveTextContent('Waiting for a report');

    const nodes = [check, nodeFixture()];
    server.setRun('run-new-1', { state: 'succeeded', finishedAt: TIME, nodes });
    await pass(6);
    // The same element, or a screen reader would not say it.
    expect(live).toBeInTheDocument();
    expect(live).toHaveTextContent('Succeeded');
    expect(step('Notify')).toHaveTextContent('Succeeded');
  });

  it.each(['queued', 'running', 'waiting'] as const)(
    'asks again every 5 seconds while it is %s, and stops when it ends',
    async (state) => {
      await render({ state, finishedAt: null });
      stopTime();
      await eventually(() => main().getAllByRole('status'));
      const start = Date.now();
      const reads = () => server.callsTo(ROUTES.getRun);
      const loaded = reads().length;

      await pass(12);
      const seconds = reads()
        .slice(loaded)
        .map(({ at }) => Math.round((at - start) / 1000));
      expect(seconds).toEqual([5, 10]);

      server.setRun('run-1', { state: 'failed', reason: 'worker_died', finishedAt: TIME });
      await pass(6);
      const ended = reads().length;
      await pass(20);
      expect(reads()).toHaveLength(ended);
    },
  );

  it.each([NOT_FOUND, { status: 403, code: 'AUTH_FORBIDDEN' }])(
    'does not ask again after a $status',
    async (failure) => {
      await render({ state: 'running', finishedAt: null });
      stopTime();
      await eventually(() => main().getAllByRole('status'));
      server.fail(ROUTES.getRun, failure);
      await pass(8);
      const refused = server.callsTo(ROUTES.getRun).length;

      await pass(20);

      expect(server.callsTo(ROUTES.getRun)).toHaveLength(refused);
    },
  );
});

describe('A run that failed', () => {
  it('says in words which node and why', async () => {
    await open({
      state: 'failed',
      reason: 'http_status',
      failedNode: 'notify',
      nodes: [
        nodeFixture({
          state: 'failed',
          reason: 'http_status',
          request: { method: 'POST', host: 'hooks.example.com', status: 503 },
        }),
      ],
    });

    const alert = main().getByRole('alert');
    expect(alert).toHaveTextContent(/It failed at Notify: \S/);
    expect(alert).not.toHaveTextContent('http_status');
    const item = step('Notify');
    for (const text of ['Failed', 'POST', 'hooks.example.com', '503']) {
      expect(item).toHaveTextContent(text);
    }
    expect(item).not.toHaveTextContent('http_status');
  });

  it('says why when no node failed', async () => {
    await open({ state: 'failed', reason: 'chain_too_long' });

    expect(main().getByRole('alert')).toHaveTextContent(/It failed: \S/);
    expect(main().getByRole('alert')).not.toHaveTextContent(/chain_too_long|Something went wrong/);
  });

  it('has words for every reason, and never shows a code', async () => {
    const known = [
      'address_refused',
      'blueprint_not_found',
      'chain_too_long',
      'condition_failed',
      'condition_timeout',
      'definition_invalid',
      'entity_conflict',
      'entity_forbidden',
      'entity_invalid',
      'entity_locked',
      'expression_failed',
      'expression_timeout',
      'http_status',
      'input_invalid',
      'internal_error',
      'interrupted',
      'output_invalid',
      'output_too_large',
      'queue_full',
      'reported_failure',
      'request_failed',
      'request_invalid',
      'request_timeout',
      'request_too_large',
      'response_too_large',
      'run_cancelled',
      'run_ended',
      'secret_not_found',
      'secret_not_opened',
      'target_not_found',
      'timeout',
      'worker_died',
      'workflow_cancelled',
      'workflow_failed',
      'workflow_not_available',
    ];
    const reasons = [...known, 'something_new'];
    await open({
      state: 'failed',
      reason: 'something_new',
      nodes: reasons.map((reason, index) =>
        nodeFixture({ node: `node-${String(index)}`, title: null, state: 'failed', reason }),
      ),
    });

    for (const [index, reason] of reasons.entries()) {
      const item = step(`node-${String(index)}`);
      if (reason.includes('_')) expect(item).not.toHaveTextContent(reason);
      // The words of `internal_error` can be the same as those of an unknown one.
      if (reason === 'something_new') expect(item).toHaveTextContent('Something went wrong.');
      else if (reason !== 'internal_error') {
        expect(item, reason).not.toHaveTextContent('Something went wrong.');
      }
    }
    expect(main().getByRole('alert')).toHaveTextContent('It failed: Something went wrong.');
    expect(screen.getByRole('main')).not.toHaveTextContent(/reason\./);
  });
});

// 055 design D8.
describe('A run that asks people and calls other workflows', () => {
  const ANA = { type: 'user', id: 'u_2', name: 'Ana Alba' };
  const ANSWERED = '2026-11-02T09:30:00.000Z';
  const UNKNOWN = 'A program started this. Tayzu does not know who asked for it.';

  const asks = (change: Partial<NonNullable<NodeFixture['asks']>> = {}) => ({
    description: 'It goes to production.',
    buttons: [
      { identifier: 'approve', label: 'Approve it', variant: 'primary' as const },
      { identifier: 'reject', label: 'Reject it', variant: 'danger' as const },
    ],
    responders: { roles: ['admin'], users: ['ana@example.com'], teams: ['payments'] },
    allowLauncher: false,
    ...change,
  });
  const askNode = (change: Partial<NodeFixture> = {}): NodeFixture =>
    nodeFixture({ node: 'approval', title: 'Approval', type: 'INPUT', asks: asks(), ...change });
  const callNode = (change: Partial<NodeFixture> = {}): NodeFixture =>
    nodeFixture({ node: 'call', title: 'Call', type: 'EXECUTE_WORKFLOW', ...change });

  const answersOf = (item: HTMLElement): readonly HTMLElement[] =>
    within(within(item).getByRole('list', { name: 'Answers' })).getAllByRole('listitem');

  /** What `Who can answer` says. */
  function respondersOf(item: HTMLElement): HTMLElement {
    const term = within(item).getByText('Who can answer', { selector: 'dl dt' });
    const said = term.parentElement?.querySelector('dd');
    if (!(said instanceof HTMLElement)) throw new Error('Nothing says who can answer');
    return said;
  }

  it('The answers of a run: who answered, with what and when, and the runs that it called', async () => {
    await open({
      calledBy: 'run-0',
      nodes: [
        askNode({
          responses: [
            {
              button: 'approve',
              inputs: { note: 'Looks good' },
              responder: ANA,
              respondedAt: ANSWERED,
            },
            {
              button: 'reject',
              inputs: {},
              responder: { type: 'user', id: 'u_1', name: 'Mia Moreno' },
              respondedAt: TIME,
            },
            {
              button: 'approve',
              inputs: null,
              responder: { type: 'user', id: 'u_9', name: null },
              respondedAt: TIME,
            },
          ],
        }),
        callNode({ calledRun: 'run-9' }),
      ],
    });

    const answers = answersOf(step('Approval'));
    expect(answers).toHaveLength(3);
    const [ana, mia, gone] = answers as [HTMLElement, HTMLElement, HTMLElement];
    expect(ana).toHaveTextContent('Ana Alba chose Approve it');
    expect(ana).toHaveTextContent(formatDate(ANSWERED, 'en'));
    expect(ana.querySelector('time')).toHaveAttribute('datetime', ANSWERED);
    const values = detailsOf(ana, 'Values');
    expect(values.open).toBe(false);
    expect(values.textContent).toContain(JSON.stringify({ note: 'Looks good' }, null, 2));
    expect(mia).toHaveTextContent('Mia Moreno chose Reject it');
    expect(gone).toHaveTextContent('someone else chose Approve it');
    for (const answer of [mia, gone]) {
      expect(within(answer).queryByText('Values')).not.toBeInTheDocument();
    }

    const started = within(step('Call')).getByRole('link', { name: 'The run that it started' });
    expect(started).toHaveAttribute('href', '/workflow-runs/run-9');
    expect(main().getByRole('link', { name: 'The run that called it' })).toHaveAttribute(
      'href',
      '/workflow-runs/run-0',
    );
  });

  it('says what each step is and what it waits for', async () => {
    const waits = { state: 'waiting', finishedAt: null } as const;
    await open({
      state: 'waiting',
      finishedAt: null,
      nodes: [askNode(waits), callNode(waits), nodeFixture(waits)],
    });

    expect(liveRegion('Waiting')).toHaveTextContent(/^Waiting$/);
    expect(step('Approval')).toHaveTextContent('Ask people');
    expect(step('Approval')).toHaveTextContent('Waiting for an answer');
    expect(step('Call')).toHaveTextContent('Run another workflow');
    expect(step('Call')).toHaveTextContent('Waiting for the other run');
    expect(step('Notify')).toHaveTextContent('Waiting for a report');
    // Nobody answered, and no run was called.
    expect(main().queryByRole('list', { name: 'Answers' })).not.toBeInTheDocument();
    expect(main().queryByRole('link', { name: /^The run that/ })).not.toBeInTheDocument();
  });

  it('says what it asks, as text, and who can answer', async () => {
    const description = '<img src="x" alt="note"> [here](https://evil.example/)';
    await open({
      nodes: [
        askNode({ asks: asks({ description }) }),
        askNode({ node: 'second', title: 'Second', asks: asks({ allowLauncher: true }) }),
      ],
    });

    const item = step('Approval');
    expect(item).toHaveTextContent(description);
    expect(item.querySelector('a, img')).toBeNull();
    const responders = respondersOf(item);
    const names = within(responders)
      .getAllByRole('listitem')
      .map((entry) => entry.textContent);
    expect(names).toHaveLength(3);
    expect(names).toEqual(
      expect.arrayContaining(['Role admin', 'Team payments', 'ana@example.com']),
    );
    expect(responders).not.toHaveTextContent('Also who started it');
    expect(respondersOf(step('Second'))).toHaveTextContent('Also who started it');
  });

  it('says that nobody knows who asked for it', async () => {
    await open({ triggerType: 'event', launchedBy: null, unknownCause: true });

    expect(screen.getByRole('main')).toHaveTextContent(UNKNOWN);
  });

  it.each([
    ['workflow_not_available', 'The workflow that it calls is not available.'],
    ['input_invalid', 'The values for the other workflow are not valid.'],
    ['queue_full', 'Too many runs are waiting.'],
    ['workflow_failed', 'The workflow that it called failed.'],
    ['run_ended', 'The run ended before this step.'],
    ['timeout', 'The time ended.'],
  ])('says why for %s', async (reason, text) => {
    await open({ nodes: [callNode({ state: 'failed', reason })] });

    expect(step('Call')).toHaveTextContent(text);
  });
});

// 008 task 5.3, design D6.
describe('The steps of a run that did not start', () => {
  const graph: NonNullable<RunFixture['graph']> = {
    steps: [
      { node: 'other', title: 'Every night', type: 'SCHEDULE_TRIGGER' },
      { node: 'form', title: 'The form', type: 'SELF_SERVE_TRIGGER' },
      { node: 'record', title: 'Record', type: 'UPSERT_ENTITY' },
      { node: 'ask', title: null, type: 'INPUT' },
      { node: 'notify', title: 'Notify', type: 'WEBHOOK' },
    ],
    connections: [
      ['form', 'notify'],
      ['notify', 'record'],
      ['record', 'ask'],
    ].map(([source = '', target = '']) => ({
      ...{ source, target },
      ...{ outlet: null, outletTitle: null, fallback: false },
    })),
  };
  const items = (): readonly HTMLElement[] =>
    within(main().getByRole('list', { name: 'Steps' })).getAllByRole('listitem');

  it('are after the others, in the order of the graph, and say "Not done" when it ended', async () => {
    const failed = nodeFixture({ state: 'failed', reason: 'http_status' });
    await open({ graph, state: 'failed', reason: 'http_status', nodes: [failed] });

    expect(items()).toHaveLength(3);
    const [notify, record, ask] = items() as [HTMLElement, HTMLElement, HTMLElement];
    expect(notify).toHaveTextContent('Notify');
    expect(notify).toHaveTextContent('Failed');
    expect(notify).not.toHaveTextContent('Not done');
    for (const text of ['Record', 'Write an entity', 'Not done']) {
      expect(record).toHaveTextContent(text);
    }
    for (const text of ['ask', 'Ask people', 'Not done']) expect(ask).toHaveTextContent(text);
  });

  it('say "Not started" while it goes on, also when none started', async () => {
    await open({ graph, state: 'running', finishedAt: null });

    expect(items()).toHaveLength(3);
    for (const [index, name] of ['Record', 'ask', 'Notify'].entries()) {
      expect(items()[index]).toHaveTextContent(name);
      expect(items()[index]).toHaveTextContent('Not started');
    }
    expect(screen.getByRole('main')).not.toHaveTextContent('No step has started yet.');
  });

  it('are not there without a graph', async () => {
    await open({ graph: null, state: 'running', finishedAt: null });

    expect(screen.getByRole('main')).toHaveTextContent('No step has started yet.');
    expect(screen.getByRole('main')).not.toHaveTextContent('Not started');
    // It says why there is less than in other runs.
    expect(screen.getByRole('main')).toHaveTextContent('This run cannot be drawn.');
  });
});

describe('A step that ended with its run or with another one', () => {
  it.each([
    ['run_cancelled', 'Cancelled', 'Failed'],
    // Only the workflow that it called was cancelled.
    ['workflow_cancelled', 'Failed', 'Cancelled'],
  ])('with the reason %s says "%s"', async (reason, said, other) => {
    const call = { node: 'call', title: 'Call', type: 'EXECUTE_WORKFLOW' };
    await open({ nodes: [nodeFixture({ ...call, state: 'failed', reason })] });

    expect(within(step('Call')).getByText(said)).toBeVisible();
    expect(within(step('Call')).queryByText(other)).not.toBeInTheDocument();
  });
});

describe('a run', () => {
  it('shows what it is, who started it and when', async () => {
    await open();

    const heading = main().getByRole('heading', { level: 1, name: /Deploy a service/ });
    expect(
      main()
        .getAllByRole('link', { name: /Deploy a service/ })
        .map((link) => link.getAttribute('href')),
    ).toContain(WORKFLOW_PATH);
    expect(heading).toBeVisible();
    const page = screen.getByRole('main');
    expect(page).toHaveTextContent('Started by Mia Moreno');
    expect(page).toHaveTextContent(/version 3/i);
    expect(page).toHaveTextContent(formatDate(TIME, 'en'));
  });

  it.each([
    ['event', 'Started by a change in the catalog'],
    ['schedule', 'Started by a schedule'],
    ['workflow', 'Started by another workflow'],
    ['run', 'Started by the end of another run'],
  ] as const)('says what started one of type %s', async (triggerType, text) => {
    await open({ triggerType, launchedBy: null });

    expect(screen.getByRole('main')).toHaveTextContent(text);
  });

  it('shows its steps in order, with their type and what they gave, as text', async () => {
    const output = { link: 'https://example.com/1', note: '<img src="x" alt="note">' };
    await open({
      triggerOutput: { service: 'checkout' },
      nodes: [
        nodeFixture({ node: 'check', title: 'Check', type: 'CONDITION', outlet: 'yes' }),
        nodeFixture({ node: 'record', title: null, type: 'UPSERT_ENTITY', output }),
        nodeFixture({ request: { method: 'PUT', host: 'hooks.example.com', status: 204 } }),
      ],
    });

    expect(main().getByRole('heading', { level: 2, name: 'Steps' })).toBeVisible();
    const items = [step('Check'), step('record'), step('Notify')];
    const [check, record, notify] = items as [HTMLElement, HTMLElement, HTMLElement];
    expect(check.compareDocumentPosition(record)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(record.compareDocumentPosition(notify)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(check).toHaveTextContent('Condition');
    expect(check).toHaveTextContent('yes');
    expect(record).toHaveTextContent('Write an entity');
    expect(notify).toHaveTextContent('Send a request');
    expect(notify).toHaveTextContent(/PUT.*hooks\.example\.com.*204|204.*hooks\.example\.com/);

    const details = detailsOf(record, 'Output');
    expect(details.open).toBe(false);
    expect(details.textContent).toContain(JSON.stringify(output, null, 2));
    // Nothing of an output is a link or markup.
    expect(details.querySelector('a, img')).toBeNull();

    expect(main().getByRole('heading', { level: 2, name: 'Inputs' })).toBeVisible();
    const given = main().getByText(/"service": "checkout"/);
    expect(given.closest('details')?.open).toBe(false);
  });

  it('is not found when the person may not see it', async () => {
    server = createWorkflowsServer({ role: 'member' });
    await renderCatalogApp(RUN_PATH, server);
    await screen.findByRole('main');

    await waitFor(() => {
      expect(main().getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
    });
  });
});
