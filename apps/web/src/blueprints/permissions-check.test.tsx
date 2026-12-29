/**
 * "Check a person" in the tab "Permissions" of a blueprint (014 task 5.2, design D4 and D6; delta
 * spec auth-and-rbac, "The reason of a permission").
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EDITOR_PATH } from '../__fixtures__/blueprint-saves.js';
import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { main } from '../__fixtures__/integrations-ui.js';
import {
  ACTIONS,
  GENERAL,
  LISTED,
  PERMISSION_ROUTES,
  addTeam,
  choose,
  chooseRule,
  createPermissionsServer,
  entriesOf,
  explanation,
  openChoice,
  openPermissions,
  type PermissionsDocument,
  type PermissionsServer,
  type Reason,
} from '../__fixtures__/permissions-server.js';
import { BROKEN, NOT_FOUND } from '../__fixtures__/scorecards-server.js';

const NOBODY = 'Nobody chosen';
const NO_ENTITY = 'Any one that nobody owns';
const RESULT = 'What Ana Ruiz can do';
const SAVED: PermissionsDocument = {
  entities: {
    update: { teams: ['platform'] },
    updateProperties: { tier: { teams: ['security'] } },
    updateRelations: { owner: { ownedByTeam: true } },
  },
};
/** A read that the server fails is tried once more, after a second. */
const SLOW = { timeout: 5000 };

let server: PermissionsServer;
let user: UserEvent;

const check = () => within(main().getByRole('region', { name: 'Check a person' }));
const run = (): HTMLElement => check().getByRole('button', { name: 'Check' });
const asked = (): readonly unknown[] => server.sentTo(PERMISSION_ROUTES.explain);

const choosePerson = (name: string): Promise<void> =>
  choose(user, check().getByRole('button', { name: 'Choose person' }), 'Choose a person', name);
const chooseEntity = (name: string): Promise<void> =>
  choose(user, check().getByRole('button', { name: 'Choose entity' }), 'Choose an entity', name);

/** Checks Ana, and gives each line of the answer. */
async function checkAna(): Promise<readonly HTMLElement[]> {
  await openPermissions(user, server);
  await choosePerson('Ana Ruiz');
  await user.click(run());
  return within(await check().findByRole('list', { name: RESULT })).getAllByRole('listitem');
}

function lineOf(lines: readonly HTMLElement[], title: string): HTMLElement {
  const line = lines.find(({ textContent }) => textContent.includes(title));
  if (line === undefined) throw new Error(`No line is about ${title}`);
  return line;
}

function expectLine(line: HTMLElement, allowed: boolean, why: string): void {
  expect(line).toHaveTextContent(allowed ? /\bYes\b/ : /\bNo\b/);
  expect(line).not.toHaveTextContent(allowed ? /\bNo\b/ : /\bYes\b/);
  expect(line).toHaveTextContent(why);
}

beforeEach(() => {
  stubBrowser();
  user = userEvent.setup();
  server = createPermissionsServer({ permissions: SAVED });
});

afterEach(() => {
  // Asking changes nothing.
  expect(server.sentTo(PERMISSION_ROUTES.set)).toEqual([]);
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Who and what is asked about', () => {
  it('is nobody at first, and then nothing is asked', async () => {
    await openPermissions(user, server);

    expect(check().getByText(NOBODY)).toBeVisible();
    expect(check().getByText(NO_ENTITY)).toBeVisible();
    expect(check().queryByRole('button', { name: 'No entity' })).not.toBeInTheDocument();
    expect(run()).toHaveAttribute('aria-disabled', 'true');
    await user.click(run());
    expect(asked()).toEqual([]);
  });

  it('can be a service account and somebody disabled too', async () => {
    await openPermissions(user, server);
    const dialog = await openChoice(
      user,
      check().getByRole('button', { name: 'Choose person' }),
      'Choose a person',
    );

    for (const name of [/Ana Ruiz/, /Leo Diaz/, /Deploy bot/]) {
      expect(await dialog.findByRole('option', { name })).toBeVisible();
    }
    await user.type(dialog.getByRole('combobox', { name: 'Name or identifier' }), 'bot');
    await waitFor(() => {
      expect(dialog.queryByRole('option', { name: /Ana Ruiz/ })).not.toBeInTheDocument();
    });
    await user.click(await dialog.findByRole('option', { name: /Deploy bot/ }));

    expect(await check().findByText(/Deploy bot/)).toBeVisible();
    expect(check().queryByText(NOBODY)).not.toBeInTheDocument();
    expect(run()).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('has an entity of this blueprint, or none', async () => {
    await openPermissions(user, server);
    await choosePerson('Ana Ruiz');
    await chooseEntity('Checkout API');
    expect(check().getByText(/Checkout API/)).toBeVisible();
    expect(check().queryByText(NO_ENTITY)).not.toBeInTheDocument();
    await user.click(run());
    await check().findByRole('list', { name: RESULT });

    await user.click(check().getByRole('button', { name: 'No entity' }));
    expect(check().getByText(NO_ENTITY)).toBeVisible();
    await user.click(run());
    await check().findByRole('list', { name: RESULT });

    const question = { person: 'ana@example.com', permissions: SAVED };
    expect(asked()).toStrictEqual([{ ...question, entity: 'checkout' }, question]);
  });

  it('is with the lists on the page, before they are saved', async () => {
    await openPermissions(user, server);
    await chooseRule(user, ACTIONS.update, GENERAL);
    await chooseRule(user, ACTIONS.register, LISTED);
    await addTeam(user, ACTIONS.register, 'Security team');
    await choosePerson('Ana Ruiz');
    await user.click(run());
    await check().findByRole('list', { name: RESULT });

    const { updateProperties, updateRelations } = SAVED.entities;
    expect(asked()).toStrictEqual([
      {
        person: 'ana@example.com',
        permissions: {
          entities: { register: { teams: ['security'] }, updateProperties, updateRelations },
        },
      },
    ]);
    expect(main().getByText('These permissions are not saved yet.')).toBeVisible();
  });

  it('is with no list when there is none', async () => {
    server = createPermissionsServer();
    await checkAna();

    expect(asked()).toStrictEqual([{ person: 'ana@example.com', permissions: { entities: {} } }]);
  });
});

describe('The answer', () => {
  it('has a line for each action, property and relation', async () => {
    server.explain({
      actions: {
        register: { allowed: true, reason: 'general' },
        update: { allowed: false, reason: 'not_listed' },
        unregister: { allowed: false, reason: 'general' },
      },
      properties: [{ name: 'tier', allowed: true, reason: 'team' }],
      relations: [{ name: 'owner', allowed: false, reason: 'not_listed' }],
    });
    const lines = await checkAna();

    expect(lines).toHaveLength(5);
    expectLine(lineOf(lines, ACTIONS.register), true, 'by the general rule');
    expectLine(lineOf(lines, ACTIONS.update), false, 'they are not in the list');
    expectLine(lineOf(lines, ACTIONS.unregister), false, 'by the general rule');
    expectLine(lineOf(lines, 'Change Tier'), true, 'a team of theirs is in the list');
    expectLine(lineOf(lines, 'Change Owner'), false, 'they are not in the list');
  });

  // Every one of the contract: `Record` does not let one be missing.
  const REASONS: Readonly<Record<Reason, readonly [allowed: boolean, text: string]>> = {
    admin: [true, 'they are an administrator'],
    moderator: [true, 'they moderate this blueprint'],
    member_role: [true, 'any member is in the list'],
    team: [true, 'a team of theirs is in the list'],
    person: [true, 'they are in the list'],
    owning_team: [true, 'they belong to the team that owns it'],
    general: [true, 'by the general rule'],
    creator: [true, 'they created it'],
    locked: [false, 'the entity is locked'],
    not_listed: [false, 'they are not in the list'],
    disabled: [false, 'they are disabled'],
  };
  it.each(Object.entries(REASONS))('says why: %s', async (reason, [allowed, text]) => {
    const { actions } = explanation();
    server.explain({ actions: { ...actions, update: { allowed, reason: reason as Reason } } });

    expectLine(lineOf(await checkAna(), ACTIONS.update), allowed, text);
  });

  it('is that somebody disabled can do nothing', async () => {
    const no = { allowed: false, reason: 'disabled' } as const;
    server.explain({ isActive: false, actions: { register: no, update: no, unregister: no } });
    await openPermissions(user, server);
    await choosePerson('Leo Diaz');
    await user.click(run());

    expect(
      await check().findByText('This person is disabled, so they can do nothing.'),
    ).toBeVisible();
    expect(check().queryByRole('list')).not.toBeInTheDocument();
  });

  it.each([
    ['the person', () => choosePerson('Deploy bot')],
    ['the entity', () => chooseEntity('Billing API')],
    ['a list', () => chooseRule(user, ACTIONS.register, LISTED)],
  ])('is not shown after a change of %s', async (_name, change) => {
    await checkAna();
    await change();

    await waitFor(() => {
      expect(check().queryByRole('list')).not.toBeInTheDocument();
    });
    expect(asked()).toHaveLength(1);
  });

  it('is not shown when it comes after a change', async () => {
    let release = (): void => undefined;
    const answered = new Promise<void>((resolve) => {
      release = resolve;
    });
    let isAnswered = false;
    await openPermissions(user, {
      ...server,
      fetch: async (input, init) => {
        const isQuestion = input.url.endsWith('/permissions/explain');
        if (isQuestion) await answered;
        const response = await server.fetch(input, init);
        isAnswered ||= isQuestion;
        return response;
      },
    });
    await choosePerson('Ana Ruiz');
    await user.click(run());
    await chooseRule(user, ACTIONS.register, LISTED);
    release();

    await waitFor(() => {
      expect(isAnswered).toBe(true);
    });
    // Time for the page to show it, if it did.
    await expect(check().findByRole('list', {}, { timeout: 200 })).rejects.toThrow();
  });

  it.each([
    ['somebody who is not there', NOT_FOUND, 'The person or the entity is not there any more.'],
    ['a failure of the server', BROKEN, 'The check did not work. Try again later.'],
  ])('is not there with %s', async (_name, failure, text) => {
    server.fail(PERMISSION_ROUTES.explain, failure);
    await openPermissions(user, server);
    await choosePerson('Ana Ruiz');
    await user.click(run());

    expect(await check().findByText(text, undefined, SLOW)).toBeVisible();
    expect(check().queryByRole('list')).not.toBeInTheDocument();
  });

  it('leaves nothing of the person in the browser', async () => {
    await checkAna();

    const stored = [window.localStorage, window.sessionStorage].flatMap(entriesOf).flat();
    expect(stored.join()).not.toMatch(/ana@example\.com|Ana Ruiz|platform|security/i);
  });
});

it('is in Spanish', async () => {
  window.localStorage.setItem('tayzu.locale', 'es');
  await renderCatalogApp(EDITOR_PATH, server);
  await user.click(await screen.findByRole('tab', { name: 'Permisos' }, SLOW));
  const region = within(await main().findByRole('region', { name: 'Consultar a una persona' }));
  expect(region.getByText('Nadie elegido')).toBeVisible();
  await choose(
    user,
    region.getByRole('button', { name: 'Elegir persona' }),
    'Elegir una persona',
    'Ana Ruiz',
  );
  await user.click(region.getByRole('button', { name: 'Consultar' }));

  const answer = await region.findByRole('list', { name: 'Qué puede hacer Ana Ruiz' });
  const [register] = within(answer).getAllByRole('listitem');
  expect(register).toHaveTextContent('Registrar una entidad');
  expect(register).toHaveTextContent('Sí');
  expect(register).toHaveTextContent('por la regla general');
});
