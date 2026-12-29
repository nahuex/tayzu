/** The list of the blueprints, and the editor of one with its JSON (061 tasks 3.1 and 3.2). */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { button, main } from '../__fixtures__/integrations-ui.js';

import {
  LIST_PATH,
  NEW_PATH,
  VERSION,
  add,
  blueprint,
  createBlueprintsServer,
  definitionField,
  edit,
  editorPath,
  fill,
  openEditor,
  property,
  relation,
  rows,
  save,
  schemaOf,
  shown,
  shownAt,
  tab,
  type Json,
  type Role,
  type Tab,
} from './__fixtures__/blueprints-app.js';

const TEAM = blueprint('_team', 'Team', schemaOf({ slack: property('Slack') }));
const LIBRARY = blueprint('library', 'Library');
const SERVICE = blueprint('service', 'Service', {
  ...schemaOf({ tier: property('Tier'), docs: property('Docs', { format: 'url' }) }, ['tier']),
  relations: { uses: relation('Uses', 'library', { many: true }) },
});
const ALL = [TEAM, LIBRARY, SERVICE];
const OF_SERVICE = [SERVICE, LIBRARY, TEAM];

const both = (en: string): Json => ({ en, es: `${en} (es)` });

/** Every keyword of every kind. */
const FULL = {
  title: both('Everything'),
  description: both('What it is'),
  icon: 'server',
  schema: {
    properties: {
      text: {
        type: 'string',
        title: both('Text'),
        icon: 'tag',
        minLength: 1,
        maxLength: 9,
        pattern: '^[a-z]+$',
        enum: ['b', 'a'],
        enumColors: { b: 'red', a: 'green' },
        default: 'a',
      },
      date: { type: 'string', title: both('Date'), format: 'date-time' },
      link: { type: 'string', title: both('Link'), format: 'url' },
      email: { type: 'string', title: both('Email'), format: 'email', default: 'a@example.com' },
      notes: { type: 'string', title: both('Notes'), format: 'markdown' },
      config: { type: 'string', title: both('Config'), format: 'yaml' },
      cost: { type: 'number', title: both('Cost'), minimum: 0.5, maximum: 10, default: 0.5 },
      level: {
        type: 'integer',
        title: both('Level'),
        enum: [2, 1],
        enumColors: { 2: 'blue' },
        default: 2,
      },
      live: { type: 'boolean', title: both('Live'), default: false },
      tags: {
        type: 'array',
        title: both('Tags'),
        icon: 'tags',
        items: {
          type: 'string',
          minLength: 1,
          maxLength: 5,
          pattern: 'x',
          enum: ['x'],
          enumColors: { x: 'gray' },
          default: 'x',
        },
        minItems: 0,
        maxItems: 4,
        uniqueItems: false,
      },
      ports: { type: 'array', title: both('Ports'), items: { type: 'integer', minimum: 1 } },
      raw: { type: 'object', title: both('Raw') },
    },
    required: ['text', 'cost'],
  },
  statusSchema: {
    properties: { health: { type: 'string', title: both('Health'), enum: ['ok'] } },
    required: ['health'],
  },
  relations: {
    parent: { title: both('Parent'), target: 'full', many: false, required: true },
    uses: { title: both('Uses'), target: 'library', many: true, required: false },
  },
  mirrorProperties: {
    above: { title: both('Above'), icon: 'star', path: 'parent.parent.status:health' },
  },
  calculationProperties: {
    risk: {
      title: both('Risk'),
      icon: 'star',
      type: 'string',
      calculation: '.properties.text // "low"',
      colorized: true,
      colors: { low: 'green' },
    },
    many: { title: both('Many'), type: 'array', items: { type: 'number' }, calculation: '[1]' },
    when: { title: both('When'), type: 'string', format: 'date-time', calculation: '.updatedAt' },
  },
  aggregationProperties: {
    mean: {
      title: both('Mean'),
      icon: 'star',
      target: 'full',
      calculationSpec: {
        calculationBy: 'property',
        func: 'average',
        property: 'cost',
        averageOf: 'week',
        measureTimeBy: 'date',
      },
      query: {
        combinator: 'or',
        rules: [
          { property: 'live', operator: '=', value: true },
          { relation: 'parent', operator: 'isNotEmpty' },
        ],
      },
      pathFilter: [{ path: ['parent'], fromBlueprint: 'full' }],
    },
  },
};

const isOff = (name: Tab): boolean => tab(name).matches(':disabled, [aria-disabled="true"]');
const leaveDialog = { name: 'Leave without saving?' };
const inSidebar = async (name: string): Promise<HTMLElement> =>
  within(await screen.findByRole('navigation', { name: 'Catalog' })).findByRole('link', {
    name,
  });

async function open(path: string, role: Role = 'admin', blueprints = ALL) {
  const user = userEvent.setup();
  const app = await renderCatalogApp(path, createBlueprintsServer(blueprints, role));
  await screen.findByRole('main');
  return { ...app, user };
}

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the list of the blueprints', () => {
  it('has each one with its identifier and what it has, and the ones of the system last', async () => {
    await open(LIST_PATH);

    expect(await main().findByRole('heading', { level: 1, name: 'Blueprints' })).toBeVisible();
    const table = within(await main().findByRole('table'));
    expect(table.getAllByRole('columnheader').map(({ textContent }) => textContent)).toEqual(
      expect.arrayContaining(['Blueprint', 'Identifier', 'Properties', 'Relations']),
    );
    const [, library, service, team] = table.getAllByRole('row');
    expect(library).toHaveTextContent(/Library.*library.*0.*0/);
    expect(service).toHaveTextContent(/Service.*service.*2.*1/);
    expect(table.getByRole('link', { name: 'Service' })).toHaveAttribute(
      'href',
      editorPath('service'),
    );
    expect(team).toHaveTextContent(/Team.*_team/);
    expect(team).toHaveTextContent('Of Tayzu: it cannot be changed.');
    expect(table.queryByRole('link', { name: 'Team' })).not.toBeInTheDocument();
    expect(main().getByRole('link', { name: 'New blueprint' })).toHaveAttribute('href', NEW_PATH);
  });

  it('says that there are none', async () => {
    await open(LIST_PATH, 'admin', []);

    expect(await main().findByText('There are no blueprints yet.')).toBeVisible();
    expect(main().getByRole('link', { name: 'New blueprint' })).toHaveAttribute('href', NEW_PATH);
  });
});

describe('somebody who is not an administrator', () => {
  it.each([LIST_PATH, editorPath('service'), NEW_PATH])('does not see %s', async (path) => {
    await open(path, 'member');

    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeVisible();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
  });

  it('has no "Edit blueprint" in the table, and no item in the menu', async () => {
    const { user } = await open('/catalog/service', 'member');
    await main().findByRole('heading', { level: 1, name: 'Service' });

    expect(main().queryByRole('link', { name: 'Edit blueprint' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'User menu' }));
    const menu = within(await screen.findByRole('menu'));
    expect(menu.queryByRole('menuitem', { name: 'Blueprints' })).not.toBeInTheDocument();
  });
});

describe('the ways to the editor', () => {
  it.each(['owner', 'admin'] as const)('are the menu and the table for an %s', async (role) => {
    const { user, history } = await open('/catalog/service', role);

    expect(await main().findByRole('link', { name: 'Edit blueprint' })).toHaveAttribute(
      'href',
      editorPath('service'),
    );
    await user.click(screen.getByRole('button', { name: 'User menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Blueprints' }));
    await waitFor(() => {
      expect(history.location.pathname).toBe(LIST_PATH);
    });
  });

  it.each([
    ['an administrator, with no blueprint', 'admin', [], true],
    ['an administrator, with one', 'admin', [SERVICE], false],
    ['a member, with no blueprint', 'member', [], false],
  ] as const)('are on the start page: %s', async (_who, role, blueprints, isThere) => {
    await open('/', role, [...blueprints]);
    await main().findByText(blueprints.length === 0 ? 'No blueprints yet.' : 'Service');

    const links = main().queryAllByRole('link', { name: 'New blueprint' });
    expect(links.map((link) => link.getAttribute('href'))).toEqual(isThere ? [NEW_PATH] : []);
  });
});

describe('the editor', () => {
  it('has the titles above, and six tabs', async () => {
    await openEditor(OF_SERVICE);

    expect(main().getByRole('heading', { level: 1, name: 'Service' })).toBeVisible();
    expect(main().getByRole('textbox', { name: 'Title in English' })).toHaveValue('Service');
    expect(main().getByRole('textbox', { name: 'Title in Spanish' })).toHaveValue('');
    expect(main().getByRole('textbox', { name: 'Description in English' })).toHaveValue('');
    expect(main().getByRole('textbox', { name: 'Description in Spanish' })).toHaveValue('');
    expect(
      main()
        .getAllByRole('tab')
        .map(({ textContent }) => textContent),
    ).toEqual(['Properties', 'Relations', 'Worked out by Tayzu', 'Status', 'JSON', 'Permissions']);
    expect(rows()).toEqual(['Tier', 'Docs']);
  });

  it('writes in the JSON what the form changes', async () => {
    const { user } = await openEditor(OF_SERVICE);
    fill(main().getByRole('textbox', { name: 'Title in Spanish' }), 'Servicio');
    fill(main().getByRole('textbox', { name: 'Description in English' }), 'What runs');
    await add(user, 'properties', 'Owner');

    expect(await shown(user)).toMatchObject({
      title: { en: 'Service', es: 'Servicio' },
      description: { en: 'What runs' },
      schema: { properties: { owner: { type: 'string', title: { en: 'Owner' } } } },
    });

    fill(main().getByRole('textbox', { name: 'Title in Spanish' }), '');
    fill(main().getByRole('textbox', { name: 'Description in English' }), '');
    const definition = await shown(user);
    expect(definition['title']).toEqual({ en: 'Service' });
    expect(definition).not.toHaveProperty('description');
  });

  it('shows in the form what the JSON changes, and an unknown key stays', async () => {
    const { user } = await openEditor(OF_SERVICE);
    const definition = await shown(user);
    const changed = {
      ...definition,
      title: { en: 'Component' },
      note: ['kept'],
      ...schemaOf({ docs: property('Docs', { future: { a: 1 } }), size: property('Size') }),
    };
    fill(definitionField(), JSON.stringify(changed));

    await user.click(tab('properties'));
    expect(rows()).toEqual(['Docs', 'Size']);
    expect(main().getByRole('textbox', { name: 'Title in English' })).toHaveValue('Component');
    const docs = await edit(user, 'Docs');
    fill(docs.getByRole('textbox', { name: 'Title in English' }), 'Manual');

    expect(await shown(user)).toEqual({
      ...changed,
      ...schemaOf({ docs: property('Manual', { future: { a: 1 } }), size: property('Size') }),
    });
  });

  it('sends everything else as it was when only the title changes', async () => {
    const { user, server } = await openEditor([blueprint('full', '', FULL), LIBRARY]);
    // Each panel opens, and none of them writes anything.
    for (const name of ['properties', 'relations', 'computed', 'status'] as const) {
      await user.click(tab(name));
      for (const title of rows()) await edit(user, String(title));
    }
    fill(main().getAllByRole('textbox', { name: 'Title in English' })[0] as HTMLElement, 'Other');

    const sent = await save(user, server);
    const expected = { ...FULL, title: { ...FULL.title, en: 'Other' } };
    expect(sent).toEqual(expected);
    // The order of the properties is the order of the table.
    expect(JSON.stringify(sent['schema'])).toBe(JSON.stringify(expected.schema));
    expect(server.updates[0]?.['expectedVersion']).toBe(VERSION);
  }, 20_000);

  it.each([
    ['is not JSON', '{\n  "title": { "en": "Mine" },\n  "schema": oops\n}', 'look at line 3.'],
    ['has a list in place of an object', '{ "schema": [] }', 'cannot be shown in the other tabs'],
  ])('waits in the other tabs while the JSON %s', async (_what, written, message) => {
    const { user } = await openEditor(OF_SERVICE);
    const before = await shown(user);
    fill(definitionField(), written);

    expect(definitionField()).toHaveAccessibleDescription(expect.stringContaining(message));
    expect(definitionField()).toHaveValue(written);
    for (const name of ['properties', 'relations', 'computed', 'status'] as const) {
      expect(isOff(name)).toBe(true);
    }

    await user.click(button('Undo'));
    expect(JSON.parse(definitionField().value)).toEqual(before);
    expect(isOff('properties')).toBe(false);
  });

  it('takes the last change back with "Undo"', async () => {
    const { user } = await openEditor(OF_SERVICE);
    const before = await shown(user);
    await user.click(tab('properties'));
    await user.click(button('Delete Tier'));
    await user.click(button('Delete Docs'));

    await user.click(button('Undo'));
    expect(rows()).toEqual(['Docs']);
    await user.click(button('Undo'));
    expect(await shown(user)).toEqual(before);
  });

  it('asks before leaving with a change', async () => {
    const { user, history } = await openEditor(OF_SERVICE);
    await user.click(button('Delete Tier'));
    await user.click(await inSidebar('Library'));

    const dialog = within(await screen.findByRole('dialog', leaveDialog));
    expect(dialog.getByText('What you changed in the blueprint is lost.')).toBeVisible();
    await user.click(dialog.getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(history.location.pathname).toBe(editorPath('service'));
    expect(rows()).toEqual(['Docs']);
  });

  it('does not ask when nothing changed', async () => {
    const { user, history } = await openEditor(OF_SERVICE);
    await user.click(await inSidebar('Library'));

    await waitFor(() => {
      expect(history.location.pathname).toBe('/catalog/library');
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows 200 properties, and opens one', async () => {
    const names = Array.from({ length: 200 }, (_item, index) => `p${String(index + 1)}`);
    const { user } = await openEditor([
      blueprint(
        'large',
        'Large',
        schemaOf(Object.fromEntries(names.map((name) => [name, property(name.toUpperCase())]))),
      ),
    ]);
    expect(rows()).toHaveLength(200);

    await edit(user, 'P3');
    const last = await edit(user, 'P150');
    expect(last.getByRole('textbox', { name: 'Title in English' })).toHaveValue('P150');
    expect(main().getAllByRole('combobox', { name: 'Type' })).toHaveLength(1);
  }, 20_000);

  it('does not open for a blueprint of the system', async () => {
    await open(editorPath('_team'));

    expect(
      await main().findByText('This blueprint is of Tayzu, and nobody can change it.'),
    ).toBeVisible();
    expect(main().queryByRole('tab')).not.toBeInTheDocument();
    expect(main().queryByRole('textbox')).not.toBeInTheDocument();
    expect(main().queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  it('starts empty for a new one, and creates it', async () => {
    const user = userEvent.setup();
    const server = createBlueprintsServer(ALL);
    await renderCatalogApp(NEW_PATH, server);
    await screen.findByRole('main');
    await main().findByRole('heading', { level: 1, name: 'New blueprint' });
    expect(main().getByText('It has no properties yet.')).toBeVisible();

    fill(main().getByRole('textbox', { name: 'Title in English' }), 'Cluster');
    expect(main().getByRole('textbox', { name: 'Identifier' })).toHaveValue('cluster');
    await add(user, 'properties', 'Region');
    expect(await shownAt(user, 'schema.properties.region.type')).toBe('string');
    await user.click(button('Create blueprint'));

    await waitFor(() => {
      expect(server.creations).toHaveLength(1);
    });
    expect(server.creations[0]).toMatchObject({
      identifier: 'cluster',
      title: { en: 'Cluster' },
      schema: { properties: { region: { type: 'string', title: { en: 'Region' } } } },
    });
  });
});
