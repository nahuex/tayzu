/**
 * The definition of a workflow, on its page and on `/new-workflow` (006 task 11.3, design D12 and
 * D14; delta spec catalog-ui-core, "A definition with an error"). It is a text area with JSON, sent
 * with the version that the text started from, as the mapping of 004. Since 008 it is in the tab "JSON",
 * and `workflow-editor.test.tsx` has the tab "Steps".
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import {
  button,
  cancelVerification,
  findButton,
  main,
  verify,
} from '../__fixtures__/integrations-ui.js';
import {
  DEFINITION,
  LIST_PATH,
  NEW_PATH,
  ROUTES,
  TIME,
  WORKFLOW_PATH,
  createWorkflowsServer,
  limited,
  refusedAt,
  workflowFixture,
} from '../__fixtures__/workflows-server.js';
import { formatDate } from '../lib/format.js';

const CHANGED = { ...DEFINITION, title: 'Deploy it' };
/** One key or item in each line. */
const TEXT = JSON.stringify(CHANGED, null, 2);

let server: ReturnType<typeof createWorkflowsServer>;

const textArea = (): HTMLTextAreaElement => main().getByRole('textbox', { name: /definition/i });

async function open(
  options: Parameters<typeof createWorkflowsServer>[0] = {},
  path: string = WORKFLOW_PATH,
) {
  server = createWorkflowsServer(options);
  const app = await renderCatalogApp(path, server);
  await screen.findByRole('main');
  await userEvent.click(await main().findByRole('tab', { name: 'JSON' }));
  await main().findByRole('textbox', { name: /definition/i });
  return app;
}

const write = (text: string): void => {
  fireEvent.change(textArea(), { target: { value: text } });
};
const save = (user: UserEvent): Promise<void> => user.click(button('Save'));

async function expectError(text: string): Promise<void> {
  await waitFor(() => {
    expect(textArea()).toBeInvalid();
  });
  expect(textArea()).toHaveAccessibleDescription(expect.stringContaining(text));
  expect(main().getByRole('alert')).toHaveTextContent(text);
}

async function expectSaved(): Promise<void> {
  await waitFor(() => {
    const texts = main()
      .getAllByRole('status')
      .map((status) => status.textContent);
    expect(texts).toContainEqual(expect.stringContaining('Saved.'));
  });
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

describe('the definition', () => {
  it('is the saved one, with its version and what went wrong with it', async () => {
    const lastProblem = { trigger: 'changed', reason: 'condition_failed', at: TIME };
    await open({ workflows: [workflowFixture({ lastProblem, skippedEvents: 7 })] });

    expect(main().getByRole('heading', { level: 2, name: 'Definition' })).toBeVisible();
    expect(JSON.parse(textArea().value)).toEqual(DEFINITION);
    expect(textArea().value).toContain('\n');
    const page = screen.getByRole('main');
    expect(page).toHaveTextContent('Version 3');
    expect(page).toHaveTextContent('changed');
    expect(page).toHaveTextContent(formatDate(TIME, 'en'));
    expect(page).not.toHaveTextContent('condition_failed');
    expect(page).toHaveTextContent('7 changes were skipped because they were too old.');
  });

  it('is sent with its version after a verification, and the next one with the new version', async () => {
    const user = userEvent.setup();
    await open({ verified: false });
    expect(screen.getByRole('main')).not.toHaveTextContent('changes were skipped');
    write(TEXT);

    await save(user);
    await cancelVerification(user);
    await waitFor(() => {
      expect(button('Save')).toBeEnabled();
    });
    expect(textArea()).toHaveValue(TEXT);
    expect(main().queryByRole('alert')).not.toBeInTheDocument();

    await save(user);
    await verify(user);
    await expectSaved();
    expect(server.sentTo(ROUTES.update).at(-1)).toEqual({
      definition: CHANGED,
      expectedVersion: 3,
    });
    await waitFor(() => {
      expect(screen.getByRole('main')).toHaveTextContent('Version 4');
    });

    write(JSON.stringify(DEFINITION));
    await save(user);
    await waitFor(() => {
      expect(server.sentTo(ROUTES.update).at(-1)).toEqual({
        definition: DEFINITION,
        expectedVersion: 4,
      });
    });
  });
});

describe('A definition with an error', () => {
  it('says the line of what is not JSON, keeps the text and sends nothing', async () => {
    const user = userEvent.setup();
    await open();
    const text = '{\n  "identifier": "deploy",\n  "title": oops\n}';
    write(text);
    await save(user);

    await expectError('Line 3: this is not valid JSON.');
    expect(textArea()).toHaveValue(text);
    expect(server.sentTo(ROUTES.update)).toEqual([]);
  });

  it.each([
    ['/definition/nodes/1/config/url', '"url"'],
    // It is missing: the line of the part above.
    ['/definition/nodes/1/config/method', '"config": {\n        "type": "WEBHOOK"'],
  ])('says the line of what the API refuses at %s', async (path, part) => {
    const user = userEvent.setup();
    await open();
    server.fail(ROUTES.update, refusedAt('CATALOG_VALIDATION_FAILED', path));
    write(TEXT);
    await save(user);

    const line = String(TEXT.slice(0, TEXT.indexOf(part)).split('\n').length);
    await expectError(`Line ${line}: this is not accepted.`);
    expect(textArea()).toHaveValue(TEXT);
  });

  it('says no line when the whole definition is refused', async () => {
    const user = userEvent.setup();
    await open();
    server.fail(ROUTES.update, refusedAt('CATALOG_VALIDATION_FAILED', '/definition'));
    write('[]');
    await save(user);

    await expectError('The definition is not accepted.');
  });

  it('never drops a `__proto__` key in silence', async () => {
    const user = userEvent.setup();
    await open();
    server.fail(ROUTES.update, refusedAt('CATALOG_VALIDATION_FAILED', '/definition/__proto__'));
    const text = '{\n  "identifier": "deploy",\n  "__proto__": { "polluted": true }\n}';
    write(text);
    await save(user);

    await waitFor(() => {
      expect(textArea()).toBeInvalid();
    });
    expect(textArea()).toHaveValue(text);
    // Refused here, or sent as it was written.
    for (const body of server.sentTo(ROUTES.update)) {
      expect(JSON.stringify(body)).toContain('__proto__');
    }
  });

  it('says that it is too large', async () => {
    const user = userEvent.setup();
    await open();
    server.fail(ROUTES.update, limited('workflow.maxDefinitionBytes'));
    write(TEXT);
    await save(user);

    expect(await main().findByRole('alert')).toHaveTextContent(
      'The definition is too large, or your organization has too many workflows.',
    );
    expect(textArea()).toHaveValue(TEXT);
  });
});

it('Two administrators at once: it keeps the text and offers to load the saved version', async () => {
  const user = userEvent.setup();
  await open();
  write(TEXT);
  const theirs = { ...DEFINITION, title: 'Theirs' };
  server.changeDefinition(theirs);
  await save(user);

  expect(await findButton('Load the saved version')).toBeVisible();
  expect(textArea()).toHaveValue(TEXT);

  await user.click(button('Load the saved version'));
  await waitFor(() => {
    expect(JSON.parse(textArea().value)).toEqual(theirs);
  });
  expect(main().queryByRole('alert')).not.toBeInTheDocument();

  write(TEXT);
  await save(user);
  await expectSaved();
  expect(server.sentTo(ROUTES.update).at(-1)).toMatchObject({ expectedVersion: 4 });
});

describe('leaving with changes', () => {
  const leave = (user: UserEvent): Promise<void> =>
    user.click(screen.getByRole('link', { name: 'Service' }));

  it.each([
    ['the page of a workflow', WORKFLOW_PATH],
    ['a new one', NEW_PATH],
  ])('asks first on %s, and keeps the text of who stays', async (_what, path) => {
    const user = userEvent.setup();
    const { history } = await open({}, path);
    await screen.findByRole('link', { name: 'Service' });
    write(TEXT);

    await leave(user);
    const question = { name: 'Leave without saving?' };
    const dialog = within(await screen.findByRole('dialog', question));
    await user.click(dialog.getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(history.location.pathname).toBe(path);
    expect(textArea()).toHaveValue(TEXT);

    await leave(user);
    const again = within(await screen.findByRole('dialog', question));
    await user.click(again.getByRole('button', { name: 'Leave' }));
    await waitFor(() => {
      expect(history.location.pathname).toBe('/catalog/service');
    });
  });

  it('does not ask when the changes are saved', async () => {
    const user = userEvent.setup();
    const { history } = await open();
    await screen.findByRole('link', { name: 'Service' });
    write(TEXT);
    await save(user);
    await expectSaved();

    await leave(user);

    await waitFor(() => {
      expect(history.location.pathname).toBe('/catalog/service');
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('deleting', () => {
  const confirm = async (user: UserEvent): Promise<void> => {
    await user.click(button('Delete'));
    const dialog = within(await screen.findByRole('dialog', { name: 'Delete Deploy a service?' }));
    const text = 'Its runs are deleted too. What they wrote stays in the catalog.';
    expect(dialog.getByText(text)).toBeVisible();
    await user.click(dialog.getByRole('button', { name: 'Delete' }));
  };

  it('asks first, and goes to the list after a verification', async () => {
    const user = userEvent.setup();
    const { history } = await open({ verified: false });

    await confirm(user);
    await verify(user);

    await waitFor(() => {
      expect(history.location.pathname).toBe(LIST_PATH);
    });
    expect(await main().findByText('There are no workflows yet.')).toBeVisible();
  });

  it('says that it has runs that have not ended', async () => {
    const user = userEvent.setup();
    const { history } = await open();
    server.fail(ROUTES.delete, {
      status: 409,
      code: 'WORKFLOW_IN_USE',
      data: { details: { reason: 'runs_in_progress' } },
    });

    await confirm(user);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'It has runs that have not ended. Unpublish its triggers and wait for them.',
    );
    expect(history.location.pathname).toBe(WORKFLOW_PATH);
  });
});

describe('a new workflow', () => {
  it('starts from a form that can be launched, and goes to its page', async () => {
    const user = userEvent.setup();
    const { history } = await open({ workflows: [], verified: false }, NEW_PATH);
    const example = JSON.parse(textArea().value) as {
      readonly identifier: string;
      readonly nodes: readonly { readonly config: Readonly<Record<string, unknown>> }[];
    };
    expect(example).toMatchObject({ identifier: 'new-workflow', title: 'New workflow' });
    expect(example.nodes).toMatchObject([
      { identifier: 'form', config: { type: 'SELF_SERVE_TRIGGER' } },
    ]);
    // A trigger is published unless it says that it is not.
    expect(example.nodes[0]?.config['published']).not.toBe(false);

    await user.click(button('Create'));
    await verify(user);

    await waitFor(() => {
      expect(history.location.pathname).toBe(`/workflows/${example.identifier}`);
    });
    expect(server.sentTo(ROUTES.create).at(-1)).toEqual({ definition: example });
  });

  it('says that the identifier is taken, and keeps the text', async () => {
    const user = userEvent.setup();
    const { history } = await open({}, NEW_PATH);
    write(TEXT);
    await user.click(button('Create'));

    expect(await main().findByRole('alert')).toHaveTextContent(
      'There is already a workflow with this identifier.',
    );
    expect(textArea()).toHaveValue(TEXT);
    expect(history.location.pathname).toBe(NEW_PATH);
  });
});
