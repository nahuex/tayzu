/**
 * Launching a workflow from its page (006 task 11.1, design D5, D12 and D14; delta spec
 * catalog-ui-core, "An input with an error"). An input has its label, its hint and its error tied to
 * its control, also when the control is the button that opens the list to choose from.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { entityFixture, renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { button, findButton, main } from '../__fixtures__/integrations-ui.js';
import {
  NEW_RUN_PATH,
  NOT_FOUND,
  ROUTES,
  WORKFLOW_PATH,
  createWorkflowsServer,
  inputFixture,
  limited,
  refusedAt,
  triggerFixture,
  workflowFixture,
  type InputFixture,
} from '../__fixtures__/workflows-server.js';

const INVALID = 'This value is not valid.';

const ENTITIES = [
  entityFixture('service', 'checkout', 'Checkout API'),
  entityFixture('service', 'billing', 'Billing API'),
  entityFixture('_user', 'ana@example.com', 'Ana Alba'),
  entityFixture('_team', 'payments', 'Payments'),
];

let server: ReturnType<typeof createWorkflowsServer>;

async function open(options: Parameters<typeof createWorkflowsServer>[0] = {}) {
  server = createWorkflowsServer({ role: 'member', entities: ENTITIES, ...options });
  const app = await renderCatalogApp(WORKFLOW_PATH, server);
  await screen.findByRole('main');
  await main().findByRole('heading', { level: 1 });
  return app;
}

async function openForm(...inputs: readonly InputFixture[]) {
  const app = await open({
    workflows: [workflowFixture({ triggers: [triggerFixture({ inputs: [...inputs] })] })],
  });
  await findButton('Run');
  return app;
}

const run = (user: UserEvent): Promise<void> => user.click(button('Run'));

/** The inputs that were sent, when the launch was accepted. */
async function sentInputs(history: { location: { pathname: string } }): Promise<unknown> {
  await waitFor(() => {
    expect(history.location.pathname).toBe(NEW_RUN_PATH);
  });
  const [sent, ...more] = server.sentTo(ROUTES.run);
  expect(more).toEqual([]);
  expect(sent?.['trigger']).toBe('form');
  return sent?.['inputs'];
}

/** The button that opens the list of `The value`. One that clears it can name it too. */
const opener = (): HTMLElement =>
  main().getByRole('button', { name: (name) => /^(?!Clear).*The value/.test(name) });

/** Opens the list of an input, looks for `text` and chooses `title`. */
async function choose(user: UserEvent, text: string, title: string) {
  await user.click(opener());
  const dialog = await screen.findByRole('dialog');
  await user.type(within(dialog).getByRole('combobox'), text);
  await user.click(await within(dialog).findByRole('option', { name: new RegExp(title) }));
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
}

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('each type of input', () => {
  it.each([
    ['a text', {}, 'text', 'one', 'one'],
    ['an email', { format: 'email' }, 'email', 'ana@example.com', 'ana@example.com'],
    ['a link', { format: 'url' }, 'url', 'https://example.com/', 'https://example.com/'],
    ['markdown', { format: 'markdown' }, 'textarea', '# One\ntwo', '# One\ntwo'],
    ['YAML', { format: 'yaml' }, 'textarea', 'a: 1\nb: 2', 'a: 1\nb: 2'],
    [
      'Proto',
      { format: 'proto' },
      'textarea',
      'message A {}\nmessage B {}',
      'message A {}\nmessage B {}',
    ],
    [
      'a date',
      { format: 'date-time' },
      'datetime-local',
      '2026-11-01T10:30',
      new Date('2026-11-01T10:30').toISOString(),
    ],
    ['a number', { type: 'number' }, 'number', '1.5', 1.5],
    [
      'a list of texts',
      { type: 'array', items: { type: 'string' } },
      'textarea',
      'a\nb',
      ['a', 'b'],
    ],
    [
      'a list of numbers',
      { type: 'array', items: { type: 'number' } },
      'textarea',
      '1\n2.5',
      [1, 2.5],
    ],
    ['an object', { type: 'object' }, 'textarea', '{ "a": [1] }', { a: [1] }],
  ])('sends %s', async (_what, definition: InputFixture['definition'], kind, typed, value) => {
    const user = userEvent.setup();
    const { history } = await openForm(inputFixture('value', 'The value', { definition }));
    const control = main().getByLabelText<HTMLInputElement>('The value');
    expect(control.type).toBe(kind);
    const hints = new Map<unknown, string>([
      ['array', 'One in each line.'],
      ['object', 'In JSON.'],
    ]);
    const hint = hints.get(definition['type']) ?? '';
    expect(control).toHaveAccessibleDescription(expect.stringContaining(hint));

    fireEvent.change(control, { target: { value: typed } });
    await run(user);

    expect(await sentInputs(history)).toEqual({ value });
  });

  it.each([
    ['texts', { enum: ['test', 'production'] }, 'production', 'production'],
    ['numbers', { type: 'number', enum: [1, 2] }, '2', 2],
  ])('offers the %s of an enum', async (_what, definition, option, value) => {
    const user = userEvent.setup();
    const { history } = await openForm(inputFixture('value', 'The value', { definition }));
    const control = main().getByRole('combobox', { name: 'The value' });
    expect(within(control).getByRole('option', { name: 'Choose…' })).toBeInTheDocument();

    await user.selectOptions(control, option);
    await run(user);

    expect(await sentInputs(history)).toEqual({ value });
  });

  it('has a checkbox for true or false', async () => {
    const user = userEvent.setup();
    const definition = { type: 'boolean' };
    const { history } = await openForm(inputFixture('value', 'The value', { definition }));

    await user.click(main().getByRole('checkbox', { name: 'The value' }));
    await run(user);

    expect(await sentInputs(history)).toEqual({ value: true });
  });

  it.each([
    ['an entity', { type: 'entity', blueprint: 'service' }, 'bill', 'Billing API', 'billing'],
    ['a person', { type: 'user' }, 'ana', 'Ana Alba', 'ana@example.com'],
    ['a team', { type: 'team' }, 'pay', 'Payments', 'payments'],
  ] as const)(
    'chooses %s from a list with a search',
    async (_what, reference, text, title, value) => {
      const user = userEvent.setup();
      const { history } = await openForm(inputFixture('value', 'The value', { reference }));
      expect(opener()).toHaveTextContent('Choose…');

      await choose(user, text, title);
      expect(opener()).toHaveTextContent(title);
      await user.click(main().getByRole('button', { name: /^Clear/ }));
      expect(opener()).toHaveTextContent('Choose…');
      await choose(user, text, title);
      await run(user);

      expect(await sentInputs(history)).toEqual({ value });
    },
  );

  it('chooses several, and takes one out', async () => {
    const user = userEvent.setup();
    const { history } = await openForm(
      inputFixture('value', 'The value', {
        definition: { type: 'array', items: { type: 'string' } },
        reference: { type: 'entity', blueprint: 'service' },
      }),
    );
    for (const title of ['Checkout API', 'Billing API']) {
      await choose(user, title, title);
      await findButton(`Remove ${title}`);
    }

    await user.click(button('Remove Checkout API'));
    await run(user);

    expect(await sentInputs(history)).toEqual({ value: ['billing'] });
  });
});

describe('the form', () => {
  it('has the hints and the defaults, and does not send what is empty', async () => {
    const user = userEvent.setup();
    const { history } = await openForm(
      inputFixture('name', 'Name', { required: true, description: 'As in the catalog.' }),
      inputFixture('replicas', 'Replicas', { definition: { type: 'number', default: 2 } }),
      inputFixture('note', 'Note'),
    );
    const name = main().getByRole('textbox', { name: 'Name (required)' });
    expect(name).toHaveAccessibleDescription(expect.stringContaining('As in the catalog.'));
    expect(main().getByRole('spinbutton', { name: 'Replicas' })).toHaveValue(2);

    await user.type(name, 'checkout');
    await run(user);

    expect(await sentInputs(history)).toEqual({ name: 'checkout', replicas: 2 });
  });

  it('has one section for each trigger, and launches the one that was chosen', async () => {
    const user = userEvent.setup();
    const triggers = [
      triggerFixture({ inputs: [inputFixture('one', 'One')] }),
      triggerFixture({
        identifier: 'again',
        title: 'Deploy again',
        inputs: [inputFixture('two', 'Two')],
      }),
    ];
    await open({ workflows: [workflowFixture({ triggers })] });
    expect(await main().findByRole('heading', { level: 2, name: 'Run' })).toBeVisible();
    expect(main().getByRole('heading', { level: 2, name: 'Deploy again' })).toBeVisible();

    // Enter sends the form of the input.
    await user.type(main().getByRole('textbox', { name: 'Two' }), 'x{Enter}');

    await waitFor(() => {
      expect(server.sentTo(ROUTES.run)).toEqual([{ trigger: 'again', inputs: { two: 'x' } }]);
    });
  });

  it('asks for a confirmation when there are no inputs', async () => {
    const user = userEvent.setup();
    const { history } = await open();
    const ask = async () => {
      await user.click(await findButton('Run'));
      return within(await screen.findByRole('dialog', { name: /^Run .+\?$/ }));
    };

    const first = await ask();
    expect(first.getByText('It starts now, with your name.')).toBeVisible();
    await user.click(first.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(server.sentTo(ROUTES.run)).toEqual([]);

    await user.click((await ask()).getByRole('button', { name: 'Run' }));
    await waitFor(() => {
      expect(history.location.pathname).toBe(NEW_RUN_PATH);
    });
  });

  it('says to an administrator that it starts by itself', async () => {
    await open({
      role: 'admin',
      workflows: [workflowFixture({ triggers: [], triggerTypes: ['event'] })],
    });

    expect(await main().findByText('It starts by itself.')).toBeVisible();
    expect(main().queryByRole('button', { name: 'Run' })).not.toBeInTheDocument();
  });

  it('shows a member no definition, and never asks for it', async () => {
    await open();
    await findButton('Run');

    expect(main().queryByRole('heading', { name: 'Definition' })).not.toBeInTheDocument();
    expect(main().queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    expect(server.callsTo(ROUTES.get)).toEqual([]);
  });

  it('is not found when the person cannot launch it', async () => {
    await open({ workflows: [workflowFixture({ triggers: [] })] });

    expect(await main().findByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
    expect(screen.getByRole('main')).not.toHaveTextContent('Deploy a service');
  });
});

describe('An input with an error', () => {
  const inputs = [
    inputFixture('name', 'Name', { required: true }),
    inputFixture('replicas', 'Replicas', { definition: { type: 'number' } }),
    inputFixture('tags', 'Tags', { definition: { type: 'array', items: { type: 'string' } } }),
  ];
  const nameInput = () => main().getByRole('textbox', { name: 'Name (required)' });
  const replicas = () => main().getByRole('spinbutton', { name: 'Replicas' });
  const tags = () => main().getByRole('textbox', { name: 'Tags' });

  it('says it next to each input, goes to the first one and keeps the rest', async () => {
    const user = userEvent.setup();
    const { history } = await openForm(...inputs);
    server.fail(
      ROUTES.run,
      refusedAt('WORKFLOW_INPUT_INVALID', '/inputs/tags/1', '/inputs/replicas'),
    );
    await user.type(nameInput(), 'checkout');
    await user.type(replicas(), '99');
    await user.type(tags(), 'a{Enter}b');
    await run(user);

    await waitFor(() => {
      expect(replicas()).toBeInvalid();
    });
    expect(replicas()).toHaveAccessibleDescription(expect.stringContaining(INVALID));
    expect(tags()).toBeInvalid();
    expect(tags()).toHaveAccessibleDescription(expect.stringContaining(INVALID));
    expect(nameInput()).toBeValid();
    expect(replicas()).toHaveFocus();
    expect(nameInput()).toHaveValue('checkout');
    expect(replicas()).toHaveValue(99);
    expect(tags()).toHaveValue('a\nb');
    expect(history.location.pathname).toBe(WORKFLOW_PATH);
  });

  it('asks for one that is required before it sends anything', async () => {
    const user = userEvent.setup();
    await openForm(...inputs);
    await user.type(replicas(), '2');
    await run(user);

    await waitFor(() => {
      expect(nameInput()).toBeInvalid();
    });
    expect(nameInput()).toHaveAccessibleDescription(expect.stringContaining('This is required.'));
    expect(nameInput()).toHaveFocus();
    expect(replicas()).toHaveValue(2);
    expect(server.sentTo(ROUTES.run)).toEqual([]);
  });

  it('refuses an object that is not JSON', async () => {
    const user = userEvent.setup();
    await openForm(inputFixture('value', 'The value', { definition: { type: 'object' } }));
    const control = main().getByRole('textbox', { name: 'The value' });
    fireEvent.change(control, { target: { value: '{ "a": ' } });
    await run(user);

    await waitFor(() => {
      expect(control).toBeInvalid();
    });
    expect(control).toHaveAccessibleDescription(expect.stringContaining(INVALID));
    expect(control).toHaveValue('{ "a": ');
    expect(server.sentTo(ROUTES.run)).toEqual([]);
  });

  it.each([
    [
      'Too many runs are waiting. Try again in some minutes.',
      { status: 409, code: 'WORKFLOW_QUEUE_FULL' },
    ],
    ['Too many workflows were started. Wait a minute.', limited('workflows.launchesPerMinute')],
    ['This workflow is not available any more.', { status: 409, code: 'WORKFLOW_NOT_AVAILABLE' }],
    ['This workflow is not available any more.', NOT_FOUND],
    // 055 design D8.
    [
      'A rule of the workflow does not let you run it with these values.',
      { status: 403, code: 'WORKFLOW_NOT_ALLOWED' },
    ],
  ])('says "%s" and keeps the values', async (text, failure) => {
    const user = userEvent.setup();
    await openForm(...inputs);
    server.fail(ROUTES.run, failure);
    await user.type(nameInput(), 'checkout');
    await run(user);

    expect(await main().findByRole('alert')).toHaveTextContent(text);
    expect(nameInput()).toHaveValue('checkout');
  });
});
