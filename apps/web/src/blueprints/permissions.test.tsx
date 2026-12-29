/**
 * The tab "Permissions" of a blueprint (014 task 5.1, design D1, D2 and D6; delta spec
 * auth-and-rbac, "A blueprint has its own permissions" and "A property has its own list").
 */
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  EDITOR_PATH,
  NEW_PATH,
  ROUTES,
  SERVICE,
  STEP_UP,
  changeJson,
  changeTitle,
  expectSaved,
  findAlert,
  findEditor,
  itemsOf,
  openEditor,
  openTab,
  save,
  titleField,
} from '../__fixtures__/blueprint-saves.js';
import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { button, main, verify } from '../__fixtures__/integrations-ui.js';
import {
  ACTIONS,
  GENERAL,
  LISTED,
  PERMISSION_ROUTES,
  addField,
  addPerson,
  addTeam,
  chooseRule,
  createPermissionsServer,
  entriesOf,
  expectPermissionsSaved,
  group,
  openChoice,
  openPermissions,
  savePermissions,
  writer,
  type PermissionsDocument,
  type PermissionsServer,
} from '../__fixtures__/permissions-server.js';
import { BROKEN, limited, refusedAt } from '../__fixtures__/scorecards-server.js';
import { navigateToExternal } from '../lib/navigate-away.js';
import { resetSessionStores } from '../state/session-stores.js';

vi.mock('../lib/navigate-away.js', () => ({ navigateToExternal: vi.fn() }));

const DRAFT_KEY = 'tayzu.blueprintDraft';
const REAUTHORIZATION_URL = 'https://connect.visma.com/connect/authorize?client_id=tayzu&state=s1';
const UNSAVED = 'These permissions are not saved yet.';
const NOBODY = 'With nobody in the list, only administrators and moderators can.';
const UNREADABLE =
  'What is saved cannot be read, so only administrators and moderators write here. Choose the lists again and save them.';
const OWNER_LIMIT =
  'This list does not let them give an entity to a team that is not theirs, nor take the one of another team, unless the owner has a list of its own.';
const GONE = 'does not exist any more: it gives nothing to anybody';
const RETURNED = 'This is what you had chosen. It is not saved yet: press “Save permissions”.';
const SAVED: PermissionsDocument = {
  entities: {
    register: { teams: ['platform'] },
    update: { roles: ['member'], ownedByTeam: true },
    updateProperties: { tier: { teams: ['security'] } },
  },
};
/** A read that the server fails is tried once more, after a second. */
const SLOW = { timeout: 5000 };

let server: PermissionsServer;
let user: UserEvent;

const radio = (action: string, name: string): HTMLElement =>
  within(group(action)).getByRole('radio', { name });
const checkbox = (of: string, name: string): HTMLElement =>
  within(group(of)).getByRole('checkbox', { name });
const press = (of: string, name: string): Promise<void> =>
  user.click(within(group(of)).getByRole('button', { name }));

/** Lets what is pending happen, before counting. */
const settle = (): Promise<void> =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));

const sent = (): readonly unknown[] => server.sentTo(PERMISSION_ROUTES.set);

beforeEach(() => {
  stubBrowser();
  window.sessionStorage.clear();
  vi.mocked(navigateToExternal).mockReset();
  user = userEvent.setup();
  server = createPermissionsServer();
});

afterEach(() => {
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetSessionStores();
});

describe('The tab', () => {
  it('is in a blueprint that is saved, and not in a new one', async () => {
    await openEditor(server);
    expect(main().getByRole('tab', { name: 'Permissions' })).toBeVisible();
    cleanup();

    await renderCatalogApp(NEW_PATH, server);
    await findEditor();
    expect(main().getByRole('tab', { name: 'Properties' })).toBeVisible();
    expect(main().queryByRole('tab', { name: 'Permissions' })).not.toBeInTheDocument();
  });

  it('reads nothing until it is opened', async () => {
    await openEditor(server);
    await settle();
    expect(server.callsTo(PERMISSION_ROUTES.get)).toEqual([]);
    expect(server.callsTo(PERMISSION_ROUTES.workflows)).toEqual([]);

    await openTab(user, 'Permissions');
    await main().findByRole('group', { name: ACTIONS.register });
    expect(server.callsTo(PERMISSION_ROUTES.get)).toHaveLength(1);
  });

  it('keeps what was chosen when another tab is opened', async () => {
    await openPermissions(user, server);
    await chooseRule(user, ACTIONS.update, LISTED);
    await addTeam(user, ACTIONS.update, 'Security team');
    await openTab(user, 'Relations');
    expect(main().queryByRole('group', { name: ACTIONS.update })).not.toBeInTheDocument();
    await openTab(user, 'Permissions');

    expect(itemsOf(group(ACTIONS.update), 'Teams')).toHaveLength(1);
    expect(main().getByText(UNSAVED)).toBeVisible();
  });

  it('says that the permissions could not be loaded', async () => {
    server.fail(PERMISSION_ROUTES.get, BROKEN);
    await openEditor(server);
    await openTab(user, 'Permissions');

    const text = 'The permissions could not be loaded. Try again later.';
    expect(await main().findByText(text, undefined, SLOW)).toBeVisible();
    expect(main().queryByRole('button', { name: 'Save permissions' })).not.toBeInTheDocument();
  });
});

describe('The list of an action', () => {
  it('is not there when nothing was said, and the general rule is explained', async () => {
    await openPermissions(user, server);

    for (const [action, text] of [
      [ACTIONS.register, 'Any member, for a team of theirs or with no owner.'],
      [ACTIONS.update, 'Any member of the team that owns it. With no owner, any member.'],
      [ACTIONS.unregister, 'Only the member who created it.'],
    ] as const) {
      expect(radio(action, GENERAL)).toBeChecked();
      expect(radio(action, LISTED)).not.toBeChecked();
      expect(group(action)).toHaveTextContent(text);
      expect(within(group(action)).queryByRole('checkbox')).not.toBeInTheDocument();
    }
    expect(main().queryByText(UNSAVED)).not.toBeInTheDocument();
  });

  it('is shown as it was saved', async () => {
    server = createPermissionsServer({ permissions: SAVED });
    await openPermissions(user, server);

    expect(radio(ACTIONS.register, LISTED)).toBeChecked();
    const [team] = itemsOf(group(ACTIONS.register), 'Teams');
    expect(team).toHaveTextContent('platform');
    expect(checkbox(ACTIONS.register, 'Any member')).not.toBeChecked();
    expect(checkbox(ACTIONS.update, 'Any member')).toBeChecked();
    expect(checkbox(ACTIONS.update, 'Who belongs to the team that owns the entity')).toBeChecked();
    expect(within(group(ACTIONS.update)).queryByRole('list')).not.toBeInTheDocument();
    expect(radio(ACTIONS.unregister, GENERAL)).toBeChecked();
    expect(itemsOf(group('Tier'), 'Teams')[0]).toHaveTextContent('security');
    expect(main().queryByText(UNSAVED)).not.toBeInTheDocument();
  });

  it('starts empty, and the general rule removes it', async () => {
    await openPermissions(user, server);
    await chooseRule(user, ACTIONS.register, LISTED);

    const register = within(group(ACTIONS.register));
    expect(register.getByText(NOBODY)).toBeVisible();
    expect(register.queryByRole('list')).not.toBeInTheDocument();
    expect(group(ACTIONS.register)).not.toHaveTextContent('for a team of theirs or with no owner');

    await user.click(checkbox(ACTIONS.register, 'Any member'));
    expect(register.queryByText(NOBODY)).not.toBeInTheDocument();
    await chooseRule(user, ACTIONS.register, GENERAL);
    expect(register.queryByRole('checkbox')).not.toBeInTheDocument();

    await chooseRule(user, ACTIONS.register, LISTED);
    expect(checkbox(ACTIONS.register, 'Any member')).not.toBeChecked();
  });

  it('to change says what it does not let them do with the owner', async () => {
    await openPermissions(user, server);
    expect(main().queryByText(OWNER_LIMIT)).not.toBeInTheDocument();

    await chooseRule(user, ACTIONS.register, LISTED);
    await chooseRule(user, ACTIONS.unregister, LISTED);
    expect(main().queryByText(OWNER_LIMIT)).not.toBeInTheDocument();

    await chooseRule(user, ACTIONS.update, LISTED);
    expect(group(ACTIONS.update)).toHaveTextContent(OWNER_LIMIT);
    expect(main().getAllByText(OWNER_LIMIT)).toHaveLength(1);

    await chooseRule(user, ACTIONS.update, GENERAL);
    expect(main().queryByText(OWNER_LIMIT)).not.toBeInTheDocument();
  });

  it('has the team that will own the entity only when it is registered', async () => {
    await openPermissions(user, server);
    const owner = 'Who belongs to the team that owns the entity';
    const newOwner = 'Who belongs to the team that will own the entity';

    for (const [action, name, other] of [
      [ACTIONS.register, newOwner, owner],
      [ACTIONS.update, owner, newOwner],
      [ACTIONS.unregister, owner, newOwner],
    ] as const) {
      await chooseRule(user, action, LISTED);
      expect(checkbox(action, name)).not.toBeChecked();
      expect(within(group(action)).queryByRole('checkbox', { name: other })).toBeNull();
    }
  });

  it('gets a team that is searched, and loses it', async () => {
    await openPermissions(user, server);
    await chooseRule(user, ACTIONS.update, LISTED);
    const update = within(group(ACTIONS.update));
    const dialog = await openChoice(
      user,
      update.getByRole('button', { name: 'Add team' }),
      'Add a team',
    );
    expect(await dialog.findByRole('option', { name: /Platform team/ })).toBeVisible();
    await user.type(dialog.getByRole('combobox', { name: 'Name or identifier' }), 'secu');
    await waitFor(() => {
      expect(dialog.queryByRole('option', { name: /Platform team/ })).not.toBeInTheDocument();
    });
    await user.click(await dialog.findByRole('option', { name: /Security team/ }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    const teams = itemsOf(group(ACTIONS.update), 'Teams');
    expect(teams).toHaveLength(1);
    expect(teams[0]).toHaveTextContent('security');
    expect(update.queryByRole('list', { name: 'People' })).not.toBeInTheDocument();

    await press(ACTIONS.update, 'Remove security');
    expect(update.queryByRole('list', { name: 'Teams' })).not.toBeInTheDocument();
    expect(update.getByText(NOBODY)).toBeVisible();
  });

  it('gets a person, and no service account nor anybody disabled is offered', async () => {
    await openPermissions(user, server);
    await chooseRule(user, ACTIONS.unregister, LISTED);
    const dialog = await openChoice(
      user,
      within(group(ACTIONS.unregister)).getByRole('button', { name: 'Add person' }),
      'Add a person',
    );

    const ana = await dialog.findByRole('option', { name: /Ana Ruiz/ });
    expect(dialog.getAllByRole('option')).toEqual([ana]);
    // The search leaves them out, so that nobody is lost between pages.
    const [search] = server.sentTo(PERMISSION_ROUTES.searchPeople);
    expect(JSON.stringify(search?.['query'])).toMatch(/(?=.*"status")(?=.*"accountKind")/);
    await user.click(ana);

    const people = await within(group(ACTIONS.unregister)).findByRole('list', { name: 'People' });
    expect(within(people).getByRole('listitem')).toHaveTextContent('ana@example.com');
  });

  it('says which team and which person do not exist any more', async () => {
    server = createPermissionsServer({
      permissions: {
        entities: {
          update: {
            teams: ['platform', 'old-team'],
            users: ['ana@example.com', 'gone@example.com'],
          },
        },
      },
    });
    await openPermissions(user, server);

    for (const [name, known, gone] of [
      ['Teams', 'platform', 'old-team'],
      ['People', 'ana@example.com', 'gone@example.com'],
    ] as const) {
      const items = itemsOf(group(ACTIONS.update), name);
      expect(items).toHaveLength(2);
      expect(items.find((item) => item.textContent.includes(known))).not.toHaveTextContent(GONE);
      expect(items.find((item) => item.textContent.includes(gone))).toHaveTextContent(GONE);
    }
  });
});

describe('The list of a property or a relation', () => {
  it('is added and removed, with the same choices as the one of an action', async () => {
    await openPermissions(user, server);
    expect(
      main().getByRole('heading', { name: 'Properties and relations with their own list' }),
    ).toBeVisible();
    await addField(user, 'Tier');
    await addField(user, 'Owner');
    await addTeam(user, 'Tier', 'Security team');
    await user.click(checkbox('Owner', 'Who belongs to the team that owns the entity'));

    expect(itemsOf(group('Tier'), 'Teams')[0]).toHaveTextContent('security');
    await user.click(button('Remove the list of Tier'));
    expect(main().queryByRole('group', { name: 'Tier' })).not.toBeInTheDocument();
    await savePermissions(user);

    await expectPermissionsSaved();
    expect(sent()).toEqual([
      { permissions: { entities: { updateRelations: { owner: { ownedByTeam: true } } } } },
    ]);
  });

  it('is offered for what is saved in the blueprint and has none', async () => {
    server = createPermissionsServer({ permissions: SAVED });
    await openEditor(server);
    await changeJson(user, ({ schema, ...rest }) => ({
      ...rest,
      schema: { ...schema, properties: { extra: { type: 'string', title: { en: 'Extra' } } } },
    }));
    await openTab(user, 'Permissions');

    const select = within(await main().findByRole('combobox', { name: 'Property or relation' }));
    expect(select.getByRole('option', { name: 'Docs' })).toBeInTheDocument();
    expect(select.getByRole('option', { name: 'Owner' })).toBeInTheDocument();
    // One with a list, one that is not saved yet, and one that Tayzu works out.
    for (const name of ['Tier', 'Extra', 'Cost']) {
      expect(select.queryByRole('option', { name })).not.toBeInTheDocument();
    }
  });

  it('stays when its property is not in the blueprint any more', async () => {
    server = createPermissionsServer({
      permissions: { entities: { updateProperties: { oldTier: { teams: ['security'] } } } },
      version: 2,
    });
    await openPermissions(user, server);

    expect(group('oldTier')).toBeVisible();
    expect(
      main().getByText(
        'It is not in the blueprint any more. If it comes back, this list protects it again.',
      ),
    ).toBeVisible();
    await chooseRule(user, ACTIONS.register, LISTED);
    await savePermissions(user);

    await expectPermissionsSaved();
    expect(sent()).toEqual([
      {
        permissions: {
          entities: { register: {}, updateProperties: { oldTier: { teams: ['security'] } } },
        },
        expectedVersion: 2,
      },
    ]);
  });
});

describe('The workflows that write here', () => {
  const HEADING = 'Workflows that write here';

  it('are links, from every page of them', async () => {
    server = createPermissionsServer({
      workflows: [
        writer('deploy', 'Deploy a service', 'service'),
        writer('publish', 'Publish a book', 'library'),
        writer('audit', 'Audit everything', 'library', 'service'),
      ],
      pageCap: 1,
    });
    await openPermissions(user, server);

    expect(main().getByRole('heading', { name: HEADING })).toBeVisible();
    expect(await main().findByRole('link', { name: 'Audit everything' })).toHaveAttribute(
      'href',
      '/workflows/audit',
    );
    expect(main().getByRole('link', { name: 'Deploy a service' })).toHaveAttribute(
      'href',
      '/workflows/deploy',
    );
    expect(main().queryByText('Publish a book')).not.toBeInTheDocument();
  });

  it('are none', async () => {
    server = createPermissionsServer({ workflows: [writer('publish', 'Publish', 'library')] });
    await openPermissions(user, server);

    expect(await main().findByText('No workflow writes here.')).toBeVisible();
  });

  it('cannot be read, and the rest works', async () => {
    server.fail(PERMISSION_ROUTES.workflows, BROKEN);
    await openPermissions(user, server);

    const text = 'The workflows could not be loaded.';
    expect(await main().findByText(text, undefined, SLOW)).toBeVisible();
    expect(main().queryByText('No workflow writes here.')).not.toBeInTheDocument();
    await chooseRule(user, ACTIONS.register, LISTED);
    await savePermissions(user);
    await expectPermissionsSaved();
  });
});

describe('Saving', () => {
  it('sends no version the first time, and then the one that was saved', async () => {
    await openPermissions(user, server);
    await chooseRule(user, ACTIONS.register, LISTED);
    await user.click(checkbox(ACTIONS.register, 'Any member'));
    expect(main().getByText(UNSAVED)).toBeVisible();
    await savePermissions(user);
    await expectPermissionsSaved();
    expect(main().queryByText(UNSAVED)).not.toBeInTheDocument();

    await user.click(checkbox(ACTIONS.register, 'Any member'));
    expect(main().getByText(UNSAVED)).toBeVisible();
    expect(main().queryByText('Permissions saved.')).not.toBeInTheDocument();
    await savePermissions(user);
    await expectPermissionsSaved();

    const [first, second] = sent();
    expect(first).toStrictEqual({ permissions: { entities: { register: { roles: ['member'] } } } });
    expect(second).toStrictEqual({
      permissions: { entities: { register: {} } },
      expectedVersion: 1,
    });
  });

  it('sends the whole document, with only what is set', async () => {
    server = createPermissionsServer({
      permissions: {
        entities: {
          ...SAVED.entities,
          register: { roles: [], teams: ['platform'], users: [], ownedByTeam: false },
          updateRelations: {},
        },
      },
      version: 4,
    });
    await openPermissions(user, server);
    expect(main().queryByText(UNSAVED)).not.toBeInTheDocument();
    await chooseRule(user, ACTIONS.unregister, LISTED);
    await addPerson(user, ACTIONS.unregister, 'Ana Ruiz');
    await savePermissions(user);

    await expectPermissionsSaved();
    expect(sent()).toStrictEqual([
      {
        permissions: {
          entities: { ...SAVED.entities, unregister: { users: ['ana@example.com'] } },
        },
        expectedVersion: 4,
      },
    ]);
  });

  it('sends no list when everything goes back to the general rule', async () => {
    server = createPermissionsServer({ permissions: SAVED });
    await openPermissions(user, server);
    await chooseRule(user, ACTIONS.register, GENERAL);
    await chooseRule(user, ACTIONS.update, GENERAL);
    await user.click(button('Remove the list of Tier'));
    await savePermissions(user);

    await expectPermissionsSaved();
    expect(sent()).toStrictEqual([{ permissions: { entities: {} }, expectedVersion: 1 }]);
  });

  it('says that nobody can read what is saved, and saves over its version', async () => {
    server = createPermissionsServer({ isUnreadable: true, version: 4 });
    await openPermissions(user, server);
    const alerts = main()
      .queryAllByRole('alert')
      .map(({ textContent }) => textContent);
    expect(alerts).toEqual([expect.stringContaining(UNREADABLE)]);

    await chooseRule(user, ACTIONS.register, LISTED);
    await savePermissions(user);
    await expectPermissionsSaved();
    expect(sent()).toStrictEqual([
      { permissions: { entities: { register: {} } }, expectedVersion: 4 },
    ]);
    expect(main().queryByText(UNREADABLE)).not.toBeInTheDocument();
  });

  it('is apart from saving the definition', async () => {
    await openPermissions(user, server);
    await changeTitle(user, 'Services');
    await chooseRule(user, ACTIONS.register, LISTED);
    await savePermissions(user);
    await expectPermissionsSaved();
    expect(server.sentTo(ROUTES.update)).toEqual([]);
    expect(titleField()).toHaveValue('Services');

    await chooseRule(user, ACTIONS.update, LISTED);
    await save(user);
    await expectSaved();
    expect(server.sentTo(ROUTES.update)).toEqual([
      { ...SERVICE, title: { en: 'Services' }, expectedVersion: 1 },
    ]);
    expect(sent()).toHaveLength(1);
    expect(radio(ACTIONS.update, LISTED)).toBeChecked();
    expect(main().getByText(UNSAVED)).toBeVisible();
  });

  it('asks for a verification, and then is sent once more', async () => {
    server.fail(PERMISSION_ROUTES.set, STEP_UP);
    await openPermissions(user, server);
    await chooseRule(user, ACTIONS.register, LISTED);
    await savePermissions(user);
    await verify(user);

    await expectPermissionsSaved();
    const body = { permissions: { entities: { register: {} } } };
    expect(sent()).toEqual([body, body]);
  });

  it('overwrites nothing of somebody else, and loads it when it is asked to', async () => {
    server = createPermissionsServer({ permissions: SAVED });
    await openPermissions(user, server);
    await chooseRule(user, ACTIONS.unregister, LISTED);
    server.savePermissionsElsewhere({ entities: { register: { users: ['ana@example.com'] } } });
    await savePermissions(user);

    await findAlert('Somebody else saved other permissions. Nothing was overwritten.');
    expect(radio(ACTIONS.unregister, LISTED)).toBeChecked();
    expect(itemsOf(group(ACTIONS.register), 'Teams')).toHaveLength(1);
    await user.click(button('Load the new permissions'));

    await waitFor(() => {
      expect(radio(ACTIONS.unregister, GENERAL)).toBeChecked();
    });
    expect(itemsOf(group(ACTIONS.register), 'People')[0]).toHaveTextContent('ana@example.com');
    expect(main().queryByRole('group', { name: 'Tier' })).not.toBeInTheDocument();
    expect(main().queryByText(UNSAVED)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    await chooseRule(user, ACTIONS.register, GENERAL);
    await savePermissions(user);
    await expectPermissionsSaved();
    expect(sent().at(-1)).toEqual({ permissions: { entities: {} }, expectedVersion: 2 });
  });

  it.each([
    [
      'a limit',
      limited('permissions.maxTeams'),
      'There are more than Tayzu allows: 20 teams and 50 people in each list, and 50 lists of properties and relations.',
    ],
    [
      'a name that is not there',
      refusedAt('/entities/register/teams'),
      'Tayzu does not accept these permissions: a team, a person or a property may not be there any more.',
    ],
    ['a failure of the server', BROKEN, 'The permissions could not be saved. Try again later.'],
  ])('says %s, and keeps what was chosen', async (_name, failure, text) => {
    server.fail(PERMISSION_ROUTES.set, failure);
    await openPermissions(user, server);
    await chooseRule(user, ACTIONS.register, LISTED);
    await savePermissions(user);

    await findAlert(text);
    expect(radio(ACTIONS.register, LISTED)).toBeChecked();
    expect(main().getByText(UNSAVED)).toBeVisible();
    expect(main().queryByText('Permissions saved.')).not.toBeInTheDocument();
  });
});

describe('Leaving', () => {
  it('asks when there are changes, from any tab', async () => {
    const { history } = await openPermissions(user, server);
    await chooseRule(user, ACTIONS.register, LISTED);
    await openTab(user, 'Relations');
    await user.click(main().getByRole('link', { name: 'Blueprints' }));

    const dialog = within(await screen.findByRole('dialog', { name: 'Leave without saving?' }));
    expect(dialog.getByText('What you changed in the permissions is lost.')).toBeVisible();
    expect(history.location.pathname).toBe(EDITOR_PATH);
    await user.click(dialog.getByRole('button', { name: 'Leave' }));
    await waitFor(() => {
      expect(history.location.pathname).toBe('/settings/blueprints');
    });
  });

  /** Goes to Visma Connect from a save, and gives what the browser has then. */
  async function goToVismaConnect(): Promise<readonly (readonly [string, string])[]> {
    server = createPermissionsServer({ permissions: SAVED, signInMethod: 'visma-connect' });
    server.fail(PERMISSION_ROUTES.set, {
      ...STEP_UP,
      data: { reauthorizationUrl: REAUTHORIZATION_URL },
    });
    await openPermissions(user, server);
    await chooseRule(user, ACTIONS.unregister, LISTED);
    await addPerson(user, ACTIONS.unregister, 'Ana Ruiz');
    await savePermissions(user);
    const leave = await screen.findByRole('button', { name: 'Continue with Visma Connect' });
    expect(window.sessionStorage.getItem(DRAFT_KEY)).toBeNull();
    await user.click(leave);
    expect(navigateToExternal).toHaveBeenCalledExactlyOnceWith(REAUTHORIZATION_URL);
    return entriesOf(window.sessionStorage);
  }

  /** The browser loads the app again: only its storage is left. */
  async function comeBack(left: readonly (readonly [string, string])[]) {
    cleanup();
    resetSessionStores();
    window.sessionStorage.clear();
    for (const [key, value] of left) window.sessionStorage.setItem(key, value);
    server = createPermissionsServer({ permissions: SAVED, signInMethod: 'visma-connect' });
    return renderCatalogApp('/step-up/complete', server);
  }

  it('for Visma Connect keeps what was chosen, and shows it when they come back', async () => {
    const left = await goToVismaConnect();
    const kept = JSON.parse(new Map(left).get(DRAFT_KEY) ?? '{}') as unknown;
    expect(kept).toMatchObject({
      organization: 'org_1',
      person: 'u_1',
      blueprint: 'service/permissions',
      version: 1,
    });
    const { history } = await comeBack(left);

    expect(await screen.findByText(RETURNED, undefined, SLOW)).toBeVisible();
    expect(history.location.pathname).toBe(EDITOR_PATH);
    expect(main().getByRole('tab', { name: 'Permissions' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(itemsOf(group(ACTIONS.unregister), 'People')[0]).toHaveTextContent('ana@example.com');
    expect(window.sessionStorage.getItem(DRAFT_KEY)).toBeNull();
    await settle();
    expect(sent()).toEqual([]);
    expect(server.sentTo(ROUTES.update)).toEqual([]);

    await savePermissions(user);
    await expectPermissionsSaved();
    expect(sent()).toEqual([
      {
        permissions: {
          entities: { ...SAVED.entities, unregister: { users: ['ana@example.com'] } },
        },
        expectedVersion: 1,
      },
    ]);
    expect(screen.queryByText(RETURNED)).not.toBeInTheDocument();
  });

  it('shows nothing of what another person had chosen, and deletes it', async () => {
    const left = await goToVismaConnect();
    await comeBack(
      left.map(([key, value]) => [key, key === DRAFT_KEY ? value.replace('u_1', 'u_2') : value]),
    );
    await findEditor();
    await openTab(user, 'Permissions');
    await main().findByRole('group', { name: ACTIONS.unregister });

    expect(radio(ACTIONS.unregister, GENERAL)).toBeChecked();
    expect(screen.queryByText(RETURNED)).not.toBeInTheDocument();
    expect(window.sessionStorage.getItem(DRAFT_KEY)).toBeNull();
  });

  it('leaves no team and no email in the browser', async () => {
    await openPermissions(user, server);
    await chooseRule(user, ACTIONS.update, LISTED);
    await addTeam(user, ACTIONS.update, 'Security team');
    await addPerson(user, ACTIONS.update, 'Ana Ruiz');
    await savePermissions(user);
    await expectPermissionsSaved();

    const stored = [window.localStorage, window.sessionStorage].flatMap(entriesOf).flat().join();
    expect(stored).not.toMatch(/security|ana@example\.com|Ana Ruiz/i);
  });
});

it('is in Spanish', async () => {
  window.localStorage.setItem('tayzu.locale', 'es');
  server = createPermissionsServer({
    permissions: SAVED,
    service: {
      schema: {
        ...SERVICE.schema,
        properties: { tier: { type: 'string', title: { en: 'Tier', es: 'Nivel' } } },
      },
    },
  });
  await renderCatalogApp(EDITOR_PATH, server);
  await user.click(await screen.findByRole('tab', { name: 'Permisos' }, SLOW));

  const register = within(await main().findByRole('group', { name: 'Registrar una entidad' }));
  expect(register.getByRole('radio', { name: 'Solo quien está en esta lista' })).toBeChecked();
  expect(register.getByRole('list', { name: 'Equipos' })).toBeVisible();
  expect(register.getByRole('button', { name: 'Sacar platform' })).toBeVisible();
  expect(group('Nivel')).toBeVisible();
  await user.click(button('Sacar la lista de Nivel'));
  await user.click(button('Guardar permisos'));
  expect(await main().findByText('Permisos guardados.')).toBeVisible();
});
