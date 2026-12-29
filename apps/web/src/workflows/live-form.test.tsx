/**
 * A form that follows what is written, its pages and its lists (010 tasks 5.1 to 5.3, design D1, D4,
 * D5 and D6; delta spec catalog-ui-core, "Launching from where the work is"). The server says how
 * each field is, and the page never guesses it.
 */
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { entityFixture, renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { button, eventually, findButton, main, stopTime } from '../__fixtures__/integrations-ui.js';
import {
  ENVIRONMENT,
  NOTE,
  REASON,
  asked,
  chooseOption,
  findDanger,
  launched,
  launches,
  openerOf,
  pause,
  required,
  textBox,
} from '../__fixtures__/workflow-forms.js';
import {
  BROKEN,
  ROUTES,
  WORKFLOW_PATH,
  createWorkflowsServer,
  formFieldFixture as field,
  inputFixture,
  limited,
  refusedAt,
  triggerFixture,
  workflowFixture,
  type FormAnswer,
  type InputFixture,
  type TriggerFixture,
} from '../__fixtures__/workflows-server.js';

type FormOf = (inputs: Record<string, unknown>) => FormAnswer;

const FAILED = 'This field could not be worked out, so it cannot be run.';

const ENTITIES = [
  entityFixture('service', 'checkout', 'Checkout API', { properties: { tier: 'gold' } }),
  entityFixture('service', 'billing', 'Billing API', { properties: { tier: 'gold' } }),
  entityFixture('service', 'billing-old', 'Billing archive', { properties: { tier: 'silver' } }),
];

let server: ReturnType<typeof createWorkflowsServer>;

async function open(change: Partial<TriggerFixture>, form?: FormOf) {
  server = createWorkflowsServer({
    role: 'member',
    entities: ENTITIES,
    workflows: [workflowFixture({ triggers: [triggerFixture(change)] })],
    ...(form !== undefined && { form }),
  });
  const app = await renderCatalogApp(WORKFLOW_PATH, server);
  await screen.findByRole('main');
  await main().findByRole('heading', { level: 1 });
  return app;
}

/** Opens a form that follows what is written, and waits for its first answer. */
async function openLive(inputs: readonly InputFixture[], form: FormOf) {
  const app = await open({ isLive: true, inputs: [...inputs] }, form);
  await findButton('Run');
  await waitFor(() => {
    expect(main().queryByText('Getting the form...')).not.toBeInTheDocument();
  });
  return app;
}

const fieldsOnly = (...fields: FormAnswer['fields']): FormAnswer => ({ fields, rules: [] });

/** "Reason" is only there for production. */
const withReason: FormOf = ({ environment }) =>
  fieldsOnly(
    field('environment'),
    field('reason', { visible: environment === 'production' }),
    field('note'),
  );

const environment = (): HTMLElement => main().getByRole('combobox', { name: /^Environment/ });
const reason = (): HTMLElement | null => main().queryByRole('textbox', { name: /^Reason/ });
const textsOf = (role: 'alert' | 'status'): string =>
  main()
    .queryAllByRole(role)
    .map(({ textContent }) => textContent)
    .join('\n');

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  vi.useRealTimers();
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('when the form is asked for', () => {
  it('is never asked for when nothing of it depends on what is written', async () => {
    const user = userEvent.setup();
    const { history } = await open({ inputs: [NOTE] });
    await findButton('Run');
    await user.type(textBox('Note'), 'one');
    await pause();
    await user.click(button('Run'));

    expect(await launched(server, history)).toEqual({ note: 'one' });
    expect(server.sentTo(ROUTES.getForm)).toEqual([]);
  });

  it('says that it is getting it until the first answer', async () => {
    server = createWorkflowsServer({
      role: 'member',
      workflows: [
        workflowFixture({ triggers: [triggerFixture({ isLive: true, inputs: [NOTE] })] }),
      ],
    });
    const release = server.hold(ROUTES.getForm);
    await renderCatalogApp(WORKFLOW_PATH, server);
    expect(await screen.findByText('Getting the form...')).toBeVisible();

    release();

    expect(await screen.findByRole('textbox', { name: 'Note' })).toBeVisible();
    expect(screen.queryByText('Getting the form...')).not.toBeInTheDocument();
  });

  it('asks again 300 ms after the last key, with only what the person wrote', async () => {
    const replicas = inputFixture('replicas', 'Replicas', {
      definition: { type: 'number', default: 2 },
    });
    await openLive([NOTE, REASON, replicas], () =>
      fieldsOnly(
        field('note'),
        field('reason', { default: 'computed' }),
        field('replicas', { default: 2 }),
      ),
    );
    expect(asked(server)).toEqual([{}]);
    stopTime();
    const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

    fireEvent.change(textBox('Note'), { target: { value: 'a' } });
    await wait(200);
    fireEvent.change(textBox('Note'), { target: { value: 'ab' } });
    await wait(290);
    expect(asked(server)).toEqual([{}]);

    await wait(20);
    await eventually(() => {
      expect(asked(server)).toEqual([{}, { note: 'ab' }]);
    });
  });

  it('drops an answer that is late', async () => {
    const user = userEvent.setup();
    await openLive([ENVIRONMENT, REASON, NOTE], withReason);
    const releaseFirst = server.hold(ROUTES.getForm);
    await user.selectOptions(environment(), 'production');
    await waitFor(() => {
      expect(asked(server)).toContainEqual({ environment: 'production' });
    });
    // Only that one waits.
    server.hold(ROUTES.getForm)();
    await user.selectOptions(environment(), 'test');
    await pause();
    releaseFirst();

    await waitFor(() => {
      expect(asked(server).at(-1)).toEqual({ environment: 'test' });
    });
    await pause();
    expect(reason()).not.toBeInTheDocument();
    expect(textsOf('status')).not.toContain('New field');
  });

  it.each([
    ['The form could not be read. Try again later.', BROKEN],
    ['Too many changes in a minute. Wait a moment.', limited('workflows.formsPerMinute')],
  ])('says "%s", and asks again with "Try again"', async (text, failure) => {
    const user = userEvent.setup();
    await openLive([ENVIRONMENT, REASON, NOTE], withReason);
    server.fail(ROUTES.getForm, failure);
    await user.selectOptions(environment(), 'production');
    await waitFor(() => {
      expect(textsOf('alert')).toContain(text);
    });
    server.fail(ROUTES.getForm, undefined);

    await user.click(button('Try again'));

    expect(await main().findByRole('textbox', { name: 'Reason' })).toBeVisible();
    expect(textsOf('alert')).not.toContain(text);
    expect(environment()).toHaveValue('production');
    expect(launches(server)).toEqual([]);
  });
});

describe('how each field is', () => {
  it('A field that appears: after the one that changed, with the focus where it was', async () => {
    const user = userEvent.setup();
    await openLive([ENVIRONMENT, REASON, NOTE], withReason);
    expect(reason()).not.toBeInTheDocument();

    await user.selectOptions(environment(), 'production');
    const added = await main().findByRole('textbox', { name: 'Reason' });

    const { DOCUMENT_POSITION_FOLLOWING: AFTER } = Node;
    expect(environment().compareDocumentPosition(added) & AFTER).toBe(AFTER);
    expect(added.compareDocumentPosition(textBox('Note')) & AFTER).toBe(AFTER);
    expect(environment()).toHaveFocus();
    await waitFor(() => {
      expect(textsOf('status')).toContain('New field: Reason');
    });
  });

  it('says that one does not apply any more, and does not send it', async () => {
    const user = userEvent.setup();
    const { history } = await openLive([ENVIRONMENT, REASON, NOTE], withReason);
    await user.selectOptions(environment(), 'production');
    await user.type(await main().findByRole('textbox', { name: 'Reason' }), 'a fix');

    await user.selectOptions(environment(), 'test');
    await waitFor(() => {
      expect(reason()).not.toBeInTheDocument();
    });
    expect(textsOf('status')).toContain('This field does not apply any more: Reason');
    await user.click(button('Run'));

    expect(await launched(server, history)).toEqual({ environment: 'test' });
  });

  it('has one that is disabled with no value, also when somebody wrote it', async () => {
    const user = userEvent.setup();
    await openLive([ENVIRONMENT, NOTE], (inputs) =>
      fieldsOnly(
        field('environment'),
        field('note', { disabled: inputs['environment'] === 'test', default: 'a default' }),
      ),
    );
    fireEvent.change(textBox('Note'), { target: { value: 'mine' } });
    await user.selectOptions(environment(), 'test');

    await waitFor(() => {
      expect(textBox('Note')).toBeDisabled();
    });
    expect(textBox('Note')).toHaveValue('');
    expect(textBox('Note')).toHaveAccessibleDescription(
      expect.stringContaining('It does not apply now.'),
    );
  });

  it('shows the default of one that is read-only', async () => {
    await openLive([NOTE], () =>
      fieldsOnly(field('note', { readOnly: true, default: 'mia@example.com' })),
    );

    expect(textBox('Note')).toHaveValue('mia@example.com');
    expect(textBox('Note')).toHaveAttribute('readonly');
    expect(textBox('Note')).toHaveAccessibleDescription(
      expect.stringContaining('It cannot be changed.'),
    );
  });

  it('has a default that follows the answers until somebody writes in the field', async () => {
    const user = userEvent.setup();
    const { history } = await openLive([ENVIRONMENT, NOTE], (inputs) =>
      fieldsOnly(
        field('environment'),
        field('note', {
          default: 'environment' in inputs ? `to ${inputs['environment'] as string}` : 'to nowhere',
        }),
      ),
    );
    expect(textBox('Note')).toHaveValue('to nowhere');
    for (const option of ['test', 'production']) {
      await user.selectOptions(environment(), option);
      await waitFor(() => {
        expect(textBox('Note')).toHaveValue(`to ${option}`);
      });
    }

    fireEvent.change(textBox('Note'), { target: { value: 'mine' } });
    await user.selectOptions(environment(), 'test');
    await waitFor(() => {
      expect(asked(server)).toContainEqual({ environment: 'test', note: 'mine' });
    });
    await pause();
    expect(textBox('Note')).toHaveValue('mine');
    await user.click(button('Run'));

    expect(await launched(server, history)).toEqual({ environment: 'test', note: 'mine' });
  });

  it('launches what is on the screen, without what cannot be written', async () => {
    const user = userEvent.setup();
    const inputs = [
      NOTE,
      inputFixture('computed', 'Computed'),
      required(inputFixture('hidden', 'Hidden')),
      required(inputFixture('disabled', 'Disabled')),
      inputFixture('fixed', 'Fixed'),
    ];
    const { history } = await openLive(inputs, () =>
      fieldsOnly(
        field('note'),
        field('computed', { default: 'worked out' }),
        field('hidden', { visible: false, default: 'no' }),
        field('disabled', { disabled: true, default: 'no' }),
        field('fixed', { readOnly: true, default: 'no' }),
      ),
    );
    await user.type(textBox('Note'), 'one');
    await user.click(button('Run'));

    expect(await launched(server, history)).toEqual({ note: 'one', computed: 'worked out' });
  });
});

describe('what stops a launch', () => {
  it('waits for the form of what is written now', async () => {
    const user = userEvent.setup();
    const { history } = await openLive([ENVIRONMENT, REASON], (inputs) =>
      fieldsOnly(
        field('environment'),
        field('reason', {
          visible: inputs['environment'] === 'production',
          default: 'the usual one',
        }),
      ),
    );
    await user.selectOptions(environment(), 'production');
    await user.click(button('Run'));

    expect(await launched(server, history)).toEqual({
      environment: 'production',
      reason: 'the usual one',
    });
  });

  it('launches nothing when a field that is required appears with that form', async () => {
    const user = userEvent.setup();
    await openLive([ENVIRONMENT, required(REASON), NOTE], withReason);
    await user.selectOptions(environment(), 'production');
    await user.click(button('Run'));

    await waitFor(() => {
      expect(reason()).toBeInvalid();
    });
    expect(reason()).toHaveAccessibleDescription(expect.stringContaining('This is required.'));
    expect(launches(server)).toEqual([]);
  });

  it.each([
    ['and what failed to who may change it', ['visible', 'default'] as const],
    ['and not what failed to who only launches', null],
  ])('says that a field could not be worked out, %s', async (_what, options) => {
    const user = userEvent.setup();
    await openLive([NOTE], () =>
      fieldsOnly(
        field('note', { failed: true, failedOptions: options === null ? null : [...options] }),
      ),
    );
    await user.click(button('Run'));
    await pause();

    expect(textBox('Note')).toHaveAccessibleDescription(expect.stringContaining(FAILED));
    const page = screen.getByRole('main');
    if (options === null) expect(page).not.toHaveTextContent('What failed');
    else expect(page).toHaveTextContent('What failed: Visible, Default.');
    expect(launches(server)).toEqual([]);
  });

  it('says a rule that is not met after "Run", until it is met', async () => {
    const user = userEvent.setup();
    const message = 'The maximum is less than the minimum.';
    const definition = { type: 'number' };
    const inputs = [
      inputFixture('minimum', 'Minimum', { definition }),
      inputFixture('maximum', 'Maximum', { definition }),
    ];
    const { history } = await openLive(inputs, ({ minimum, maximum }) => ({
      fields: [field('minimum'), field('maximum')],
      rules: [
        { page: null, message, state: Number(maximum) < Number(minimum) ? 'not_met' : 'met' },
      ],
    }));
    const write = (name: string, value: string) =>
      fireEvent.change(main().getByRole('spinbutton', { name }), { target: { value } });
    write('Minimum', '3');
    write('Maximum', '1');
    await waitFor(() => {
      expect(asked(server)).toContainEqual({ minimum: 3, maximum: 1 });
    });
    await pause();
    expect(document.body).not.toHaveTextContent(message);

    await user.click(button('Run'));
    await waitFor(() => {
      expect(textsOf('alert')).toContain(message);
    });
    expect(launches(server)).toEqual([]);

    write('Maximum', '5');
    await waitFor(() => {
      expect(document.body).not.toHaveTextContent(message);
    });
    await user.click(button('Run'));
    expect(await launched(server, history)).toEqual({ minimum: 3, maximum: 5 });
  });

  it('says that a rule could not be worked out', async () => {
    const user = userEvent.setup();
    await openLive([NOTE], () => ({
      fields: [field('note')],
      rules: [{ page: null, message: 'Not this one.', state: 'failed' }],
    }));
    await user.click(button('Run'));

    await waitFor(() => {
      expect(textsOf('alert')).toContain(
        'A rule of the form could not be worked out, so it cannot be run.',
      );
    });
    expect(launches(server)).toEqual([]);
  });

  it('says at its field what the server refused', async () => {
    const user = userEvent.setup();
    const { history } = await openLive([ENVIRONMENT, REASON, NOTE], withReason);
    server.fail(ROUTES.run, refusedAt('WORKFLOW_INPUT_INVALID', '/inputs/note'));
    await user.type(textBox('Note'), 'one');
    await user.click(button('Run'));

    await waitFor(() => {
      expect(textBox('Note')).toBeInvalid();
    });
    expect(asked(server)).toContainEqual({ note: 'one' });
    expect(textBox('Note')).toHaveFocus();
    expect(textBox('Note')).toHaveValue('one');
    expect(history.location.pathname).toBe(WORKFLOW_PATH);
  });
});

describe('a form with pages', () => {
  const REGION = inputFixture('region', 'Region');
  const steps = [
    { title: 'Where', order: ['environment', 'region'] },
    { title: 'Why', order: ['reason'] },
  ];
  const pages = {
    inputs: [required(ENVIRONMENT), REGION, REASON],
    steps,
    launchText: 'Deploy it',
  };
  const heading = (name: string) => main().findByRole('heading', { name });
  const FIRST = 'Page 1 of 2: Where';
  const SECOND = 'Page 2 of 2: Why';

  it('goes to the next one and back, with the focus on its heading and what was written', async () => {
    const user = userEvent.setup();
    const { history } = await open(pages);
    await heading(FIRST);
    expect(reason()).not.toBeInTheDocument();
    expect(main().queryByRole('button', { name: 'Back' })).not.toBeInTheDocument();
    expect(main().queryByRole('button', { name: 'Deploy it' })).not.toBeInTheDocument();
    await user.selectOptions(environment(), 'test');
    await user.click(button('Next'));

    expect(await heading(SECOND)).toHaveFocus();
    expect(main().queryByRole('textbox', { name: 'Region' })).not.toBeInTheDocument();
    expect(main().queryByRole('button', { name: 'Next' })).not.toBeInTheDocument();
    await user.type(textBox('Reason'), 'a fix');
    await user.click(button('Back'));

    expect(await heading(FIRST)).toHaveFocus();
    expect(environment()).toHaveValue('test');
    await user.click(button('Next'));
    await heading(SECOND);
    expect(textBox('Reason')).toHaveValue('a fix');
    expect(launches(server)).toEqual([]);
    await user.click(button('Deploy it'));

    expect(await launched(server, history)).toEqual({ environment: 'test', reason: 'a fix' });
  });

  it('stops at a field of this page that is required, and not at one of the next', async () => {
    const user = userEvent.setup();
    await open({ ...pages, inputs: [required(ENVIRONMENT), REGION, required(REASON)] });
    await heading(FIRST);
    await user.click(button('Next'));

    await waitFor(() => {
      expect(environment()).toBeInvalid();
    });
    expect(environment()).toHaveFocus();
    expect(await heading(FIRST)).toBeVisible();

    await user.selectOptions(environment(), 'test');
    await user.click(button('Next'));
    expect(await heading(SECOND)).toBeVisible();
    expect(reason()).toBeValid();
  });

  it('stops at a rule of this page only', async () => {
    const user = userEvent.setup();
    const [ofFirst, ofSecond] = ['Only in Europe.', 'Say why.'];
    await open({ ...pages, isLive: true }, (inputs) => ({
      fields: ['environment', 'region', 'reason'].map((name) => field(name)),
      rules: [
        { page: 0, message: ofFirst, state: inputs['region'] === 'eu' ? 'met' : 'not_met' },
        { page: 1, message: ofSecond, state: 'not_met' },
      ],
    }));
    await heading(FIRST);
    await user.selectOptions(environment(), 'test');
    await user.click(button('Next'));
    await waitFor(() => {
      expect(textsOf('alert')).toContain(ofFirst);
    });
    expect(document.body).not.toHaveTextContent(ofSecond);
    expect(await heading(FIRST)).toBeVisible();

    await user.type(textBox('Region'), 'eu');
    await user.click(button('Next'));
    await heading(SECOND);
    expect(document.body).not.toHaveTextContent(ofSecond);
    await user.click(button('Deploy it'));

    await waitFor(() => {
      expect(textsOf('alert')).toContain(ofSecond);
    });
    expect(launches(server)).toEqual([]);
  });

  it('goes to the page of the field that the server refused', async () => {
    const user = userEvent.setup();
    await open(pages);
    await heading(FIRST);
    server.fail(ROUTES.run, refusedAt('WORKFLOW_INPUT_INVALID', '/inputs/environment'));
    await user.selectOptions(environment(), 'production');
    await user.click(button('Next'));
    await heading(SECOND);
    await user.click(button('Deploy it'));

    expect(await heading(FIRST)).toBeVisible();
    await waitFor(() => {
      expect(environment()).toHaveFocus();
    });
    expect(environment()).toBeInvalid();
    expect(environment()).toHaveValue('production');
  });

  it('says that there is nothing to fill in on a page', async () => {
    const user = userEvent.setup();
    await open({ ...pages, isLive: true }, () =>
      fieldsOnly(field('environment'), field('region'), field('reason', { visible: false })),
    );
    await heading(FIRST);
    await user.selectOptions(environment(), 'test');
    await user.click(button('Next'));

    await heading(SECOND);
    expect(main().getByText('There is nothing to fill in on this page.')).toBeVisible();
    expect(button('Deploy it')).toBeVisible();
  });
});

describe('a list with a filter', () => {
  const filterOf = (tier: unknown) => ({
    combinator: 'and',
    rules: [{ property: 'tier', operator: '=', value: tier }],
  });
  const SERVICE = inputFixture('service', 'The value', {
    reference: { type: 'entity', blueprint: 'service' },
    sort: { field: 'updatedAt', order: 'desc' },
  });
  const gold: FormOf = () =>
    fieldsOnly(field('service', { list: 'filtered', filter: filterOf('gold') }));

  it('sends the filter alone without a text, in the order of the input', async () => {
    const user = userEvent.setup();
    await openLive([SERVICE], gold);
    await user.click(openerOf('The value'));

    expect(await screen.findByRole('option', { name: /Billing API/ })).toBeVisible();
    expect(screen.getByRole('option', { name: /Checkout API/ })).toBeVisible();
    expect(screen.queryByRole('option', { name: /archive/ })).not.toBeInTheDocument();
    const [sent] = server.sentTo(ROUTES.searchServices);
    expect(sent).toMatchObject({ sort: 'updatedAt', order: 'desc' });
    expect(sent?.['query']).toEqual(filterOf('gold'));
    expect(server.callsTo(ROUTES.listServices)).toEqual([]);
  });

  it('sends it together with the text', async () => {
    const user = userEvent.setup();
    await openLive([SERVICE], gold);
    await user.click(openerOf('The value'));
    await user.type(await screen.findByRole('combobox'), 'bill');

    await waitFor(() => {
      expect(screen.queryByRole('option', { name: /Checkout API/ })).not.toBeInTheDocument();
      expect(screen.getByRole('option', { name: /Billing API/ })).toBeVisible();
    });
    expect(screen.queryByRole('option', { name: /archive/ })).not.toBeInTheDocument();
    const sent = server.sentTo(ROUTES.searchServices).at(-1);
    expect(sent).toMatchObject({ sort: 'updatedAt', order: 'desc' });
    expect(JSON.stringify(sent)).toContain('bill');
  });

  it('says that nothing can be chosen yet, and asks for no entity', async () => {
    const user = userEvent.setup();
    await openLive([SERVICE], () => fieldsOnly(field('service', { list: 'none' })));
    await user.click(openerOf('The value'));

    expect(
      await screen.findByText('Nothing can be chosen yet. Fill in the fields above first.'),
    ).toBeVisible();
    await pause();
    expect(server.callsTo(ROUTES.searchServices)).toEqual([]);
    expect(server.callsTo(ROUTES.listServices)).toEqual([]);
  });

  it('says what was chosen and is not in the list any more, each time that it changes', async () => {
    const user = userEvent.setup();
    const tier = inputFixture('tier', 'Tier', { definition: { enum: ['gold', 'silver'] } });
    await openLive([tier, SERVICE], (inputs) =>
      fieldsOnly(
        field('tier'),
        field('service', { list: 'filtered', filter: filterOf(inputs['tier'] ?? 'gold') }),
      ),
    );
    const chosenTier = () => main().getByRole('combobox', { name: 'Tier' });
    const text = 'This is not in the list any more: Checkout API';
    await user.click(openerOf('The value'));
    await chooseOption(user, 'Checkout API');
    await pause();
    expect(screen.getByRole('main')).not.toHaveTextContent(text);

    await user.selectOptions(chosenTier(), 'silver');
    await waitFor(() => {
      expect(screen.getByRole('main')).toHaveTextContent(text);
    });
    expect(openerOf('The value')).toHaveTextContent('Checkout API');

    await user.selectOptions(chosenTier(), 'gold');
    await waitFor(() => {
      expect(screen.getByRole('main')).not.toHaveTextContent(text);
    });
  });
});

describe('the button that launches', () => {
  it.each([
    ['with a form', [NOTE], {}],
    ['with no inputs', [], undefined],
  ])('asks before something dangerous starts, %s', async (_what, inputs, sent) => {
    const user = userEvent.setup();
    const { history } = await open({ variant: 'alert', inputs });
    await user.click(await findButton('Run'));
    await user.click((await findDanger()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(launches(server)).toEqual([]);

    await user.click(button('Run'));
    const again = await findDanger();
    expect(launches(server)).toEqual([]);
    await user.click(again.getByRole('button', { name: 'Run' }));

    expect(await launched(server, history)).toEqual(sent);
  });

  it('has the text of the trigger', async () => {
    const user = userEvent.setup();
    const { history } = await open({ inputs: [NOTE], launchText: 'Ship it' });
    await user.click(await findButton('Ship it'));

    expect(await launched(server, history)).toEqual({});
    expect(document.body).not.toHaveTextContent(/It is marked as dangerous/);
  });
});
