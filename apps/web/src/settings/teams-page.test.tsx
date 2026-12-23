/**
 * `/settings/teams` (053 tasks 8.1, 8.2 and 8.7, design D7; spec "Administrators manage teams
 * in the settings").
 *
 * Decisions this test pins:
 *
 * - The page has the level-1 heading "Teams" and a table with that name. The title of a team
 *   is a link to its page.
 * - "Create team" opens a dialog. A refused value is tied to its field; a limit or any other
 *   failure is an alert in the dialog, which keeps what was typed.
 * - A description left empty is not sent. A new team opens its page.
 * - The role of the session decides who is shown the page and its link (D7).
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT, localeText } from '../__fixtures__/customization-server.js';
import { PAYMENTS, createTeamsServer } from '../__fixtures__/teams-server.js';

type Server = ReturnType<typeof createTeamsServer>;

const CREATE = 'POST /v1/teams';
const LIST = 'GET /v1/blueprints/_team/entities';

const en = (key: string): string => localeText('en', 'common', `teams.${key}`);

const main = () => within(screen.getByRole('main'));

async function open(server: Server) {
  const app = await renderCatalogApp('/settings/teams', server);
  await screen.findByRole('main');
  await main().findByRole('heading', { level: 1, name: 'Teams' });
  return app;
}

async function openCreate(user: UserEvent, server: Server) {
  const { history } = await open(server);
  await user.click(main().getByRole('button', { name: en('create.open') }));
  const dialog = await screen.findByRole('dialog', { name: en('create.title') });
  return { dialog, history };
}

const field = (dialog: HTMLElement, name: 'title' | 'identifier' | 'description'): HTMLElement =>
  within(dialog).getByLabelText(en(`fields.${name}`));

async function submit(user: UserEvent, dialog: HTMLElement): Promise<void> {
  await user.click(within(dialog).getByRole('button', { name: en('create.confirm') }));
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

describe('the list of teams', () => {
  it.each(['admin', 'owner'] as const)('opens from the user menu of an %s', async (role) => {
    const user = userEvent.setup();
    await renderCatalogApp('/', createTeamsServer({ role }));
    await user.click(await screen.findByRole('button', { name: 'User menu' }));

    await user.click(await screen.findByRole('menuitem', { name: 'Teams' }));

    const table = await main().findByRole('table', { name: 'Teams' });
    const link = await within(table).findByRole('link', { name: PAYMENTS.title });
    expect(link).toHaveAttribute('href', '/settings/teams/payments');
    const row = within(table).getByRole('row', { name: /Payments/ });
    expect(within(row).getByText('payments')).toBeVisible();
    expect(within(row).getByText('Everything about money.')).toBeVisible();
  });

  it('A member opens the address: the page is not found, and the user menu does not offer it', async () => {
    await renderCatalogApp('/settings/teams', createTeamsServer({ role: 'member' }));

    await screen.findByRole('main');
    expect(await main().findByRole('heading', { name: 'Page not found' })).toBeVisible();
    await userEvent.setup().click(screen.getByRole('button', { name: 'User menu' }));
    await screen.findByRole('menuitem', { name: 'Sign out' });
    expect(screen.queryByRole('menuitem', { name: en('title') })).not.toBeInTheDocument();
  });

  it('goes to the next page and back', async () => {
    const user = userEvent.setup();
    const teams = ['Alpha', 'Beta', 'Gamma'].map((title) => ({
      identifier: title.toLowerCase(),
      title,
    }));
    await open(createTeamsServer({ teams, pageCap: 2 }));
    const button = (name: string) => main().getByRole('button', { name });

    expect(await main().findByRole('link', { name: 'Beta' })).toBeVisible();
    expect(main().queryByText('Gamma')).not.toBeInTheDocument();
    expect(button(en('pagination.previous'))).toBeDisabled();
    await user.click(button(en('pagination.next')));

    expect(await main().findByRole('link', { name: 'Gamma' })).toBeVisible();
    expect(main().queryByText('Beta')).not.toBeInTheDocument();
    expect(button(en('pagination.next'))).toBeDisabled();
    await user.click(button(en('pagination.previous')));

    expect(await main().findByRole('link', { name: 'Alpha' })).toBeVisible();
  });

  it('says that there are no teams', async () => {
    await open(createTeamsServer({ teams: [] }));

    expect(await main().findByText(en('empty'))).toBeVisible();
  });

  it('says that the teams could not be loaded', async () => {
    const server = createTeamsServer();
    server.fail(LIST, { status: 500, code: 'INTERNAL_SERVER_ERROR' });
    await open(server);

    expect(await main().findByRole('alert')).toHaveTextContent(en('error.load'));
  });
});

describe('creating a team', () => {
  it('proposes the identifier from the title, and opens the page of the new team', async () => {
    const user = userEvent.setup();
    const server = createTeamsServer();
    const { dialog, history } = await openCreate(user, server);
    expect(history.location.pathname).toBe('/settings/teams');

    await user.type(field(dialog, 'title'), 'Atención al Cliente');
    expect(field(dialog, 'identifier')).toHaveValue('atencion-al-cliente');
    await submit(user, dialog);

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(
      await main().findByRole('heading', { level: 1, name: 'Atención al Cliente' }),
    ).toBeVisible();
    expect(history.location.pathname).toBe('/settings/teams/atencion-al-cliente');
    expect(server.callsTo(CREATE).map(({ body }) => body)).toEqual([
      { identifier: 'atencion-al-cliente', title: 'Atención al Cliente' },
    ]);
  });

  it('keeps the identifier that the user wrote when the title changes', async () => {
    const user = userEvent.setup();
    const server = createTeamsServer();
    const { dialog } = await openCreate(user, server);

    await user.type(field(dialog, 'title'), 'Data');
    await user.clear(field(dialog, 'identifier'));
    await user.type(field(dialog, 'identifier'), 'dp');
    await user.type(field(dialog, 'title'), ' Platform');
    await user.type(field(dialog, 'description'), 'Pipelines.');
    expect(field(dialog, 'identifier')).toHaveValue('dp');
    await submit(user, dialog);

    await waitFor(() => {
      expect(server.callsTo(CREATE).map(({ body }) => body)).toEqual([
        { identifier: 'dp', title: 'Data Platform', description: 'Pipelines.' },
      ]);
    });
  });

  it('An identifier in use: says so on the field, and keeps what was typed', async () => {
    const user = userEvent.setup();
    const { dialog } = await openCreate(user, createTeamsServer());

    await user.type(field(dialog, 'title'), 'Payments');
    await submit(user, dialog);

    await waitFor(() => {
      expect(field(dialog, 'identifier')).toBeInvalid();
    });
    expect(field(dialog, 'identifier')).toHaveAccessibleDescription(
      expect.stringContaining(en('validation.identifierTaken')),
    );
    expect(field(dialog, 'title')).toHaveValue('Payments');
    expect(field(dialog, 'title')).not.toBeInvalid();
  });

  it.each(['a/b', '.', '..'])(
    'refuses the identifier %j, which has no address in the app, without a request',
    async (identifier) => {
      const user = userEvent.setup();
      const server = createTeamsServer();
      const { dialog } = await openCreate(user, server);
      await user.type(field(dialog, 'title'), 'Data');
      await user.clear(field(dialog, 'identifier'));
      await user.type(field(dialog, 'identifier'), identifier);
      await submit(user, dialog);

      await waitFor(() => {
        expect(field(dialog, 'identifier')).toBeInvalid();
      });
      expect(field(dialog, 'identifier')).toHaveAccessibleDescription(
        expect.stringContaining(en('validation.identifier')),
      );
      expect(server.callsTo(CREATE)).toEqual([]);
    },
  );

  it.each(['title', 'identifier', 'description'] as const)(
    'ties a refusal of the %s to its field',
    async (name) => {
      const user = userEvent.setup();
      const server = createTeamsServer();
      server.fail(CREATE, {
        status: 400,
        code: 'CATALOG_VALIDATION_FAILED',
        data: { issues: [{ path: `/${name}`, message: SERVER_TEXT }] },
      });
      const { dialog } = await openCreate(user, server);
      await user.type(field(dialog, 'title'), 'Data');
      await submit(user, dialog);

      await waitFor(() => {
        expect(field(dialog, name)).toBeInvalid();
      });
      expect(field(dialog, name)).toHaveAccessibleDescription(
        expect.stringContaining(en(`validation.${name}`)),
      );
    },
  );

  it.each([
    ['create.error.limit', 422, 'CATALOG_LIMIT_EXCEEDED', { limit: 'team.teamsPerTenant' }],
    ['create.error.server', 500, 'INTERNAL_SERVER_ERROR', undefined],
  ])('keeps what was typed and shows %s', async (key, status, code, details) => {
    const user = userEvent.setup();
    const server = createTeamsServer();
    server.fail(CREATE, { status, code, data: { details } });
    const { dialog } = await openCreate(user, server);
    await user.type(field(dialog, 'title'), 'Data');
    await submit(user, dialog);

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(en(key));
    expect(field(dialog, 'title')).toHaveValue('Data');
  });
});

it('is in Spanish for a Spanish user', async () => {
  window.localStorage.setItem('tayzu.locale', 'es');
  const es = (key: string): string => localeText('es', 'common', `teams.${key}`);
  await renderCatalogApp('/settings/teams', createTeamsServer());
  await screen.findByRole('main');

  expect(await main().findByRole('heading', { level: 1, name: 'Equipos' })).toBeVisible();
  await userEvent.setup().click(main().getByRole('button', { name: es('create.open') }));
  const dialog = await screen.findByRole('dialog', { name: es('create.title') });
  for (const name of ['title', 'identifier', 'description']) {
    expect(within(dialog).getByLabelText(es(`fields.${name}`))).toBeVisible();
  }
});
