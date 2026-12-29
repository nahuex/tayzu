/** `/new-scorecard-group` (013 task 6.3, design D4 and D9). */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { button, main } from '../__fixtures__/integrations-ui.js';
import {
  GROUP_ROUTES,
  NEW_GROUP_PATH,
  SHARED,
  createGroupsServer,
  failureWith,
  type GroupDefinition,
} from '../__fixtures__/scorecard-groups-server.js';

const LABEL = { name: 'Definition (JSON)' };
const textArea = (): HTMLTextAreaElement => main().getByRole('textbox', LABEL);

/** The example of a deadline is JSON that a rule can have (057 D1 and D6). */
const DEADLINE_HINT =
  /To give a rule a deadline, add this to it: .*"deadline": ?\{ ?"days": ?\d+.*\. The days start/;

async function open() {
  const server = createGroupsServer({ groups: [] });
  const { history } = await renderCatalogApp(NEW_GROUP_PATH, server);
  await screen.findByRole('heading', { level: 1, name: 'New group' });
  await main().findByRole('textbox', LABEL);
  return { server, history };
}

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('starts from an example with two blueprints, and opens the group that it creates', async () => {
  const user = userEvent.setup();
  const { server, history } = await open();
  const example = JSON.parse(textArea().value) as GroupDefinition;
  // `_team` comes before them, and it is of the system.
  expect(example.blueprints).toEqual(['library', 'service']);
  expect(example.rules).toHaveLength(1);
  expect(JSON.stringify(example.rules)).toContain('"property":"$team"');

  await user.click(button('Create'));

  await waitFor(() => {
    expect(history.location.pathname).toBe(`/scorecard-groups/${example.identifier}`);
  });
  expect(server.sentTo(GROUP_ROUTES.create)).toEqual([example]);
  expect(await screen.findByRole('heading', { level: 1, name: example.title })).toBeVisible();
});

it('says that the identifier is taken, and keeps the text', async () => {
  const user = userEvent.setup();
  const { server, history } = await open();
  server.fail(GROUP_ROUTES.create, failureWith(409, 'CATALOG_ALREADY_EXISTS'));
  const text = JSON.stringify(SHARED);
  fireEvent.change(textArea(), { target: { value: text } });
  await user.click(button('Create'));

  expect(await main().findByRole('alert')).toHaveTextContent(
    'There is already a group with this identifier.',
  );
  expect(textArea()).toHaveValue(text);
  expect(history.location.pathname).toBe(NEW_GROUP_PATH);
});

it('does not exist for who may create none', async () => {
  const server = createGroupsServer({ canWrite: false });
  await renderCatalogApp(NEW_GROUP_PATH, server);

  expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  expect(screen.queryByRole('textbox', LABEL)).not.toBeInTheDocument();
  // The API said it, and not the router.
  expect(server.callsTo(GROUP_ROUTES.list)).not.toEqual([]);
});

it('has an example of a deadline, and creates a group with one (057 D1 and D6)', async () => {
  const user = userEvent.setup();
  const { server, history } = await open();
  expect(screen.getByRole('main')).toHaveTextContent(DEADLINE_HINT);
  const [first, ...rest] = SHARED.rules;
  const dated = { ...SHARED, rules: [{ ...first, deadline: { days: 30 } }, ...rest] };
  fireEvent.change(textArea(), { target: { value: JSON.stringify(dated) } });
  await user.click(button('Create'));

  await waitFor(() => {
    expect(history.location.pathname).toBe(`/scorecard-groups/${SHARED.identifier}`);
  });
  expect(server.sentTo(GROUP_ROUTES.create)).toEqual([dated]);
});
