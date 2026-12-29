/** `/new-scorecard` (012 task 5.5, design D8). */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { button, main } from '../__fixtures__/integrations-ui.js';
import {
  DEFINITION,
  LEVELS,
  LIST_PATH,
  NEW_PATH,
  ROUTES,
  SCORECARD_PATH,
  createScorecardsServer,
  limited,
  type ScorecardsServer,
} from '../__fixtures__/scorecards-server.js';

const SERVICE_PATH = `${NEW_PATH}?blueprint=service`;

const hasRule = (identifier: string, title: string, level: string, property: string) => ({
  identifier,
  title,
  level,
  query: { combinator: 'and', conditions: [{ property, operator: 'isNotEmpty' }] },
});

const exampleWith = (rules: readonly ReturnType<typeof hasRule>[]) => ({
  identifier: 'production-readiness',
  title: 'Production readiness',
  levels: LEVELS,
  rules,
});

/** The example of a deadline is JSON that a rule can have (057 D1 and D6). */
const DEADLINE_HINT =
  /To give a rule a deadline, add this to it: .*"deadline": ?\{ ?"days": ?\d+.*\. The days start/;

let server: ScorecardsServer;

const LABEL = { name: 'Definition (JSON)' };
const textArea = (): HTMLTextAreaElement => main().getByRole('textbox', LABEL);
const written = (): unknown => JSON.parse(textArea().value);
const select = (): HTMLSelectElement => main().getByRole('combobox', { name: 'Blueprint' });

const write = (text: string): void => {
  fireEvent.change(textArea(), { target: { value: text } });
};

/** Opens the editor for `service`. */
async function openEditor(options: Parameters<typeof createScorecardsServer>[0] = {}) {
  server = createScorecardsServer(options);
  const app = await renderCatalogApp(SERVICE_PATH, server);
  await screen.findByRole('heading', { level: 1, name: 'New scorecard' });
  await main().findByRole('textbox', LABEL);
  return app;
}

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('asks for a blueprint, and starts from an example with its properties', async () => {
  const user = userEvent.setup();
  server = createScorecardsServer({ scorecards: [] });
  const { history } = await renderCatalogApp(NEW_PATH, server);
  await screen.findByRole('heading', { level: 1, name: 'New scorecard' });
  expect(main().getByRole('link', { name: 'Scorecards' })).toHaveAttribute('href', LIST_PATH);
  await main().findByRole('option', { name: 'Service' });
  expect(
    within(select())
      .getAllByRole('option')
      .map(({ textContent }) => textContent),
  ).toEqual(['Choose a blueprint', 'Library', 'Service', 'Team']);
  expect(main().queryByRole('textbox')).not.toBeInTheDocument();

  await user.selectOptions(select(), 'Service');

  await main().findByRole('textbox', LABEL);
  expect(history.location.search).toBe('?blueprint=service');
  const example = exampleWith([
    hasRule('has-tier', 'Has Tier', 'Bronze', 'tier'),
    hasRule('has-docs', 'Has Docs', 'Silver', 'docs'),
    hasRule('has-on_call', 'Has On call', 'Gold', 'on_call'),
  ]);
  expect(written()).toEqual(example);

  await user.click(button('Create'));

  await waitFor(() => {
    expect(history.location.pathname).toBe(SCORECARD_PATH);
  });
  expect(server.sentTo(ROUTES.create)).toEqual([example]);
  expect(
    await screen.findByRole('heading', { level: 1, name: 'Production readiness' }),
  ).toBeVisible();
});

it('starts from the title when the blueprint has no properties', async () => {
  server = createScorecardsServer();
  await renderCatalogApp(`${NEW_PATH}?blueprint=library`, server);
  await screen.findByRole('main');
  await main().findByRole('textbox', LABEL);

  expect(select().selectedOptions[0]).toHaveTextContent('Library');
  expect(written()).toEqual(exampleWith([hasRule('has-title', 'Has a title', 'Bronze', '$title')]));
});

it.each([
  [
    'the identifier is taken',
    undefined,
    'This blueprint already has a scorecard with this identifier.',
  ],
  [
    'it is over a limit',
    limited('scorecard.maxPerBlueprint'),
    'This is over a limit: a blueprint can have 10 scorecards, and a scorecard 10 levels and 30 rules.',
  ],
])('says that %s, and keeps the text', async (_what, failure, message) => {
  const user = userEvent.setup();
  const { history } = await openEditor();
  server.fail(ROUTES.create, failure);
  const text = JSON.stringify({ ...DEFINITION, title: 'Mine' });
  write(text);
  await user.click(button('Create'));

  expect(await main().findByRole('alert')).toHaveTextContent(message);
  expect(textArea()).toHaveValue(text);
  expect(history.location.pathname).toBe(NEW_PATH);
});

it('accepts the `blueprint` that Port writes only when it is the chosen one', async () => {
  const user = userEvent.setup();
  const { history } = await openEditor({ scorecards: [] });
  write(JSON.stringify({ blueprint: 'library', ...DEFINITION }, null, 2));
  await user.click(button('Create'));

  await waitFor(() => {
    expect(textArea()).toHaveAccessibleDescription(
      expect.stringContaining('Line 2: this is not accepted.'),
    );
  });
  expect(server.sentTo(ROUTES.create)).toEqual([]);

  write(JSON.stringify({ blueprint: 'service', ...DEFINITION }, null, 2));
  await user.click(button('Create'));
  await waitFor(() => {
    expect(history.location.pathname).toBe(SCORECARD_PATH);
  });
  expect(server.sentTo(ROUTES.create)).toEqual([DEFINITION]);
});

it('asks before another blueprint takes the place of a text that is not saved', async () => {
  const user = userEvent.setup();
  const { history } = await openEditor();
  await main().findByRole('option', { name: 'Library' });
  const text = JSON.stringify({ ...DEFINITION, title: 'Mine' });
  write(text);

  const question = { name: 'Leave without saving?' };
  await user.selectOptions(select(), 'Library');
  const dialog = within(await screen.findByRole('dialog', question));
  await user.click(dialog.getByRole('button', { name: 'Keep editing' }));
  await waitFor(() => {
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  expect(textArea()).toHaveValue(text);
  expect(select().selectedOptions[0]).toHaveTextContent('Service');
  expect(history.location.search).toBe('?blueprint=service');

  await user.selectOptions(select(), 'Library');
  const again = within(await screen.findByRole('dialog', question));
  await user.click(again.getByRole('button', { name: 'Leave' }));
  await waitFor(() => {
    expect(history.location.search).toBe('?blueprint=library');
  });
  await waitFor(() => {
    expect(written()).toMatchObject({ rules: [{ identifier: 'has-title' }] });
  });
});

it('does not exist for who may create none', async () => {
  server = createScorecardsServer({ canWrite: false });
  await renderCatalogApp(SERVICE_PATH, server);

  expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeVisible();
  expect(screen.queryByRole('textbox', LABEL)).not.toBeInTheDocument();
});

it('says that a moderator may not create one in another blueprint', async () => {
  server = createScorecardsServer({ moderates: 'library' });
  await renderCatalogApp(SERVICE_PATH, server);

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'You do not have permission to do this.',
  );
  expect(main().queryByRole('textbox', LABEL)).not.toBeInTheDocument();
  expect(select()).toBeEnabled();
});

it('has an example of a deadline, and creates a scorecard with one (057 D6)', async () => {
  const user = userEvent.setup();
  const { history } = await openEditor();
  expect(screen.getByRole('main')).toHaveTextContent(DEADLINE_HINT);
  const [first, ...rest] = DEFINITION.rules;
  const dated = {
    ...DEFINITION,
    identifier: 'dated',
    rules: [{ ...first, deadline: { days: 30, remindDays: [7, 1] } }, ...rest],
  };
  write(JSON.stringify(dated));
  await user.click(button('Create'));

  await waitFor(() => {
    expect(history.location.pathname).toBe('/scorecards/service/dated');
  });
  expect(server.sentTo(ROUTES.create)).toEqual([dated]);
});
