/**
 * What each step of a run shows: its log, its links, its entity and its earlier tries (007 task 7.2,
 * design D4, D6 and D9; delta spec catalog-ui-core, "What a job says").
 */
import { fireEvent, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { eventually, main, pass, stopTime } from '../__fixtures__/integrations-ui.js';
import {
  BROKEN,
  ROUTES,
  RUN_PATH,
  TIME,
  createWorkflowsServer,
  logLineFixture,
  nodeFixture,
  runFixture,
  type LogLineFixture,
  type RunFixture,
} from '../__fixtures__/workflows-server.js';

const WAITING = { state: 'waiting', finishedAt: null } as const;
const LATER = '2026-11-01T10:00:07.000Z';

let server: ReturnType<typeof createWorkflowsServer>;

/** With the time stopped. A page of the log has two lines. */
async function open(run: Partial<RunFixture>, logs: readonly LogLineFixture[] = []) {
  server = createWorkflowsServer({
    role: 'member',
    runs: [runFixture(run)],
    logs,
    pageCap: 2,
  });
  await renderCatalogApp(RUN_PATH, server);
  // Before the page has the run, or it would ask again with the real time.
  stopTime();
  await eventually(() => main().getByRole('heading', { level: 1, name: /Deploy a service/ }));
}

/** The steps, without what is inside each one. */
const steps = (): readonly HTMLElement[] =>
  [...main().getByRole('list', { name: 'Steps' }).children] as HTMLElement[];

const firstStep = (): HTMLElement => {
  const [step] = steps();
  if (step === undefined) throw new Error('There are no steps');
  return step;
};

/** The `details` that is called `name`. */
function detailsOf(scope: HTMLElement, name: string): HTMLDetailsElement {
  const details = within(scope).getByText(name, { selector: 'summary' }).closest('details');
  if (details === null) throw new Error(`No details are called ${name}`);
  return details;
}

function openDetails(details: HTMLDetailsElement): void {
  expect(details.open).toBe(false);
  fireEvent.click(details.querySelector('summary') as HTMLElement);
}

const linesOf = (log: HTMLElement): readonly HTMLElement[] =>
  within(within(log).getByRole('list', { name: 'Log' })).getAllByRole('listitem');

const cursors = () => server.callsTo(ROUTES.listLogs).map(({ search }) => search.get('cursor'));

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  vi.useRealTimers();
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('What a job says: each line with its time and its level, and only those with a word', async () => {
  const markup = '<img src="x" alt="note"> https://evil.example/';
  await open({ ...WAITING, nodes: [nodeFixture(WAITING)] }, [
    logLineFixture(),
    logLineFixture({ level: 'ERROR', at: LATER, message: markup }),
    logLineFixture({ node: 'another', message: 'Of another step' }),
    logLineFixture({ attempt: 2, message: 'Of another try' }),
    logLineFixture({ level: 'WARN', source: 'tayzu', message: 'A link is not valid' }),
    logLineFixture({ level: 'DEBUG', message: 'Pushing' }),
  ]);
  await pass(6);
  expect(server.callsTo(ROUTES.listLogs)).toEqual([]);

  const log = detailsOf(firstStep(), 'Log');
  openDetails(log);
  await eventually(() => {
    expect(linesOf(log)).toHaveLength(4);
  });
  expect(cursors()).toEqual([null, '2', '4']);
  const lines = linesOf(log);
  for (const [index, level, message] of [
    [0, 'Info', 'Cloning the template'],
    [1, 'Error', markup],
    [2, 'Warning', 'A link is not valid'],
    [3, 'Debug', 'Pushing'],
  ] as const) {
    expect(lines[index]).toHaveTextContent(level);
    expect(lines[index]).toHaveTextContent(message);
    expect(lines[index]?.querySelector('time')).toHaveAttribute(
      'datetime',
      index === 1 ? LATER : TIME,
    );
    if (index === 2) expect(lines[index]).toHaveTextContent('Tayzu');
    else expect(lines[index]).not.toHaveTextContent('Tayzu');
  }
  expect(log.querySelector('a, img')).toBeNull();
  const live = within(log).getByRole('status');
  expect(live).toHaveTextContent(/^4 lines$/);

  const search = within(log).getByRole('searchbox', { name: 'Search in the log' });
  fireEvent.change(search, { target: { value: 'CLONING' } });
  await eventually(() => {
    expect(linesOf(log)).toHaveLength(1);
  });
  expect(linesOf(log)[0]).toHaveTextContent('Cloning the template');
  expect(live).toBeInTheDocument();
  expect(live).toHaveTextContent(/^1 line$/);
});

it('asks for more from where it was while the run goes on, and once more when it ended', async () => {
  await open({ ...WAITING, nodes: [nodeFixture(WAITING)] }, [logLineFixture()]);
  const log = detailsOf(firstStep(), 'Log');
  openDetails(log);
  await eventually(() => {
    expect(linesOf(log)).toHaveLength(1);
  });
  const start = Date.now();

  server.addLogs(logLineFixture({ message: 'Two' }));
  await pass(12);
  expect(linesOf(log)).toHaveLength(2);
  expect(cursors()).toEqual([null, '1', '2']);
  const polls = server.callsTo(ROUTES.listLogs).slice(1);
  expect(polls.map(({ at }) => Math.round((at - start) / 1000))).toEqual([5, 10]);

  server.fail(ROUTES.listLogs, BROKEN);
  await pass(8);
  expect(within(log).getByRole('alert')).toHaveTextContent(
    'The log could not be loaded. Try again later.',
  );
  expect(linesOf(log)).toHaveLength(2);
  server.fail(ROUTES.listLogs, undefined);

  server.addLogs(logLineFixture({ message: 'The last one' }));
  server.setRun('run-1', { state: 'succeeded', finishedAt: TIME, nodes: [nodeFixture()] });
  await pass(12);
  expect(linesOf(log)).toHaveLength(3);
  expect(linesOf(log)[2]).toHaveTextContent('The last one');
  const reads = cursors().length;
  await pass(20);
  expect(cursors()).toHaveLength(reads);
});

it('says that a log has nothing, and only a request has one', async () => {
  await open({
    nodes: [nodeFixture(), nodeFixture({ node: 'check', title: 'Check', type: 'CONDITION' })],
  });
  const [notify, check] = steps() as [HTMLElement, HTMLElement];
  expect(within(check).queryByText('Log')).not.toBeInTheDocument();

  openDetails(detailsOf(notify, 'Log'));

  expect(
    await eventually(() => within(notify).getByText('There is nothing in the log.')),
  ).toBeVisible();
  expect(cursors()).toEqual([null]);
});

it('has each step once, with its last try, and the earlier ones closed', async () => {
  const failed = { state: 'failed', reason: 'http_status' } as const;
  const record = { node: 'record', title: 'Record', type: 'UPSERT_ENTITY' };
  await open(
    {
      ...WAITING,
      nodes: [
        nodeFixture({ ...record, ...failed }),
        nodeFixture({ ...record, ...failed, attempt: 2 }),
        nodeFixture({ ...record, attempt: 3 }),
        nodeFixture(failed),
        nodeFixture({ ...WAITING, attempt: 2 }),
      ],
    },
    [logLineFixture({ message: 'Of the first' }), logLineFixture({ attempt: 2, message: 'Now' })],
  );

  expect(steps()).toHaveLength(2);
  const [recorded, notify] = steps() as [HTMLElement, HTMLElement];
  const two = detailsOf(recorded, '2 earlier tries');
  expect(two.open).toBe(false);
  for (const text of ['Try 1', 'Try 2', 'Failed']) expect(two).toHaveTextContent(text);
  expect(two).not.toHaveTextContent('Try 3');
  expect(two).not.toHaveTextContent('Succeeded');
  expect(recorded).toHaveTextContent('Succeeded');

  const one = detailsOf(notify, '1 earlier try');
  expect(notify).toHaveTextContent('Waiting for a report');
  openDetails(one);
  openDetails(detailsOf(one, 'Log'));
  await eventually(() => {
    expect(linesOf(one)).toHaveLength(1);
  });
  expect(linesOf(one)[0]).toHaveTextContent('Of the first');
});

it('shows the whole address of each link, only of https, and the entity that it wrote', async () => {
  const link = 'https://ci.example.com/runs/42?view=log#end';
  await open({
    nodes: [
      nodeFixture({
        links: [link, 'http://ci.example.com/', 'javascript:alert(1)'],
        entity: { blueprint: 'service', identifier: 'checkout' },
      }),
      nodeFixture({ node: 'check', title: 'Check', type: 'CONDITION' }),
    ],
  });

  const [notify, check] = steps() as [HTMLElement, HTMLElement];
  const list = within(notify).getByRole('list', { name: 'Links' });
  const anchors = within(list).getAllByRole('link');
  expect(anchors.map(({ textContent }) => textContent)).toEqual([link]);
  expect(anchors[0]).toHaveAttribute('href', link);
  expect(anchors[0]).toHaveAttribute('target', '_blank');
  expect(anchors[0]).toHaveAttribute('rel', 'noopener noreferrer');
  expect(notify).toHaveTextContent('It wrote:');
  expect(notify.querySelector('a[href="/catalog/service/checkout"]')).toHaveTextContent('checkout');
  expect(check).not.toHaveTextContent('It wrote:');
  expect(within(check).queryByRole('list', { name: 'Links' })).not.toBeInTheDocument();
});
