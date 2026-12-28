/**
 * The tab "Scorecards" of an entity (012 task 5.3, design D8; delta spec catalog-ui-core,
 * "Scorecards in the app"). axe runs in the browser of the end-to-end tests, as for the other pages.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import { SERVER_TEXT } from '../__fixtures__/customization-server.js';
import { main } from '../__fixtures__/integrations-ui.js';
import {
  BROKEN,
  ENTITY_PATH,
  FORBIDDEN,
  RATE_LIMITED,
  ROUTES,
  SCORECARD_PATH,
  createScorecardsServer,
  entityScorecardFixture,
  type EntityScorecard,
} from '../__fixtures__/scorecards-server.js';

const TAB_PATH = `${ENTITY_PATH}?tab=scorecards`;

type Rule = EntityScorecard['rules'][number];

const rule = (
  title: string,
  level: string,
  result: Rule['result'],
  description?: string,
): Rule => ({
  identifier: title.toLowerCase().replaceAll(' ', '-'),
  title,
  level,
  result,
  ...(description !== undefined && { description }),
});

async function open(ofEntity: readonly EntityScorecard[]) {
  const server = createScorecardsServer({ ofEntity });
  await renderCatalogApp(TAB_PATH, server);
  await screen.findByRole('heading', { level: 1, name: 'Payments' });
  return server;
}

const findRegion = (name = 'Production readiness') => main().findByRole('region', { name });

/** The names of the groups of rules, in order. */
const groupNames = (region: HTMLElement): string[] =>
  within(region)
    .queryAllByRole('heading', { level: 3 })
    .map((heading) => heading.textContent);

/** The group or list that has the name `name`. */
function groupOf(region: HTMLElement, name: string): HTMLElement {
  const found = (['group', 'list'] as const).flatMap((role) =>
    within(region).queryAllByRole(role, { name }),
  );
  const [group] = found;
  if (group === undefined) throw new Error(`No group is named ${name}`);
  return group;
}

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('What is missing: the rules that it needs for the next level come first', async () => {
  await open([
    entityScorecardFixture({
      rules: [
        rule('Is on call', 'Gold', 'notPassed'),
        rule('Has docs', 'Bronze', 'passed'),
        rule('Has an owner', 'Bronze', 'notPassed', 'Somebody answers for it'),
        rule('Has a tier', 'Silver', 'passed'),
      ],
    }),
  ]);

  const region = await findRegion();
  expect(groupNames(region)).toEqual(['Missing for Bronze', 'Bronze', 'Silver', 'Gold']);
  const missing = groupOf(region, 'Missing for Bronze');
  expect(missing).toHaveTextContent('Has an owner');
  expect(missing).toHaveTextContent('Somebody answers for it');
  expect(within(missing).getByText('Not passed')).toBeVisible();
  expect(missing).not.toHaveTextContent('Has docs');
  const bronze = groupOf(region, 'Bronze');
  expect(bronze).toHaveTextContent('Has docs');
  expect(within(bronze).getByText('Passed')).toBeVisible();
  expect(bronze).not.toHaveTextContent('Has an owner');
  expect(groupOf(region, 'Silver')).toHaveTextContent('Has a tier');
  // It is not passed either, but it is not what the next level needs.
  expect(within(groupOf(region, 'Gold')).getByText('Not passed')).toBeVisible();
  // An icon says nothing that the text does not.
  const icons = [...missing.querySelectorAll('svg')];
  expect(icons).not.toEqual([]);
  for (const icon of icons) expect(icon).toHaveAttribute('aria-hidden', 'true');
});

it('has the title, which links to the scorecard, and beside it the level', async () => {
  await open([
    entityScorecardFixture({ level: 'Gold', rules: [rule('Has docs', 'Silver', 'passed')] }),
  ]);

  const region = await findRegion();
  const heading = within(region).getByRole('heading', { level: 2, name: 'Production readiness' });
  const link = within(heading).getByRole('link', { name: 'Production readiness' });
  expect(link).toHaveAttribute('href', SCORECARD_PATH);
  expect(within(region).getByText('Gold')).toBeVisible();
  expect(heading).not.toHaveTextContent('Gold');
  // Nothing is missing, and a level with no rules is no group.
  expect(groupNames(region)).toEqual(['Silver']);
});

it('says that a rule cannot be checked, and why', async () => {
  await open([
    entityScorecardFixture({
      rules: [
        rule('Has docs', 'Bronze', 'cannotBeChecked'),
        rule('Has a tier', 'Bronze', 'passed'),
      ],
    }),
  ]);

  const region = await findRegion();
  expect(groupNames(region)).toEqual(['Missing for Bronze', 'Bronze']);
  const missing = groupOf(region, 'Missing for Bronze');
  expect(within(missing).getByText('Cannot be checked')).toBeVisible();
  expect(missing).toHaveTextContent('The blueprint does not have what this rule asks for.');
  expect(groupOf(region, 'Bronze')).not.toHaveTextContent('does not have what this rule asks for');
});

it.each([
  [
    'whose filter cannot be checked',
    { filterCanBeChecked: false },
    'The filter of this scorecard asks for something that the blueprint does not have, so nobody has a level.',
  ],
  ['that is not about it', {}, 'This scorecard is not about this entity.'],
])('has no level and no rules in one %s', async (_which, change, text) => {
  const rules = [rule('Has docs', 'Bronze', 'cannotBeChecked')];
  await open([entityScorecardFixture({ level: null, rules, ...change })]);

  const region = await findRegion();
  expect(within(region).getByText('No level')).toBeVisible();
  expect(within(region).getByText(text)).toBeVisible();
  expect(groupNames(region)).toEqual([]);
  expect(region).not.toHaveTextContent('Has docs');
});

it('gives each color of a level the one of a label', async () => {
  const labels = {
    ...{ blue: 'blue', paleBlue: 'blue', turquoise: 'teal', orange: 'orange', purple: 'purple' },
    ...{ pink: 'pink', yellow: 'yellow', gold: 'yellow', green: 'green', lime: 'green' },
    ...{ olive: 'green', red: 'red', bronze: 'brown', brown: 'brown', silver: 'gray' },
    ...{ darkGray: 'gray', lightGray: 'gray' },
  } as const;
  const colors = Object.keys(labels) as (keyof typeof labels)[];
  await open(
    colors.map((color) =>
      entityScorecardFixture({
        scorecard: color,
        title: `Scorecard ${color}`,
        level: `Level ${color}`,
        levels: [{ title: `Level ${color}`, color }],
      }),
    ),
  );

  await findRegion('Scorecard blue');
  for (const color of colors) {
    expect(main().getByText(`Level ${color}`)).toHaveClass(`bg-enum-${labels[color]}-bg`);
  }
});

it('asks for them only when the tab is open, and says so while they arrive', async () => {
  const user = userEvent.setup();
  const server = createScorecardsServer({ ofEntity: [] });
  const release = server.hold(ROUTES.ofEntity);
  const { history } = await renderCatalogApp(ENTITY_PATH, server);
  const tab = await screen.findByRole('tab', { name: 'Scorecards' });
  expect(server.callsTo(ROUTES.ofEntity)).toEqual([]);

  await user.click(tab);

  const panel = within(await screen.findByRole('tabpanel', { name: 'Scorecards' }));
  const status = await panel.findByRole('status');
  expect(status).toHaveAttribute('aria-busy', 'true');
  expect(status).toHaveTextContent('Loading...');
  expect(history.location.search).toBe('?tab=scorecards');

  release();
  expect(await panel.findByText('This blueprint has no scorecards.')).toBeVisible();
  expect(server.callsTo(ROUTES.ofEntity)).toHaveLength(1);
});

it.each([
  [BROKEN, 'The scorecards could not be loaded. Try again later.'],
  [FORBIDDEN, 'You do not have permission to do this.'],
  [RATE_LIMITED, 'Too many requests. Wait a moment and try again.'],
])('says in its tab that they could not be loaded: $code', async (failure, text) => {
  const user = userEvent.setup();
  const server = createScorecardsServer();
  server.fail(ROUTES.ofEntity, failure);
  await renderCatalogApp(TAB_PATH, server);

  expect(await screen.findByRole('alert')).toHaveTextContent(text);
  expect(main().queryByText('This blueprint has no scorecards.')).not.toBeInTheDocument();

  await user.click(main().getByRole('tab', { name: 'Details' }));
  await waitFor(() => {
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
  expect(main().getByRole('tabpanel', { name: 'Details' })).toBeVisible();
});
