/**
 * Deleting a blueprint (061 task 4.4, design D8; delta spec catalog-ui-core, "Deleting a blueprint
 * in the app").
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  EDITOR_PATH,
  LIST_PATH,
  ROUTES,
  STEP_UP,
  createBlueprintsServer,
  findAlert,
  itemsOf,
  openEditor,
  usedByLibrary,
  type BlueprintsServer,
} from '../__fixtures__/blueprint-saves.js';
import { stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { button, verify } from '../__fixtures__/integrations-ui.js';
import { BROKEN } from '../__fixtures__/scorecards-server.js';

const POINTED = 'Another blueprint uses it, so it was not deleted.';

let server: BlueprintsServer;
let user: UserEvent;

const referenced = (details?: object) => ({
  status: 422,
  code: 'CATALOG_REFERENCE_VIOLATION',
  data: details === undefined ? {} : { details },
});

/** Opens the page of `service`, and its dialog to delete it. */
async function openDialog() {
  const { history } = await openEditor(server);
  await user.click(button('Delete'));
  const dialog = await screen.findByRole('dialog', { name: 'Delete Service?' });
  return { history, dialog };
}

async function confirm(dialog: HTMLElement, identifier: string): Promise<void> {
  const field = within(dialog).getByRole('textbox', { name: 'Write “service” to delete it' });
  await user.clear(field);
  await user.type(field, identifier);
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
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

describe('Deleting a blueprint', () => {
  it('needs its identifier, and then goes to the list', async () => {
    const { history, dialog } = await openDialog();

    await confirm(dialog, 'Servic');
    const field = within(dialog).getByRole('textbox');
    expect(field).toBeInvalid();
    expect(field).toHaveAccessibleDescription(expect.stringContaining('It is not the identifier.'));
    expect(server.writes()).toEqual([]);

    await confirm(dialog, 'service');
    await waitFor(() => {
      expect(history.location.pathname).toBe(LIST_PATH);
    });
    expect(server.callsTo(ROUTES.delete)).toHaveLength(1);
    await waitFor(() => {
      expect(screen.queryByRole('link', { name: 'Service' })).not.toBeInTheDocument();
    });
  });

  it('gives the focus back after "Cancel"', async () => {
    const { dialog } = await openDialog();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => {
      expect(button('Delete')).toHaveFocus();
    });
    expect(server.writes()).toEqual([]);
  });

  it('asks for a verification, and then deletes it', async () => {
    server.fail(ROUTES.delete, STEP_UP);
    const { history, dialog } = await openDialog();
    await confirm(dialog, 'service');
    await verify(user);

    await waitFor(() => {
      expect(history.location.pathname).toBe(LIST_PATH);
    });
    expect(server.callsTo(ROUTES.delete)).toHaveLength(2);
  });

  it('says that it could not be deleted', async () => {
    server.fail(ROUTES.delete, BROKEN);
    const { history, dialog } = await openDialog();
    await confirm(dialog, 'service');

    await findAlert('The blueprint could not be deleted. Try again later.');
    expect(history.location.pathname).toBe(EDITOR_PATH);
  });
});

describe('One with entities', () => {
  it.each([
    ['that they can see', { referrers: ['payments', 'checkout'] }],
    ['that they cannot see', { referrers: [], notVisible: 2 }],
  ])('is not deleted, and links to its table: %s', async (_name, details) => {
    server.fail(ROUTES.delete, referenced(details));
    const { history, dialog } = await openDialog();
    await confirm(dialog, 'service');

    const alert = await findAlert('It has entities, so it was not deleted. Delete them first.');
    expect(within(alert).getByRole('link', { name: 'See its entities' })).toHaveAttribute(
      'href',
      '/catalog/service',
    );
    expect(alert).not.toHaveTextContent(POINTED);
    expect(history.location.pathname).toBe(EDITOR_PATH);
  });
});

describe('One that another blueprint uses', () => {
  it('is not deleted, and names the blueprints that point at it', async () => {
    server.fail(ROUTES.delete, referenced());
    const { dialog } = await openDialog();
    await confirm(dialog, 'service');

    const items = itemsOf(await findAlert(POINTED), 'Blueprints that point at it');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent('Library');
  });

  it('is not deleted, and names the properties that use it', async () => {
    server.fail(ROUTES.delete, usedByLibrary);
    const { dialog } = await openDialog();
    await confirm(dialog, 'service');

    const alert = await findAlert(POINTED);
    expect(alert).toHaveTextContent(/(openCount|Open count), of library/i);
    expect(alert).not.toHaveTextContent('It has entities');
  });
});
