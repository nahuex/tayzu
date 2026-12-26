/**
 * `/settings/workflow-secrets` (006 task 11.4, design D11, D12 and D14; delta spec catalog-ui-core,
 * "A secret"). A value and a key are never in the page nor in the cache after they were used.
 */
import type { QueryClient } from '@tanstack/react-query';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { button, findButton, main, verify } from '../__fixtures__/integrations-ui.js';
import {
  NEW_KEY,
  ROUTES,
  SECRETS_PATH,
  TIME,
  createWorkflowsServer,
  limited,
  secretRoute,
  signingKeyFixture,
} from '../__fixtures__/workflows-server.js';
import { formatDate } from '../lib/format.js';

const VALUE = 'a value of the tests';

let server: ReturnType<typeof createWorkflowsServer>;

async function open(options: Parameters<typeof createWorkflowsServer>[0] = {}) {
  server = createWorkflowsServer(options);
  const app = await renderCatalogApp(SECRETS_PATH, server);
  await screen.findByRole('main');
  await main().findByRole('heading', { level: 1, name: 'Workflow secrets' });
  return app;
}

/** The item of the secret that is called `name`. */
async function secret(name: string) {
  const item = (await main().findByText(name)).closest('li');
  if (item === null) throw new Error(`No secret is called ${name}`);
  return item;
}

const findDialog = async () => within(await screen.findByRole('dialog'));
const valueInput = (dialog: Awaited<ReturnType<typeof findDialog>>) =>
  dialog.getByLabelText<HTMLInputElement>('Value');

async function add(user: UserEvent, name: string, value: string) {
  await user.click(await findButton('Add a secret'));
  const dialog = await findDialog();
  await user.type(dialog.getByRole('textbox', { name: 'Name' }), name);
  await user.type(valueInput(dialog), value);
  await user.click(dialog.getByRole('button', { name: /^(Save|Add)/ }));
  return dialog;
}

async function expectStatus(text: string): Promise<void> {
  await waitFor(() => {
    const texts = main()
      .getAllByRole('status')
      .map((status) => status.textContent);
    expect(texts).toContainEqual(expect.stringContaining(text));
  });
}

/** `value` is nowhere in the page nor in what the app keeps in memory. */
function expectGone(value: string, queryClient: QueryClient): void {
  expect(document.documentElement.outerHTML).not.toContain(value);
  for (const input of document.querySelectorAll('input')) expect(input.value).not.toBe(value);
  const kept = [
    ...queryClient.getQueryCache().getAll(),
    ...queryClient.getMutationCache().getAll(),
  ].map(({ state }) => state);
  expect(JSON.stringify(kept)).not.toContain(value);
  expect(
    JSON.stringify([window.localStorage, window.sessionStorage].map(Object.entries)),
  ).not.toContain(value);
}

beforeEach(() => {
  stubBrowser();
  window.sessionStorage.clear();
});

afterEach(() => {
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('opens from the user menu of an administrator, after the integrations', async () => {
  const user = userEvent.setup();
  const { history } = await renderCatalogApp('/', createWorkflowsServer());
  await user.click(await screen.findByRole('button', { name: 'User menu' }));
  const item = await screen.findByRole('menuitem', { name: 'Workflow secrets' });
  const names = screen.getAllByRole('menuitem').map(({ textContent }) => textContent);
  expect(names.indexOf('Workflow secrets')).toBe(names.indexOf('Integrations') + 1);

  await user.click(item);

  await waitFor(() => {
    expect(history.location.pathname).toBe(SECRETS_PATH);
  });
});

describe('A secret', () => {
  it('is saved after a verification, and its value is never shown again', async () => {
    const user = userEvent.setup();
    const { queryClient } = await open({ verified: false });
    await user.click(await findButton('Add a secret'));
    const dialog = await findDialog();
    expect(valueInput(dialog)).toHaveAttribute('type', 'password');
    expect(valueInput(dialog)).toHaveAttribute('autocomplete', 'off');
    await user.type(dialog.getByRole('textbox', { name: 'Name' }), 'DEPLOY');
    await user.type(valueInput(dialog), VALUE);
    await user.click(dialog.getByRole('button', { name: /^(Save|Add)/ }));
    await verify(user);

    await expectStatus('DEPLOY was saved.');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(server.sentTo(secretRoute('PUT', 'DEPLOY')).at(-1)).toEqual({ value: VALUE });
    const item = await secret('DEPLOY');
    expect(within(item).getByRole('button', { name: /^Replace/ })).toBeVisible();
    expect(within(item).getByRole('button', { name: /^Delete/ })).toBeVisible();
    expect(item).toHaveTextContent(`Updated by Mia Moreno, ${formatDate(TIME, 'en')}`);
    await waitFor(() => {
      expectGone(VALUE, queryClient);
    });
  });

  it('is replaced with only a new value', async () => {
    const user = userEvent.setup();
    const { queryClient } = await open({ secrets: ['DEPLOY'] });
    await user.click(within(await secret('DEPLOY')).getByRole('button', { name: /^Replace/ }));
    const dialog = await findDialog();
    expect(dialog.queryByRole('textbox', { name: 'Name' })).not.toBeInTheDocument();
    expect(valueInput(dialog)).toHaveValue('');

    await user.type(valueInput(dialog), VALUE);
    await user.click(dialog.getByRole('button', { name: /^(Save|Replace)/ }));

    await expectStatus('DEPLOY was saved.');
    expect(server.sentTo(secretRoute('PUT', 'DEPLOY'))).toEqual([{ value: VALUE }]);
    await waitFor(() => {
      expectGone(VALUE, queryClient);
    });
  });

  it('is deleted after a verification', async () => {
    const user = userEvent.setup();
    await open({ secrets: ['DEPLOY'], verified: false });
    await user.click(within(await secret('DEPLOY')).getByRole('button', { name: /^Delete/ }));
    // Whether it asks first is open.
    const question = screen.queryByRole('dialog', { name: /^Delete/ });
    if (question !== null) {
      await user.click(within(question).getByRole('button', { name: 'Delete' }));
    }
    await verify(user);

    await waitFor(() => {
      expect(main().queryByText('DEPLOY')).not.toBeInTheDocument();
    });
  });

  it('is kept when a workflow uses it', async () => {
    const user = userEvent.setup();
    await open({ secrets: ['DEPLOY'] });
    server.fail(secretRoute('DELETE', 'DEPLOY'), {
      status: 409,
      code: 'WORKFLOW_IN_USE',
      data: { details: { reason: 'secret_in_use', workflow: 'notify-all' } },
    });
    await user.click(within(await secret('DEPLOY')).getByRole('button', { name: /^Delete/ }));
    const question = screen.queryByRole('dialog', { name: /^Delete/ });
    if (question !== null) {
      await user.click(within(question).getByRole('button', { name: 'Delete' }));
    }

    expect(await screen.findByRole('alert')).toHaveTextContent('The workflow notify-all uses it.');
  });

  it.each([
    ['the name', '1 bad', VALUE, 'Start with a letter, and use letters, numbers, _ and - only.'],
    ['the value', 'DEPLOY', 'short', 'Use at least 8 characters.'],
  ])('says what is wrong with %s', async (what, name, value, text) => {
    const user = userEvent.setup();
    await open();
    const path = what === 'the name' ? '/name' : '/value';
    // The page can know it before the API does.
    const failure = {
      status: 400,
      code: 'CATALOG_VALIDATION_FAILED',
      data: { issues: [{ path, message: SERVER_TEXT }] },
    };
    server.fail(secretRoute('PUT', encodeURIComponent(name)), failure);

    const dialog = await add(user, name, value);

    const control = path === '/name' ? dialog.getByLabelText('Name') : valueInput(dialog);
    await waitFor(() => {
      expect(control).toBeInvalid();
    });
    expect(control).toHaveAccessibleDescription(expect.stringContaining(text));
    expect(dialog.getByLabelText('Name')).toHaveValue(name);
  });

  it('says that there is no room for it', async () => {
    const user = userEvent.setup();
    await open();
    server.fail(secretRoute('PUT', 'DEPLOY'), limited('workflowSecrets.maxPerTenant'));

    const dialog = await add(user, 'DEPLOY', VALUE);

    expect(await dialog.findByRole('alert')).toHaveTextContent(
      'The value is too large, or your organization has 100 secrets.',
    );
  });

  it('cannot be saved in an environment that has no key', async () => {
    await open({ available: false });

    expect(await main().findByText('This environment cannot keep secrets.')).toBeVisible();
    expect(main().queryByRole('button', { name: 'Add a secret' })).not.toBeInTheDocument();
  });
});

describe('the signature', () => {
  it('has no key at first, and shows a new one only once', async () => {
    const user = userEvent.setup();
    const { queryClient } = await open({ verified: false });
    expect(await main().findByText('Requests go without a signature.')).toBeVisible();

    await user.click(button('Create the key'));
    await verify(user);
    const text = 'Copy this key now. It is not shown again.';
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toHaveTextContent(text);
    });
    const dialog = await findDialog();
    expect(dialog.getByText(NEW_KEY)).toBeVisible();
    await user.click(dialog.getByRole('button', { name: 'Copy' }));
    expect(await navigator.clipboard.readText()).toBe(NEW_KEY);
    await user.click(dialog.getByRole('button', { name: 'Done' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expectGone(NEW_KEY, queryClient);
    });
    expect(await findButton('Replace the key')).toBeVisible();
    expect(main().queryByText('Requests go without a signature.')).not.toBeInTheDocument();
  });

  it('asks before it replaces a key', async () => {
    const user = userEvent.setup();
    await open({ signingKey: signingKeyFixture() });
    await user.click(await findButton('Replace the key'));
    expect(screen.getByRole('main', { hidden: true })).toHaveTextContent(formatDate(TIME, 'en'));
    const warning =
      'Receivers that have the old key will refuse the requests until they have the new one.';
    const dialog = await findDialog();
    expect(dialog.getByText(warning)).toBeVisible();
    expect(server.sentTo(ROUTES.rotateKey)).toEqual([]);

    await user.click(dialog.getByRole('button', { name: /^Replace/ }));

    expect(await screen.findByText(NEW_KEY)).toBeVisible();
    expect(server.sentTo(ROUTES.rotateKey)).toHaveLength(1);
  });
});
