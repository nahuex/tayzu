/**
 * `/settings/teams/$team` (053 tasks 8.3 to 8.7, design D3 to D5 and D7; spec "Administrators
 * manage teams in the settings").
 *
 * Decisions this test pins:
 *
 * - The level-1 heading is the title of the team. The title and the description are a form
 *   on the page, with "Save"; a description left empty is not sent.
 * - The members are a table with the name "Members": name, email, status and a "Remove" button
 *   that names the person. There is no confirmation before the step-up.
 * - "Add person" opens a dialog with a combobox and its options. Choosing one adds the person,
 *   and the dialog closes once they are in the team. A failure is an alert in the dialog.
 * - "Delete team" asks to confirm in a dialog, where a refusal is shown as the one of an entity.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT, localeText } from '../__fixtures__/customization-server.js';
import {
  MIA,
  PAYMENTS,
  VALID_CODE,
  VISIBLE_TITLE,
  createTeamsServer,
  type PersonFixture,
} from '../__fixtures__/teams-server.js';

const PAGE = '/settings/teams/payments';
const SAVE = 'PUT /v1/teams/payments';
const DELETE = 'DELETE /v1/teams/payments';
const ADD = 'POST /v1/teams/payments/members';
const REMOVE = 'POST /v1/teams/payments/members/remove';

const person = (
  name: string,
  status: PersonFixture['status'] = 'Active',
  teams: readonly string[] = [],
): PersonFixture => ({
  email: `${name.split(' ')[0]?.toLowerCase() ?? ''}@example.com`,
  name,
  status,
  teams,
});

const ANA = person('Ana Diaz');
const ANDREA = person('Andrea Paz', 'Active', ['payments']);
const DANA = person('Dana Ruiz', 'Disabled');
const IVAN = person('Ivan Soto', 'Invited');
const ZOE = person('Zoe Lima', 'Disabled', ['payments', 'data']);
const BANDIT: PersonFixture = { ...person('Bandit Bot'), accountKind: 'service' };
const PEOPLE = [ANA, ANDREA, BANDIT, DANA, IVAN, MIA, ZOE];

const en = (key: string, values?: Record<string, string>): string =>
  localeText('en', 'common', `teams.${key}`, values);

let server: ReturnType<typeof createTeamsServer>;

const main = () => within(screen.getByRole('main'));
const button = (name: string): HTMLElement => main().getByRole('button', { name });
const field = (name: 'title' | 'description'): HTMLElement =>
  main().getByLabelText(en(`fields.${name}`));

async function open(options: Parameters<typeof createTeamsServer>[0] = {}) {
  server = createTeamsServer({ people: PEOPLE, ...options });
  const app = await renderCatalogApp(PAGE, server);
  await screen.findByRole('main');
  await main().findByRole('heading', { level: 1, name: PAYMENTS.title });
  return app;
}

/** The row of a member, once the members are there. */
const findMember = ({ email }: PersonFixture): Promise<HTMLElement> =>
  main().findByRole('row', { name: new RegExp(email) });

async function expectNotMember({ email }: PersonFixture): Promise<void> {
  await waitFor(() => {
    expect(main().getByRole('table', { name: en('members.title') })).not.toHaveTextContent(email);
  });
}

/** Opens "Add person" and searches `text`. */
async function search(user: UserEvent, text: string): Promise<HTMLElement> {
  await user.click(button(en('add.open')));
  const dialog = await screen.findByRole('dialog', { name: en('add.title') });
  await user.type(within(dialog).getByRole('combobox', { name: en('add.search') }), text);
  return dialog;
}

const option = ({ name }: PersonFixture): Promise<HTMLElement> =>
  screen.findByRole('option', { name: new RegExp(name) });

async function remove(user: UserEvent, { name }: PersonFixture): Promise<void> {
  await user.click(await main().findByRole('button', { name: en('members.remove', { name }) }));
}

async function confirmDelete(user: UserEvent): Promise<HTMLElement> {
  await user.click(button(en('delete.open')));
  const dialog = await screen.findByRole('dialog', { name: en('delete.title') });
  await user.click(within(dialog).getByRole('button', { name: en('delete.confirm') }));
  return dialog;
}

const stepUpText = (key: string): string => localeText('en', 'auth', `stepUp.${key}`);
const findStepUp = () => screen.findByRole('dialog', { name: stepUpText('title') });

async function verify(user: UserEvent): Promise<void> {
  const dialog = await findStepUp();
  await user.type(await within(dialog).findByLabelText(stepUpText('code')), VALID_CODE);
  await user.click(within(dialog).getByRole('button', { name: stepUpText('verify') }));
}

beforeEach(() => {
  stubBrowser();
  window.sessionStorage.clear();
});

afterEach(() => {
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  // An address ends in the access log (D2).
  expect(server.urls().filter((url) => /@|%40/.test(url))).toEqual([]);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('one team', () => {
  it('shows its texts and its members, with the state of each', async () => {
    await open();

    expect(main().getByText('payments')).toBeVisible();
    expect(field('title')).toHaveValue('Payments');
    expect(field('description')).toHaveValue('Everything about money.');
    const andrea = await findMember(ANDREA);
    expect(andrea).toHaveTextContent('Andrea Paz');
    expect(andrea).toHaveTextContent(en('members.status.Active'));
    expect(await findMember(ZOE)).toHaveTextContent(en('members.status.Disabled'));
    await expectNotMember(ANA);
  });

  it.each([
    ['a member', PAGE, 'member'],
    ['a team that does not exist', '/settings/teams/nope', 'admin'],
  ] as const)('is not found for %s', async (_what, path, role) => {
    server = createTeamsServer({ role });
    await renderCatalogApp(path, server);

    await screen.findByRole('main');
    expect(await main().findByRole('heading', { name: 'Page not found' })).toBeVisible();
    expect(main().queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('saves the title and removes the description', async () => {
    const user = userEvent.setup();
    await open();

    await user.clear(field('title'));
    await user.type(field('title'), 'Money');
    await user.clear(field('description'));
    await user.click(button(en('save')));

    expect(await main().findByRole('heading', { level: 1, name: 'Money' })).toBeVisible();
    await waitFor(() => {
      const texts = main()
        .getAllByRole('status')
        .map((status) => status.textContent);
      expect(texts).toContainEqual(expect.stringContaining(en('saved')));
    });
    expect(server.callsTo(SAVE).map(({ body }) => body)).toEqual([
      { title: 'Money', expectedVersion: 1 },
    ]);
  });

  it('Someone else changed the team: keeps what was typed and offers to load the new version', async () => {
    const user = userEvent.setup();
    await open();
    await user.clear(field('title'));
    await user.type(field('title'), 'Mine');
    server.changeTeam('payments', { title: 'Theirs' });

    await user.click(button(en('save')));

    expect(await main().findByRole('alert')).toHaveTextContent(en('conflict'));
    expect(field('title')).toHaveValue('Mine');
    expect(field('description')).toHaveValue('Everything about money.');

    await user.click(button(en('loadNew')));

    await waitFor(() => {
      expect(field('title')).toHaveValue('Theirs');
    });
    expect(field('description')).toHaveValue('');
    expect(main().queryByRole('alert')).not.toBeInTheDocument();
    await user.click(button(en('save')));
    await waitFor(() => {
      expect(server.callsTo(SAVE)[1]?.body).toEqual({ title: 'Theirs', expectedVersion: 2 });
    });
  });

  it('keeps what was typed when the save fails', async () => {
    const user = userEvent.setup();
    await open();
    server.fail(SAVE, { status: 500, code: 'INTERNAL_SERVER_ERROR' });
    await user.type(field('title'), ' 2');
    await user.click(button(en('save')));

    expect(await main().findByRole('alert')).toHaveTextContent(en('error.save'));
    expect(field('title')).toHaveValue('Payments 2');
  });
});

describe('the members of a team', () => {
  it('goes to the next page of members', async () => {
    const user = userEvent.setup();
    const people = ['Ana A', 'Ben B', 'Cleo C'].map((name) => person(name, 'Active', ['payments']));
    await open({ people, pageCap: 2 });

    await main().findByText('ben@example.com');
    expect(main().queryByText('cleo@example.com')).not.toBeInTheDocument();
    await user.click(button(en('pagination.next')));

    expect(await main().findByText('cleo@example.com')).toBeVisible();
  });

  it('goes back to the previous page when the last person of a page is removed', async () => {
    const user = userEvent.setup();
    const people = ['Ana A', 'Ben B', 'Cleo C'].map((name) => person(name, 'Active', ['payments']));
    await open({ people, pageCap: 2, verified: true });
    await main().findByText('ana@example.com');
    await user.click(button(en('pagination.next')));
    await main().findByText('cleo@example.com');
    expect(main().queryByText('ana@example.com')).not.toBeInTheDocument();

    await user.click(button(en('members.remove', { name: 'Cleo C' })));

    expect(await main().findByText('ana@example.com')).toBeVisible();
    expect(main().getByText('ben@example.com')).toBeVisible();
    expect(main().queryByText('cleo@example.com')).not.toBeInTheDocument();
  });

  it('Add a person: finds them by part of the name and adds them after the verification', async () => {
    const user = userEvent.setup();
    await open();
    await search(user, 'dia');

    await user.click(await option(ANA));
    await verify(user);

    expect(await findMember(ANA)).toBeVisible();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // The first one was refused until the verification.
    expect(server.callsTo(ADD).map(({ body }) => body)).toEqual([
      { user: ANA.email },
      { user: ANA.email },
    ]);
  });

  it('offers everyone who matches but members, disabled people and service accounts', async () => {
    const user = userEvent.setup();
    // Ivan is the last of who matches, so anyone else who is offered leaves him out of the page.
    await open({ pageCap: 2 });
    const dialog = await search(user, 'an');

    await option(ANA);
    await option(IVAN);
    expect(within(dialog).getAllByRole('option')).toHaveLength(2);
  });

  it('finds a person by email, and says when nobody matches', async () => {
    const user = userEvent.setup();
    await open();
    const dialog = await search(user, 'ivan@ex');

    await option(IVAN);
    await user.type(within(dialog).getByRole('combobox'), 'zzz');

    expect(await within(dialog).findByText(en('add.empty'))).toBeVisible();
    expect(within(dialog).queryByRole('option')).not.toBeInTheDocument();
  });

  it.each([
    ['add.error.limit', 422, 'CATALOG_LIMIT_EXCEEDED', { details: { limit: 'team.teamsPerUser' } }],
    [
      'add.error.notAllowed',
      400,
      'CATALOG_VALIDATION_FAILED',
      { issues: [{ path: '/user', message: SERVER_TEXT }] },
    ],
    ['add.error.server', 500, 'INTERNAL_SERVER_ERROR', undefined],
  ])('chooses with the keyboard and shows %s', async (key, status, code, data) => {
    const user = userEvent.setup();
    await open();
    server.fail(ADD, { status, code, data });
    const dialog = await search(user, 'dia');
    await option(ANA);

    await user.keyboard('{ArrowDown}{Enter}');

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(en(key));
  });

  it('removes a disabled person after the verification', async () => {
    const user = userEvent.setup();
    await open();
    await remove(user, ZOE);
    await verify(user);

    await expectNotMember(ZOE);
    expect(await findMember(ANDREA)).toBeVisible();
    expect(server.membersOf('payments')).toEqual([ANDREA.email]);
    expect(server.callsTo(REMOVE).at(-1)?.body).toEqual({ user: ZOE.email });
  });

  it('says that a person could not be removed, and keeps them', async () => {
    const user = userEvent.setup();
    await open();
    server.fail(REMOVE, { status: 500, code: 'INTERNAL_SERVER_ERROR' });
    await remove(user, ZOE);

    expect(await main().findByRole('alert')).toHaveTextContent(en('members.error.remove'));
    expect(await findMember(ZOE)).toBeVisible();
  });

  it.each([
    {
      what: 'add',
      call: ADD,
      start: async (user: UserEvent) => {
        await search(user, 'dia');
        await user.click(await option(ANA));
      },
    },
    { what: 'remove', call: REMOVE, start: (user: UserEvent) => remove(user, ZOE) },
  ])('changes nothing when the verification to $what is cancelled', async ({ call, start }) => {
    const user = userEvent.setup();
    await open();
    await start(user);
    const stepUp = await findStepUp();

    await user.click(within(stepUp).getByRole('button', { name: stepUpText('cancel') }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: stepUpText('title') })).not.toBeInTheDocument();
    });
    expect(server.callsTo(call)).toHaveLength(1);
    expect(server.membersOf('payments')).toEqual([ANDREA.email, ZOE.email]);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // A dialog that is still open hides the page behind it.
    const rows = screen.getAllByRole('row', { hidden: true }).map((row) => row.textContent);
    expect(rows).toContainEqual(expect.stringContaining(ZOE.email));
    expect(rows).not.toContainEqual(expect.stringContaining(ANA.email));
  });
});

const saveForm = (user: UserEvent): Promise<void> => user.click(button(en('save')));
const addAna = async (user: UserEvent): Promise<void> => {
  await search(user, 'dia');
  await user.click(await option(ANA));
};
const removeZoe = (user: UserEvent): Promise<void> => remove(user, ZOE);

const FORBIDDEN = { status: 403, code: 'AUTH_FORBIDDEN' };
const NOT_FOUND = { status: 404, code: 'CATALOG_NOT_FOUND' };
const TOO_MANY = { status: 429, code: 'AUTH_RATE_LIMITED' };
const CONFLICT = { status: 409, code: 'CATALOG_VERSION_CONFLICT' };
/** `entities.delete` detaches 1,000 references at once, at most (D5). */
const TOO_LARGE = {
  status: 422,
  code: 'CATALOG_LIMIT_EXCEEDED',
  data: { details: { limit: 'detach.maxReferrers' } },
};

describe('a refusal with a text of its own', () => {
  it.each([
    { call: SAVE, act: saveForm, failure: FORBIDDEN, key: 'error.forbidden' },
    { call: SAVE, act: saveForm, failure: NOT_FOUND, key: 'error.notFound' },
    { call: SAVE, act: saveForm, failure: TOO_MANY, key: 'error.rateLimited' },
    { call: ADD, act: addAna, failure: NOT_FOUND, key: 'members.error.notFound' },
    { call: ADD, act: addAna, failure: CONFLICT, key: 'error.busy' },
    { call: REMOVE, act: removeZoe, failure: NOT_FOUND, key: 'members.error.notFound' },
    { call: REMOVE, act: removeZoe, failure: CONFLICT, key: 'error.busy' },
    { call: DELETE, act: confirmDelete, failure: TOO_LARGE, key: 'delete.error.limit' },
  ])('$call, $failure.status: $key', async ({ call, act: attempt, failure, key }) => {
    const user = userEvent.setup();
    await open();
    server.fail(call, failure);
    await attempt(user);

    expect(await screen.findByRole('alert')).toHaveTextContent(en(key));
  });
});

describe('deleting a team', () => {
  it('deletes it after the verification and goes back to the list', async () => {
    const user = userEvent.setup();
    const { history } = await open();
    await confirmDelete(user);
    await verify(user);

    await waitFor(() => {
      expect(history.location.pathname).toBe('/settings/teams');
    });
    expect(await main().findByText(en('empty'))).toBeVisible();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('A team that cannot be deleted: says why, names the entities and counts the hidden ones', async () => {
    const user = userEvent.setup();
    const { history } = await open();
    server.fail(DELETE, {
      status: 422,
      code: 'CATALOG_REFERENCE_VIOLATION',
      data: { details: { referrers: ['checkout', 'billing'], notVisible: 3 } },
    });
    const dialog = await confirmDelete(user);

    const alert = within(await within(dialog).findByRole('alert'));
    expect(alert.getByText(en('delete.blocked'))).toBeVisible();
    const names = within(alert.getByRole('list', { name: en('delete.referrers') }));
    expect(names.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'checkout',
      'billing',
    ]);
    expect(alert.getByText(en('delete.notVisible', { count: '3' }))).toBeVisible();
    // What it owns is never left without an owner from here (Q5).
    expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: en('delete.cancel') }));
    expect(history.location.pathname).toBe(PAGE);
    expect(await main().findByRole('heading', { level: 1, name: 'Payments' })).toBeVisible();
  });

  it('says that the team could not be deleted', async () => {
    const user = userEvent.setup();
    await open();
    server.fail(DELETE, { status: 500, code: 'INTERNAL_SERVER_ERROR' });
    const dialog = await confirmDelete(user);

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(en('delete.error.server'));
  });
});

describe('the lists and searches in the cache after a change of the own teams', () => {
  const MEMBER = { ...MIA, teams: ['payments'] };

  it.each([
    {
      what: 'adding oneself',
      me: MIA,
      change: async (user: UserEvent) => {
        await search(user, 'mia');
        await user.click(await option(MIA));
        await findMember(MIA);
      },
    },
    {
      what: 'removing oneself',
      me: MEMBER,
      change: async (user: UserEvent) => {
        await remove(user, MIA);
        await expectNotMember(MIA);
      },
    },
    {
      what: 'deleting an own team',
      me: MEMBER,
      change: async (user: UserEvent) => {
        await confirmDelete(user);
        await main().findByText(en('empty'));
      },
    },
  ])('are read again after $what', async ({ me, change }) => {
    const user = userEvent.setup();
    server = createTeamsServer({ people: [me], verified: true });
    const { history } = await renderCatalogApp('/catalog/service', server);
    const goTo = (path: string): void => {
      act(() => {
        history.push(path);
      });
    };
    await screen.findByText(VISIBLE_TITLE);
    goTo('/search?q=api');
    await screen.findByRole('heading', { level: 1, name: 'Search results' });
    await screen.findByText(VISIBLE_TITLE);
    goTo(PAGE);
    await main().findByRole('heading', { level: 1, name: PAYMENTS.title });

    server.show('Ledger API');
    await change(user);

    for (const [path, call] of [
      ['/catalog/service', 'GET /v1/blueprints/service/entities'],
      ['/search?q=api', 'GET /v1/search/entities'],
    ] as const) {
      const before = server.callsTo(call).length;
      const release = server.hold(call);
      goTo(path);
      await waitFor(() => {
        expect(server.callsTo(call).length).toBeGreaterThan(before);
      });
      // Not even while the new answer is on its way.
      expect(screen.queryByText(VISIBLE_TITLE)).not.toBeInTheDocument();
      release();
      expect(await screen.findByText('Ledger API')).toBeVisible();
    }
  });
});

it('is in Spanish for a Spanish user', async () => {
  window.localStorage.setItem('tayzu.locale', 'es');
  const es = (key: string, values?: Record<string, string>): string =>
    localeText('es', 'common', `teams.${key}`, values);
  await open();

  for (const name of ['title', 'description']) {
    expect(main().getByLabelText(es(`fields.${name}`))).toBeVisible();
  }
  expect(await findMember(ZOE)).toHaveTextContent(es('members.status.Disabled'));
  expect(main().getByRole('table', { name: es('members.title') })).toBeVisible();
  for (const name of ['save', 'add.open', 'delete.open']) expect(button(es(name))).toBeVisible();
  expect(button(es('members.remove', { name: ZOE.name }))).toBeVisible();
});
