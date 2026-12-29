/**
 * Creating and saving a blueprint, and the question before a save that deletes (061 tasks 4.1 and
 * 4.2, design D4 and D5; delta spec catalog-ui-core, "What a change of a blueprint does is said").
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  NEW_PATH,
  ROUTES,
  SERVICE,
  changeJson,
  changeTitle,
  createBlueprintsServer,
  expectSaved,
  findAlert,
  findEditor,
  itemsOf,
  openEditor,
  openTab,
  save,
  scorecardAbout,
  titleField,
  usedByLibrary,
  type BlueprintsServer,
} from '../__fixtures__/blueprint-saves.js';
import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { button, findButton, main } from '../__fixtures__/integrations-ui.js';
import { BROKEN, FORBIDDEN, limited, refusedAt } from '../__fixtures__/scorecards-server.js';

const QUESTION = 'Save these changes?';

let server: BlueprintsServer;
let user: UserEvent;

const identifierField = (): HTMLElement => main().getByRole('textbox', { name: 'Identifier' });

async function openNew() {
  const app = await renderCatalogApp(NEW_PATH, server);
  await findEditor();
  return app;
}

const withoutTier = ({ schema, ...rest }: typeof SERVICE): object => ({
  ...rest,
  schema: { ...schema, properties: { docs: schema.properties.docs } },
});

const requireTier = (definition: typeof SERVICE): object => ({
  ...definition,
  schema: { ...definition.schema, required: ['tier'] },
});

/** Deletes "Tier", presses "Save", and gives the dialog that asks. */
async function deleteTier(): Promise<HTMLElement> {
  await openEditor(server);
  await changeJson(user, withoutTier);
  await save(user);
  return screen.findByRole('dialog', { name: QUESTION });
}

beforeEach(() => {
  stubBrowser();
  user = userEvent.setup();
  server = createBlueprintsServer();
});

afterEach(() => {
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('A new blueprint', () => {
  it('has an identifier from its title, and goes to its page without asking', async () => {
    const { history } = await openNew();

    await user.type(titleField(), 'Open incidents');
    expect(identifierField()).toHaveValue('openIncidents');
    await user.click(button('Create blueprint'));

    await waitFor(() => {
      expect(history.location.pathname).toBe('/settings/blueprints/openIncidents');
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(server.sentTo(ROUTES.create)).toEqual([
      expect.objectContaining({
        identifier: 'openIncidents',
        title: { en: 'Open incidents' },
        schema: expect.objectContaining({ properties: {} }) as unknown,
        relations: {},
      }),
    ]);
    const sidebar = within(screen.getByRole('navigation', { name: 'Catalog' }));
    expect(await sidebar.findByRole('link', { name: 'Open incidents' })).toBeVisible();
  });

  it('keeps the identifier that somebody wrote when the title changes', async () => {
    await openNew();

    await user.type(titleField(), 'Open');
    await user.clear(identifierField());
    await user.type(identifierField(), 'incident');
    await user.type(titleField(), ' incidents');

    expect(identifierField()).toHaveValue('incident');
  });

  it('says at the identifier that another one has it', async () => {
    const { history } = await openNew();

    // The proposal is never one that is there, so somebody else takes it meanwhile.
    server.fail(ROUTES.create, { status: 409, code: 'CATALOG_ALREADY_EXISTS' });
    await user.type(titleField(), 'Service');
    expect(identifierField()).toHaveValue('service2');
    await user.click(button('Create blueprint'));

    await waitFor(() => {
      expect(identifierField()).toBeInvalid();
    });
    expect(identifierField()).toHaveAccessibleDescription(
      expect.stringContaining('Another one has this identifier.'),
    );
    expect(history.location.pathname).toBe(NEW_PATH);
    expect(titleField()).toHaveValue('Service');
  });

  it('sends nothing with an identifier that cannot be used', async () => {
    await openNew();

    await user.type(titleField(), 'Incident');
    await user.clear(identifierField());
    await user.type(identifierField(), '1 incident');
    await user.click(button('Create blueprint'));

    expect(identifierField()).toHaveAccessibleDescription(
      expect.stringContaining('Start with a letter'),
    );
    expect(server.writes()).toEqual([]);
  });
});

describe('Saving', () => {
  it('sends the whole definition with its version, and the next save the new version', async () => {
    await openEditor(server);

    await changeTitle(user, 'Services');
    await save(user);
    await expectSaved();
    await changeTitle(user, 'Our services');
    await save(user);
    await waitFor(() => {
      expect(server.sentTo(ROUTES.update)).toHaveLength(2);
    });

    expect(server.sentTo(ROUTES.update)).toEqual([
      { ...SERVICE, title: { en: 'Services' }, expectedVersion: 1 },
      { ...SERVICE, title: { en: 'Our services' }, expectedVersion: 2 },
    ]);
    await expectSaved();
  });

  it('sends nothing without a title', async () => {
    await openEditor(server);

    await user.clear(titleField());
    await save(user);

    await waitFor(() => {
      expect(titleField()).toBeInvalid();
    });
    expect(titleField()).toHaveAccessibleDescription(expect.stringContaining('Write a title.'));
    expect(server.writes()).toEqual([]);
  });
});

describe('A definition that is not good', () => {
  it.each([
    ['/schema/properties/tier/pattern', 'Properties', 'Pattern', 'Tayzu does not accept this.'],
    [
      '/calculationProperties/cost/calculation',
      'Worked out by Tayzu',
      'Expression',
      'Tayzu does not accept this expression.',
    ],
  ])('opens the tab and the panel of %s, and goes to its field', async (path, tab, name, text) => {
    server.fail(ROUTES.update, refusedAt(path));
    await openEditor(server);
    await changeTitle(user, 'Services');
    await openTab(user, 'Relations');
    await save(user);

    const field = await main().findByRole('textbox', { name });
    await waitFor(() => {
      expect(field).toHaveFocus();
    });
    expect(field).toBeInvalid();
    expect(field).toHaveAccessibleDescription(expect.stringContaining(text));
    expect(main().getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true');
    expect(titleField()).toHaveValue('Services');
  });

  it('says it at the title too', async () => {
    server.fail(ROUTES.update, refusedAt('/title/en'));
    await openEditor(server);
    await changeTitle(user, 'Services');
    await save(user);

    await waitFor(() => {
      expect(titleField()).toHaveFocus();
    });
    expect(titleField()).toHaveAccessibleDescription(
      expect.stringContaining('Tayzu does not accept this.'),
    );
  });

  it('names a part that has no field', async () => {
    server.fail(ROUTES.update, refusedAt('/schema/unevaluated'));
    await openEditor(server);
    await changeTitle(user, 'Services');
    await save(user);

    await findAlert(/Tayzu does not accept “.*unevaluated.*” of the definition\./);
    expect(titleField()).toHaveValue('Services');
  });
});

describe('Entities that would not be valid', () => {
  it('lists them with a link and what is wrong, and keeps the draft', async () => {
    const violation = (entityIdentifier: string, path: string) => ({
      entityIdentifier,
      issues: [{ path, message: SERVER_TEXT }],
    });
    server.fail(ROUTES.update, {
      status: 409,
      code: 'CATALOG_SCHEMA_INCOMPATIBLE',
      data: {
        details: {
          violations: [
            violation('payments', '/spec/properties/tier'),
            violation('checkout', '/spec/relations/owner'),
          ],
          notVisible: 3,
        },
      },
    });
    await openEditor(server);
    await changeTitle(user, 'Services');
    await changeJson(user, requireTier);
    await save(user);

    const alert = await findAlert(
      'Nothing was saved: these entities would not be valid with this definition.',
    );
    const items = itemsOf(alert, 'Entities that would not be valid');
    const wanted = [
      ['payments', /tier/i],
      ['checkout', /owner/i],
    ] as const;
    // The last one says how many they cannot see.
    expect(items).toHaveLength(wanted.length + 1);
    expect(items.at(-1)).toHaveTextContent('And 3 more that you cannot see.');
    for (const [index, [entity, wrong]] of wanted.entries()) {
      const item = items[index] as HTMLElement;
      const link = within(item).getByRole('link', { name: `${entity} (opens in another tab)` });
      expect(link).toHaveAttribute('href', `/catalog/service/${entity}`);
      expect(link).toHaveAttribute('target', '_blank');
      expect(item).toHaveTextContent(wrong);
    }
    expect(titleField()).toHaveValue('Services');
    expect(screen.queryByText('Saved.')).not.toBeInTheDocument();

    // The draft is whole: once they fit, the same is sent again.
    server.fail(ROUTES.update, undefined);
    await save(user);
    await expectSaved();
    const [first, second] = server.sentTo(ROUTES.update);
    expect(second).toEqual(first);
    expect(second).toMatchObject({ schema: { required: ['tier'] }, title: { en: 'Services' } });
  });
});

describe('What the server refuses', () => {
  it('names the properties of other blueprints that use it', async () => {
    server.fail(ROUTES.update, usedByLibrary);
    await openEditor(server);
    await changeTitle(user, 'Services');
    await save(user);

    const alert = await findAlert('Nothing was saved: Tayzu works out these properties');
    const items = itemsOf(alert, 'Properties that use it');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent(/^(openCount|Open count), of library$/i);
    expect(titleField()).toHaveValue('Services');
  });

  it.each([
    ['a limit', limited('maxProperties'), 'The definition has more than Tayzu allows'],
    ['a failure', BROKEN, 'The blueprint could not be saved. Try again later.'],
    ['no permission', FORBIDDEN, 'You may not do this.'],
  ])('says %s, and keeps the draft', async (_name, failure, text) => {
    server.fail(ROUTES.update, failure);
    await openEditor(server);
    await changeTitle(user, 'Services');
    await save(user);

    await findAlert(text);
    expect(titleField()).toHaveValue('Services');
    expect(server.sentTo(ROUTES.update)).toHaveLength(1);
  });
});

describe('Another version', () => {
  it('overwrites nothing, and loads the new one when they ask for it', async () => {
    await openEditor(server);
    server.saveElsewhere('Of somebody else');
    await changeTitle(user, 'Mine');
    await save(user);

    await findAlert('Somebody else saved another version. Nothing was overwritten.');
    expect(titleField()).toHaveValue('Mine');
    await user.click(await findButton('Load the new version'));
    await waitFor(() => {
      expect(titleField()).toHaveValue('Of somebody else');
    });

    await changeTitle(user, 'Mine again');
    await save(user);
    await expectSaved();
    expect(server.sentTo(ROUTES.update).map((body) => body?.['expectedVersion'])).toEqual([1, 2]);
  });
});

describe('A property that a scorecard uses', () => {
  it('names it and the scorecard, and saves once when they confirm', async () => {
    server = createBlueprintsServer({
      scorecards: [
        scorecardAbout('production-readiness', 'Production readiness', 'tier'),
        scorecardAbout('documentation', 'Documentation', 'docs'),
      ],
    });
    const dialog = await deleteTier();

    expect(itemsOf(dialog, 'What changes').map(({ textContent }) => textContent)).toEqual([
      'Tier is deleted',
    ]);
    expect(await within(dialog).findByText('Production readiness')).toBeVisible();
    expect(dialog).toHaveTextContent(
      'Scorecards that use it, with rules that could not be checked',
    );
    expect(dialog).not.toHaveTextContent('Documentation');
    expect(dialog).toHaveTextContent('Workflows and integrations that use it are not looked for.');
    expect(
      server.callsTo(ROUTES.scorecards).map(({ url }) => url.searchParams.get('blueprint')),
    ).toContain('service');
    expect(server.writes()).toEqual([]);

    await user.click(within(dialog).getByRole('button', { name: 'Save anyway' }));
    await expectSaved();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(server.sentTo(ROUTES.update)).toEqual([{ ...withoutTier(SERVICE), expectedVersion: 1 }]);
  });

  it('says that no scorecard uses it, and sends nothing after "Cancel"', async () => {
    server = createBlueprintsServer({
      scorecards: [scorecardAbout('documentation', 'Documentation', 'docs')],
    });
    const dialog = await deleteTier();

    expect(await within(dialog).findByText('No scorecard uses it.')).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(server.writes()).toEqual([]);
    const area = main().getByRole<HTMLTextAreaElement>('textbox', { name: 'Definition' });
    expect(JSON.parse(area.value)).toEqual(withoutTier(SERVICE));
  });

  it.each([
    ['the list', ROUTES.scorecards],
    ['one of them', ROUTES.scorecard],
  ])('says that %s could not be read', async (_name, route) => {
    server = createBlueprintsServer({
      scorecards: [scorecardAbout('production-readiness', 'Production readiness', 'tier')],
    });
    server.fail(route, FORBIDDEN);
    const dialog = await deleteTier();

    expect(
      await within(dialog).findByText(
        'The scorecards could not be read, so Tayzu cannot say which ones use it.',
      ),
    ).toBeVisible();
    expect(dialog).not.toHaveTextContent('No scorecard uses it.');
    expect(within(dialog).getByRole('button', { name: 'Save anyway' })).toBeEnabled();
  });
});

describe('The question before a save', () => {
  it('lists a relation that is deleted, another type and another target', async () => {
    const { owner } = SERVICE.relations;
    const second = { ...owner, title: { en: 'Second' } };
    await openEditor(server);
    await changeJson(user, (definition) => ({ ...definition, relations: { owner, second } }));
    await save(user);
    await expectSaved();

    await changeJson(user, (definition) => ({
      ...definition,
      schema: {
        ...definition.schema,
        properties: {
          ...definition.schema.properties,
          tier: { type: 'number', title: { en: 'Tier' } },
        },
      },
      relations: { second: { ...second, target: 'library' } },
    }));
    await save(user);

    const dialog = await screen.findByRole('dialog', { name: QUESTION });
    const texts = itemsOf(dialog, 'What changes').map(({ textContent }) => textContent);
    expect(texts.toSorted()).toEqual([
      'Owner is deleted',
      'Second points at something else',
      'Tier has another type',
    ]);
    expect(server.sentTo(ROUTES.update)).toHaveLength(1);
  });

  it('saves what it was about, and keeps what was changed meanwhile', async () => {
    let release = (): void => undefined;
    const read = new Promise<void>((resolve) => {
      release = resolve;
    });
    await openEditor({
      ...server,
      fetch: async (input, init) => {
        if (new URL(input.url).pathname === '/v1/scorecards') await read;
        return server.fetch(input, init);
      },
    });
    await changeJson(user, withoutTier);
    await save(user);
    await changeJson(user, ({ schema, ...rest }) => ({
      ...rest,
      schema: { ...schema, properties: {} },
    }));
    release();

    const dialog = await screen.findByRole('dialog', { name: QUESTION });
    expect(itemsOf(dialog, 'What changes').map(({ textContent }) => textContent)).toEqual([
      'Tier is deleted',
    ]);
    await user.click(within(dialog).getByRole('button', { name: 'Save anyway' }));
    await waitFor(() => {
      expect(server.sentTo(ROUTES.update)).toHaveLength(1);
    });
    expect(server.sentTo(ROUTES.update)).toEqual([{ ...withoutTier(SERVICE), expectedVersion: 1 }]);

    await expectSaved();
    const area = main().getByRole<HTMLTextAreaElement>('textbox', { name: 'Definition' });
    expect(JSON.parse(area.value)).toMatchObject({ schema: { properties: {} } });
    expect(area.value).not.toContain('"docs"');
    await save(user);
    const next = await screen.findByRole('dialog', { name: QUESTION });
    expect(itemsOf(next, 'What changes').map(({ textContent }) => textContent)).toEqual([
      'Docs is deleted',
    ]);
  });

  it('is not there for another order, another title or a new property', async () => {
    const { tier, docs } = SERVICE.schema.properties;
    const link = { type: 'string', format: 'url', title: { en: 'Link' } };
    await openEditor(server);
    await changeJson(user, (definition) => ({
      ...definition,
      schema: {
        ...definition.schema,
        properties: { docs: { ...docs, title: { en: 'Documents' } }, tier, link },
      },
    }));
    await save(user);

    await expectSaved();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const sent = server.sentTo(ROUTES.update)[0]?.['schema'] as typeof SERVICE.schema;
    expect(Object.keys(sent.properties)).toEqual(['docs', 'tier', 'link']);
  });
});
