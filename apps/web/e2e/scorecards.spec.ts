/**
 * 012 task 5.6 (design D8): scorecards end to end, against the stack of `scripts/ci/e2e.sh`,
 * through the shared fixture (every test also fails on a CSP violation, a console error, an
 * undeclared error answer or a request to another origin). The accessibility of the pages is in
 * `a11y.spec.ts`.
 *
 * The blueprint and its two entities are of this test only. The app has no form to edit an entity,
 * so the repair is the request that the page can send.
 */
import { continueAs, openTable } from './fixtures/customization.js';
import { firstCells } from './fixtures/filter.js';
import {
  NEW_SCORECARD_PATH,
  RULE,
  SCORECARDS_PATH,
  cellOf,
  confirmDeletion,
  createCatalog,
  expectScorecardPage,
  newScorecard,
  openDeletion,
  openEntityScorecard,
  repair,
  scorecardPath,
  scorecardText,
} from './fixtures/scorecards.js';
import { expect, test } from './fixtures/test.js';
import { definitionArea, submitDefinition } from './fixtures/workflows.js';

test.use({ locale: 'en-US', signInBudget: 2 });

test('An administrator writes a scorecard, a member sees the level, and it goes up when the entity is repaired', async ({
  page,
  seed,
  guard,
}) => {
  test.setTimeout(180_000);
  const { admin, member } = seed.tenants.customization.users;
  const main = page.getByRole('main');
  const definition = definitionArea(page);
  const levels = main.getByRole('region', { name: 'Levels', exact: true });
  const rules = main.getByRole('region', { name: 'Rules', exact: true });
  const createLink = main.getByRole('link', { name: 'New scorecard', exact: true });

  // GIVEN a blueprint with an entity that has an address and one that does not
  await continueAs(page, admin);
  const { blueprint, complete, incomplete } = await createCatalog(page);
  const scorecard = newScorecard();
  const pathname = scorecardPath(blueprint, scorecard);

  // WHEN an administrator opens the editor from the navigation and chooses the blueprint
  await page.goto('/');
  await page
    .getByRole('navigation', { name: 'Standards', exact: true })
    .getByRole('link', { name: 'Scorecards', exact: true })
    .click();
  await expect(page).toHaveURL((url) => url.pathname === SCORECARDS_PATH);
  await createLink.click();
  await main
    .getByRole('combobox', { name: 'Blueprint', exact: true })
    .selectOption({ label: blueprint.title });
  await expect(page).toHaveURL(
    ({ pathname: path, searchParams }) =>
      path === NEW_SCORECARD_PATH && searchParams.get('blueprint') === blueprint.identifier,
  );
  await expect(definition).toHaveValue(/"has-address"/);

  // AND writes a rule of a level that does not exist, which the API refuses at its line
  const text = scorecardText(scorecard);
  const wrong = text.replace('"level": "Gold"', '"level": "Platinum"');
  const line = wrong.split('\n').findIndex((item) => item.includes('Platinum')) + 1;
  guard.expectApiError(400, `/v1/blueprints/${blueprint.identifier}/scorecards`);
  await submitDefinition(page, wrong);
  await expect(main.getByRole('alert')).toHaveText(`Line ${String(line)}: this is not accepted.`);
  await expect(definition).toHaveValue(wrong);

  // AND corrects it
  await submitDefinition(page, text);

  // THEN its page has the numbers of both entities
  await expectScorecardPage(page, blueprint, scorecard);
  await expect(
    levels.getByText('2 entities, of the ones that you can see', { exact: true }),
  ).toBeVisible();
  await expect(levels.getByRole('listitem')).toHaveText([
    /^Basic\s*1 \(50%\)$/,
    /^Gold\s*1 \(50%\)$/,
  ]);
  const ofGold = rules.getByRole('group', { name: 'Gold', exact: true });
  await expect(ofGold.getByText(RULE, { exact: true })).toBeVisible();
  await expect(ofGold.getByText('1 of 2 pass', { exact: true })).toBeVisible();

  // AND the ones that do not pass are a table with that entity only
  await ofGold.getByRole('link', { name: `1 does not pass: ${RULE}`, exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === `/catalog/${blueprint.identifier}`);
  const table = page.getByRole('table', { name: blueprint.title, exact: true });
  await expect(firstCells(table)).toHaveText([incomplete.identifier]);

  // WHEN a member opens the tab of the entity THEN its level and what is missing are there
  await continueAs(page, member);
  const before = await openEntityScorecard(page, incomplete, scorecard);
  await expect(before.getByText('Basic', { exact: true })).toBeVisible();
  const missing = before.getByRole('group', { name: 'Missing for Gold', exact: true });
  await expect(missing.getByRole('listitem')).toHaveText([`${RULE}Not passed`]);

  // AND the table has the level of each entity
  await openTable(page, blueprint);
  await expect(await cellOf(table, incomplete, scorecard.title)).toHaveText('Basic');
  await expect(await cellOf(table, complete, scorecard.title)).toHaveText('Gold');

  // AND the member reads the scorecard, and cannot change it or write another one
  await page.goto(SCORECARDS_PATH);
  await main.getByRole('link', { name: scorecard.title, exact: true }).click();
  await expectScorecardPage(page, blueprint, scorecard);
  await expect(levels.getByRole('listitem')).toHaveCount(2);
  await expect(definition).toHaveCount(0);
  await expect(main.getByRole('region', { name: 'Definition', exact: true })).toHaveCount(0);
  await expect(main.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
  await page.goto(SCORECARDS_PATH);
  await expect(main.getByRole('link', { name: scorecard.title, exact: true })).toBeVisible();
  await expect(createLink).toHaveCount(0);

  // WHEN the entity is repaired
  await continueAs(page, admin);
  await page.goto(pathname);
  await expect(definition).toBeVisible();
  await repair(page, incomplete);

  // THEN the member sees the higher level, and nothing is missing
  await continueAs(page, member);
  const after = await openEntityScorecard(page, incomplete, scorecard);
  await expect(after.getByRole('group')).toHaveCount(1);
  await expect(
    after.getByRole('group', { name: 'Gold', exact: true }).getByRole('listitem'),
  ).toHaveText([`${RULE}Passed`]);
  await expect(after.getByText('Basic', { exact: true })).toHaveCount(0);
  await openTable(page, blueprint);
  await expect(await cellOf(table, incomplete, scorecard.title)).toHaveText('Gold');

  // Deleted, its column goes too.
  await continueAs(page, admin);
  await page.goto(pathname);
  await confirmDeletion(page, await openDeletion(page, scorecard), scorecard);
  await openTable(page, blueprint);
  await expect(table.getByRole('columnheader', { name: 'Updated' })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: scorecard.title })).toHaveCount(0);
});
