/**
 * The tab "Steps" of the editor of a workflow (008 tasks 3.4 and 4.1 to 4.6, design D1 and D3 to D5;
 * delta spec catalog-ui-core, "The canvas of a workflow"). What people do is in real controls beside
 * the canvas. The canvas is a picture for the mouse, so no test looks inside it: the end-to-end tests
 * do, and axe runs there too. `workflow-definition.test.tsx` has the tab "JSON".
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { button, findButton, main } from '../__fixtures__/integrations-ui.js';
import {
  NEW_PATH,
  ROUTES,
  WORKFLOW_PATH,
  createWorkflowsServer,
  refusedAt,
  workflowFixture,
} from '../__fixtures__/workflows-server.js';

type Json = Readonly<Record<string, unknown>>;

const node = (identifier: string, title: string, type: string, config: Json = {}) => ({
  identifier,
  title,
  config: { type, ...config },
});
const link = (sourceIdentifier: string, targetIdentifier: string, by: Json = {}) => ({
  sourceIdentifier,
  targetIdentifier,
  ...by,
});

const FORM = node('form', 'Form of the deploy', 'SELF_SERVE_TRIGGER', { published: true });
const NOTIFY = node('notify', 'Notify', 'WEBHOOK', { url: 'https://hooks.example.com/' });
const RECORD = node('record', 'Record', 'UPSERT_ENTITY', { blueprintIdentifier: 'service' });
const CHECK = node('check', 'Check', 'CONDITION', {
  outlets: [
    { identifier: 'yes', title: 'Yes', expression: 'true' },
    { identifier: 'no', title: 'No', expression: 'false' },
  ],
});
const APPROVAL = node('approval', 'Approval', 'INPUT', {
  userInputs: { buttons: [{ identifier: 'approve', label: 'Approve' }] },
  outlets: [{ evaluationMethod: 'button', identifier: 'approve', numOfResponders: 1 }],
  onTimeout: 'continue',
});

/** With fields that this version does not know, which no change may lose. */
const definitionOf = (nodes: readonly Json[], connections: readonly Json[] = []) => ({
  identifier: 'deploy',
  title: 'Deploy a service',
  later: { kept: [1, 2] },
  nodes,
  connections,
});
const SIMPLE = definitionOf([FORM, { ...NOTIFY, later: true }], [link('form', 'notify')]);
/** Not in the order of the run. */
const BRANCHED = definitionOf(
  [NOTIFY, RECORD, CHECK, FORM],
  [
    link('form', 'check'),
    link('check', 'notify', { sourceOutletIdentifier: 'yes' }),
    link('check', 'record', { fallback: true }),
  ],
);

let server: ReturnType<typeof createWorkflowsServer>;

async function open(definition: Json = SIMPLE) {
  server = createWorkflowsServer({ workflows: [workflowFixture({ definition })] });
  const app = await renderCatalogApp(WORKFLOW_PATH, server);
  await screen.findByRole('main');
  await main().findByRole('tablist', { name: 'How to see the definition' });
  return app;
}

async function openNew() {
  server = createWorkflowsServer({ workflows: [] });
  const app = await renderCatalogApp(NEW_PATH, server);
  await screen.findByRole('main');
  await main().findByRole('tablist', { name: 'How to see the definition' });
  return app;
}

const tab = (name: string): HTMLElement => main().getByRole('tab', { name });
const jsonArea = (): HTMLTextAreaElement =>
  main().getByRole('textbox', { name: 'Definition (JSON)' });
const stepList = (): HTMLElement => main().getByRole('list', { name: 'Steps of the workflow' });
const stepButton = (title: string): HTMLElement =>
  within(stepList()).getByRole('button', { name: title });
/** In the order of the list. */
const stepTitles = (): readonly (string | null)[] =>
  within(stepList())
    .getAllByRole('button')
    .map(({ textContent }) => textContent);

function stepItem(title: string): HTMLElement {
  const item = stepButton(title).closest('li');
  if (item === null) throw new Error(`No step is called ${title}`);
  return item;
}

const panelOf = (title: string): HTMLElement => main().getByRole('region', { name: title });
const field = (panel: HTMLElement, label: string): HTMLElement =>
  within(panel).getByLabelText(label);

async function openStep(user: UserEvent, title: string): Promise<HTMLElement> {
  await user.click(stepButton(title));
  return main().findByRole('region', { name: title });
}

/** Writes `text` instead of what `control` has, at once: an empty field in between is a change too. */
async function fill(user: UserEvent, control: HTMLElement, text: string): Promise<void> {
  if (text === '') {
    await user.clear(control);
    return;
  }
  await user.click(control);
  await user.keyboard('{Control>}a{/Control}');
  await user.paste(text);
}

async function addStep(user: UserEvent, item: string): Promise<void> {
  await user.click(button('Add a step'));
  await user.click(await screen.findByRole('menuitem', { name: item }));
}

/** What "Save" sends. */
async function saved(user: UserEvent): Promise<unknown> {
  const before = server.sentTo(ROUTES.update).length;
  await user.click(button('Save'));
  await waitFor(() => {
    expect(server.sentTo(ROUTES.update)).toHaveLength(before + 1);
  });
  return server.sentTo(ROUTES.update).at(-1)?.['definition'];
}

async function expectStatus(text: string): Promise<void> {
  await waitFor(() => {
    const texts = main()
      .getAllByRole('status')
      .map(({ textContent }) => textContent.trim());
    expect(texts).toContain(text);
  });
}

const optionsOf = (select: HTMLElement): readonly (string | null)[] =>
  within(select)
    .getAllByRole<HTMLOptionElement>('option')
    .filter(({ value }) => value !== '')
    .map(({ textContent }) => textContent);

beforeEach(() => {
  stubBrowser();
  window.sessionStorage.clear();
});

afterEach(() => {
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('one definition in two tabs', () => {
  it('starts in "Steps", and what is written in one tab is in the other', async () => {
    const user = userEvent.setup();
    await open();
    expect(tab('Steps')).toHaveAttribute('aria-selected', 'true');
    await fill(user, main().getByLabelText('Title of the workflow'), 'Deploy it');

    await user.click(tab('JSON'));
    const changed = { ...SIMPLE, title: 'Deploy it' };
    expect(JSON.parse(jsonArea().value)).toEqual(changed);

    const next = { ...changed, nodes: [FORM, RECORD], connections: [] };
    fireEvent.change(jsonArea(), { target: { value: JSON.stringify(next) } });
    await user.click(tab('Steps'));
    expect(stepTitles()).toEqual(['Form of the deploy', 'Record']);
    expect(await saved(user)).toEqual(next);
    await expectStatus('Saved.');
  });

  it('says that a JSON that is broken cannot be drawn, and goes back to it', async () => {
    const user = userEvent.setup();
    await open();
    await user.click(tab('JSON'));
    fireEvent.change(jsonArea(), { target: { value: '{ "nodes": oops' } });

    await user.click(tab('Steps'));
    expect(main().getByText('These steps cannot be drawn. Fix the JSON first.')).toBeVisible();
    expect(main().queryByRole('list', { name: 'Steps of the workflow' })).not.toBeInTheDocument();

    await user.click(button('Go to the JSON'));
    expect(tab('JSON')).toHaveAttribute('aria-selected', 'true');
    expect(jsonArea()).toHaveValue('{ "nodes": oops');
  });

  it('starts in "JSON" when the saved one cannot be drawn', async () => {
    await open({ identifier: 'deploy', title: 'Deploy a service', nodes: [{ identifier: 'x' }] });

    expect(tab('JSON')).toHaveAttribute('aria-selected', 'true');
    expect(jsonArea()).toBeVisible();
  });

  it('keeps the button and the open panel after a save, and sends the next version', async () => {
    const user = userEvent.setup();
    await open();
    const panel = await openStep(user, 'Notify');
    await fill(user, field(panel, 'Address'), 'https://one.example.com/');
    await saved(user);
    await expectStatus('Saved.');

    expect(button('Save')).toBeVisible();
    expect(field(panelOf('Notify'), 'Address')).toHaveValue('https://one.example.com/');
    await fill(user, field(panelOf('Notify'), 'Address'), 'https://two.example.com/');
    await saved(user);
    expect(server.sentTo(ROUTES.update).map((body) => body?.['expectedVersion'])).toEqual([3, 4]);
  });

  it('offers the saved version when somebody else changed it', async () => {
    const user = userEvent.setup();
    await open();
    await fill(user, main().getByLabelText('Title of the workflow'), 'Mine');
    server.changeDefinition(definitionOf([FORM, RECORD]));
    await saved(user);

    const load = await findButton('Load the saved version');
    expect(main().getByLabelText('Title of the workflow')).toHaveValue('Mine');
    await user.click(load);
    await waitFor(() => {
      expect(stepTitles()).toEqual(['Form of the deploy', 'Record']);
    });
    expect(main().getByLabelText('Title of the workflow')).toHaveValue('Deploy a service');
  });

  it('asks before leaving with a change', async () => {
    const user = userEvent.setup();
    await open();
    const service = await screen.findByRole('link', { name: 'Service' });
    await addStep(user, 'Condition');

    await user.click(service);

    expect(await screen.findByRole('dialog', { name: 'Leave without saving?' })).toBeVisible();
  });
});

describe('the fields of the workflow', () => {
  it('are its title and its description, and an empty one is deleted', async () => {
    const user = userEvent.setup();
    await open({ ...SIMPLE, description: 'Old' });
    expect(main().queryByLabelText('Identifier of the workflow')).not.toBeInTheDocument();
    const description = main().getByLabelText('Description of the workflow');
    expect(description).toHaveValue('Old');

    await fill(user, description, 'New');
    expect(await saved(user)).toEqual({ ...SIMPLE, description: 'New' });
    await expectStatus('Saved.');

    await fill(user, main().getByLabelText('Description of the workflow'), '');
    expect(await saved(user)).toEqual(SIMPLE);
  });
});

describe('the list of steps', () => {
  it('has each step in the order of the run, with its type and what follows', async () => {
    const user = userEvent.setup();
    await open(BRANCHED);

    const titles = stepTitles();
    expect(titles.slice(0, 2)).toEqual(['Form of the deploy', 'Check']);
    expect([...titles].sort()).toEqual(['Check', 'Form of the deploy', 'Notify', 'Record']);
    expect(stepItem('Form of the deploy')).toHaveTextContent('Then: Check');
    expect(stepItem('Check')).toHaveTextContent('Condition');
    expect(stepItem('Check')).toHaveTextContent('Then: Yes: Notify, None of them: Record');
    expect(stepItem('Notify')).toHaveTextContent('Send a request');
    expect(stepItem('Notify')).not.toHaveTextContent('Then:');

    expect(stepButton('Notify')).not.toHaveAttribute('aria-expanded', 'true');
    await openStep(user, 'Notify');
    expect(stepButton('Notify')).toHaveAttribute('aria-expanded', 'true');
  });

  it('names the ways of an approval', async () => {
    await open(
      definitionOf(
        [FORM, APPROVAL, NOTIFY, RECORD],
        [
          link('form', 'approval'),
          link('approval', 'notify', { sourceOutletIdentifier: 'approve' }),
          link('approval', 'record', { fallback: true }),
        ],
      ),
    );

    expect(stepItem('Approval')).toHaveTextContent(
      'Then: Approve: Notify, Nobody answered: Record',
    );
  });

  it('says that there are none', async () => {
    await open(definitionOf([]));

    expect(main().getByText('It has no steps yet.')).toBeVisible();
  });
});

describe('adding a step', () => {
  const STARTS = [
    ['Form', 'SELF_SERVE_TRIGGER'],
    ['Change in the catalog', 'EVENT_TRIGGER'],
    ['Schedule', 'SCHEDULE_TRIGGER'],
    ['Another workflow calls it', 'WORKFLOW_TRIGGER'],
    ['End of another workflow', 'WORKFLOW_RUN_CONCLUDED_TRIGGER'],
  ] as const;
  const DOES = [
    ['Send a request', 'WEBHOOK'],
    ['Write an entity', 'UPSERT_ENTITY'],
    ['Condition', 'CONDITION'],
    ['Ask people', 'INPUT'],
    ['Run another workflow', 'EXECUTE_WORKFLOW'],
  ] as const;

  it('offers every type in two groups', async () => {
    const user = userEvent.setup();
    await open();
    await user.click(button('Add a step'));

    const menu = within(await screen.findByRole('menu'));
    const itemsOf = (name: string) =>
      within(menu.getByRole('group', { name }))
        .getAllByRole('menuitem')
        .map(({ textContent }) => textContent);
    expect(itemsOf('How it starts')).toEqual(STARTS.map(([item]) => item));
    expect(itemsOf('What it does')).toEqual(DOES.map(([item]) => item));
  });

  it.each([...STARTS, ...DOES])(
    '"%s" opens its panel, with the focus on its title',
    async (item, type) => {
      const user = userEvent.setup();
      await open();
      await addStep(user, item);

      const panel = await main().findByRole('region', { name: item });
      await waitFor(() => {
        expect(field(panel, 'Title')).toHaveFocus();
      });
      expect(field(panel, 'Title')).toHaveValue(item);

      const sent = (await saved(user)) as typeof SIMPLE;
      expect(sent.nodes).toHaveLength(3);
      expect(sent.nodes[2]).toMatchObject({ title: item, config: { type } });
      // No panel was open, so it follows nothing.
      expect({ ...sent, nodes: sent.nodes.slice(0, 2) }).toEqual(SIMPLE);
    },
  );

  it.each([
    ['is connected after the step of the open panel', 'Notify', 'Write an entity', true],
    ['is not when it starts the workflow', 'Notify', 'Schedule', false],
    ['is not when that step has several ways', 'Check', 'Write an entity', false],
  ])('it %s', async (_what, opened, item, isConnected) => {
    const user = userEvent.setup();
    await open(BRANCHED);
    await openStep(user, opened);
    await addStep(user, item);
    await main().findByRole('region', { name: item });

    const sent = (await saved(user)) as typeof BRANCHED;
    const identifier = sent.nodes.at(-1)?.['identifier'];
    expect(sent.connections).toEqual([
      ...BRANCHED.connections,
      ...(isConnected ? [link('notify', String(identifier))] : []),
    ]);
  });

  it('is not possible with 50 steps', async () => {
    const steps = Array.from({ length: 49 }, (_, index) =>
      node(`step-${String(index)}`, `Step ${String(index)}`, 'WEBHOOK'),
    );
    await open(definitionOf([FORM, ...steps]));

    expect(button('Add a step')).toBeDisabled();
  });
});

describe('the panel of a step', () => {
  it('takes the focus to its heading when it is opened from the list', async () => {
    const user = userEvent.setup();
    await open();
    for (const title of ['Notify', 'Form of the deploy']) {
      const panel = await openStep(user, title);

      const heading = within(panel).getByRole('heading', { level: 3, name: title });
      await waitFor(() => {
        expect(heading).toHaveFocus();
      });
    }
  });

  it('has its title and says its identifier, which a new title does not change', async () => {
    const user = userEvent.setup();
    await open();
    const panel = await openStep(user, 'Notify');
    expect(panel).toHaveTextContent('In the expressions: notify');

    await fill(user, field(panel, 'Title'), 'Tell the team');

    expect(panelOf('Tell the team')).toHaveTextContent('In the expressions: notify');
    expect(stepButton('Tell the team')).toBeVisible();
    expect(await saved(user)).toEqual({
      ...SIMPLE,
      nodes: [FORM, { ...NOTIFY, later: true, title: 'Tell the team' }],
    });
  });

  it.each([
    [
      'the button "Close"',
      (user: UserEvent, panel: HTMLElement) =>
        user.click(within(panel).getByRole('button', { name: 'Close' })),
    ],
    [
      'Escape',
      async (user: UserEvent, panel: HTMLElement) => {
        await user.click(field(panel, 'Title'));
        await user.keyboard('{Escape}');
      },
    ],
  ])('is closed with %s, and the focus goes to the step in the list', async (_what, close) => {
    const user = userEvent.setup();
    await open();
    await close(user, await openStep(user, 'Notify'));

    await waitFor(() => {
      expect(stepButton('Notify')).toHaveFocus();
    });
    expect(main().queryByRole('region', { name: 'Notify' })).not.toBeInTheDocument();
  });

  it('deletes the step with its connections, and the focus goes to "Add a step"', async () => {
    const user = userEvent.setup();
    await open(BRANCHED);
    const panel = await openStep(user, 'Check');
    await user.click(within(panel).getByRole('button', { name: 'Delete the step' }));

    await expectStatus('Check was deleted.');
    await waitFor(() => {
      expect(button('Add a step')).toHaveFocus();
    });
    expect(main().queryByRole('region', { name: 'Check' })).not.toBeInTheDocument();
    expect(await saved(user)).toEqual({
      ...BRANCHED,
      nodes: [NOTIFY, RECORD, FORM],
      connections: [],
    });
  });

  it('says which steps used what the deleted one gave', async () => {
    const user = userEvent.setup();
    const uses = '{{ .outputs.notify.id }}';
    await open(
      definitionOf([
        FORM,
        NOTIFY,
        node('first', 'First', 'WEBHOOK', { url: uses }),
        node('second', 'Second', 'UPSERT_ENTITY', { mapping: { identifier: uses } }),
      ]),
    );
    const panel = await openStep(user, 'Notify');
    await user.click(within(panel).getByRole('button', { name: 'Delete the step' }));

    await expectStatus('Notify was deleted. These steps use what it gave: First, Second.');
  });

  it('has only the title of a type that the page does not know', async () => {
    const user = userEvent.setup();
    const later = node('later', 'Later', 'SOMETHING_NEW', { url: 'x' });
    await open(definitionOf([FORM, later]));
    const panel = await openStep(user, 'Later');

    expect(panel).toHaveTextContent('This step is only changed in the JSON.');
    expect(within(panel).getAllByRole('textbox')).toEqual([field(panel, 'Title')]);
    expect(within(panel).queryByLabelText('Address')).not.toBeInTheDocument();
    await fill(user, field(panel, 'Title'), 'Much later');
    expect(await saved(user)).toEqual(definitionOf([FORM, { ...later, title: 'Much later' }]));
  });
});

describe('the fields of a step', () => {
  type Kind = 'text' | 'json' | 'number' | 'select' | 'check';
  /** Its type, the label, what is written or chosen, where it goes and, of a select, its value. */
  type Row = readonly [string, string, Kind, unknown, readonly string[], unknown?];

  const JSON_VALUE = { name: '{{ .outputs.trigger.name }}', more: [1, { deep: true }] };
  const ends = (type: string): readonly Row[] => [
    [type, 'When it fails', 'select', 'The run goes on', ['config', 'onFailure'], 'continue'],
    [type, 'What it gives (JSON)', 'json', JSON_VALUE, ['variables']],
  ];

  const ROWS: readonly Row[] = [
    ...[
      'SELF_SERVE_TRIGGER',
      'EVENT_TRIGGER',
      'SCHEDULE_TRIGGER',
      'WORKFLOW_TRIGGER',
      'WORKFLOW_RUN_CONCLUDED_TRIGGER',
    ].map((type): Row => [type, 'Published', 'check', false, ['config', 'published']]),
    [
      'SELF_SERVE_TRIGGER',
      'Who can start it (JSON)',
      'json',
      JSON_VALUE,
      ['config', 'permissions'],
    ],
    ...(
      [
        ['An entity is created', 'ENTITY_CREATED'],
        ['An entity changes', 'ENTITY_UPDATED'],
        ['An entity is deleted', 'ENTITY_DELETED'],
        ['Any of them', 'ANY_ENTITY_CHANGE'],
        ['A timer ends', 'TIMER_PROPERTY_EXPIRED'],
      ] as const
    ).map(([said, value]): Row => [
      'EVENT_TRIGGER',
      'What happens',
      'select',
      said,
      ['config', 'event', 'type'],
      value,
    ]),
    ['EVENT_TRIGGER', 'Blueprint', 'text', 'service', ['config', 'event', 'blueprintIdentifier']],
    ['EVENT_TRIGGER', 'Only when (JSON)', 'json', JSON_VALUE, ['config', 'condition']],
    ['SCHEDULE_TRIGGER', 'When (cron, UTC)', 'text', '0 3 * * *', ['config', 'cron']],
    ['WORKFLOW_TRIGGER', 'What it gives (JSON)', 'json', JSON_VALUE, ['config', 'output']],
    [
      'WORKFLOW_RUN_CONCLUDED_TRIGGER',
      'Workflow',
      'text',
      'build',
      ['config', 'workflowIdentifier'],
    ],
    ['WORKFLOW_RUN_CONCLUDED_TRIGGER', 'Results (JSON)', 'json', ['failed'], ['config', 'results']],
    ['WEBHOOK', 'Address', 'text', 'https://{{ .x }}.example.com', ['config', 'url']],
    ['WEBHOOK', 'Method', 'select', 'PUT', ['config', 'method'], 'PUT'],
    ['WEBHOOK', 'Headers (JSON)', 'json', JSON_VALUE, ['config', 'headers']],
    ['WEBHOOK', 'Body (JSON)', 'json', JSON_VALUE, ['config', 'body']],
    ['WEBHOOK', 'Its answer is the result', 'check', false, ['config', 'synchronized']],
    ['WEBHOOK', 'Links (JSON)', 'json', JSON_VALUE, ['config', 'links']],
    [
      'WEBHOOK',
      'Keep more of the answer to look for a problem',
      'check',
      true,
      ['config', 'verbose'],
    ],
    ...ends('WEBHOOK'),
    ['UPSERT_ENTITY', 'Blueprint', 'text', 'service', ['config', 'blueprintIdentifier']],
    ['UPSERT_ENTITY', 'What it writes (JSON)', 'json', JSON_VALUE, ['config', 'mapping']],
    ...ends('UPSERT_ENTITY'),
    ['CONDITION', 'Ways (JSON)', 'json', [{ identifier: 'a' }], ['config', 'outlets']],
    ['INPUT', 'Question', 'text', 'Does it go?\nSay why.', ['config', 'description']],
    ['INPUT', 'Buttons and inputs (JSON)', 'json', JSON_VALUE, ['config', 'userInputs']],
    ['INPUT', 'Ways (JSON)', 'json', [{ identifier: 'a' }], ['config', 'outlets']],
    ['INPUT', 'Who can answer (JSON)', 'json', JSON_VALUE, ['config', 'responders']],
    ['INPUT', 'Minutes to wait', 'number', 90, ['config', 'timeoutMinutes']],
    [
      'INPUT',
      'When the time ends',
      'select',
      'The run goes on',
      ['config', 'onTimeout'],
      'continue',
    ],
    ['INPUT', 'Also who started it', 'check', true, ['config', 'allowLauncher']],
    ['EXECUTE_WORKFLOW', 'Workflow', 'text', 'build', ['config', 'workflowIdentifier']],
    ['EXECUTE_WORKFLOW', 'Its start', 'text', 'called', ['config', 'triggerIdentifier']],
    ['EXECUTE_WORKFLOW', 'Inputs (JSON)', 'json', JSON_VALUE, ['config', 'input']],
    ['EXECUTE_WORKFLOW', 'Wait for its end', 'check', false, ['config', 'wait']],
    ['EXECUTE_WORKFLOW', 'Minutes to wait', 'number', 90, ['config', 'timeoutMinutes']],
    ...ends('EXECUTE_WORKFLOW'),
  ];

  /** `object` with `value` at `path`. */
  function withAt(object: Json, [name = '', ...rest]: readonly string[], value: unknown): Json {
    const inner = (object[name] ?? {}) as Json;
    return { ...object, [name]: rest.length === 0 ? value : withAt(inner, rest, value) };
  }

  const stepOf = (type: string, config: Json = {}): Json => ({
    ...node('step', 'The step', type, { later: { kept: true }, ...config }),
    later: 1,
  });

  async function openPanel(user: UserEvent, step: Json): Promise<HTMLElement> {
    await open(definitionOf([NOTIFY, step]));
    return openStep(user, 'The step');
  }

  const CASES = ROWS.map(([type, label, kind, value, path, chosen]) => ({
    ...{ type, label, kind, value, path },
    /** What the definition has. */
    written: chosen ?? value,
  }));

  it.each(CASES)('$type: "$label", $kind, writes only $path', async (one) => {
    const { type, label, kind, value, path, written } = one;
    const user = userEvent.setup();
    const step = stepOf(type);
    const control = field(await openPanel(user, step), label);

    if (kind === 'check') {
      expect((control as HTMLInputElement).checked).toBe(value === false);
      await user.click(control);
    } else if (kind === 'select') await user.selectOptions(control, String(value));
    else await fill(user, control, kind === 'json' ? JSON.stringify(value) : String(value));

    expect(await saved(user)).toEqual(definitionOf([NOTIFY, withAt(step, path, written)]));
  });

  it.each(CASES.filter(({ kind }) => kind !== 'check' && kind !== 'select'))(
    '$type: "$label", $kind, shows what there is, and is deleted when it is empty',
    async ({ type, label, kind, value, path }) => {
      const user = userEvent.setup();
      const control = field(await openPanel(user, withAt(stepOf(type), path, value)), label);
      const shown = (control as HTMLInputElement).value;
      expect(kind === 'text' ? shown : JSON.parse(shown)).toEqual(value);

      await fill(user, control, '');

      const sent = (await saved(user)) as ReturnType<typeof definitionOf>;
      const parent = path
        .slice(0, -1)
        .reduce<Json>((at, name) => (at[name] ?? {}) as Json, sent.nodes[1] ?? {});
      expect(parent).not.toHaveProperty(path.at(-1) ?? '');
      expect(sent.nodes[1]).toMatchObject({ later: 1, config: { type, later: { kept: true } } });
    },
  );

  it.each(['SELF_SERVE_TRIGGER', 'WORKFLOW_TRIGGER'])(
    '%s shows a form that cannot be drawn as JSON',
    async (type) => {
      const user = userEvent.setup();
      const userInputs = { properties: ['one'], later: 1 };
      const panel = await openPanel(user, stepOf(type, { userInputs }));
      const control = field(panel, 'Inputs (JSON)');
      expect(JSON.parse((control as HTMLTextAreaElement).value)).toEqual(userInputs);
      expect(
        within(panel).queryByRole('list', { name: 'Fields of the form' }),
      ).not.toBeInTheDocument();

      const next = { properties: ['one', 'two'], later: 2 };
      await fill(user, control, JSON.stringify(next));
      expect(await saved(user)).toEqual(definitionOf([NOTIFY, stepOf(type, { userInputs: next })]));
    },
  );

  it.each([
    ['WEBHOOK', { Method: 'POST', 'When it fails': 'The run ends' }],
    ['UPSERT_ENTITY', { 'When it fails': 'The run ends' }],
    ['INPUT', { 'When the time ends': 'The run fails' }],
    ['EXECUTE_WORKFLOW', { 'When it fails': 'The run ends' }],
  ])('%s shows what the server does when nothing is written', async (type, defaults) => {
    const user = userEvent.setup();
    const panel = await openPanel(user, stepOf(type));

    for (const [label, said] of Object.entries(defaults)) {
      expect(field(panel, label)).toHaveDisplayValue(said);
    }
  });

  describe('the event of a timer (060 D3)', () => {
    const LABEL = 'Property (optional)';
    const eventOf = (event: Json) => stepOf('EVENT_TRIGGER', { event });
    const TIMER = { type: 'TIMER_PROPERTY_EXPIRED', blueprintIdentifier: 'access' };

    it('asks which property, and it can be left empty', async () => {
      const user = userEvent.setup();
      const panel = await openPanel(user, eventOf(TIMER));
      expect(field(panel, 'What happens')).toHaveDisplayValue('A timer ends');
      expect(field(panel, LABEL)).toHaveValue('');

      await fill(user, field(panel, LABEL), 'expiresAt');
      const written = eventOf({ ...TIMER, propertyIdentifier: 'expiresAt' });
      expect(await saved(user)).toEqual(definitionOf([NOTIFY, written]));

      await fill(user, field(panel, LABEL), '');
      expect(await saved(user)).toEqual(definitionOf([NOTIFY, eventOf(TIMER)]));
    });

    it('takes the property out with another event, which does not ask for it', async () => {
      const user = userEvent.setup();
      const step = eventOf({ ...TIMER, propertyIdentifier: 'expiresAt' });
      const panel = await openPanel(user, step);
      expect(field(panel, LABEL)).toHaveValue('expiresAt');

      await user.selectOptions(field(panel, 'What happens'), 'An entity is created');
      expect(within(panel).queryByLabelText(LABEL)).not.toBeInTheDocument();
      expect(await saved(user)).toEqual(
        definitionOf([NOTIFY, eventOf({ ...TIMER, type: 'ENTITY_CREATED' })]),
      );
    });

    it('is said in Spanish', async () => {
      window.localStorage.setItem('tayzu.locale', 'es');
      const user = userEvent.setup();
      server = createWorkflowsServer({
        workflows: [workflowFixture({ definition: definitionOf([NOTIFY, eventOf(TIMER)]) })],
      });
      await renderCatalogApp(WORKFLOW_PATH, server);
      await user.click(await screen.findByRole('button', { name: 'The step' }));
      const panel = await main().findByRole('region', { name: 'The step' });

      expect(within(panel).getByDisplayValue('Termina un temporizador')).toBeVisible();
      expect(field(panel, 'Propiedad (opcional)')).toHaveValue('');
    });
  });

  describe('the event of the deadline of a rule (057 D3)', () => {
    const LABEL = 'Date (optional)';
    const eventOf = (event: Json) => stepOf('EVENT_TRIGGER', { event });
    const OF_RULES = { type: 'TIMER_PROPERTY_EXPIRED', blueprintIdentifier: '_rule_result' };
    const savedWith = (event: Json) => definitionOf([NOTIFY, eventOf(event)]);

    it('asks which date, and with none it is either of them', async () => {
      const user = userEvent.setup();
      const panel = await openPanel(user, eventOf(OF_RULES));
      const date = (): HTMLElement => within(panel).getByRole('combobox', { name: LABEL });
      expect(date()).toHaveValue('');
      expect(date()).toHaveDisplayValue('Any of the two');
      expect(optionsOf(date())).toEqual(['It is late', 'A reminder']);
      expect(within(panel).queryByLabelText('Property (optional)')).not.toBeInTheDocument();

      await user.selectOptions(date(), 'It is late');
      expect(await saved(user)).toEqual(savedWith({ ...OF_RULES, propertyIdentifier: 'due_date' }));

      await user.selectOptions(date(), 'A reminder');
      expect(await saved(user)).toEqual(
        savedWith({ ...OF_RULES, propertyIdentifier: 'reminder_date' }),
      );

      await user.selectOptions(date(), '');
      expect(await saved(user)).toEqual(savedWith(OF_RULES));
    });

    it('is a text for the timer of another blueprint, and a choice once it is of the rules', async () => {
      const user = userEvent.setup();
      const panel = await openPanel(user, eventOf({ ...OF_RULES, blueprintIdentifier: 'access' }));
      expect(within(panel).getByRole('textbox', { name: 'Property (optional)' })).toHaveValue('');
      expect(within(panel).queryByLabelText(LABEL)).not.toBeInTheDocument();

      await fill(user, field(panel, 'Blueprint'), '_rule_result');
      expect(within(panel).getByRole('combobox', { name: LABEL })).toBeVisible();
      expect(within(panel).queryByLabelText('Property (optional)')).not.toBeInTheDocument();
    });

    it('takes the date out with another event', async () => {
      const user = userEvent.setup();
      const panel = await openPanel(
        user,
        eventOf({ ...OF_RULES, propertyIdentifier: 'reminder_date' }),
      );
      expect(field(panel, LABEL)).toHaveDisplayValue('A reminder');

      await user.selectOptions(field(panel, 'What happens'), 'An entity changes');
      expect(within(panel).queryByLabelText(LABEL)).not.toBeInTheDocument();
      expect(await saved(user)).toEqual(savedWith({ ...OF_RULES, type: 'ENTITY_UPDATED' }));
    });

    it('is said in Spanish', async () => {
      window.localStorage.setItem('tayzu.locale', 'es');
      const user = userEvent.setup();
      server = createWorkflowsServer({
        workflows: [workflowFixture({ definition: savedWith(OF_RULES) })],
      });
      await renderCatalogApp(WORKFLOW_PATH, server);
      await user.click(await screen.findByRole('button', { name: 'The step' }));
      const panel = await main().findByRole('region', { name: 'The step' });

      expect(optionsOf(field(panel, 'Fecha (opcional)'))).toEqual([
        'Está atrasada',
        'Un recordatorio',
      ]);
    });
  });

  it('asks how long to wait for a report only when the answer is not the result', async () => {
    const user = userEvent.setup();
    const step = stepOf('WEBHOOK');
    const panel = await openPanel(user, step);
    for (const label of ['Minutes to wait', 'When the time ends']) {
      expect(within(panel).queryByLabelText(label)).not.toBeInTheDocument();
    }

    await user.click(field(panel, 'Its answer is the result'));
    expect(field(panel, 'When the time ends')).toHaveDisplayValue('The run fails');
    await fill(user, field(panel, 'Minutes to wait'), '15');
    await user.selectOptions(field(panel, 'When the time ends'), 'The run goes on');

    const config = { synchronized: false, timeoutMinutes: 15, onTimeout: 'continue' };
    expect(await saved(user)).toEqual(definitionOf([NOTIFY, stepOf('WEBHOOK', config)]));
  });

  it('asks how long to wait for another workflow only when it waits', async () => {
    const user = userEvent.setup();
    const panel = await openPanel(user, stepOf('EXECUTE_WORKFLOW', { wait: false }));

    for (const label of ['Minutes to wait', 'When it fails']) {
      expect(within(panel).queryByLabelText(label)).not.toBeInTheDocument();
    }
    await user.click(field(panel, 'Wait for its end'));
    for (const label of ['Minutes to wait', 'When it fails']) {
      expect(field(panel, label)).toBeVisible();
    }
  });

  it('shows a value of another kind as JSON, with the same label', async () => {
    const user = userEvent.setup();
    const step = stepOf('WEBHOOK', { url: { from: 'somewhere' } });
    const control = field(await openPanel(user, step), 'Address');
    expect(JSON.parse((control as HTMLTextAreaElement).value)).toEqual({ from: 'somewhere' });

    await fill(user, control, '{ "from": "elsewhere" }');

    expect(await saved(user)).toEqual(
      definitionOf([NOTIFY, stepOf('WEBHOOK', { url: { from: 'elsewhere' } })]),
    );
  });

  it.each([
    [
      'what is not JSON',
      'Body (JSON)',
      '{\n  "note": oops\n}',
      'Line 2: this is not valid JSON.',
      { body: { note: 'good' } },
    ],
    [
      'a number that is not a whole one',
      'Minutes to wait',
      '1.5',
      'Write a whole number.',
      { timeoutMinutes: 15 },
    ],
  ])('says %s, keeps it, and sends nothing', async (_what, label, bad, said, good) => {
    const user = userEvent.setup();
    const step = stepOf('WEBHOOK', { synchronized: false, ...good });
    const panel = await openPanel(user, step);
    await fill(user, field(panel, label), bad);

    expect(field(panel, label)).toBeInvalid();
    expect(field(panel, label)).toHaveAccessibleDescription(expect.stringContaining(said));

    // Its panel is closed, and that of another step is open.
    await user.click(within(panel).getByRole('button', { name: 'Close' }));
    await openStep(user, 'Notify');
    await user.click(button('Save'));
    const opened = await main().findByRole('region', { name: 'The step' });
    await waitFor(() => {
      expect(field(opened, label)).toHaveFocus();
    });
    expect(field(opened, label)).toHaveValue(bad);
    expect(field(opened, label)).toBeInvalid();
    expect(server.sentTo(ROUTES.update)).toEqual([]);

    // The definition has the last good value.
    await user.click(tab('JSON'));
    expect(JSON.parse(jsonArea().value)).toEqual(definitionOf([NOTIFY, step]));
  });

  it('sends it when it is right again', async () => {
    const user = userEvent.setup();
    const panel = await openPanel(user, stepOf('WEBHOOK'));
    await fill(user, field(panel, 'Body (JSON)'), '{ oops');
    await fill(user, field(panel, 'Body (JSON)'), '{ "note": 1 }');

    expect(field(panel, 'Body (JSON)')).toBeValid();
    expect(await saved(user)).toEqual(
      definitionOf([NOTIFY, stepOf('WEBHOOK', { body: { note: 1 } })]),
    );
  });
});

describe('what comes next', () => {
  const nextOf = (panel: HTMLElement): readonly HTMLElement[] =>
    within(within(panel).getByRole('list', { name: 'What comes next' })).getAllByRole('listitem');

  it('is connected with no dragging, and only with what can follow', async () => {
    const user = userEvent.setup();
    const chain = definitionOf([FORM, NOTIFY, RECORD, CHECK], [link('form', 'notify')]);
    await open({ ...chain, connections: [link('form', 'notify'), link('notify', 'record')] });
    const panel = await openStep(user, 'Record');

    expect(within(panel).queryByLabelText('Which way')).not.toBeInTheDocument();
    // Not itself, not what starts it, and not what leads to it.
    expect(optionsOf(field(panel, 'Next step'))).toEqual(['Check']);
    const connect = within(panel).getByRole('button', { name: 'Connect' });
    expect(connect).toBeDisabled();

    await user.selectOptions(field(panel, 'Next step'), 'Check');
    await user.click(connect);

    expect(nextOf(panel)).toHaveLength(1);
    expect(nextOf(panel)[0]).toHaveTextContent('Check');
    // Nothing else can follow.
    expect(within(panel).queryByLabelText('Next step')).not.toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: 'Connect' })).not.toBeInTheDocument();
    expect(await saved(user)).toEqual({
      ...chain,
      connections: [link('form', 'notify'), link('notify', 'record'), link('record', 'check')],
    });
  });

  it.each([
    ['Check', CHECK, 'No', { sourceOutletIdentifier: 'no' }],
    ['Check', CHECK, 'None of them', { fallback: true }],
    ['Approval', APPROVAL, 'Approve', { sourceOutletIdentifier: 'approve' }],
    ['Approval', APPROVAL, 'Nobody answered', { fallback: true }],
  ])('of "%s" says which way first', async (title, step, way, by) => {
    const user = userEvent.setup();
    const start = definitionOf([FORM, step, NOTIFY]);
    await open(start);
    const panel = await openStep(user, title);
    await user.selectOptions(field(panel, 'Which way'), way);
    await user.selectOptions(field(panel, 'Next step'), 'Notify');
    await user.click(within(panel).getByRole('button', { name: 'Connect' }));

    expect(nextOf(panel)[0]).toHaveTextContent(`${way}: Notify`);
    const connections = [link(step.identifier, 'notify', by)];
    expect(await saved(user)).toEqual({ ...start, connections });
  });

  it.each([
    ['Form of the deploy', 'Disconnect Check', 0],
    ['Check', 'Disconnect Notify, Yes', 1],
    ['Check', 'Disconnect Record, None of them', 2],
  ])('of "%s" has the button "%s"', async (title, name, index) => {
    const user = userEvent.setup();
    await open(BRANCHED);
    const panel = await openStep(user, title);
    const disconnect = within(panel).getByRole('button', { name });
    expect(disconnect.textContent).toBe('Disconnect');
    await user.click(disconnect);

    expect(within(panel).queryByRole('button', { name })).not.toBeInTheDocument();
    expect(await saved(user)).toEqual({
      ...BRANCHED,
      connections: BRANCHED.connections.filter((_, at) => at !== index),
    });
  });
});

describe('undo and redo', () => {
  it('have nothing to do at first, and take back and give again a change', async () => {
    const user = userEvent.setup();
    await open();
    expect(button('Undo')).toBeDisabled();
    expect(button('Redo')).toBeDisabled();
    const panel = await openStep(user, 'Notify');
    await user.click(within(panel).getByRole('button', { name: 'Delete the step' }));
    expect(stepTitles()).toEqual(['Form of the deploy']);

    await user.click(button('Undo'));
    expect(stepTitles()).toEqual(['Form of the deploy', 'Notify']);
    expect(button('Undo')).toBeDisabled();

    await user.click(button('Redo'));
    expect(stepTitles()).toEqual(['Form of the deploy']);
    expect(button('Redo')).toBeDisabled();

    await user.click(button('Undo'));
    expect(await saved(user)).toEqual(SIMPLE);
  });

  it('keep the focus on one that can be pressed', async () => {
    const user = userEvent.setup();
    await open();
    const panel = await openStep(user, 'Notify');
    await user.type(field(panel, 'Title'), ' them');
    await user.type(field(panel, 'Address'), 'now');

    await user.click(button('Undo'));
    expect(button('Undo')).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(button('Undo')).toBeDisabled();
    expect(button('Redo')).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(button('Redo')).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(button('Redo')).toBeDisabled();
    expect(button('Undo')).toHaveFocus();
  });

  it('take what was typed in one field as one change', async () => {
    const user = userEvent.setup();
    await open();
    const panel = await openStep(user, 'Notify');
    await user.type(field(panel, 'Title'), ' them');
    await user.type(field(panel, 'Address'), 'now');

    await user.click(button('Undo'));
    expect(field(panelOf('Notify them'), 'Address')).toHaveValue('https://hooks.example.com/');
    await user.click(button('Undo'));
    expect(field(panelOf('Notify'), 'Title')).toHaveValue('Notify');
    expect(button('Undo')).toBeDisabled();
  });

  it.each([
    ['{Control>}z{/Control}', '{Control>}{Shift>}z{/Shift}{/Control}'],
    ['{Control>}z{/Control}', '{Control>}y{/Control}'],
    ['{Meta>}z{/Meta}', '{Meta>}{Shift>}z{/Shift}{/Meta}'],
  ])('are also %s and %s', async (undo, redo) => {
    const user = userEvent.setup();
    await open();
    const panel = await openStep(user, 'Form of the deploy');
    await user.type(field(panel, 'Title'), ' now');
    await user.click(within(panel).getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(stepButton('Form of the deploy now')).toHaveFocus();
    });

    await user.keyboard(undo);
    expect(stepTitles()).toEqual(['Form of the deploy', 'Notify']);
    await user.click(stepButton('Notify'));
    await user.keyboard(redo);
    expect(stepTitles()).toEqual(['Form of the deploy now', 'Notify']);
  });

  it.each(['Title', 'Method', 'Body (JSON)'])(
    'leave the keys alone when the focus is in "%s"',
    async (label) => {
      const user = userEvent.setup();
      await open();
      await addStep(user, 'Send a request');
      const panel = await main().findByRole('region', { name: 'Send a request' });
      field(panel, label).focus();

      await user.keyboard('{Control>}z{/Control}');

      expect(stepButton('Send a request')).toBeVisible();
      expect(button('Undo')).toBeEnabled();
    },
  );
});

describe('what the server refuses', () => {
  const DEEP = definitionOf(
    [FORM, { ...NOTIFY, config: { ...NOTIFY.config, body: { note: { deep: 1 } } } }],
    [link('form', 'notify')],
  );

  /** Changes something, and sends it. */
  async function refuse(user: UserEvent, ...paths: readonly string[]): Promise<void> {
    await open(DEEP);
    server.fail(ROUTES.update, refusedAt('CATALOG_VALIDATION_FAILED', ...paths));
    await fill(user, main().getByLabelText('Title of the workflow'), 'Deploy it');
    await saved(user);
  }

  it.each([
    ['/definition/nodes/1/config/url', 'Address'],
    // It is missing in the definition.
    ['/definition/nodes/1/config/method', 'Method'],
    ['/definition/nodes/1/config/body/note/deep', 'Body (JSON)'],
    ['/definition/nodes/1/variables/link', 'What it gives (JSON)'],
    ['/definition/nodes/1/title', 'Title'],
  ])('at %s is an error of "%s", with the focus, until a change', async (path, label) => {
    const user = userEvent.setup();
    await refuse(user, path);

    const panel = await main().findByRole('region', { name: 'Notify' });
    await waitFor(() => {
      expect(field(panel, label)).toHaveFocus();
    });
    expect(field(panel, label)).toBeInvalid();
    expect(field(panel, label)).toHaveAccessibleDescription(
      expect.stringContaining('This is not accepted.'),
    );
    expect(stepItem('Notify')).toHaveTextContent('Has an error');
    expect(stepItem('Form of the deploy')).not.toHaveTextContent('Has an error');

    await fill(user, field(panel, 'Address'), 'https://other.example.com/');
    expect(field(panel, label)).toBeValid();
    expect(stepItem('Notify')).not.toHaveTextContent('Has an error');
  });

  it.each([
    ['/definition/nodes/1/config/later', 'Notify', 'This step is not accepted.'],
    ['/definition/nodes/1', 'Notify', 'This step is not accepted.'],
    [
      '/definition/connections/0/targetIdentifier',
      'Form of the deploy',
      'A connection of this step is not accepted.',
    ],
  ])('at %s is an alert in the panel of "%s"', async (path, title, said) => {
    const user = userEvent.setup();
    await refuse(user, path);

    const panel = await main().findByRole('region', { name: title });
    expect(within(panel).getByRole('alert')).toHaveTextContent(said);
  });

  it.each([
    ['the whole definition', ['/definition']],
    ['another path', ['/definition/later']],
  ])('at %s is an alert that is not of a step', async (_what, paths) => {
    const user = userEvent.setup();
    await refuse(user, ...paths);

    expect(await main().findByRole('alert')).toHaveTextContent('The definition is not accepted.');
    expect(main().getByLabelText('Title of the workflow')).toHaveValue('Deploy it');
  });

  it('with no path is a failure as any other, and nothing is lost', async () => {
    const user = userEvent.setup();
    await refuse(user);

    expect(await main().findByRole('alert')).toHaveTextContent(
      'The definition could not be saved. Try again later.',
    );
    expect(main().getByLabelText('Title of the workflow')).toHaveValue('Deploy it');
    expect(button('Save')).toBeEnabled();
  });
});

describe('a new workflow', () => {
  it('starts with a form, and is created with what its fields say', async () => {
    const user = userEvent.setup();
    const { history } = await openNew();
    expect(main().getByLabelText('Title of the workflow')).toHaveValue('New workflow');
    expect(main().getByLabelText('Identifier of the workflow')).toHaveValue('new-workflow');
    expect(stepTitles()).toEqual(['Form']);

    await fill(user, main().getByLabelText('Title of the workflow'), 'Deploy');
    await fill(user, main().getByLabelText('Identifier of the workflow'), 'deploy-it');
    await fill(user, main().getByLabelText('Description of the workflow'), 'It deploys.');
    await user.click(button('Create'));

    await waitFor(() => {
      expect(history.location.pathname).toBe('/workflows/deploy-it');
    });
    const { definition } = server.sentTo(ROUTES.create).at(-1) as {
      readonly definition: { readonly nodes: readonly Json[]; readonly connections?: unknown };
    };
    expect(definition).toMatchObject({
      identifier: 'deploy-it',
      title: 'Deploy',
      description: 'It deploys.',
      nodes: [{ identifier: 'form', config: { type: 'SELF_SERVE_TRIGGER' } }],
    });
    expect(definition.nodes).toHaveLength(1);
    expect(definition.connections ?? []).toEqual([]);
  });

  it('can be written with only the keyboard', async () => {
    const user = userEvent.setup();
    const { history } = await openNew();
    const tabTo = async (find: () => HTMLElement): Promise<void> => {
      for (let count = 0; count < 100 && document.activeElement !== find(); count += 1) {
        await user.tab();
      }
      expect(find()).toHaveFocus();
    };
    const selectAll = '{Control>}a{/Control}';

    await tabTo(() => main().getByLabelText('Title of the workflow'));
    await user.keyboard(`${selectAll}Deploy`);
    await tabTo(() => stepButton('Form'));
    await user.keyboard('{Enter}');
    await main().findByRole('region', { name: 'Form' });

    await tabTo(() => button('Add a step'));
    await user.keyboard('{Enter}');
    const item = await screen.findByRole('menuitem', { name: 'Send a request' });
    for (let count = 0; count < 10 && document.activeElement !== item; count += 1) {
      await user.keyboard('{ArrowDown}');
    }
    await user.keyboard('{Enter}');
    const panel = await main().findByRole('region', { name: 'Send a request' });
    await waitFor(() => {
      expect(field(panel, 'Title')).toHaveFocus();
    });
    await user.keyboard(`${selectAll}Notify`);
    await tabTo(() => field(panelOf('Notify'), 'Address'));
    await user.keyboard('https://hooks.example.com/');
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(stepButton('Notify')).toHaveFocus();
    });
    await tabTo(() => button('Create'));
    await user.keyboard('{Enter}');

    await waitFor(() => {
      expect(history.location.pathname).toBe('/workflows/new-workflow');
    });
    const sent = server.sentTo(ROUTES.create).at(-1)?.['definition'] as typeof SIMPLE;
    expect(sent).toMatchObject({
      title: 'Deploy',
      nodes: [
        { identifier: 'form' },
        { title: 'Notify', config: { type: 'WEBHOOK', url: 'https://hooks.example.com/' } },
      ],
    });
    expect(sent.connections).toEqual([link('form', String(sent.nodes[1]?.['identifier']))]);
  });
});
