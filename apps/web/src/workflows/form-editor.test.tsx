/**
 * The fields of a form in the editor (010 tasks 6.1 to 6.4, design D2, D3, D6 and D9; delta spec
 * catalog-ui-core, "Only the keyboard"). What a person sees in the panel of a step, and what is
 * saved. What the panel does not know stays as it was, so almost everything here has a `later`.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { button, main } from '../__fixtures__/integrations-ui.js';
import { NOTE, REASON, asked, launches, required } from '../__fixtures__/workflow-forms.js';
import {
  NEW_PATH,
  ROUTES,
  WORKFLOW_PATH,
  createWorkflowsServer,
  formFieldFixture,
  refusedAt,
  triggerFixture,
  workflowFixture,
  type FormAnswer,
  type TriggerFixture,
} from '../__fixtures__/workflows-server.js';

type Json = Readonly<Record<string, unknown>>;

const jq = (jqQuery: string) => ({ jqQuery });
const rule = (constraint: string, message: string) => ({ constraint, message, later: 1 });

const ENVIRONMENT_FIELD = { type: 'string', title: 'Environment', later: 1 };
const REASON_FIELD = { type: 'string', title: 'Reason', later: { kept: true } };
const SERVICE_FIELD = { type: 'string', format: 'entity', blueprint: 'service', title: 'Service' };
const FIELDS = { environment: ENVIRONMENT_FIELD, reason: REASON_FIELD, service: SERVICE_FIELD };
const ORDER = ['environment', 'reason', 'service'];
const [FIRST_RULE, SECOND_RULE] = [rule('.form.a', 'Say a.'), rule('.form.b', 'Say b.')];

const FORM = { properties: FIELDS, required: ['environment'], order: ORDER, later: [1] };
const RULED = { ...FORM, validations: [FIRST_RULE, SECOND_RULE] };
/** With no `order` and no `validations` above. */
const PAGED = {
  properties: FIELDS,
  required: ['environment'],
  later: [1],
  steps: [
    { title: 'What', order: ['environment', 'reason'], validations: [FIRST_RULE], later: 1 },
    { title: 'Where', order: ['service'], validations: [SECOND_RULE], later: 2 },
  ],
};
const formOf = (field: Json, name = 'reason') => ({
  ...FORM,
  properties: { ...FIELDS, [name]: field },
});

const STEP = 'The form';
const NOTIFY = {
  identifier: 'notify',
  title: 'Notify',
  config: { type: 'WEBHOOK', url: 'https://hooks.example.com/' },
};
const definitionOf = (config: Json) => ({
  identifier: 'deploy',
  title: 'Deploy a service',
  nodes: [{ identifier: 'form', title: STEP, config, later: 1 }, NOTIFY],
  connections: [{ sourceIdentifier: 'form', targetIdentifier: 'notify' }],
});
const configOf = (userInputs: unknown, more: Json = {}): Json => ({
  type: 'SELF_SERVE_TRIGGER',
  published: true,
  later: { kept: true },
  ...(userInputs !== undefined && { userInputs }),
  ...more,
});

let server: ReturnType<typeof createWorkflowsServer>;

interface Options {
  readonly config?: Json;
  /** What the API says of the saved forms. */
  readonly forms?: readonly TriggerFixture[];
  readonly answer?: (inputs: Record<string, unknown>) => FormAnswer;
}

async function openEditor(userInputs: unknown, { config, forms, answer }: Options = {}) {
  const workflow = workflowFixture({
    definition: definitionOf(configOf(userInputs, config)),
    ...(forms !== undefined && { triggers: [], forms }),
  });
  server = createWorkflowsServer({
    workflows: [workflow],
    ...(answer !== undefined && { form: answer }),
  });
  const app = await renderCatalogApp(WORKFLOW_PATH, server);
  await screen.findByRole('main');
  await main().findByRole('list', { name: 'Steps of the workflow' });
  return app;
}

const stepButton = (title: string): HTMLElement =>
  within(main().getByRole('list', { name: 'Steps of the workflow' })).getByRole('button', {
    name: title,
  });
const panel = (title = STEP): HTMLElement => main().getByRole('region', { name: title });

/** The editor with the panel of the form open. `null`: the step has no form. */
async function open(userInputs: Json | null = FORM, options: Options = {}): Promise<UserEvent> {
  const user = userEvent.setup();
  await openEditor(userInputs ?? undefined, options);
  await user.click(stepButton(STEP));
  await main().findByRole('region', { name: STEP });
  return user;
}

const inPanel = (name: string): HTMLElement => within(panel()).getByRole('button', { name });
const group = (name: string, inside = panel()): HTMLElement =>
  within(inside).getByRole('group', { name });
const labelled = (inside: HTMLElement, label: string): HTMLElement =>
  within(inside).getByLabelText(label);
const check = (inside: HTMLElement, name: string): HTMLElement =>
  within(inside).getByRole('checkbox', { name });

/** The titles of the fields in `inside`, from the buttons that open them. */
const titlesIn = (inside: HTMLElement): readonly (string | null)[] =>
  within(inside)
    .queryAllByRole('button')
    .filter((one) => one.hasAttribute('aria-expanded'))
    .map(({ textContent }) => textContent);
const titles = (): readonly (string | null)[] =>
  titlesIn(within(panel()).getByRole('list', { name: 'Fields of the form' }));

async function openField(user: UserEvent, title: string): Promise<HTMLElement> {
  await user.click(inPanel(title));
  return group(`Field: ${title}`);
}

/** Writes `text` instead of what `control` has, at once. */
async function fill(user: UserEvent, control: HTMLElement, text: string): Promise<void> {
  if (text === '') {
    await user.clear(control);
    return;
  }
  await user.click(control);
  await user.keyboard('{Control>}a{/Control}');
  await user.paste(text);
}

async function add(user: UserEvent, title: string): Promise<void> {
  await fill(user, labelled(panel(), 'Title of a new field'), title);
  await user.click(inPanel('Add a field'));
}

/** What "Save" sends. */
async function saved(user: UserEvent) {
  const before = server.sentTo(ROUTES.update).length;
  await user.click(button('Save'));
  await waitFor(() => {
    expect(server.sentTo(ROUTES.update)).toHaveLength(before + 1);
  });
  return server.sentTo(ROUTES.update).at(-1)?.['definition'];
}

/** Everything that is saved is as it was, except the config of the form. */
async function expectConfig(user: UserEvent, config: Json): Promise<void> {
  expect(await saved(user)).toEqual(definitionOf(config));
}
const expectForm = (user: UserEvent, userInputs: unknown): Promise<void> =>
  expectConfig(user, configOf(userInputs));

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

describe('the list of fields (6.1)', () => {
  it.each(['SELF_SERVE_TRIGGER', 'WORKFLOW_TRIGGER'])(
    'of %s has them in the order of the form, in place of the JSON',
    async (type) => {
      const user = await open(
        { ...FORM, order: ['service', 'environment', 'reason'] },
        { config: { type } },
      );

      expect(titles()).toEqual(['Service', 'Environment', 'Reason']);
      expect(within(panel()).queryByLabelText('Inputs (JSON)')).not.toBeInTheDocument();
      expect(inPanel('Reason')).toHaveAttribute('aria-expanded', 'false');
      expect(within(panel()).queryByRole('group', { name: /^Field/ })).not.toBeInTheDocument();

      expect(labelled(await openField(user, 'Reason'), 'Title')).toHaveValue('Reason');
      expect(inPanel('Reason')).toHaveAttribute('aria-expanded', 'true');
    },
  );

  it.each([
    ['the button', (user: UserEvent) => user.click(inPanel('Add a field'))],
    ['Enter', (user: UserEvent) => user.keyboard('{Enter}')],
  ])('adds one at the end with %s, and opens it', async (_what, send) => {
    const user = await open();
    await fill(user, labelled(panel(), 'Title of a new field'), 'Start date');
    await send(user);

    expect(titles()).toEqual(['Environment', 'Reason', 'Service', 'Start date']);
    expect(labelled(group('Field: Start date'), 'Title')).toHaveValue('Start date');
    expect(labelled(panel(), 'Title of a new field')).toHaveValue('');
    await expectForm(user, {
      ...FORM,
      properties: { ...FIELDS, start_date: { type: 'string', title: 'Start date' } },
      order: [...ORDER, 'start_date'],
    });
  });

  it('adds the first one', async () => {
    const user = await open(null);
    expect(panel()).toHaveTextContent('It has no fields yet.');
    await add(user, 'Name');
    await expectForm(user, {
      properties: { name: { type: 'string', title: 'Name' } },
      order: ['name'],
    });
  });

  it('keeps the new one at the end when the form had no order', async () => {
    const properties = { environment: ENVIRONMENT_FIELD, reason: REASON_FIELD };
    const user = await open({ properties });
    await add(user, 'Name');

    await expectForm(user, {
      properties: { ...properties, name: { type: 'string', title: 'Name' } },
      order: ['environment', 'reason', 'name'],
    });
  });

  it.each([
    ['Año de Inicio', /^ano_de_inicio$/],
    ['Environment', /^environment_2$/],
    ['  Is it -- urgent? ', /^is_it_urgent$/],
    ['2 replicas', /^[a-z_][a-z0-9_]*$/],
  ])('makes the identifier of "%s"', async (title, identifier) => {
    const user = await open();
    await add(user, title);

    const sent = (await saved(user)) as { nodes: { config: { userInputs: typeof FORM } }[] };
    const { order, properties } = sent.nodes[0]?.config.userInputs ?? FORM;
    expect(order.slice(0, 3)).toEqual(ORDER);
    expect(order).toHaveLength(4);
    expect(order[3]).toMatch(identifier);
    expect(Object.keys(properties)).toEqual(expect.arrayContaining(order));
  });

  it('moves one, says where it is, and the focus stays', async () => {
    const user = await open();
    await user.click(inPanel('Move Service up'));

    expect(titles()).toEqual(['Environment', 'Service', 'Reason']);
    await expectStatus('Service is now 2 of 3.');
    expect(inPanel('Move Service up')).toHaveFocus();

    await user.keyboard('{Enter}');
    await expectStatus('Service is now 1 of 3.');
    expect(inPanel('Move Service up')).toHaveFocus();
    expect(inPanel('Move Service up')).toHaveAttribute('aria-disabled', 'true');
    await expectForm(user, { ...FORM, order: ['service', 'environment', 'reason'] });
  });

  it.each(['Move Environment up', 'Move Service down'])('does nothing with "%s"', async (name) => {
    const user = await open();
    expect(inPanel(name)).toHaveAttribute('aria-disabled', 'true');
    await user.click(inPanel(name));

    expect(inPanel(name)).toHaveFocus();
    expect(titles()).toEqual(['Environment', 'Reason', 'Service']);
    expect(button('Undo')).toBeDisabled();
  });

  it('deletes one from everywhere, and the focus goes to the title of a new one', async () => {
    const user = await open({ ...FORM, required: ['environment', 'reason'] });
    await user.click(inPanel('Delete Reason'));

    await waitFor(() => {
      expect(labelled(panel(), 'Title of a new field')).toHaveFocus();
    });
    await expectStatus('Reason was deleted.');
    expect(titles()).toEqual(['Environment', 'Service']);
    await expectForm(user, {
      ...FORM,
      properties: { environment: ENVIRONMENT_FIELD, service: SERVICE_FIELD },
      order: ['environment', 'service'],
    });
  });

  it('is as it was after "Undo"', async () => {
    const user = await open(PAGED);
    await user.click(inPanel('Delete page 1'));
    await user.click(inPanel('Delete Reason'));
    await user.click(button('Undo'));
    await user.click(button('Undo'));

    expect(titlesIn(group('Page 1'))).toEqual(['Environment', 'Reason']);
    await expectForm(user, PAGED);
  });

  it('is read-only while it is saved', async () => {
    const user = await open(RULED);
    await openField(user, 'Reason');
    const release = server.hold(ROUTES.update);
    await user.click(button('Save'));

    const isOff = (one: HTMLElement): boolean =>
      one.matches(':disabled, [readonly], [aria-disabled="true"]');
    const controls = () => [
      ...within(panel()).getAllByRole('textbox'),
      ...within(panel()).getAllByRole('combobox'),
      ...within(panel()).getAllByRole('checkbox'),
      ...within(panel()).getAllByRole('button', { name: /^(Add|Move|Delete) / }),
    ];
    await waitFor(() => {
      expect(controls().filter((one) => !isOff(one))).toEqual([]);
    });

    release();
    await expectStatus('Saved.');
    expect(labelled(group('Field: Reason'), 'Title')).not.toHaveAttribute('readonly');
  });

  /** Tabs until `find` has the focus. */
  async function tabTo(user: UserEvent, find: () => HTMLElement): Promise<void> {
    for (let count = 0; count < 200 && document.activeElement !== find(); count += 1) {
      await user.tab();
    }
    expect(find()).toHaveFocus();
  }

  it('Only the keyboard', async () => {
    const user = userEvent.setup();
    await openEditor(undefined);
    await tabTo(user, () => stepButton(STEP));
    await user.keyboard('{Enter}');
    await main().findByRole('region', { name: STEP });
    for (const title of ['Environment', 'Reason']) {
      await tabTo(user, () => labelled(panel(), 'Title of a new field'));
      await user.keyboard(`${title}{Enter}`);
    }
    expect(titles()).toEqual(['Environment', 'Reason']);

    await tabTo(user, () => inPanel('Move Reason up'));
    await user.keyboard('{Enter}');
    expect(titles()).toEqual(['Reason', 'Environment']);
    await tabTo(user, () => button('Save'));
    await user.keyboard('{Enter}');

    await waitFor(() => {
      expect(server.sentTo(ROUTES.update)).toHaveLength(1);
    });
    expect(server.sentTo(ROUTES.update)[0]?.['definition']).toEqual(
      definitionOf(
        configOf({
          properties: {
            environment: { type: 'string', title: 'Environment' },
            reason: { type: 'string', title: 'Reason' },
          },
          order: ['reason', 'environment'],
        }),
      ),
    );
  });
});

describe('the options of a field (6.2)', () => {
  const one = (type: string, format?: string): Json => ({
    type,
    ...(format !== undefined && { format }),
  });
  const several = (format?: string): Json => ({ type: 'array', items: one('string', format) });
  const OF_SERVICE = { ...one('string', 'entity'), blueprint: 'service' };
  const TYPES: readonly (readonly [string, Json])[] = [
    ['Text', one('string')],
    ['Long text', one('string', 'markdown')],
    ['YAML', one('string', 'yaml')],
    ['Email', one('string', 'email')],
    ['Link', one('string', 'url')],
    ['Date and time', one('string', 'date-time')],
    ['Number', one('number')],
    ['Whole number', one('integer')],
    ['Yes or no', one('boolean')],
    ['Object (JSON)', one('object')],
    ['List of texts', several()],
    ['An entity', OF_SERVICE],
    ['Several entities', { type: 'array', items: OF_SERVICE }],
    ['A person', one('string', 'user')],
    ['Several people', several('user')],
    ['A team', one('string', 'team')],
    ['Several teams', several('team')],
  ];
  const OTHER = 'Another one (only in the JSON)';
  const KEPT = { title: 'Reason', description: 'Why', visible: jq('true'), later: { kept: true } };

  it.each(TYPES)('"%s" replaces what was of the old type, and nothing else', async (said, type) => {
    const ofOldType = { default: 'x', enum: ['x'], dataset: { rules: [] }, sort: { later: 1 } };
    const user = await open(formOf({ ...KEPT, ...ofOldType, type: 'string', format: 'unknown' }));
    const options = await openField(user, 'Reason');
    const select = labelled(options, 'Type');
    expect(select).toHaveDisplayValue(OTHER);
    expect(optionsOf(select).filter((option) => option !== OTHER)).toEqual(
      TYPES.map(([title]) => title),
    );

    await user.selectOptions(select, said);
    if (JSON.stringify(type).includes('blueprint')) {
      await fill(user, labelled(options, 'Blueprint'), 'service');
    }

    await expectForm(user, formOf({ ...KEPT, ...type }));
    expect(labelled(group('Field: Reason'), 'Type')).toHaveDisplayValue(said);
  });

  it('are only the ones of its type', async () => {
    const user = await open();
    const OF_ENTITIES = ['Blueprint', 'Which entities (JSON)', 'Order of the list (JSON)'];
    const service = await openField(user, 'Service');
    for (const label of OF_ENTITIES) expect(labelled(service, label)).toBeVisible();
    expect(within(service).queryByLabelText('Choices (JSON)')).not.toBeInTheDocument();

    const reason = await openField(user, 'Reason');
    expect(labelled(reason, 'Choices (JSON)')).toBeVisible();
    for (const label of OF_ENTITIES) {
      expect(within(reason).queryByLabelText(label)).not.toBeInTheDocument();
    }
  });

  const FILTER = { combinator: 'and', rules: [{ property: 'tier', operator: '=', value: 'gold' }] };
  const SORT = { property: '$title', order: 'DESC' };
  it.each<[string, Json, string, string, unknown]>([
    ['Title', REASON_FIELD, 'title', 'Why now', 'Why now'],
    ['Description', REASON_FIELD, 'description', 'For the record', 'For the record'],
    ['Choices (JSON)', REASON_FIELD, 'enum', '["a", "b"]', ['a', 'b']],
    ['Choices (JSON)', { ...REASON_FIELD, type: 'number' }, 'enum', '[1, 2]', [1, 2]],
    ['Default', REASON_FIELD, 'default', '10', '10'],
    ['Default', { ...REASON_FIELD, type: 'integer' }, 'default', '10', 10],
    ['Default', { ...REASON_FIELD, type: 'boolean' }, 'default', 'false', false],
    ['Default', { ...REASON_FIELD, ...several() }, 'default', '["a"]', ['a']],
    ['Visible when (jq)', REASON_FIELD, 'visible', '.form.environment', jq('.form.environment')],
    ['Visible when (jq)', REASON_FIELD, 'visible', 'false', false],
    ['Disabled when (jq)', REASON_FIELD, 'disabled', 'true', true],
    ['Read-only when (jq)', REASON_FIELD, 'readOnly', '.form.a == true', jq('.form.a == true')],
    ['Which entities (JSON)', SERVICE_FIELD, 'dataset', JSON.stringify(FILTER), FILTER],
    ['Order of the list (JSON)', SERVICE_FIELD, 'sort', JSON.stringify(SORT), SORT],
    ['Blueprint', SERVICE_FIELD, 'blueprint', 'environment', 'environment'],
  ])('"%s" of %j writes only `%s`: %s', async (label, field, key, text, value) => {
    const user = await open(formOf({ ...field, title: 'Reason' }));
    await fill(user, labelled(await openField(user, 'Reason'), label), text);

    await expectForm(user, formOf({ ...field, title: 'Reason', [key]: value }));
  });

  it.each<[string, string, unknown, string]>([
    ['Description', 'description', 'Why', 'Why'],
    ['Default', 'default', 'none', 'none'],
    ['Visible when (jq)', 'visible', jq('.form.a'), '.form.a'],
    ['Disabled when (jq)', 'disabled', true, 'true'],
  ])(
    '"%s" shows what there is, and is deleted when it is empty',
    async (label, key, value, text) => {
      const user = await open(formOf({ ...REASON_FIELD, [key]: value }));
      const control = labelled(await openField(user, 'Reason'), label);
      expect(control).toHaveValue(text);
      await fill(user, control, '');

      await expectForm(user, FORM);
    },
  );

  it('"Required" is in the list of the form', async () => {
    const user = await open();
    const reason = await openField(user, 'Reason');
    expect(check(reason, 'Required')).not.toBeChecked();
    await user.click(check(reason, 'Required'));
    await expectForm(user, { ...FORM, required: ['environment', 'reason'] });
    await expectStatus('Saved.');

    const environment = await openField(user, 'Environment');
    expect(check(environment, 'Required')).toBeChecked();
    await user.click(check(environment, 'Required'));
    await expectForm(user, { ...FORM, required: ['reason'] });
  });

  it('"Its default is worked out" turns the default into an expression, and back', async () => {
    const user = await open();
    const reason = await openField(user, 'Reason');
    expect(check(reason, 'Its default is worked out')).not.toBeChecked();
    await user.click(check(reason, 'Its default is worked out'));
    expect(within(reason).queryByLabelText('Default')).not.toBeInTheDocument();
    await fill(user, labelled(reason, 'Default (jq)'), '.form.environment');
    await expectForm(user, formOf({ ...REASON_FIELD, default: jq('.form.environment') }));
    await expectStatus('Saved.');

    expect(check(reason, 'Its default is worked out')).toBeChecked();
    await user.click(check(reason, 'Its default is worked out'));
    await fill(user, labelled(reason, 'Default'), 'none');
    await expectForm(user, formOf({ ...REASON_FIELD, default: 'none' }));
  });

  it('says what is not JSON, keeps it, and sends nothing', async () => {
    const user = await open();
    await fill(user, labelled(await openField(user, 'Reason'), 'Choices (JSON)'), '["a", oops');
    await user.click(button('Save'));

    const choices = labelled(group('Field: Reason'), 'Choices (JSON)');
    expect(choices).toHaveValue('["a", oops');
    expect(choices).toBeInvalid();
    expect(choices).toHaveAccessibleDescription(
      expect.stringContaining('Line 1: this is not valid JSON.'),
    );
    expect(server.sentTo(ROUTES.update)).toEqual([]);
  });
});

describe('pages (6.3)', () => {
  const [WHAT = {}, WHERE = {}] = PAGED.steps as readonly Json[];

  it('are two the first time, and the first one has everything', async () => {
    const user = await open(RULED);
    expect(within(panel()).queryByRole('group', { name: /^Page/ })).not.toBeInTheDocument();
    await user.click(inPanel('Add a page'));

    expect(titlesIn(group('Page 1'))).toEqual(['Environment', 'Reason', 'Service']);
    expect(labelled(group('Page 1'), 'Title of the page')).toHaveValue('Page 1');
    expect(group('Page 2')).toHaveTextContent(
      'This page has no fields yet. Move one down to here.',
    );
    await expectForm(user, {
      properties: FIELDS,
      required: FORM.required,
      later: FORM.later,
      steps: [
        { title: 'Page 1', order: ORDER, validations: [FIRST_RULE, SECOND_RULE] },
        { title: 'Page 2', order: [] },
      ],
    });
  });

  it('have a title, and one more goes to the end', async () => {
    const user = await open(PAGED);
    await fill(user, labelled(group('Page 2'), 'Title of the page'), 'Which one');
    await user.click(inPanel('Add a page'));

    await expectForm(user, {
      ...PAGED,
      steps: [WHAT, { ...WHERE, title: 'Which one' }, { title: 'Page 3', order: [] }],
    });
  });

  it.each([
    ['Move Reason down', ['environment'], ['reason', 'service']],
    ['Move Service up', ['environment', 'reason', 'service'], []],
  ])('"%s" takes a field to the page beside', async (name, first, second) => {
    const user = await open(PAGED);
    await user.click(inPanel(name));

    await waitFor(() => {
      expect(inPanel(name)).toHaveFocus();
    });
    await expectForm(user, {
      ...PAGED,
      steps: [
        { ...WHAT, order: first },
        { ...WHERE, order: second },
      ],
    });
  });

  const LAST = { title: 'Last', order: [], validations: [], later: 3 };
  const JOINED = [FIRST_RULE, SECOND_RULE];
  it.each([
    ['1', 'after', [{ ...WHERE, order: ORDER, validations: JOINED }, LAST]],
    ['2', 'before', [{ ...WHAT, order: ORDER, validations: JOINED }, LAST]],
  ])('page %s gives what it has to the one %s when it is deleted', async (number, _to, steps) => {
    const user = await open({ ...PAGED, steps: [WHAT, WHERE, LAST] });
    await user.click(inPanel(`Delete page ${number}`));

    expect(within(panel()).queryByRole('group', { name: 'Page 3' })).not.toBeInTheDocument();
    await expectForm(user, { ...PAGED, steps });
  });

  it.each(['1', '2'])('are none again when page %s of two is deleted', async (number) => {
    const user = await open(PAGED);
    await user.click(inPanel(`Delete page ${number}`));

    expect(within(panel()).queryByRole('group', { name: /^Page/ })).not.toBeInTheDocument();
    expect(titles()).toEqual(['Environment', 'Reason', 'Service']);
    await expectForm(user, RULED);
  });
});

describe('rules (6.3)', () => {
  const WRITTEN = { constraint: '.form.reason != null', message: 'Say why.' };
  async function write(user: UserEvent, inside: HTMLElement): Promise<void> {
    await fill(user, labelled(inside, 'It must be true (jq)'), WRITTEN.constraint);
    await fill(user, labelled(inside, 'What it says when it is not'), WRITTEN.message);
  }

  it('are added to the form', async () => {
    const user = await open();
    await user.click(inPanel('Add a rule'));
    await write(user, group('Rule 1'));

    await expectForm(user, { ...FORM, validations: [WRITTEN] });
  });

  it('are changed and deleted, and the others stay', async () => {
    const user = await open(RULED);
    expect(labelled(group('Rule 2'), 'It must be true (jq)')).toHaveValue('.form.b');
    await write(user, group('Rule 2'));
    await user.click(inPanel('Delete rule 1'));

    expect(labelled(group('Rule 1'), 'What it says when it is not')).toHaveValue('Say why.');
    await expectForm(user, { ...FORM, validations: [{ ...SECOND_RULE, ...WRITTEN }] });
  });

  it('are of each page', async () => {
    const user = await open(PAGED);
    await user.click(within(group('Page 2')).getByRole('button', { name: 'Add a rule' }));
    await write(user, group('Rule 2', group('Page 2')));

    const [what, where] = PAGED.steps;
    await expectForm(user, {
      ...PAGED,
      steps: [what, { ...where, validations: [SECOND_RULE, WRITTEN] }],
    });
  });
});

describe('where it is offered, and how it looks (6.3)', () => {
  const [ENTITY, CREATE, HUB] = [
    'On the page of an entity',
    'When an entity is created',
    'In the list of workflows',
  ];

  it.each<[string, Json, (user: UserEvent, place: HTMLElement) => Promise<void>]>([
    [
      ENTITY,
      { on: 'ENTITY', userInput: 'service' },
      async (user, place) => {
        const select = labelled(place, 'Which field is the entity');
        // Not the list of entities, and not the texts.
        expect(optionsOf(select)).toEqual(['Service']);
        await user.selectOptions(select, 'service');
      },
    ],
    [
      CREATE,
      { on: 'CREATE_ENTITY', blueprintIdentifier: 'service' },
      (user, place) => fill(user, labelled(place, 'Blueprint'), 'service'),
    ],
    [
      HUB,
      { on: 'SELF_SERVICE_HUB', visible: false },
      async (user, place) => {
        expect(check(place, HUB)).toBeChecked();
        await user.click(check(place, HUB));
      },
    ],
  ])('adds the place "%s"', async (said, context, write) => {
    const people = { type: 'array', items: SERVICE_FIELD, title: 'Services' };
    const form = formOf(people);
    const user = await open(form);
    await user.click(inPanel('Add a place'));
    const select = labelled(group('Place 1'), 'Place');
    expect(optionsOf(select)).toEqual([ENTITY, CREATE, HUB]);
    await user.selectOptions(select, said);
    await write(user, group('Place 1'));

    await expectConfig(user, configOf(form, { contexts: [context] }));
  });

  it('deletes a place, and the others stay', async () => {
    const create = { on: 'CREATE_ENTITY', blueprintIdentifier: 'service', later: 1 };
    const contexts = [{ on: 'ENTITY', userInput: 'service' }, create];
    const user = await open(FORM, { config: { contexts } });
    await user.click(inPanel('Delete place 1'));

    expect(labelled(group('Place 1'), 'Blueprint')).toHaveValue('service');
    await expectConfig(user, configOf(FORM, { contexts: [create] }));
  });

  it('writes how it looks and the texts of its buttons', async () => {
    const user = await open();
    expect(labelled(panel(), 'How it looks')).toHaveDisplayValue('As usual');
    await user.selectOptions(labelled(panel(), 'How it looks'), 'Dangerous: it asks first');
    await fill(user, labelled(panel(), 'Text of the button that opens it'), 'Remove');
    await fill(user, labelled(panel(), 'Text of the button that runs it'), 'Remove it');

    await expectConfig(
      user,
      configOf(FORM, {
        variant: 'ALERT',
        actionCardButtonText: 'Remove',
        executeActionButtonText: 'Remove it',
      }),
    );
  });

  it('is not for one that another workflow calls, and neither is the preview', async () => {
    await open(FORM, { config: { type: 'WORKFLOW_TRIGGER' } });

    expect(titles()).toHaveLength(3);
    for (const name of ['Add a place', 'Preview']) {
      expect(within(panel()).queryByRole('button', { name })).not.toBeInTheDocument();
    }
    for (const label of ['How it looks', 'Text of the button that opens it']) {
      expect(within(panel()).queryByLabelText(label)).not.toBeInTheDocument();
    }
  });

  const of = (property: string) => ({ context: 'form', property });
  const byProperty = { property: of('reason'), operator: '!=', value: 'x' };
  const byValue = {
    property: { context: 'user', property: '$identifier' },
    operator: '=',
    value: of('reason'),
  };
  it.each<[string, Json, Json, boolean]>([
    ['its property, with a condition to be visible', byProperty, { visible: jq('.form.a') }, true],
    ['its value, with one to be disabled', byValue, { disabled: jq('.form.a') }, true],
    [
      'something of the entity that it names',
      { ...byProperty, property: of('reason.$team') },
      { visible: jq('.form.a') },
      true,
    ],
    ['one that is never visible', byProperty, { visible: false }, true],
    ['one that is always disabled', byProperty, { disabled: true }, true],
    ['one that is always there', byProperty, { visible: true, disabled: false }, false],
    [
      'another one',
      { ...byProperty, property: of('environment') },
      { visible: jq('.form.a') },
      false,
    ],
  ])('warns of a policy that reads a field that can be hidden: %s', async (_what, ...row) => {
    const [read, change, isWarned] = row;
    await open(formOf({ ...REASON_FIELD, ...change }), {
      config: { permissions: { roles: ['member'], policy: { rules: [read] } } },
    });

    const warning =
      'Who can start it depends on a field that can be hidden: Reason. Without a value, a rule such as != does not match.';
    if (isWarned) expect(panel()).toHaveTextContent(warning);
    else expect(panel()).not.toHaveTextContent('Who can start it depends on');
  });
});

describe('what the server refuses', () => {
  const AT = '/definition/nodes/0/config';
  const CONTEXTS = { contexts: [{ on: 'ENTITY', userInput: 'service' }] };

  /** Saves with the panel closed, and the server refuses `path`. */
  async function refuse(userInputs: unknown, path: string): Promise<void> {
    const user = userEvent.setup();
    await openEditor(userInputs, { config: CONTEXTS });
    server.fail(ROUTES.update, refusedAt('CATALOG_VALIDATION_FAILED', `${AT}${path}`));
    await fill(user, main().getByLabelText('Title of the workflow'), 'Deploy it');
    await saved(user);
    await main().findByRole('region', { name: STEP });
  }

  const WITH_SWITCH = formOf({ ...REASON_FIELD, visible: jq('.form.later') });
  it.each<[string, unknown, readonly string[], string]>([
    [
      '/userInputs/properties/reason/visible/jqQuery',
      WITH_SWITCH,
      ['Field: Reason'],
      'Visible when (jq)',
    ],
    ['/userInputs/validations/1/message', RULED, ['Rule 2'], 'What it says when it is not'],
    [
      '/userInputs/steps/0/validations/0/constraint',
      PAGED,
      ['Page 1', 'Rule 1'],
      'It must be true (jq)',
    ],
    ['/userInputs/steps/1/title', PAGED, ['Page 2'], 'Title of the page'],
    ['/contexts/0/userInput', FORM, ['Place 1'], 'Which field is the entity'],
  ])('at %s is an error of its field', async (path, userInputs, groups, label) => {
    await refuse(userInputs, path);

    const find = () => {
      const inside = groups.reduce((parent, name) => group(name, parent), panel());
      return labelled(inside, label);
    };
    await waitFor(() => {
      expect(find()).toBeInvalid();
    });
    expect(find()).toBeVisible();
    expect(find()).toHaveAccessibleDescription(expect.stringContaining('This is not accepted.'));
  });

  it.each(['/userInputs/properties', '/userInputs/required'])(
    'at %s is of the whole form',
    async (path) => {
      await refuse(FORM, path);

      expect(await within(panel()).findByText('The form is not accepted.')).toBeVisible();
    },
  );
});

describe('"Preview" (6.4)', () => {
  const NOT_SAVED = 'Save the workflow to see its form.';
  const UNSAVED = 'There are changes that are not saved. This is the saved form.';
  const DONE = 'It can be run with these values. Nothing was run.';

  async function preview(user: UserEvent, title = STEP) {
    await user.click(within(panel(title)).getByRole('button', { name: 'Preview' }));
    return within(await screen.findByRole('dialog'));
  }

  it('shows a form that is not published, checks it and never runs it', async () => {
    const trigger = triggerFixture({
      inputs: [required(REASON)],
      variant: 'alert',
      launchText: 'Destroy it',
    });
    const user = await open(FORM, { config: { published: false }, forms: [trigger] });
    const dialog = await preview(user);
    expect(dialog.queryByText(UNSAVED)).not.toBeInTheDocument();
    expect(dialog.queryByRole('button', { name: 'Destroy it' })).not.toBeInTheDocument();

    await user.click(dialog.getByRole('button', { name: 'Check' }));
    const reason = dialog.getByRole('textbox', { name: /^Reason/ });
    await waitFor(() => {
      expect(reason).toBeInvalid();
    });
    expect(dialog.queryByText(DONE)).not.toBeInTheDocument();

    await user.type(reason, 'a fix');
    await user.click(dialog.getByRole('button', { name: 'Check' }));
    expect(await dialog.findByText(DONE)).toBeVisible();
    expect(launches(server)).toEqual([]);
  });

  it('asks the server with what is written when the form follows it', async () => {
    const message = 'Say more.';
    const user = await open(FORM, {
      forms: [triggerFixture({ isLive: true, inputs: [NOTE] })],
      answer: ({ note }) => ({
        fields: [formFieldFixture('note')],
        rules: [{ page: null, message, state: note === 'enough' ? 'met' : 'not_met' }],
      }),
    });
    const dialog = await preview(user);
    const note = await dialog.findByRole('textbox', { name: 'Note' });
    await user.click(dialog.getByRole('button', { name: 'Check' }));
    expect(await dialog.findByText(message)).toBeVisible();
    expect(dialog.queryByText(DONE)).not.toBeInTheDocument();

    await fill(user, note, 'enough');
    await user.click(dialog.getByRole('button', { name: 'Check' }));
    expect(await dialog.findByText(DONE)).toBeVisible();
    expect(asked(server)).toContainEqual({ note: 'enough' });
    expect(launches(server)).toEqual([]);
  });

  it('says that it is the saved one when there are changes', async () => {
    const user = await open(FORM, { forms: [triggerFixture({ inputs: [REASON] })] });
    await user.click(inPanel('Delete Reason'));
    const dialog = await preview(user);

    expect(dialog.getByText(UNSAVED)).toBeVisible();
    expect(dialog.getByRole('textbox', { name: 'Reason' })).toBeVisible();
  });

  it('asks to save a form that is not in what is saved', async () => {
    const user = await open(FORM, { forms: [triggerFixture({ inputs: [REASON] })] });
    await user.click(button('Add a step'));
    await user.click(await screen.findByRole('menuitem', { name: 'Form' }));
    await main().findByRole('region', { name: 'Form' });
    const dialog = await preview(user, 'Form');

    expect(dialog.getByText(NOT_SAVED)).toBeVisible();
    expect(dialog.queryByRole('button', { name: 'Check' })).not.toBeInTheDocument();
    expect(dialog.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('asks to save a new workflow', async () => {
    const user = userEvent.setup();
    server = createWorkflowsServer({ workflows: [] });
    await renderCatalogApp(NEW_PATH, server);
    await screen.findByRole('main');
    await main().findByRole('list', { name: 'Steps of the workflow' });
    await user.click(stepButton('Form'));
    await main().findByRole('region', { name: 'Form' });
    const dialog = await preview(user, 'Form');

    expect(dialog.getByText(NOT_SAVED)).toBeVisible();
    expect(dialog.queryByRole('button', { name: 'Check' })).not.toBeInTheDocument();
  });
});
