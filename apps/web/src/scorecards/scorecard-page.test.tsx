/**
 * `/scorecards/$blueprint/$scorecard` (012 task 5.5, design D8; delta spec catalog-ui-core,
 * "Scorecards in the app").
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { button, findButton, main } from '../__fixtures__/integrations-ui.js';
import {
  BROKEN,
  DEFINITION,
  LIST_PATH,
  ROUTES,
  SCORECARD_PATH,
  createScorecardsServer,
  filterOf,
  limited,
  refusedAt,
  ruleCount,
  scorecardFixture,
  summaryFixture,
  type ScorecardsServer,
} from '../__fixtures__/scorecards-server.js';

const QUERY = { combinator: 'and', conditions: [{ property: 'tier', operator: 'isNotEmpty' }] };
const CHANGED = { ...DEFINITION, title: 'Ready', filter: QUERY };
/** One key or item in each line. */
const TEXT = JSON.stringify(CHANGED, null, 2);

/** The example of a deadline is JSON that a rule can have (057 D1 and D6). */
const DEADLINE_HINT =
  /To give a rule a deadline, add this to it: .*"deadline": ?\{ ?"days": ?\d+.*\. The days start/;

let server: ScorecardsServer;

async function open(options: Parameters<typeof createScorecardsServer>[0] = {}) {
  server = createScorecardsServer(options);
  const app = await renderCatalogApp(SCORECARD_PATH, server);
  await screen.findByRole('heading', { level: 1, name: 'Production readiness' });
  return app;
}

const findRegion = async (name: string) => within(await main().findByRole('region', { name }));

const textArea = (): HTMLTextAreaElement =>
  main().getByRole('textbox', { name: 'Definition (JSON)' });

const write = (text: string): void => {
  fireEvent.change(textArea(), { target: { value: text } });
};

async function save(user: UserEvent, text: string): Promise<void> {
  write(text);
  await user.click(button('Save'));
}

const lineOf = (part: string, text = TEXT): string =>
  String(text.slice(0, text.indexOf(part)).split('\n').length);

async function expectError(text: string): Promise<void> {
  await waitFor(() => {
    expect(textArea()).toBeInvalid();
  });
  expect(textArea()).toHaveAccessibleDescription(expect.stringContaining(text));
}

async function expectSaved(): Promise<void> {
  await waitFor(() => {
    expect(
      main()
        .getAllByRole('status')
        .map(({ textContent }) => textContent),
    ).toContain('Saved.');
  });
}

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('From a number to the entities', () => {
  it('has the number and the percentage of each level, and links to its entities', async () => {
    const user = userEvent.setup();
    const { history } = await open();

    expect(main().getByRole('link', { name: 'Scorecards' })).toHaveAttribute('href', LIST_PATH);
    expect(await main().findByRole('link', { name: 'Service' })).toHaveAttribute(
      'href',
      '/catalog/service',
    );
    const levels = await findRegion('Levels');
    expect(levels.getByText('40 entities, of the ones that you can see')).toBeVisible();
    const items = levels.getAllByRole('listitem');
    const wanted = [
      ['Basic', '4 (10%)'],
      ['Bronze', '23 (57.5%)'],
      ['Silver', '0 (0%)'],
      ['Gold', '13 (32.5%)'],
    ] as const;
    expect(items).toHaveLength(wanted.length);
    for (const [index, [level, text]] of wanted.entries()) {
      const item = items[index] as HTMLElement;
      expect(item).toHaveTextContent(text);
      expect(item.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
      expect(filterOf(within(item).getByRole('link', { name: level }))).toEqual({
        table: '/catalog/service',
        filter: {
          combinator: 'and',
          rules: [{ scorecard: 'production-readiness', operator: '=', value: level }],
        },
      });
    }

    const gold = levels.getByRole('link', { name: 'Gold' });
    const href = gold.getAttribute('href') ?? '';
    await user.click(gold);
    await waitFor(() => {
      expect(history.location.pathname).toBe('/catalog/service');
    });
    expect(decodeURIComponent(history.location.hash)).toBe(
      decodeURIComponent(href.slice(href.indexOf('#'))),
    );
  });

  it('has how many pass each rule, by level, and links to the ones that do not', async () => {
    await open({
      summary: summaryFixture({
        rules: [
          ruleCount('on-call', 'Is on call', 'Gold', 39),
          ruleCount('has-owner', 'Has an owner', 'Bronze', 28),
          ruleCount('has-docs', 'Has docs', 'Bronze', 40),
        ],
      }),
    });

    const rules = await findRegion('Rules');
    expect(
      rules.getAllByRole('heading', { level: 3 }).map(({ textContent }) => textContent),
    ).toEqual(['Bronze', 'Gold']);
    for (const text of ['28 of 40 pass', '40 of 40 pass', '39 of 40 pass']) {
      expect(rules.getByText(text)).toBeVisible();
    }
    const links = rules.getAllByRole('link');
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAccessibleName('12 do not pass: Has an owner');
    expect(links[1]).toHaveAccessibleName('1 does not pass: Is on call');
    expect(links.map(filterOf)).toEqual(
      ['has-owner', 'on-call'].map((scorecardRule) => ({
        table: '/catalog/service',
        filter: {
          combinator: 'and',
          rules: [
            { scorecard: 'production-readiness', scorecardRule, operator: '=', value: false },
          ],
        },
      })),
    );
  });
});

describe('the numbers', () => {
  it('says that there are no entities', async () => {
    const { levels, rules } = summaryFixture();
    await open({
      summary: summaryFixture({
        total: 0,
        levels: levels.map((level) => ({ ...level, count: 0 })),
        rules: rules.map((rule) => ({ ...rule, passed: 0 })),
      }),
    });

    const region = await findRegion('Levels');
    expect(region.getByText('There are no entities for this scorecard yet.')).toBeVisible();
    expect(region.queryByRole('list')).not.toBeInTheDocument();
    expect(screen.getByRole('main')).not.toHaveTextContent('NaN');
    expect(main().queryByRole('link', { name: /not pass/ })).not.toBeInTheDocument();
  });

  it('says that the filter cannot be checked', async () => {
    await open({ summary: summaryFixture({ filterCanBeChecked: false, total: 0 }) });

    const region = await findRegion('Levels');
    expect(
      region.getByText(
        'The filter of this scorecard asks for something that the blueprint does not have, so nobody has a level.',
      ),
    ).toBeVisible();
    expect(region.queryByRole('list')).not.toBeInTheDocument();
  });

  it('says which rule cannot be checked, and why', async () => {
    const rules = [
      ruleCount('has-owner', 'Has an owner', 'Bronze', 0, false),
      ruleCount('has-docs', 'Has docs', 'Silver', 40),
    ];
    await open({ summary: summaryFixture({ rules }) });

    const region = await findRegion('Rules');
    // Only one of the two rules says it.
    expect(region.getByText('Cannot be checked')).toBeVisible();
    expect(region.getByText('The blueprint does not have what this rule asks for.')).toBeVisible();
  });

  it.each([
    [limited('filter.duration'), 'There are too many entities to count them now.'],
    [limited('filter.concurrency'), 'Too many searches are running. Try again in a moment.'],
    [BROKEN, 'The numbers could not be loaded. Try again later.'],
  ])('do not hold up the page, and are asked again after a failure: %#', async (failure, text) => {
    const user = userEvent.setup();
    server = createScorecardsServer();
    const release = server.hold(ROUTES.summary);
    server.fail(ROUTES.summary, failure);
    await renderCatalogApp(SCORECARD_PATH, server);
    await screen.findByRole('main');

    expect(await main().findByText('Counting...')).toBeVisible();
    expect(await main().findByRole('textbox', { name: 'Definition (JSON)' })).toBeEnabled();

    release();
    expect(await main().findByRole('alert')).toHaveTextContent(text);
    expect(main().queryByText('Counting...')).not.toBeInTheDocument();
    expect(textArea()).toBeEnabled();

    server.fail(ROUTES.summary, undefined);
    await user.click(button('Try again'));
    expect(await main().findByText('40 entities, of the ones that you can see')).toBeVisible();
    expect(main().queryByRole('alert')).not.toBeInTheDocument();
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

it('is not found when there is no such scorecard', async () => {
  server = createScorecardsServer({ scorecards: [] });
  await renderCatalogApp(SCORECARD_PATH, server);

  expect(await screen.findByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  // The API said it, and not the router.
  expect(server.callsTo(ROUTES.get)).not.toEqual([]);
});

describe('the definition', () => {
  it('is saved whole with its version, and the numbers are asked again', async () => {
    const user = userEvent.setup();
    await open();
    await findRegion('Levels');
    expect(JSON.parse(textArea().value)).toEqual(DEFINITION);
    expect(textArea().value).toContain('\n');
    const asked = server.callsTo(ROUTES.summary).length;

    await save(user, TEXT);

    await expectSaved();
    expect(server.sentTo(ROUTES.update)).toEqual([{ ...CHANGED, expectedVersion: 3 }]);
    await waitFor(() => {
      expect(server.callsTo(ROUTES.summary).length).toBeGreaterThan(asked);
    });
    expect(await main().findByRole('heading', { level: 1, name: 'Ready' })).toBeVisible();

    await save(user, JSON.stringify(DEFINITION));
    await waitFor(() => {
      expect(server.sentTo(ROUTES.update).at(-1)).toEqual({ ...DEFINITION, expectedVersion: 4 });
    });
  });

  it('has an example of a deadline, and is saved with one (057 D6)', async () => {
    const user = userEvent.setup();
    await open();
    expect(screen.getByRole('main')).toHaveTextContent(DEADLINE_HINT);
    const [first, ...rest] = DEFINITION.rules;
    const dated = {
      ...DEFINITION,
      rules: [{ ...first, deadline: { days: 30, remindDays: [7, 1] } }, ...rest],
    };

    await save(user, JSON.stringify(dated));

    await expectSaved();
    expect(server.sentTo(ROUTES.update)).toEqual([{ ...dated, expectedVersion: 3 }]);
    expect(JSON.parse(textArea().value)).toEqual(dated);
  });

  it('keeps the text after a conflict, and offers to load the saved version', async () => {
    const user = userEvent.setup();
    await open();
    server.change({ title: 'Theirs' });
    await save(user, TEXT);

    const load = await findButton('Load the saved version');
    expect(textArea()).toHaveValue(TEXT);

    await user.click(load);
    await waitFor(() => {
      expect(JSON.parse(textArea().value)).toEqual({ ...DEFINITION, title: 'Theirs' });
    });
    await save(user, TEXT);
    await expectSaved();
    expect(server.sentTo(ROUTES.update).at(-1)).toMatchObject({ expectedVersion: 4 });
  });

  it.each([
    ['/rules/1/level', '"level": "Silver"'],
    ['/levels/2/color', '"color": "silver"'],
    ['/filter/conditions/0', '{\n        "property": "tier"'],
  ])('says the line of what the API refuses at %s', async (path, part) => {
    const user = userEvent.setup();
    await open();
    server.fail(ROUTES.update, refusedAt(path));
    await save(user, TEXT);

    await expectError(`Line ${lineOf(part)}: this is not accepted.`);
    expect(textArea()).toHaveValue(TEXT);
  });

  it.each([
    ['what is not JSON', '{\n  "title": oops\n}', 'Line 2: this is not valid JSON.'],
    ['a list', '[]', 'The definition is not accepted.'],
    ['a text', '"scorecard"', 'The definition is not accepted.'],
    ['a scorecard', '{\n  "scorecard": "other"\n}', 'Line 2: this is not accepted.'],
    ['a version', '{\n  "title": "A",\n  "expectedVersion": 3\n}', 'Line 3: this is not accepted.'],
    ['another blueprint', '{\n  "blueprint": "library"\n}', 'Line 2: this is not accepted.'],
  ])('refuses %s here, and sends nothing', async (_what, text, message) => {
    const user = userEvent.setup();
    await open();
    await save(user, text);

    await expectError(message);
    expect(textArea()).toHaveValue(text);
    expect(server.sentTo(ROUTES.update)).toEqual([]);
  });

  it('asks before the person leaves changes that are not saved', async () => {
    const user = userEvent.setup();
    const { history } = await open();
    write(TEXT);

    await user.click(main().getByRole('link', { name: 'Scorecards' }));

    const dialog = within(await screen.findByRole('dialog', { name: 'Leave without saving?' }));
    expect(dialog.getByText('The changes in the definition are lost.')).toBeVisible();
    await user.click(dialog.getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(history.location.pathname).toBe(SCORECARD_PATH);
    expect(textArea()).toHaveValue(TEXT);
  });
});

describe('deleting', () => {
  const confirm = async (user: UserEvent): Promise<void> => {
    await user.click(button('Delete'));
    const name = 'Delete Production readiness?';
    const dialog = within(await screen.findByRole('dialog', { name }));
    const text = 'Its levels disappear from the entities. The entities do not change.';
    expect(dialog.getByText(text)).toBeVisible();
    expect(server.callsTo(ROUTES.delete)).toEqual([]);
    await user.click(dialog.getByRole('button', { name: 'Delete' }));
  };

  it('asks first, and goes to the list', async () => {
    const user = userEvent.setup();
    const { history } = await open({ scorecards: [scorecardFixture()] });

    await confirm(user);

    await waitFor(() => {
      expect(history.location.pathname).toBe(LIST_PATH);
    });
    expect(await main().findByText('There are no scorecards yet.')).toBeVisible();
    expect(server.callsTo(ROUTES.delete)).toHaveLength(1);
  });

  it('says that it could not be deleted', async () => {
    const user = userEvent.setup();
    const { history } = await open();
    server.fail(ROUTES.delete, BROKEN);

    await confirm(user);

    expect(await screen.findByText('It could not be deleted. Try again later.')).toBeVisible();
    expect(history.location.pathname).toBe(SCORECARD_PATH);
  });
});
