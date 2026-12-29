/** The properties, the status and the relations in the editor (061 tasks 3.3 and 3.4). */
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { stubBrowser } from '../__fixtures__/catalog-app.js';
import { localeText } from '../__fixtures__/customization-server.js';
import { button, main } from '../__fixtures__/integrations-ui.js';

import {
  add,
  blueprint,
  chosen,
  edit,
  expectStopped,
  fill,
  openEditor,
  optionsOf,
  panel,
  property,
  relation,
  rows,
  schemaOf,
  select,
  shown,
  shownAt,
  tab,
  text,
  type Json,
  type Queries,
} from './__fixtures__/blueprints-app.js';

const TEAM = blueprint('_team', 'Team');
const LIBRARY = blueprint('library', 'Library');

/** The editor of "Service", with these properties. */
const open = (properties: Json = {}, required: readonly string[] = [], parts: Json = {}) =>
  openEditor([
    blueprint('service', 'Service', { ...schemaOf(properties, required), ...parts }),
    LIBRARY,
    TEAM,
  ]);

const TIER = { tier: property('Tier') };
const THREE = { tier: property('Tier'), docs: property('Docs'), size: property('Size') };

/** What the type is called. */
const called = (type: string): string => localeText('en', 'blueprints', `type.${type}`);
/** Those of 060 that are only for a property of its own. */
const PAGES = ['embeddedPage', 'openApi', 'asyncApi'];

const checkbox = (item: Queries, name: string): HTMLElement => item.getByRole('checkbox', { name });
const described = (words: string): unknown => expect.stringContaining(words);

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a new property', () => {
  it('is added with its title, and its panel opens', async () => {
    const { user } = await open();
    const tier = await add(user, 'properties', 'Tier');

    expect(text(tier, 'Title in English')).toHaveValue('Tier');
    expect(chosen(select(tier, 'Type'))).toBe('Text');
    expect(await shownAt(user, 'schema.properties')).toEqual(TIER);
  });

  it('is added with Enter, and not without a title', async () => {
    const { user } = await open(TIER);
    const field = text(main(), 'Title of the new property');
    await user.type(field, '{Enter}');
    expect(rows()).toEqual(['Tier']);

    await user.type(field, 'Docs{Enter}');
    expect(rows()).toEqual(['Tier', 'Docs']);
    expect(panel('Docs').getByRole('combobox', { name: 'Type' })).toBeVisible();
  });

  it('has an identifier from its title, that can be changed', async () => {
    const { user } = await open();
    const incidents = await add(user, 'properties', 'Open incidents');
    const identifier = text(incidents, 'Identifier');
    expect(identifier).toHaveValue('openIncidents');
    expect(identifier).toHaveAccessibleDescription(
      described('It cannot be changed after the save.'),
    );
    fill(identifier, 'incidents');

    expect(await shownAt(user, 'schema.properties')).toEqual({
      incidents: property('Open incidents'),
    });
  });

  it.each([
    ['is wrong', '1 bad', 'Start with a letter'],
    ['is of another one', 'tier', 'Another one has this identifier.'],
  ])('is not sent when its identifier %s', async (_what, identifier, message) => {
    const { user, server } = await open(TIER);
    const docs = await add(user, 'properties', 'Docs');
    fill(text(docs, 'Identifier'), identifier);
    expect(text(docs, 'Identifier')).toHaveAccessibleDescription(described(message));

    await expectStopped(user, server, () => text(panel('Docs'), 'Identifier'));
  });
});

describe('a property', () => {
  it('keeps the identifier that is saved', async () => {
    const { user } = await open(TIER);
    const tier = await edit(user, 'Tier');

    expect(tier.getByText(/It cannot be changed: another identifier is another one/)).toBeVisible();
    const field = tier.queryByRole('textbox', { name: 'Identifier' });
    expect(field?.matches(':disabled, [readonly]') ?? true).toBe(true);
  });

  it('is not sent without a title', async () => {
    const { user, server } = await open(TIER);
    fill(text(await edit(user, 'Tier'), 'Title in English'), '');

    const ofItem = () =>
      main().getAllByRole('textbox', { name: 'Title in English' })[1] as HTMLElement;

    await expectStopped(user, server, ofItem);
    expect(ofItem()).toHaveAccessibleDescription(described('Write a title.'));
  });

  it('is not sent in a blueprint without a title', async () => {
    const { user, server } = await open(TIER);
    const own = () => text(main(), 'Title in English');
    fill(own(), ' ');

    await expectStopped(user, server, own);
    expect(own()).toHaveAccessibleDescription(described('Write a title.'));
  });

  it('has each type', async () => {
    const types: [string, Json][] = [
      ['Text', { type: 'string' }],
      ['Number', { type: 'number' }],
      ['Whole number', { type: 'integer' }],
      ['Yes or no', { type: 'boolean' }],
      ['Date', { type: 'string', format: 'date-time' }],
      ['Link', { type: 'string', format: 'url' }],
      ['Email', { type: 'string', format: 'email' }],
      ['Markdown', { type: 'string', format: 'markdown' }],
      ['YAML', { type: 'string', format: 'yaml' }],
      ['List', { type: 'array', items: { type: 'string' } }],
      ['Object', { type: 'object' }],
      [called('timer'), { type: 'string', format: 'timer' }],
      [called('proto'), { type: 'string', format: 'proto' }],
      [called('labeledUrl'), { type: 'object', format: 'labeled-url' }],
      [called('embeddedPage'), { type: 'string', format: 'url', spec: 'embedded-url' }],
      [called('openApi'), { type: 'string', format: 'yaml', spec: 'open-api' }],
      [called('asyncApi'), { type: 'string', format: 'yaml', spec: 'async-api' }],
    ];
    const { user } = await open();
    for (const [index, [type]] of types.entries()) {
      const added = await add(user, 'properties', `P${String(index)}`);
      expect(optionsOf(select(added, 'Type')).toSorted()).toEqual(
        types.map(([name]) => name).toSorted(),
      );
      await user.selectOptions(select(added, 'Type'), type);
    }

    expect(await shownAt(user, 'schema.properties')).toEqual(
      Object.fromEntries(
        types.map(([, written], index) => [
          `p${String(index)}`,
          { ...written, title: { en: `P${String(index)}` } },
        ]),
      ),
    );
  }, 20_000);

  it('is a timer with no default and no list of values', async () => {
    const { user } = await open({
      ends: property('Ends', { format: 'date-time', enum: ['a'], default: 'a' }),
    });
    const ends = await edit(user, 'Ends');
    await user.selectOptions(select(ends, 'Type'), called('timer'));

    expect(ends.queryByLabelText('Default')).not.toBeInTheDocument();
    expect(ends.queryByLabelText('New value')).not.toBeInTheDocument();
    expect(await shownAt(user, 'schema.properties.ends')).toEqual(
      property('Ends', { format: 'timer' }),
    );
  });

  it('is a link with a text, with the fields of an object', async () => {
    const { user } = await open(TIER);
    const tier = await edit(user, 'Tier');
    await user.selectOptions(select(tier, 'Type'), called('labeledUrl'));

    for (const label of ['Default', 'New value', 'Lowest number', 'Fewest characters']) {
      expect(tier.queryByLabelText(label), label).not.toBeInTheDocument();
    }
  });

  it('is a page until it has another type', async () => {
    const page = { format: 'url', spec: 'embedded-url' };
    const { user } = await open({ guide: property('Guide', page), docs: property('Docs', page) });
    const guide = await edit(user, 'Guide');
    expect(chosen(select(guide, 'Type'))).toBe(called('embeddedPage'));
    await user.selectOptions(select(guide, 'Type'), 'Link');
    await user.selectOptions(select(await edit(user, 'Docs'), 'Type'), called('openApi'));

    expect(await shownAt(user, 'schema.properties')).toEqual({
      guide: property('Guide', { format: 'url' }),
      docs: property('Docs', { format: 'yaml', spec: 'open-api' }),
    });
  });

  it('is not a timer, a page, a Proto or a link with a text inside of a list', async () => {
    const { user } = await open({
      ports: property('Ports', { type: 'array', items: { type: 'string' } }),
    });
    const offered = optionsOf(select(await edit(user, 'Ports'), 'Type of each item'));

    expect(offered).toContain('YAML');
    for (const type of ['timer', 'proto', 'labeledUrl', ...PAGES]) {
      expect(offered).not.toContain(called(type));
    }
  });

  it('has the fields of its type', async () => {
    const LENGTHS = ['Fewest characters', 'Most characters', 'Pattern'];
    const NUMBERS = ['Lowest number', 'Highest number'];
    const LISTS = ['Fewest items', 'Most items'];
    const { user } = await open(TIER);
    const tier = await edit(user, 'Tier');
    for (const [type, fields] of [
      ['Text', LENGTHS],
      ['Number', NUMBERS],
      ['Whole number', NUMBERS],
      ['Yes or no', []],
      // The ones of a text are of each item.
      ['List', [...LENGTHS, ...LISTS]],
      ['Object', []],
    ] as const) {
      await user.selectOptions(select(tier, 'Type'), type);
      const found = [...LENGTHS, ...NUMBERS, ...LISTS].filter(
        (name) => tier.queryByLabelText(name) !== null,
      );
      expect({ type, found }).toEqual({ type, found: fields });
      if (type === 'List') {
        const each = within(tier.getByRole('group', { name: 'Each item' }));
        expect(LENGTHS.filter((name) => each.queryByLabelText(name) !== null)).toEqual(LENGTHS);
        expect(LISTS.filter((name) => each.queryByLabelText(name) !== null)).toEqual([]);
      }
      expect(tier.queryAllByLabelText('Default')).toHaveLength(
        type === 'List' || type === 'Object' ? 0 : 1,
      );
    }
  });

  it('loses what does not fit another type, and only that', async () => {
    const { user } = await open({
      tier: {
        type: 'string',
        title: { en: 'Tier', es: 'Nivel' },
        icon: 'tag',
        minLength: 1,
        pattern: 'a',
        enum: ['a'],
        enumColors: { a: 'red' },
        default: 'a',
      },
    });
    await user.selectOptions(select(await edit(user, 'Tier'), 'Type'), 'Number');

    expect(await shownAt(user, 'schema.properties.tier')).toEqual({
      type: 'number',
      title: { en: 'Tier', es: 'Nivel' },
      icon: 'tag',
    });
  });

  it('is required, or not', async () => {
    const { user } = await open(THREE, ['docs']);
    await user.click(checkbox(await edit(user, 'Tier'), 'Required'));
    const docs = await edit(user, 'Docs');
    expect(checkbox(docs, 'Required')).toBeChecked();
    await user.click(checkbox(docs, 'Required'));

    expect(await shownAt(user, 'schema.required')).toEqual(['tier']);
  });

  it('has a default, or none', async () => {
    const { user } = await open({
      text: property('Text'),
      cost: property('Cost', { type: 'number' }),
      live: property('Live', { type: 'boolean', default: true }),
      dead: property('Dead', { type: 'boolean' }),
    });
    fill((await edit(user, 'Text')).getByLabelText('Default'), 'a');
    fill((await edit(user, 'Cost')).getByLabelText('Default'), '2.5');
    const live = await edit(user, 'Live');
    expect(optionsOf(select(live, 'Default'))).toEqual(['None', 'Yes', 'No']);
    expect(chosen(select(live, 'Default'))).toBe('Yes');
    await user.selectOptions(select(live, 'Default'), 'None');
    await user.selectOptions(select(await edit(user, 'Dead'), 'Default'), 'No');

    expect(await shownAt(user, 'schema.properties')).toEqual({
      text: property('Text', { default: 'a' }),
      cost: property('Cost', { type: 'number', default: 2.5 }),
      live: property('Live', { type: 'boolean' }),
      dead: property('Dead', { type: 'boolean', default: false }),
    });
  });

  it('has limits', async () => {
    const { user } = await open({
      text: property('Text', { maxLength: 9 }),
      cost: property('Cost', { type: 'number' }),
    });
    const words = await edit(user, 'Text');
    fill(words.getByLabelText('Fewest characters'), '2');
    fill(words.getByLabelText('Most characters'), '');
    fill(words.getByLabelText('Pattern'), '^a');
    const cost = await edit(user, 'Cost');
    fill(cost.getByLabelText('Lowest number'), '-1.5');
    fill(cost.getByLabelText('Highest number'), '0');

    expect(await shownAt(user, 'schema.properties')).toEqual({
      text: property('Text', { minLength: 2, pattern: '^a' }),
      cost: property('Cost', { type: 'number', minimum: -1.5, maximum: 0 }),
    });
  });

  it.each([
    ['string', 'Most characters', '1.5', 'Write a whole number.'],
    ['number', 'Lowest number', 'many', 'Write a number.'],
  ])('of type %s is not sent when "%s" is %s', async (type, field, value, message) => {
    const { user, server } = await open({ tier: property('Tier', { type }) });
    const tier = await edit(user, 'Tier');
    fill(tier.getByLabelText(field), value);
    expect(tier.getByLabelText(field)).toHaveAccessibleDescription(described(message));

    await expectStopped(user, server, () => panel('Tier').getByLabelText(field));
  });

  it('is a list of a type, with its limits', async () => {
    const { user } = await open({
      ports: property('Ports', { type: 'array', items: { type: 'string', maxLength: 5 } }),
    });
    const ports = await edit(user, 'Ports');
    await user.selectOptions(select(ports, 'Type of each item'), 'Whole number');
    fill(ports.getByLabelText('Fewest items'), '1');
    fill(ports.getByLabelText('Most items'), '3');
    await user.click(checkbox(ports, 'Without repeated items'));

    expect(await shownAt(user, 'schema.properties.ports')).toEqual(
      property('Ports', {
        type: 'array',
        items: { type: 'integer' },
        minItems: 1,
        maxItems: 3,
        uniqueItems: true,
      }),
    );
  });

  it('has an icon, found by its name', async () => {
    const { user } = await open(TIER);
    const tier = await edit(user, 'Tier');
    await user.click(tier.getByRole('button', { name: 'Icon: No icon' }));
    const search = await screen.findByLabelText('Search icons');
    await user.type(search, 'nothing-like-this');
    expect(await screen.findByText('No icon has that name.')).toBeVisible();
    await user.clear(search);
    await user.type(search, 'server');
    const name = /^server$/i;
    await waitFor(() => {
      expect(screen.queryByText('No icon has that name.')).not.toBeInTheDocument();
    });
    await user.click(
      screen.queryByRole('option', { name }) ?? screen.getByRole('button', { name }),
    );

    expect(await panel('Tier').findByRole('button', { name: /^Icon: server$/i })).toBeVisible();
    expect(await shownAt(user, 'schema.properties.tier')).toEqual(
      property('Tier', { icon: 'server' }),
    );
  });
});

describe('the values that a property allows', () => {
  const addValue = async (
    { user }: Pick<Awaited<ReturnType<typeof open>>, 'user'>,
    item: Queries,
    value: string,
  ): Promise<void> => {
    fill(text(item, 'New value'), value);
    await user.click(item.getByRole('button', { name: 'Add value' }));
  };

  it('are added with a color, and deleted with it', async () => {
    const app = await open(TIER);
    const { user } = app;
    const tier = await edit(user, 'Tier');
    expect(tier.getByText('Any value.')).toBeVisible();
    for (const value of ['gold', 'silver', 'bronze']) await addValue(app, tier, value);
    await user.selectOptions(select(tier, 'Color of gold'), 'Yellow');
    await user.selectOptions(select(tier, 'Color of silver'), 'Gray');
    await user.click(tier.getByRole('button', { name: 'Delete the value silver' }));

    expect(await shownAt(user, 'schema.properties.tier')).toEqual(
      property('Tier', { enum: ['gold', 'bronze'], enumColors: { gold: 'yellow' } }),
    );
  });

  it('leave nothing behind when the last one goes, or its color', async () => {
    const values = { enum: ['a'], enumColors: { a: 'red' } };
    const { user } = await open({ tier: property('Tier', values), size: property('Size', values) });
    const size = await edit(user, 'Size');
    expect(chosen(select(size, 'Color of a'))).toBe('Red');
    await user.selectOptions(select(size, 'Color of a'), 'No color');
    const tier = await edit(user, 'Tier');
    await user.click(tier.getByRole('button', { name: 'Delete the value a' }));

    expect(await shownAt(user, 'schema.properties')).toEqual({
      tier: property('Tier'),
      size: property('Size', { enum: ['a'] }),
    });
  });

  it('are numbers in a number, and none is there twice', async () => {
    const app = await open({ level: property('Level', { type: 'integer' }) });
    const { user } = app;
    const level = await edit(user, 'Level');
    await addValue(app, level, '2');
    await addValue(app, level, '10');
    await user.selectOptions(select(level, 'Color of 10'), 'Blue');
    await addValue(app, level, '2');
    expect(level.getByText('It is there already.')).toBeVisible();

    expect(await shownAt(user, 'schema.properties.level')).toEqual(
      property('Level', { type: 'integer', enum: [2, 10], enumColors: { 10: 'blue' } }),
    );
  });

  it('come back one by one with "Undo"', async () => {
    const app = await open(TIER);
    const { user } = app;
    const tier = await edit(user, 'Tier');
    await addValue(app, tier, 'gold');
    await addValue(app, tier, 'silver');
    await user.click(button('Undo'));

    expect(await shownAt(user, 'schema.properties.tier.enum')).toEqual(['gold']);
  });

  it('are of each item in a list', async () => {
    const app = await open({
      ports: property('Ports', { type: 'array', items: { type: 'integer' } }),
    });
    const { user } = app;
    const ports = await edit(user, 'Ports');
    const each = within(ports.getByRole('group', { name: 'Each item' }));
    await addValue(app, each, '80');
    await user.selectOptions(select(each, 'Color of 80'), 'Green');

    expect(await shownAt(user, 'schema.properties.ports')).toEqual(
      property('Ports', {
        type: 'array',
        items: { type: 'integer', enum: [80], enumColors: { 80: 'green' } },
      }),
    );
  });

  it('are the ones of the default', async () => {
    const { user } = await open({ level: property('Level', { type: 'number', enum: [1, 2] }) });
    const level = await edit(user, 'Level');
    expect(optionsOf(select(level, 'Default'))).toEqual(['None', '1', '2']);
    await user.selectOptions(select(level, 'Default'), '2');

    expect(await shownAt(user, 'schema.properties.level.default')).toBe(2);
  });
});

describe('the rows', () => {
  it('say the type, and whether it is required', async () => {
    await open({ tier: property('Tier'), docs: property('Docs', { format: 'url' }) }, ['docs']);

    const items = main().getAllByRole('listitem');
    const rowOf = (title: string) => items.find((item) => item.contains(button(`Edit ${title}`)));
    expect(rowOf('Tier')).toHaveTextContent('Text');
    expect(rowOf('Tier')).not.toHaveTextContent('Required');
    expect(rowOf('Docs')).toHaveTextContent('Link');
    expect(rowOf('Docs')).toHaveTextContent('Required');
  });

  it('move and open with the keyboard, and the status says where they are', async () => {
    const { user } = await open(THREE);
    button('Move Size up').focus();
    await user.keyboard('{Enter}');
    expect(rows()).toEqual(['Tier', 'Size', 'Docs']);
    expect(main().getByText('Size is now number 2 of 3.')).toBeVisible();
    button('Move Tier down').focus();
    await user.keyboard(' ');
    expect(rows()).toEqual(['Size', 'Tier', 'Docs']);
    expect(main().getByText('Tier is now number 2 of 3.')).toBeVisible();
    button('Edit Docs').focus();
    await user.keyboard('{Enter}');
    expect(panel('Docs').getByRole('combobox', { name: 'Type' })).toBeVisible();

    expect(Object.keys((await shownAt(user, 'schema.properties')) as Json)).toEqual([
      'size',
      'tier',
      'docs',
    ]);
  });

  it('are deleted with the keyboard, also of the required ones, and the focus is not lost', async () => {
    const { user } = await open(THREE, ['docs', 'size']);
    button('Delete Docs').focus();
    await user.keyboard('{Enter}');

    expect(rows()).toEqual(['Tier', 'Size']);
    expect(main().getByText('Docs was deleted. “Undo” brings it back.')).toBeVisible();
    await waitFor(() => {
      expect(document.body).not.toHaveFocus();
    });
    expect(await shownAt(user, 'schema')).toEqual({
      properties: { tier: property('Tier'), size: property('Size') },
      required: ['size'],
    });
  });
});

describe('a relation', () => {
  it('points at another blueprint, to one or to many', async () => {
    const { user } = await open();
    await user.click(tab('relations'));
    const uses = await add(user, 'relations', 'Uses');
    const target = select(uses, 'Blueprint that it points at');
    expect(optionsOf(target).toSorted()).toEqual(['Library', 'Service (this one)', 'Team']);
    await user.selectOptions(target, 'Library');
    await user.click(checkbox(uses, 'Required'));
    expect(await shownAt(user, 'relations')).toEqual({
      uses: relation('Uses', 'library', { required: true }),
    });
  });

  // The API refuses one that is to many and required.
  it('is not required when it is to many', async () => {
    const relations = { uses: relation('Uses', 'library', { required: true }) };
    const { user } = await open({}, [], { relations });
    await user.click(tab('relations'));
    const uses = await edit(user, 'Uses');
    expect(checkbox(uses, 'Required')).toBeChecked();
    await user.click(checkbox(uses, 'To many'));
    expect(uses.queryByRole('checkbox', { name: 'Required' })).not.toBeInTheDocument();

    expect(await shownAt(user, 'relations.uses')).toEqual(
      relation('Uses', 'library', { many: true }),
    );
  });

  it('points at its own blueprint', async () => {
    const { user } = await open({}, [], { relations: { parent: relation('Parent', 'library') } });
    await user.click(tab('relations'));
    const target = select(await edit(user, 'Parent'), 'Blueprint that it points at');
    expect(chosen(target)).toBe('Library');
    await user.selectOptions(target, 'Service (this one)');

    expect(await shownAt(user, 'relations.parent')).toEqual(relation('Parent', 'service'));
  });

  it('keeps a target that is not there, and says it', async () => {
    const relations = { old: relation('Old', 'gone') };
    const { user } = await open({}, [], { relations });
    await user.click(tab('relations'));
    const old = await edit(user, 'Old');

    expect(chosen(select(old, 'Blueprint that it points at'))).toBe('gone, which is not there');
    fill(text(old, 'Title in Spanish'), 'Vieja');
    expect(await shownAt(user, 'relations.old')).toEqual({
      ...relations.old,
      title: { en: 'Old', es: 'Vieja' },
    });
  });
});

describe('the status', () => {
  it('has the same fields as the properties, in its own schema', async () => {
    const { user } = await open(TIER);
    await user.click(tab('status'));
    expect(main().getByText('It has no status properties yet.')).toBeVisible();
    const replicas = await add(user, 'status', 'Replicas');
    await user.selectOptions(select(replicas, 'Type'), 'Whole number');
    fill(replicas.getByLabelText('Lowest number'), '0');
    await user.click(checkbox(replicas, 'Required'));

    const definition = await shown(user);
    expect(definition['statusSchema']).toEqual({
      properties: { replicas: property('Replicas', { type: 'integer', minimum: 0 }) },
      required: ['replicas'],
    });
    expect(definition['schema']).toEqual(schemaOf(TIER)['schema']);
  });

  it('has the pages too, and no timer', async () => {
    const { user } = await open();
    await user.click(tab('status'));
    const offered = optionsOf(select(await add(user, 'status', 'Report'), 'Type'));

    for (const type of ['proto', 'labeledUrl', ...PAGES]) expect(offered).toContain(called(type));
    expect(offered).not.toContain(called('timer'));
  });
});
