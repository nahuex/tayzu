/**
 * A link that fills in a form (010 task 5.5, design D7; delta spec catalog-ui-core, "A link to a
 * form that is filled in"). It never launches anything, and nothing of it goes to the server before
 * "Use these values".
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { button, findButton, main } from '../__fixtures__/integrations-ui.js';
import {
  ENVIRONMENT,
  NOTE,
  REASON,
  asked,
  launched,
  launches,
  pause,
  textBox,
} from '../__fixtures__/workflow-forms.js';
import {
  WORKFLOW_PATH,
  createWorkflowsServer,
  inputFixture,
  triggerFixture,
  workflowFixture,
  type TriggerFixture,
} from '../__fixtures__/workflows-server.js';

const TITLE = 'A link brings these values';
const FROM = 'From the link.';
/** With what an address has to escape. */
const VALUE = '50% & más';

let server: ReturnType<typeof createWorkflowsServer>;

const hashOf = (json: string, trigger = 'form'): string =>
  `#trigger=${trigger}&inputs=${encodeURIComponent(json)}`;

async function open(hash: string, change: Partial<TriggerFixture> = {}) {
  const trigger = triggerFixture({ inputs: [REASON, NOTE], ...change });
  server = createWorkflowsServer({
    role: 'member',
    workflows: [workflowFixture({ triggers: [trigger] })],
  });
  const app = await renderCatalogApp(`${WORKFLOW_PATH}${hash}`, server);
  await screen.findByRole('main');
  await main().findByRole('heading', { level: 1 });
  return app;
}

const openWith = (values: unknown, change?: Partial<TriggerFixture>) =>
  open(hashOf(JSON.stringify(values)), change);

const use = async (user: UserEvent): Promise<void> =>
  user.click(await findButton('Use these values'));

/** `{"reason":"…"}` with exactly `bytes` bytes of UTF-8, and fewer characters. */
function jsonOf(bytes: number): string {
  const left = bytes - JSON.stringify({ reason: '' }).length;
  return JSON.stringify({ reason: 'é'.repeat(Math.floor(left / 2)) + 'a'.repeat(left % 2) });
}

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Somebody opens it', () => {
  it.each([
    ['that follows what is written', true],
    ['that does not', false],
  ])('shows the values and asks before it fills in a form %s', async (_what, isLive) => {
    const user = userEvent.setup();
    const { history } = await openWith({ reason: VALUE }, { isLive });

    expect(await main().findByText(TITLE)).toBeVisible();
    expect(
      main().getByText('Nothing was run, and nothing was sent. Check them before you use them.'),
    ).toBeVisible();
    expect(screen.getByRole('main')).toHaveTextContent(VALUE);
    await pause();
    expect(main().queryByRole('textbox', { name: 'Reason' })).not.toBeInTheDocument();
    expect(main().queryByRole('button', { name: 'Run' })).not.toBeInTheDocument();
    const sent = server.calls().map(({ call, search, body }) => [call, [...search], body]);
    expect(JSON.stringify(sent)).not.toContain('más');
    expect(launches(server)).toEqual([]);
    expect(history.location.pathname).toBe(WORKFLOW_PATH);
    expect(history.location.hash).toBe('');

    await use(user);
    expect(await main().findByRole('textbox', { name: 'Reason' })).toHaveValue(VALUE);
    expect(main().queryByText(TITLE)).not.toBeInTheDocument();
    await pause();
    expect(asked(server).some((inputs) => JSON.stringify(inputs).includes('más'))).toBe(isLive);
    expect(launches(server)).toEqual([]);
    await user.click(button('Run'));

    expect(await launched(server, history)).toEqual({ reason: VALUE });
  });

  it('gives the empty form to who does not use them', async () => {
    const user = userEvent.setup();
    const { history } = await openWith({ reason: VALUE });
    await user.click(await findButton('Do not use them'));

    expect(await main().findByRole('textbox', { name: 'Reason' })).toHaveValue('');
    expect(screen.getByRole('main')).not.toHaveTextContent(VALUE);
    expect(screen.getByRole('main')).not.toHaveTextContent(FROM);
    expect(history.location.hash).toBe('');
    expect(launches(server)).toEqual([]);
  });

  it('says which fields it filled in', async () => {
    const user = userEvent.setup();
    await openWith({ reason: VALUE });
    await use(user);

    const filled = await main().findByRole('textbox', { name: 'Reason' });
    expect(filled).toHaveAccessibleDescription(expect.stringContaining(FROM));
    expect(textBox('Note')).not.toHaveAccessibleDescription(expect.stringContaining(FROM));
  });

  it('shows all of it on the last page, before "Run"', async () => {
    const user = userEvent.setup();
    const review = 'What the link filled in';
    await openWith(
      { environment: 'production', reason: VALUE },
      {
        inputs: [ENVIRONMENT, REASON],
        steps: [
          { title: 'Where', order: ['environment'] },
          { title: 'Why', order: ['reason'] },
        ],
      },
    );
    await use(user);
    await main().findByRole('heading', { name: 'Page 1 of 2: Where' });
    expect(main().queryByText(review)).not.toBeInTheDocument();
    await user.click(button('Next'));

    await main().findByRole('heading', { name: 'Page 2 of 2: Why' });
    const title = main().getByText(review);
    const { DOCUMENT_POSITION_FOLLOWING: AFTER } = Node;
    expect(title.compareDocumentPosition(button('Run')) & AFTER).toBe(AFTER);
    expect(main().getByText('production')).toBeVisible();
    expect(main().getByText(VALUE, { ignore: 'input, textarea' })).toBeVisible();
  });

  it('shows HTML as text', async () => {
    const user = userEvent.setup();
    const html = '<img src="x" alt="planted"><b>bold</b>';
    await openWith({ reason: html });
    await main().findByText(TITLE);

    expect(screen.getByRole('main')).toHaveTextContent(html);
    await use(user);
    expect(await main().findByRole('textbox', { name: 'Reason' })).toHaveValue(html);
    expect(screen.queryByAltText('planted')).not.toBeInTheDocument();
  });
});

describe('what the form cannot use', () => {
  const inputs = [
    REASON,
    inputFixture('replicas', 'Replicas', { definition: { type: 'number' } }),
    ENVIRONMENT,
  ];

  it.each([
    ['a name that it does not have', { ghost: 'x' }, ['ghost']],
    ['a value of another type', { replicas: 'many' }, ['replicas']],
    ['a value that is not an option', { environment: 'moon' }, ['environment']],
    ['several', { ghost: 'x', replicas: 'many' }, ['ghost', 'replicas']],
  ])('says %s, and uses the rest', async (_what, values, names) => {
    const user = userEvent.setup();
    const { history } = await openWith({ reason: VALUE, ...values }, { inputs });
    await main().findByText(TITLE);
    // Before or after they are used: the design leaves it open.
    const before = screen.getByRole('main').textContent;
    await use(user);
    await main().findByRole('textbox', { name: 'Reason' });
    const said = `${before}\n${screen.getByRole('main').textContent}`;

    const list = /The form cannot use these: (.*)/i.exec(said)?.[1]?.toLowerCase() ?? '';
    for (const name of names) expect(list).toContain(name);
    await user.click(button('Run'));
    expect(await launched(server, history)).toEqual({ reason: VALUE });
  });
});

describe('a link that is not used', () => {
  const INVALID = 'The values of the link cannot be read.';
  const TOO_LONG = 'The values of the link are too long.';

  it.each([
    ['is not JSON', hashOf('{ "reason": '), INVALID],
    ['has a key that is not safe', hashOf('{ "__proto__": { "reason": "x" } }'), INVALID],
    ['has one inside', hashOf('{ "reason": { "constructor": 1 } }'), INVALID],
    ['has more than 4096 bytes', hashOf(jsonOf(4097)), TOO_LONG],
    [
      'is of another form',
      hashOf('{ "reason": "x" }', 'other'),
      'The form of the link is not here.',
    ],
  ])('says when it %s', async (_what, hash, text) => {
    const { history } = await open(hash);

    expect(await main().findByText(text)).toBeVisible();
    expect(main().queryByRole('button', { name: 'Use these values' })).not.toBeInTheDocument();
    expect(await main().findByRole('textbox', { name: 'Reason' })).toHaveValue('');
    expect(history.location.hash).toBe('');
    expect(launches(server)).toEqual([]);
  });

  it('takes one of 4096 bytes', async () => {
    await open(hashOf(jsonOf(4096)));

    expect(await findButton('Use these values')).toBeVisible();
    expect(screen.getByRole('main')).not.toHaveTextContent(TOO_LONG);
  });
});

describe('"Copy the link"', () => {
  const COPY = 'Copy the link';
  const WARNING = 'Whoever gets the link can read the values.';

  it('copies what is written, and warns who reads it', async () => {
    const user = userEvent.setup();
    await open('');
    await user.type(await main().findByRole('textbox', { name: 'Reason' }), VALUE);
    await user.click(button(COPY));

    expect(await main().findByText('Link copied.')).toBeVisible();
    expect(main().getByText(WARNING)).toBeVisible();
    const link = new URL(await navigator.clipboard.readText());
    expect(link.pathname).toBe(WORKFLOW_PATH);
    expect(link.search).toBe('');
    const parts = new URLSearchParams(link.hash.slice(1));
    expect(parts.get('trigger')).toBe('form');
    expect(JSON.parse(parts.get('inputs') ?? '')).toEqual({ reason: VALUE });
    expect(launches(server)).toEqual([]);
  });

  it('says that the values are too long, and copies nothing', async () => {
    const user = userEvent.setup();
    await open('');
    const { reason } = JSON.parse(jsonOf(4097)) as { readonly reason: string };
    fireEvent.change(await main().findByRole('textbox', { name: 'Reason' }), {
      target: { value: reason },
    });
    const write = vi.spyOn(navigator.clipboard, 'writeText');
    await user.click(button(COPY));

    expect(await main().findByText('The values are too long for a link.')).toBeVisible();
    expect(write).not.toHaveBeenCalled();
  });

  it('says that it could not be copied', async () => {
    const user = userEvent.setup();
    await open('');
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('No permission'));
    await user.click(await findButton(COPY));

    await waitFor(() => {
      expect(
        within(screen.getByRole('main')).getByText('The link could not be copied.'),
      ).toBeVisible();
    });
    expect(main().queryByText('Link copied.')).not.toBeInTheDocument();
  });
});
