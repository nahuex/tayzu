/**
 * `/settings/integrations/$integration` (004 tasks 10.2 and 10.4, design D9 and D12; delta spec
 * catalog-ui-core, "Connect and see the first data" and "Disconnect"; spec integrations, "A run
 * with problems" and "Too many deletions"). Its mapping is in `integration-mapping.test.tsx`.
 *
 * Decisions this test pins:
 *
 * - The level-1 heading is the title of the integration. The syncs are a list named "Syncs", the
 *   newest first. An item has a table of counts (a row for each kind, a column for each result)
 *   and a list of problems. The problems of the newest sync show without another click.
 * - The state of the newest sync is in a live region (`status`) that stays on the page, and it
 *   changes only when the state does, so a poll announces nothing.
 * - "Sync now" has no confirmation. To accept many deletions and to disconnect open a dialog,
 *   where a refusal is an alert; closing it gives the focus back to its button.
 * - A code that the page does not know is shown as it is, inside a text.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import {
  CONNECTED_PATH,
  DETAIL_PATH,
  LIST_PATH,
  ROUTES,
  createIntegrationsServer,
  integrationFixture,
  queuedRun,
  runFixture,
  type IntegrationFixture,
} from '../__fixtures__/integrations-server.js';
import {
  button,
  cancelVerification,
  en,
  es,
  eventually,
  findButton,
  main,
  pass,
  stopTime,
  verify,
} from '../__fixtures__/integrations-ui.js';
import { formatNumber } from '../lib/format.js';

let server: ReturnType<typeof createIntegrationsServer>;

/** Renders the page of an integration that is as `integration`. */
async function render(
  integration: Partial<IntegrationFixture> = {},
  options: Parameters<typeof createIntegrationsServer>[0] = {},
) {
  server = createIntegrationsServer({
    integrations: [integrationFixture(integration)],
    ...options,
  });
  return renderCatalogApp(DETAIL_PATH, server);
}

async function open(...args: Parameters<typeof render>) {
  const app = await render(...args);
  await screen.findByRole('main');
  await main().findByRole('heading', { level: 1 });
  await main().findByRole('list', { name: en('runs.title') });
  return app;
}

/** The items of the list of syncs, without those of the lists inside. */
function runItems(): HTMLElement[] {
  const list = main().getByRole('list', { name: en('runs.title') });
  return within(list)
    .getAllByRole('listitem')
    .filter((item) => item.parentElement === list);
}

function newestRun(): HTMLElement {
  const [newest] = runItems();
  if (newest === undefined) throw new Error('No sync on the page');
  return newest;
}

/** The live region that has `text`. */
function liveRegion(text: string): HTMLElement {
  const found = main()
    .getAllByRole('status')
    .find((status) => status.textContent.includes(text));
  if (found === undefined) throw new Error(`No live region with ${text}`);
  return found;
}

/** The count of a kind under the column of a result. */
function countOf(kind: string, result: string): string | null | undefined {
  const table = within(newestRun()).getByRole('table', { name: en('runs.counts') });
  const column = within(table)
    .getAllByRole('columnheader')
    .findIndex((header) => header.textContent === en(`result.${result}`));
  expect(column).toBeGreaterThanOrEqual(0);
  const row = within(table).getByRole('row', { name: new RegExp(kind) });
  return row.children[column]?.textContent;
}

beforeEach(() => {
  stubBrowser();
  window.sessionStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('one integration', () => {
  it('shows its account and its state, as text', async () => {
    const title = '<img src="x" alt="title">';
    const accountName = '<b>acme</b>';
    await open({ title, accountName });

    expect(main().getByRole('heading', { level: 1, name: title })).toBeVisible();
    expect(main().getByText(accountName, { exact: false })).toBeVisible();
    expect(main().getByText(en('state.active'))).toBeVisible();
    expect(main().queryByRole('img', { name: 'title' })).not.toBeInTheDocument();
  });

  it.each(['suspended', 'needs_attention'] as const)('explains the state %s', async (state) => {
    await open({ state });

    expect(main().getByText(en(`state.${state}`))).toBeVisible();
    expect(main().getByText(en(`stateHelp.${state}`))).toBeVisible();
  });

  it.each([
    ['a member', DETAIL_PATH, 'member'],
    ['one that does not exist', `${LIST_PATH}/nope`, 'admin'],
  ] as const)('is not found for %s', async (_what, path, role) => {
    server = createIntegrationsServer({ role });
    await renderCatalogApp(path, server);

    await screen.findByRole('main');
    expect(await main().findByRole('heading', { name: 'Page not found' })).toBeVisible();
    expect(main().queryByRole('textbox')).not.toBeInTheDocument();
  });

  it.each([
    [ROUTES.get, 'error.loadOne'],
    [ROUTES.listRuns, 'error.loadRuns'],
  ])('says that %s failed', async (call, key) => {
    server = createIntegrationsServer();
    server.fail(call, { status: 500, code: 'INTERNAL_SERVER_ERROR' });
    await renderCatalogApp(DETAIL_PATH, server);
    await screen.findByRole('main');

    // A read is tried twice.
    expect(await main().findByRole('alert', {}, { timeout: 4000 })).toHaveTextContent(en(key));
  });
});

describe('while a sync waits or runs', () => {
  const renderStopped = async (...args: Parameters<typeof render>) => {
    const app = await render(...args);
    stopTime();
    return app;
  };

  const COUNTS = {
    repository: { created: 1234, updated: 5, unchanged: 6, deleted: 7, failed: 8, held: 0 },
    team: { created: 2, updated: 0, unchanged: 0, deleted: 0, failed: 0, held: 0 },
  };

  it('Connect and see the first data: the sync advances, and then the counts of each kind', async () => {
    server = createIntegrationsServer({ integrations: [] });
    const { history } = await renderCatalogApp(
      `${CONNECTED_PATH}?code=c0de&installation_id=42&state=signed`,
      server,
    );
    stopTime();

    const live = await eventually(() => liveRegion(en('run.state.queued')));
    expect(history.location.pathname).toBe(DETAIL_PATH);
    server.setRun({ state: 'running', startedAt: new Date().toISOString() });
    await pass(6);
    expect(live).toHaveTextContent(en('run.state.running'));
    server.setRun({ state: 'succeeded', finishedAt: new Date().toISOString(), counts: COUNTS });
    await pass(6);

    // The same element, or a screen reader would not say it.
    expect(live).toBeInTheDocument();
    expect(live).toHaveTextContent(en('run.state.succeeded'));
    expect(newestRun()).toHaveTextContent(en('run.state.succeeded'));
    for (const [result, count] of Object.entries(COUNTS.repository)) {
      if (count > 0) expect(countOf(en('kind.repository'), result)).toBe(formatNumber(count, 'en'));
    }
    expect(countOf(en('kind.team'), 'created')).toBe('2');
  });

  it.each(['queued', 'running'] as const)(
    'asks again every 5 seconds while it is %s, and stops when it ends',
    async (state) => {
      await renderStopped({ runs: [queuedRun({ state })] });
      await eventually(() => liveRegion(en(`run.state.${state}`)));
      const start = Date.now();
      const loaded = server.reads().length;

      await pass(17);
      const seconds = server
        .reads()
        .slice(loaded)
        .map(({ at }) => Math.round((at - start) / 1000));
      expect([...new Set(seconds)]).toEqual([5, 10, 15]);

      server.setRun({ state: 'failed', reason: 'worker_died' });
      await pass(6);
      expect(newestRun()).toHaveTextContent(en('run.state.failed'));
      const ended = server.reads().length;
      await pass(30);
      expect(server.reads()).toHaveLength(ended);
    },
  );

  it('does not ask again when no sync is active', async () => {
    await renderStopped();
    await eventually(newestRun);
    const loaded = server.reads().length;

    await pass(30);

    expect(server.reads()).toHaveLength(loaded);
  });

  it('stops when the person leaves the page', async () => {
    const { history } = await renderStopped({ runs: [queuedRun()] });
    await eventually(newestRun);
    act(() => {
      history.push('/');
    });
    await eventually(() => {
      expect(main().queryByRole('list', { name: en('runs.title') })).not.toBeInTheDocument();
    });
    const left = server.reads().length;

    await pass(30);

    expect(server.reads()).toHaveLength(left);
  });

  it('announces nothing when an answer is the same as the one before', async () => {
    await renderStopped({ runs: [queuedRun({ state: 'running' })] });
    await eventually(() => liveRegion(en('run.state.running')));
    const announced: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const { target } of records) {
        const element = target instanceof Element ? target : target.parentElement;
        const live = element?.closest('[role="status"], [role="alert"], [aria-live]');
        if (live) announced.push(live.textContent);
      }
    });
    const loaded = server.reads().length;
    observer.observe(document.body, { childList: true, characterData: true, subtree: true });

    await pass(16);
    observer.disconnect();

    expect(server.reads().length).toBeGreaterThan(loaded);
    expect(announced).toEqual([]);
  });

  it('says that the syncs may be stopped when one waits more than 5 minutes', async () => {
    const createdAt = new Date(Date.now() - 4 * 60_000).toISOString();
    await renderStopped({ runs: [queuedRun({ createdAt })] });
    await eventually(newestRun);
    expect(main().queryByText(en('waiting'))).not.toBeInTheDocument();

    await pass(70);
    expect(main().getByText(en('waiting'))).toHaveTextContent(/stopped/i);

    server.setRun({ state: 'running', startedAt: new Date().toISOString() });
    await pass(6);
    expect(main().queryByText(en('waiting'))).not.toBeInTheDocument();
  });
});

/** Every reason of `sync/report.ts` and of the worker. */
const REASONS = [
  'source_unauthorized',
  'source_gone',
  'source_rate_limited',
  'source_unavailable',
  'source_response_invalid',
  'mapping_timeout',
  'mapping_out_of_memory',
  'mapping_failed',
  'mapping_busy',
  'mapping_aborted',
  'mapping_invalid',
  'blueprint_not_found',
  'target_not_found',
  'entity_invalid',
  'entity_locked',
  'entity_in_use',
  'entity_conflict',
  'entity_forbidden',
  'expression_failed',
  'many_results',
  'not_a_list',
  'not_a_text',
  'not_a_relation',
  'output_too_large',
  'object_not_identified',
  'too_many_deletions',
  'internal_error',
  'worker_died',
  'sync_too_long',
];

const problems = (reasons: readonly string[]) =>
  reasons.map((reason, index) => ({
    kind: 'repository',
    blueprint: 'githubRepository',
    object: `acme:repo-${String(index)}`,
    field: 'properties.url',
    reason,
  }));

const problemItems = (label = en('runs.problems')): HTMLElement[] =>
  within(within(newestRun()).getByRole('list', { name: label })).getAllByRole('listitem');

describe('the syncs', () => {
  it('A run with problems: the kind, the object and the field of each, with a text for its reason', async () => {
    await open({ runs: [runFixture({ state: 'with_problems', problems: problems(REASONS) })] });

    const items = problemItems();
    expect(items).toHaveLength(REASONS.length);
    for (const [index, reason] of REASONS.entries()) {
      const item = items[index];
      expect(item).toHaveTextContent(en('kind.repository'));
      expect(item).toHaveTextContent(`acme:repo-${String(index)}`);
      expect(item).toHaveTextContent('properties.url');
      expect(item).toHaveTextContent(en(`reason.${reason}`));
      expect(item).not.toHaveTextContent(reason);
    }
  });

  it('shows a problem of a whole kind, and a kind that the page does not know', async () => {
    await open({
      runs: [
        runFixture({
          state: 'with_problems',
          problems: [
            { kind: 'pull-request', reason: 'source_unavailable' },
            { kind: 'release', reason: 'blueprint_not_found' },
          ],
        }),
      ],
    });

    const [first, second] = problemItems();
    expect(first).toHaveTextContent(en('kind.pull-request'));
    expect(first).toHaveTextContent(en('reason.source_unavailable'));
    expect(first).not.toHaveTextContent('undefined');
    expect(second).toHaveTextContent('release');
  });

  it.each(['new_code', 'constructor'])('shows the unknown reason %s in a text', async (code) => {
    await open({
      runs: [runFixture({ state: 'failed', reason: code, problems: problems([code]) })],
    });

    const text = en('unknownReason', { code });
    expect(problemItems()[0]).toHaveTextContent(text);
    expect(within(newestRun()).getAllByText(text, { exact: false }).length).toBeGreaterThan(1);
  });

  it('says why a sync failed', async () => {
    await open({ runs: [runFixture({ state: 'failed', reason: 'worker_died' })] });

    expect(newestRun()).toHaveTextContent(en('run.state.failed'));
    expect(newestRun()).toHaveTextContent(en('reason.worker_died'));
  });

  it('shows older ones, after those that are there', async () => {
    const user = userEvent.setup();
    const states = ['succeeded', 'with_problems', 'failed', 'aborted', 'succeeded'] as const;
    const runs = states.map((state, index) => runFixture({ id: `run-${String(index)}`, state }));
    await open({ runs }, { pageCap: 2 });
    expect(runItems()).toHaveLength(2);

    await user.click(button(en('runs.more')));
    await waitFor(() => {
      expect(runItems()).toHaveLength(4);
    });
    await user.click(button(en('runs.more')));
    await waitFor(() => {
      expect(runItems()).toHaveLength(5);
    });

    for (const [index, state] of states.entries()) {
      expect(runItems()[index]).toHaveTextContent(en(`run.state.${state}`));
    }
    expect(main().queryByRole('button', { name: en('runs.more') })).not.toBeInTheDocument();
  });
});

const TOO_SOON = {
  status: 422,
  code: 'CATALOG_LIMIT_EXCEEDED',
  data: { details: { limit: 'integrations.syncsPerMinute' } },
};

describe('sync now', () => {
  it.each(['active', 'suspended', 'needs_attention'] as const)(
    'starts a sync of one that is %s, which is active again',
    async (state) => {
      const user = userEvent.setup();
      await open({ state });
      const release = server.hold(ROUTES.sync);

      await user.dblClick(button(en('sync.open')));
      release();

      await waitFor(() => {
        expect(newestRun()).toHaveTextContent(en('run.state.queued'));
      });
      expect(liveRegion(en('run.state.queued'))).toBeInTheDocument();
      expect(await main().findByText(en('state.active'))).toBeVisible();
      expect(server.callsTo(ROUTES.sync)).toHaveLength(1);
      expect(server.callsTo(ROUTES.sync)[0]?.body ?? {}).toEqual({});
      expect(server.callsTo(ROUTES.acceptDeletions)).toEqual([]);
    },
  );

  it.each([
    ['sync.error.limit', TOO_SOON],
    ['error.forbidden', { status: 403, code: 'AUTH_FORBIDDEN' }],
    ['error.notFound', { status: 404, code: 'CATALOG_NOT_FOUND' }],
    ['error.rateLimited', { status: 429, code: 'AUTH_RATE_LIMITED' }],
    ['sync.error.server', { status: 500, code: 'INTERNAL_SERVER_ERROR' }],
  ])('says %s', async (key, failure) => {
    const user = userEvent.setup();
    await open();
    server.fail(ROUTES.sync, failure);

    await user.click(button(en('sync.open')));

    expect(await main().findByRole('alert')).toHaveTextContent(en(key));
    expect(button(en('sync.open'))).toBeEnabled();
  });
});

describe('Too many deletions', () => {
  const TOO_MANY = runFixture({
    state: 'with_problems',
    reason: 'too_many_deletions',
    counts: { repository: { held: 7 }, team: { created: 1, held: 5 } },
  });

  async function openAccept(user: UserEvent): Promise<HTMLElement> {
    await open({ runs: [TOO_MANY] });
    expect(newestRun()).toHaveTextContent(en('tooManyDeletions.text', { count: '12' }));
    await user.click(button(en('tooManyDeletions.open')));
    return screen.findByRole('dialog', { name: en('tooManyDeletions.title') });
  }

  const confirm = (user: UserEvent, dialog: HTMLElement): Promise<void> =>
    user.click(within(dialog).getByRole('button', { name: en('tooManyDeletions.confirm') }));

  it('says how many, and accepts them after a confirmation and the verification', async () => {
    const user = userEvent.setup();
    const dialog = await openAccept(user);
    expect(server.callsTo(ROUTES.acceptDeletions)).toEqual([]);

    await confirm(user, dialog);
    await verify(user);

    await waitFor(() => {
      expect(newestRun()).toHaveTextContent(en('run.state.queued'));
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    // The one that was refused, and the one after the verification.
    expect(server.callsTo(ROUTES.acceptDeletions).map(({ body }) => body ?? {})).toEqual([{}, {}]);
    expect(server.callsTo(ROUTES.sync)).toEqual([]);
  });

  it('syncs nothing when the verification is cancelled', async () => {
    const user = userEvent.setup();
    await confirm(user, await openAccept(user));
    await cancelVerification(user);

    const dialog = await screen.findByRole('dialog', { name: en('tooManyDeletions.title') });
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    expect(server.callsTo(ROUTES.acceptDeletions)).toHaveLength(1);
    expect(server.callsTo(ROUTES.sync)).toEqual([]);
    // The page behind an open dialog is hidden from the accessibility tree.
    await user.click(within(dialog).getByRole('button', { name: en('tooManyDeletions.cancel') }));
    expect(newestRun()).toHaveTextContent(en('run.state.with_problems'));
  });

  it('syncs nothing when it is cancelled, and gives the focus back', async () => {
    const user = userEvent.setup();
    const dialog = await openAccept(user);

    await user.click(within(dialog).getByRole('button', { name: en('tooManyDeletions.cancel') }));

    await waitFor(() => {
      expect(button(en('tooManyDeletions.open'))).toHaveFocus();
    });
    expect(server.callsTo(ROUTES.acceptDeletions)).toEqual([]);
    expect(server.callsTo(ROUTES.sync)).toEqual([]);
  });

  it('says that the last one was less than a minute ago', async () => {
    const user = userEvent.setup();
    const dialog = await openAccept(user);
    server.fail(ROUTES.acceptDeletions, TOO_SOON);

    await confirm(user, dialog);

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(en('sync.error.limit'));
  });
});

describe('Disconnect', () => {
  async function openDisconnect(user: UserEvent): Promise<HTMLElement> {
    button(en('disconnect.open')).focus();
    await user.keyboard('{Enter}');
    return screen.findByRole('dialog', { name: en('disconnect.title') });
  }
  const confirm = (user: UserEvent, dialog: HTMLElement): Promise<void> =>
    user.click(within(dialog).getByRole('button', { name: en('disconnect.confirm') }));

  it('asks first, says that the entities stay, and gives the address to remove the App', async () => {
    const user = userEvent.setup();
    await open({ accountName: 'acme/../../evil' });
    const dialog = await openDisconnect(user);

    expect(dialog).toHaveAccessibleDescription(en('disconnect.description'));
    expect(en('disconnect.description')).toMatch(/entities stay/i);
    const link = within(dialog).getByRole('link', { name: en('disconnect.github') });
    const { origin, pathname } = new URL(link.getAttribute('href') ?? '');
    expect(origin).toBe('https://github.com');
    expect(pathname).toMatch(/\/settings\/installations$/);
    expect(link).toHaveAttribute('rel', expect.stringContaining('noreferrer'));
    expect(server.callsTo(ROUTES.disconnect)).toEqual([]);

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(button(en('disconnect.open'))).toHaveFocus();
    });
    expect(server.callsTo(ROUTES.disconnect)).toEqual([]);
  });

  it('disconnects after the verification and goes back to the list', async () => {
    const user = userEvent.setup();
    const { history } = await open();

    await confirm(user, await openDisconnect(user));
    await verify(user);

    await waitFor(() => {
      expect(history.location.pathname).toBe(LIST_PATH);
    });
    expect(await findButton(en('connect.open'))).toBeVisible();
    expect(main().queryByRole('link', { name: /acme-corp/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('changes nothing when the verification is cancelled', async () => {
    const user = userEvent.setup();
    const { history } = await open();

    await confirm(user, await openDisconnect(user));
    await cancelVerification(user);

    const dialog = await screen.findByRole('dialog', { name: en('disconnect.title') });
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    expect(server.callsTo(ROUTES.disconnect)).toHaveLength(1);
    expect(history.location.pathname).toBe(DETAIL_PATH);
  });

  it.each([
    ['error.notFound', { status: 404, code: 'CATALOG_NOT_FOUND' }],
    ['disconnect.error.server', { status: 500, code: 'INTERNAL_SERVER_ERROR' }],
  ])('says %s', async (key, failure) => {
    const user = userEvent.setup();
    await open();
    server.fail(ROUTES.disconnect, failure);
    const dialog = await openDisconnect(user);
    await confirm(user, dialog);

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(en(key));
  });
});

it('is in Spanish for a Spanish user', async () => {
  window.localStorage.setItem('tayzu.locale', 'es');
  const user = userEvent.setup();
  const run = runFixture({
    state: 'with_problems',
    reason: 'too_many_deletions',
    counts: { team: { held: 6 } },
    problems: problems(REASONS),
  });
  await render({ state: 'suspended', runs: [run] });
  await screen.findByRole('main');

  const list = await main().findByRole('list', { name: es('runs.title') });
  expect(list).toHaveTextContent(es('run.state.with_problems'));
  expect(list).toHaveTextContent(es('tooManyDeletions.text', { count: '6' }));
  for (const reason of REASONS) expect(list).toHaveTextContent(es(`reason.${reason}`));
  const table = within(within(list).getByRole('table', { name: es('runs.counts') }));
  expect(table.getByRole('row', { name: new RegExp(es('kind.team')) })).toBeVisible();
  for (const result of ['created', 'updated', 'unchanged', 'deleted', 'failed']) {
    expect(table.getByRole('columnheader', { name: es(`result.${result}`) })).toBeVisible();
  }
  expect(main().getByText(es('stateHelp.suspended'))).toBeVisible();
  for (const name of ['sync.open', 'tooManyDeletions.open']) {
    expect(button(es(name))).toBeVisible();
  }
  await user.click(button(es('disconnect.open')));
  const dialog = await screen.findByRole('dialog', { name: es('disconnect.title') });
  expect(dialog).toHaveAccessibleDescription(es('disconnect.description'));
});
