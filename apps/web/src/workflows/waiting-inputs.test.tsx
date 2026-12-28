/**
 * "Waiting for you" on `/workflows` and its number in the navigation (055 task 7.3, design D8; delta
 * spec catalog-ui-core, "What waits for a person").
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { eventually, main, pass, stopTime } from '../__fixtures__/integrations-ui.js';
import {
  BROKEN,
  CLOSED,
  DEADLINE,
  LIST_PATH,
  NOT_FOUND,
  ROUTES,
  createWorkflowsServer,
  inputFixture,
  limited,
  refusedAt,
  runFixture,
  waitingFixture,
} from '../__fixtures__/workflows-server.js';
import { formatDate } from '../lib/format.js';

const TITLE = 'Approve the deploy';
const SAVED = 'Your answer was saved.';
const UNKNOWN = 'A program started this. Tayzu does not know who asked for it.';
const FORBIDDEN = { status: 403, code: 'AUTH_FORBIDDEN' };

type Options = NonNullable<Parameters<typeof createWorkflowsServer>[0]>;

let server: ReturnType<typeof createWorkflowsServer>;

function start(options: Options = {}): void {
  server = createWorkflowsServer({ role: 'member', runs: [runFixture()], ...options });
}

/** The page with what waits, one request unless `options` says something else. */
async function open(options: Options = {}): Promise<void> {
  start({ waiting: [waitingFixture()], ...options });
  await renderCatalogApp(LIST_PATH, server);
  await screen.findByRole('region', { name: 'Waiting for you' });
  await main().findByRole('heading', { level: 2, name: 'Recent runs' });
}

const section = () => main().queryByRole('region', { name: 'Waiting for you' });
const item = (name = TITLE): HTMLElement => main().getByRole('form', { name });
const buttonOf = (name: string, form = item()): HTMLElement =>
  within(form).getByRole('button', { name });
const note = (): HTMLElement => within(item()).getByRole('textbox', { name: /^Note/ });
const reads = (call: string): number => server.callsTo(call).length;
const navigation = () => within(screen.getByRole('navigation', { name: 'Automation' }));

/** `text` is said in a live region that was there before, and the focus is on it. */
async function expectSaid(text: string, before: readonly HTMLElement[]): Promise<void> {
  await waitFor(() => {
    const said = main()
      .getAllByRole('status')
      .find(({ textContent }) => textContent === text);
    expect(said, text).toHaveFocus();
    expect(before).toContain(said);
  });
}

/** Nothing waits any more, and what is on the page was read again. */
async function expectReadAgain(): Promise<void> {
  await waitFor(() => {
    expect(section()).not.toBeInTheDocument();
    expect(reads(ROUTES.listInputs)).toBe(2);
    expect(reads(ROUTES.listRuns)).toBe(2);
  });
  expect(navigation().getByRole('link', { name: 'Workflows' })).toBeVisible();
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

describe('What waits for a person', () => {
  it('Somebody approves: it says that the answer was saved, and the step is not there any more', async () => {
    const user = userEvent.setup();
    await open();
    const statuses = main().getAllByRole('status');

    await user.type(note(), 'Looks good');
    await user.click(buttonOf('Approve'));

    await expectSaid(SAVED, statuses);
    expect(server.sentTo(ROUTES.respond)).toEqual([
      { button: 'approve', inputs: { note: 'Looks good' } },
    ]);
    await expectReadAgain();
    await expectSaid(SAVED, statuses);
  });

  it('says that more people have to answer', async () => {
    const user = userEvent.setup();
    await open({ decides: false });
    const statuses = main().getAllByRole('status');

    await user.click(buttonOf('Approve'));

    await expectSaid('Your answer was saved. More people have to answer.', statuses);
    await expectReadAgain();
  });

  it.each([CLOSED, NOT_FOUND])(
    'Somebody was faster ($code): it says that it ended, and reads the list again',
    async (failure) => {
      const user = userEvent.setup();
      await open();
      const statuses = main().getAllByRole('status');
      server.setWaiting([]);
      server.fail(ROUTES.respond, failure);

      await user.click(buttonOf('Approve'));

      await expectSaid('This step ended, or you answered it before.', statuses);
      await expectReadAgain();
      expect(main().queryByRole('alert')).not.toBeInTheDocument();
    },
  );

  it('Nothing waits: there is no section, and the navigation shows no number', async () => {
    start();
    await renderCatalogApp(LIST_PATH, server);
    await screen.findByRole('heading', { level: 2, name: 'Recent runs' });
    await waitFor(() => {
      expect(reads(ROUTES.listInputs)).toBe(1);
    });

    expect(section()).not.toBeInTheDocument();
    expect(screen.queryByText('Waiting for you')).not.toBeInTheDocument();
    expect(navigation().getByRole('link')).toHaveAccessibleName('Workflows');
    expect(navigation().getByRole('link')).toHaveTextContent(/^Workflows$/);
  });
});

describe('each one', () => {
  it('is first on the page, with its text, its form and its buttons', async () => {
    await open();

    const list = main().getByRole('list', { name: 'Waiting for you' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(list).toContainElement(item());
    expect(within(item()).getByRole('heading', { level: 3, name: TITLE })).toBeVisible();
    const waiting = main().getByRole('heading', { level: 2, name: 'Waiting for you' });
    const [title, runs] = [
      main().getByRole('heading', { level: 1 }),
      main().getByRole('heading', { level: 2, name: 'Recent runs' }),
    ];
    expect(title.compareDocumentPosition(waiting)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(waiting.compareDocumentPosition(runs)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    const workflow = await main().findByRole('link', { name: 'Deploy a service' });
    expect(waiting.compareDocumentPosition(workflow)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    expect(item()).toHaveTextContent('It goes to production.');
    expect(item()).toHaveTextContent(`Until ${formatDate(DEADLINE, 'en')}`);
    expect(item().querySelector('time')).toHaveAttribute('datetime', DEADLINE);
    expect(item()).not.toHaveTextContent(UNKNOWN);
    const buttons = within(item()).getAllByRole('button');
    expect(buttons.map(({ textContent }) => textContent)).toEqual(['Approve', 'Reject']);
    for (const button of buttons) expect(button).toHaveAttribute('type', 'button');
  });

  it.each([
    ['the caller', { id: 'u_1', name: 'Mia Moreno' }, 'Started by Mia Moreno'],
    ['somebody', { id: 'u_2', name: 'Ana Alba' }, 'Started by Ana Alba'],
    ['who is not a member now', { id: 'u_9', name: null }, 'Started by someone else'],
    ['nobody', null, 'It started by itself'],
  ])('says that it was started by %s', async (_who, person, text) => {
    const launchedBy = person && { type: 'user', ...person };
    await open({ waiting: [waitingFixture({ launchedBy })] });

    expect(item()).toHaveTextContent(`Deploy a service. ${text}`);
  });

  it('says that nobody knows who asked for it', async () => {
    await open({ waiting: [waitingFixture({ launchedBy: null, unknownCause: true })] });

    expect(item()).toHaveTextContent(UNKNOWN);
  });

  it('has the title of the workflow when the step has none', async () => {
    await open({ waiting: [waitingFixture({ title: null })] });

    const form = item('Deploy a service');
    expect(within(form).getByRole('heading', { level: 3, name: 'Deploy a service' })).toBeVisible();
  });

  it('shows a description that looks like HTML or a link as text, with its lines', async () => {
    const description = [
      '<img src="x" alt="note"> <a href="https://evil.example/">Click</a>',
      '[here](https://evil.example/) **now**',
      'https://evil.example/',
    ].join('\n');
    await open({ waiting: [waitingFixture({ description })] });

    const shown = within(item()).getByText(description, { normalizer: (text) => text });
    expect(shown.className).toMatch(/whitespace-pre/);
    expect(item().querySelector('a, img, strong')).toBeNull();
  });
});

describe('an answer', () => {
  it('asks for a confirmation when the button is a dangerous one', async () => {
    const user = userEvent.setup();
    await open();
    const statuses = main().getAllByRole('status');
    await user.type(note(), 'Not today');
    const ask = async () => {
      await user.click(buttonOf('Reject'));
      return within(await screen.findByRole('dialog', { name: `Reject: ${TITLE}?` }));
    };

    const first = await ask();
    expect(first.getByText('Your answer cannot be changed.')).toBeVisible();
    await user.click(first.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(server.sentTo(ROUTES.respond)).toEqual([]);
    expect(note()).toHaveValue('Not today');

    await user.click((await ask()).getByRole('button', { name: 'Reject' }));
    await expectSaid(SAVED, statuses);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(server.sentTo(ROUTES.respond)).toEqual([
      { button: 'reject', inputs: { note: 'Not today' } },
    ]);
  });

  it('is not sent by Enter in a field', async () => {
    const user = userEvent.setup();
    await open();
    const prevented: boolean[] = [];
    const listen = (event: Event): void => {
      prevented.push(event.defaultPrevented);
    };
    window.addEventListener('submit', listen);

    await user.type(note(), 'Looks good{Enter}');
    window.removeEventListener('submit', listen);

    // A form that the browser sends would load the page again.
    expect(prevented).not.toContain(false);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(note()).toHaveValue('Looks good');
    expect(server.sentTo(ROUTES.respond)).toEqual([]);
  });

  it('works with only the keyboard', async () => {
    const user = userEvent.setup();
    await open();
    const statuses = main().getAllByRole('status');
    const approve = buttonOf('Approve');
    for (let count = 0; count < 40 && document.activeElement !== approve; count += 1) {
      await user.tab();
    }
    expect(approve).toHaveFocus();

    await user.keyboard('{Enter}');

    await expectSaid(SAVED, statuses);
  });

  it('is not sent without what is required', async () => {
    const user = userEvent.setup();
    const inputs = [
      inputFixture('ticket', 'Ticket'),
      inputFixture('note', 'Note', { required: true }),
    ];
    await open({ waiting: [waitingFixture({ inputs })] });
    const ticket = within(item()).getByRole('textbox', { name: 'Ticket' });
    await user.type(ticket, 'T-1');

    await user.click(buttonOf('Approve'));

    await waitFor(() => {
      expect(note()).toBeInvalid();
    });
    expect(note()).toHaveAccessibleDescription(expect.stringContaining('This is required.'));
    expect(note()).toHaveFocus();
    expect(ticket).toHaveValue('T-1');
    expect(server.sentTo(ROUTES.respond)).toEqual([]);
  });

  it('marks the inputs that were refused, and keeps what was written', async () => {
    const user = userEvent.setup();
    await open();
    server.fail(ROUTES.respond, refusedAt('WORKFLOW_INPUT_INVALID', '/inputs/note'));
    await user.type(note(), 'Looks good');

    await user.click(buttonOf('Approve'));

    await waitFor(() => {
      expect(note()).toBeInvalid();
    });
    expect(note()).toHaveAccessibleDescription(expect.stringContaining('This value is not valid.'));
    expect(note()).toHaveFocus();
    expect(note()).toHaveValue('Looks good');
  });

  it.each([
    ['Some values are not valid.', refusedAt('WORKFLOW_INPUT_INVALID', '/button')],
    ['The values are too large.', limited('workflows.inputsBytes')],
    ['Your answer could not be saved. Try again later.', BROKEN],
  ])('says "%s" and keeps what was written', async (text, failure) => {
    const user = userEvent.setup();
    await open();
    server.fail(ROUTES.respond, failure);
    await user.type(note(), 'Looks good');

    await user.click(buttonOf('Approve'));

    expect(await within(item()).findByRole('alert')).toHaveTextContent(text);
    expect(note()).toHaveValue('Looks good');
    expect(buttonOf('Approve')).toBeEnabled();
  });

  it('is sent once: the buttons of its request wait for the result', async () => {
    const user = userEvent.setup();
    await open({ waiting: [waitingFixture(), waitingFixture({ id: 'input-2', title: 'Other' })] });
    const release = server.hold(ROUTES.respond);

    await user.click(buttonOf('Approve'));

    await waitFor(() => {
      expect(buttonOf('Approve')).toBeDisabled();
    });
    expect(buttonOf('Reject')).toBeDisabled();
    expect(buttonOf('Approve', item('Other'))).toBeEnabled();
    release();
    await waitFor(() => {
      expect(main().queryByRole('form', { name: TITLE })).not.toBeInTheDocument();
    });
    expect(item('Other')).toBeVisible();
    expect(server.sentTo(ROUTES.respond)).toHaveLength(1);
  });
});

describe('the navigation', () => {
  const several = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      waitingFixture({ id: `input-${String(index + 1)}`, title: `Step ${String(index + 1)}` }),
    );

  it.each([
    [1, '1', 'Workflows 1 waiting for you'],
    [2, '2', 'Workflows 2 waiting for you'],
    [50, '50+', 'Workflows 50 or more waiting for you'],
  ])('says on every page that %i wait', async (count, badge, name) => {
    start({ waiting: several(count) });
    await renderCatalogApp('/', server);

    const link = await screen.findByRole('link', { name });
    expect(navigation().getByRole('link')).toBe(link);
    expect(within(link).getByText(badge)).toBeVisible();
  });

  it('shares one request with the page, and asks each 30 seconds', async () => {
    start({ waiting: several(1) });
    await renderCatalogApp(LIST_PATH, server);
    stopTime();
    await eventually(() => main().getByRole('region', { name: 'Waiting for you' }));
    const loaded = Date.now();
    expect(navigation().getByRole('link')).toHaveAccessibleName('Workflows 1 waiting for you');
    expect(reads(ROUTES.listInputs)).toBe(1);

    server.setWaiting(several(2));
    await pass(61);

    const seconds = server
      .callsTo(ROUTES.listInputs)
      .slice(1)
      .map(({ at }) => Math.round((at - loaded) / 1000));
    expect(seconds).toEqual([30, 60]);
    expect(item('Step 2')).toBeVisible();
    expect(navigation().getByRole('link')).toHaveAccessibleName('Workflows 2 waiting for you');
  });

  it('does not ask while the page is hidden', async () => {
    start({ waiting: several(1) });
    await renderCatalogApp(LIST_PATH, server);
    stopTime();
    await eventually(() => main().getByRole('region', { name: 'Waiting for you' }));
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');

    await pass(61);

    expect(reads(ROUTES.listInputs)).toBe(1);
  });

  it('does not ask again after a 403', async () => {
    start({ waiting: several(1) });
    await renderCatalogApp(LIST_PATH, server);
    stopTime();
    await eventually(() => main().getByRole('region', { name: 'Waiting for you' }));
    server.fail(ROUTES.listInputs, FORBIDDEN);

    await pass(92);

    expect(reads(ROUTES.listInputs)).toBe(2);
  });

  it.each([
    [FORBIDDEN, 1],
    // It asks once more after a failure of the server.
    [BROKEN, 2],
  ])('shows nothing when the read fails with $status', async (failure, asked) => {
    start({ waiting: several(1) });
    server.fail(ROUTES.listInputs, failure);
    await renderCatalogApp(LIST_PATH, server);
    await waitFor(
      () => {
        expect(reads(ROUTES.listInputs)).toBe(asked);
      },
      { timeout: 4000 },
    );
    await main().findByRole('heading', { level: 2, name: 'Recent runs' });

    expect(navigation().getByRole('link')).toHaveAccessibleName('Workflows');
    expect(section()).not.toBeInTheDocument();
    expect(main().queryByRole('alert')).not.toBeInTheDocument();
  });
});
