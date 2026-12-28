/**
 * `/scorecard-groups/$group`, and the page of a scorecard of a group (013 task 6.3, design D4, D5
 * and D9; delta spec catalog-ui-core, "The page of a group of scorecards").
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { button, findButton, main } from '../__fixtures__/integrations-ui.js';
import {
  EACH_OWN,
  FILTER,
  GROUPS_PATH,
  GROUP_PATH,
  GROUP_ROUTES,
  SHARED,
  createGroupsServer,
  failureWith,
  refusedBy,
  summaryRoute,
  type GroupsServer,
} from '../__fixtures__/scorecard-groups-server.js';
import { BROKEN, LEVELS, limited, scorecardFixture } from '../__fixtures__/scorecards-server.js';

const CHANGED = { ...SHARED, title: 'Ready' };
/** One key or item in each line. */
const TEXT = JSON.stringify(CHANGED, null, 2);
const RULE_LINE = String(TEXT.slice(0, TEXT.indexOf('"level": "Silver"')).split('\n').length);

let server: GroupsServer;

async function open(options: Parameters<typeof createGroupsServer>[0] = {}) {
  server = createGroupsServer(options);
  return show();
}

/** Opens the page with the `server` that the test prepared. */
async function show() {
  const app = await renderCatalogApp(GROUP_PATH, server);
  await screen.findByRole('heading', { level: 1, name: 'Readiness' });
  return app;
}

const findRegion = async (name: string) => within(await main().findByRole('region', { name }));

const statuses = (): (string | null)[] =>
  main()
    .queryAllByRole('status')
    .map(({ textContent }) => textContent);

/** The region "Levels" has the total, and each level with its number. */
async function expectTotal(total: string, levels: readonly string[]): Promise<void> {
  const region = await findRegion('Levels');
  expect(await region.findByText(`${total}, of the ones that you can see`)).toBeVisible();
  const items = region.getAllByRole('listitem');
  expect(items).toHaveLength(LEVELS.length);
  for (const [index, { title }] of LEVELS.entries()) {
    expect(items[index]).toHaveTextContent(title);
    expect(items[index]).toHaveTextContent(levels[index] ?? '');
  }
}

const ALL = ['5 (10%)', '25 (50%)', '3 (6%)', '17 (34%)'];
const ONLY_LIBRARY = ['1 (10%)', '2 (20%)', '3 (30%)', '4 (40%)'];

/** The row of the blueprint named `title`. */
async function rowOf(title: string): Promise<HTMLElement> {
  const header = await main().findByRole('rowheader', { name: title });
  const row = header.closest('tr');
  if (row === null) throw new Error('The header is in no row');
  return row;
}

/** The numbers of a row: all its entities, and the ones of each level. */
async function expectNumbers(title: string, numbers: readonly number[]): Promise<void> {
  const row = await rowOf(title);
  await waitFor(() => {
    const cells = within(row).getAllByRole('cell');
    expect(cells.map(({ textContent }) => Number.parseInt(textContent, 10))).toEqual(numbers);
  });
}

const textArea = (): HTMLTextAreaElement =>
  main().getByRole('textbox', { name: 'Definition (JSON)' });

async function save(user: UserEvent, text: string): Promise<void> {
  fireEvent.change(textArea(), { target: { value: text } });
  await user.click(button('Save'));
}

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('One number for the organization', () => {
  it('shows a member the entities of each level together, and a row for each blueprint', async () => {
    await open({ canWrite: false });

    expect(main().getByRole('link', { name: 'Groups' })).toHaveAttribute('href', GROUPS_PATH);
    await expectTotal('50 entities', ALL);
    const blueprints = await findRegion('Blueprints');
    expect(
      blueprints
        .getAllByRole('columnheader')
        .slice(1)
        .map(({ textContent }) => textContent),
    ).toEqual(['Entities', ...LEVELS.map(({ title }) => title)]);
    await expectNumbers('Service', [40, 4, 23, 0, 13]);
    await expectNumbers('Library', [10, 1, 2, 3, 4]);
    expect(blueprints.getAllByRole('rowheader')).toHaveLength(2);
    for (const [title, href] of [
      ['Service', '/scorecards/service/service_readiness'],
      ['Library', '/scorecards/library/library_readiness'],
    ] as const) {
      const link = within(await rowOf(title)).getByRole('link', { name: title });
      expect(link).toHaveAttribute('href', href);
    }
    expect(statuses()).not.toContain('Counting...');
    expect(main().queryByText(/Missing from the total/)).not.toBeInTheDocument();
  });

  it('asks for the numbers two at a time', async () => {
    const blueprints = ['service', 'library', 'legacy', 'api', 'website'];
    server = createGroupsServer({ groups: [{ ...SHARED, blueprints }] });
    const releases = blueprints.map((blueprint) => server.hold(summaryRoute(blueprint)));
    const asked = (): number =>
      blueprints.flatMap((blueprint) => server.callsTo(summaryRoute(blueprint))).length;
    await show();

    await waitFor(() => {
      expect(asked()).toBe(2);
    });
    expect(statuses()).toContain('Counting...');

    for (const release of releases) release();

    await expectTotal('80 entities', ['8 (10%)', '31 (38.8%)', '12 (15%)', '29 (36.3%)']);
    await waitFor(() => {
      expect(statuses()).not.toContain('Counting...');
    });
    expect(asked()).toBe(5);
    expect(server.mostReading()).toBe(2);
  });

  it('says that the group has no blueprints', async () => {
    await open({ groups: [{ ...SHARED, blueprints: [] }] });

    expect(await main().findByText('This group has no blueprints.')).toBeVisible();
    expect(screen.getByRole('main')).not.toHaveTextContent('NaN');
  });

  it('says that there are no entities', async () => {
    await open({ counts: { service: [0, 0, 0, 0], library: [0, 0, 0, 0] } });

    const text = 'There are no entities for this group yet.';
    expect(await main().findByText(text)).toBeVisible();
    expect(screen.getByRole('main')).not.toHaveTextContent('NaN');
  });
});

describe('One blueprint is too large', () => {
  it.each([
    [limited('filter.duration'), 'There are too many entities to count them now.'],
    [limited('filter.concurrency'), 'Too many searches are running. Try again in a moment.'],
    [BROKEN, 'The numbers could not be loaded. Try again later.'],
  ])('shows the others, says what is missing, and asks again: %#', async (failure, text) => {
    const user = userEvent.setup();
    server = createGroupsServer();
    server.fail(summaryRoute('service'), failure);
    await show();

    const retry = await findButton('Try again: Service');
    const row = await rowOf('Service');
    expect(row).toHaveTextContent(text);
    expect(row).toContainElement(retry);
    await expectNumbers('Library', [10, 1, 2, 3, 4]);
    await expectTotal('10 entities', ONLY_LIBRARY);
    const levels = await findRegion('Levels');
    expect(levels.getByText('Missing from the total: Service.')).toBeVisible();

    server.fail(summaryRoute('service'), undefined);
    await user.click(retry);

    await expectNumbers('Service', [40, 4, 23, 0, 13]);
    await expectTotal('50 entities', ALL);
    expect(main().queryByText(/Missing from the total/)).not.toBeInTheDocument();
    expect(main().queryByRole('button', { name: /^Try again/ })).not.toBeInTheDocument();
  });

  it('names each one that is missing', async () => {
    server = createGroupsServer();
    for (const blueprint of ['service', 'library']) {
      server.fail(summaryRoute(blueprint), limited('filter.duration'));
    }
    await show();

    const levels = await findRegion('Levels');
    expect(await levels.findByText('Missing from the total: Service, Library.')).toBeVisible();
    expect(main().queryByText('There are no entities for this group yet.')).not.toBeInTheDocument();
  });
});

describe('a group that cannot be shown', () => {
  it('is not found when there is no such group', async () => {
    server = createGroupsServer({ groups: [] });
    await renderCatalogApp(GROUP_PATH, server);

    expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
    // The API said it, and not the router.
    expect(server.callsTo(GROUP_ROUTES.get)).not.toEqual([]);
  });

  it('says that it could not be loaded', async () => {
    server = createGroupsServer();
    server.fail(GROUP_ROUTES.get, BROKEN);
    await renderCatalogApp(GROUP_PATH, server);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The group could not be loaded. Try again later.',
    );
  });
});

it('shows neither the JSON nor how to delete it to who may not change it', async () => {
  await open({ canWrite: false });

  await findRegion('Levels');
  expect(main().queryByRole('region', { name: 'Definition' })).not.toBeInTheDocument();
  expect(main().queryByRole('textbox')).not.toBeInTheDocument();
  for (const name of ['Save', 'Delete']) {
    expect(main().queryByRole('button', { name })).not.toBeInTheDocument();
  }
});

describe('the definition', () => {
  it.each([
    ['the same rules, with no filter', SHARED],
    ['the same rules, with a filter', { ...SHARED, filters: { service: FILTER } }],
    ['the rules of each blueprint', EACH_OWN],
  ])('has the shape in which it was written: %s', async (_what, group) => {
    await open({ groups: [group] });

    const definition = await findRegion('Definition');
    const area = definition.getByRole('textbox', { name: 'Definition (JSON)' });
    expect(JSON.parse((area as HTMLTextAreaElement).value)).toEqual(group);
  });

  it('is saved whole with its version', async () => {
    const user = userEvent.setup();
    await open();
    await findRegion('Definition');
    await save(user, TEXT);

    await waitFor(() => {
      expect(statuses()).toContain('Saved.');
    });
    expect(server.sentTo(GROUP_ROUTES.update)).toEqual([{ ...CHANGED, expectedVersion: 3 }]);
  });

  it.each([
    ['library', `Line ${RULE_LINE}: the blueprint "library" does not accept this.`],
    [undefined, `Line ${RULE_LINE}: this is not accepted.`],
  ])('says the line of what is refused, and by which blueprint: %s', async (blueprint, text) => {
    const user = userEvent.setup();
    await open();
    await findRegion('Definition');
    server.fail(GROUP_ROUTES.update, refusedBy(blueprint, '/rules/1/level'));
    await save(user, TEXT);

    await waitFor(() => {
      expect(textArea()).toBeInvalid();
    });
    expect(textArea()).toHaveAccessibleDescription(expect.stringContaining(text));
    expect(textArea()).toHaveValue(TEXT);
  });

  it('keeps the text after a conflict, and offers to load the saved version', async () => {
    const user = userEvent.setup();
    await open();
    await findRegion('Definition');
    server.changeGroup({ title: 'Theirs' });
    await save(user, TEXT);

    const load = await findButton('Load the saved version');
    expect(main().getByRole('alert')).toHaveTextContent(
      'Someone else changed this group while you were editing.',
    );
    expect(textArea()).toHaveValue(TEXT);

    await user.click(load);
    await waitFor(() => {
      expect(JSON.parse(textArea().value)).toEqual({ ...SHARED, title: 'Theirs' });
    });
    await save(user, TEXT);
    await waitFor(() => {
      expect(server.sentTo(GROUP_ROUTES.update).at(-1)).toEqual({ ...CHANGED, expectedVersion: 4 });
    });
  });

  it.each([
    [
      failureWith(409, 'CATALOG_ALREADY_EXISTS', {
        blueprint: 'service',
        scorecard: 'service_readiness',
      }),
      'The blueprint "service" already has a scorecard "service_readiness" that is not of this group.',
    ],
    [failureWith(409, 'CATALOG_ALREADY_EXISTS'), 'There is already a group with this identifier.'],
    [
      failureWith(422, 'CATALOG_LIMIT_EXCEEDED', {
        limit: 'scorecard.maxPerBlueprint',
        blueprint: 'library',
      }),
      'The blueprint "library" would have more than 10 scorecards.',
    ],
    [
      limited('scorecardGroup.maxBlueprints'),
      'This is over a limit: an organization can have 50 groups,',
    ],
  ])('says why it is not saved, and keeps the text: %#', async (failure, text) => {
    const user = userEvent.setup();
    await open();
    await findRegion('Definition');
    server.fail(GROUP_ROUTES.update, failure);
    await save(user, TEXT);

    expect(await main().findByRole('alert')).toHaveTextContent(text);
    expect(textArea()).toHaveValue(TEXT);
  });
});

it('asks before it deletes the group with its scorecards, and goes to the groups', async () => {
  const user = userEvent.setup();
  const { history } = await open();
  await user.click(await findButton('Delete'));

  const dialog = within(await screen.findByRole('dialog', { name: 'Delete Readiness?' }));
  const text = 'Its scorecards in 2 blueprints are deleted too. The entities do not change.';
  expect(dialog.getByText(text)).toBeVisible();
  expect(server.callsTo(GROUP_ROUTES.delete)).toEqual([]);
  await user.click(dialog.getByRole('button', { name: 'Delete' }));

  await waitFor(() => {
    expect(history.location.href).toBe(GROUPS_PATH);
  });
  expect(await main().findByText('There are no groups yet.')).toBeVisible();
  expect(server.callsTo(GROUP_ROUTES.delete)).toHaveLength(1);
});

describe('A scorecard of a group', () => {
  it('names the group, with a link, and has no editor', async () => {
    server = createGroupsServer({
      scorecards: [
        scorecardFixture({
          identifier: 'service_readiness',
          title: 'Readiness of services',
          group: 'readiness',
        }),
      ],
    });
    const releases = [GROUP_ROUTES.get, GROUP_ROUTES.list].map((call) => server.hold(call));
    await renderCatalogApp('/scorecards/service/service_readiness', server);
    await screen.findByRole('heading', { level: 1, name: 'Readiness of services' });

    // Its identifier, until its title is read.
    expect(await main().findByRole('link', { name: 'readiness' })).toHaveAttribute(
      'href',
      GROUP_PATH,
    );
    for (const release of releases) release();
    expect(await main().findByRole('link', { name: 'Readiness' })).toHaveAttribute(
      'href',
      GROUP_PATH,
    );
    expect(screen.getByRole('main')).toHaveTextContent(
      'This scorecard is changed only through its group: Readiness',
    );
    await findRegion('Levels');
    expect(main().queryByRole('region', { name: 'Definition' })).not.toBeInTheDocument();
    expect(main().queryByRole('textbox')).not.toBeInTheDocument();
    for (const name of ['Save', 'Delete']) {
      expect(main().queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });
});
