/**
 * 061 task 5.1: a blueprint that somebody makes with the forms and no JSON, end to end, against the
 * stack of `scripts/ci/e2e.sh`, through the shared fixture (every test also fails on a CSP violation,
 * a console error, an undeclared error answer or a request to another origin). The accessibility is
 * here too, in both themes and at both widths.
 *
 * The blueprints are of each test only.
 */
import type { Locator, Page } from '@playwright/test';

import { expectAccessible } from './fixtures/accessible.js';
import { apiPost } from './fixtures/browser-api.js';
import {
  closeColumns,
  continueAsJustVerified,
  openColumns,
  openTable,
  tablePath,
} from './fixtures/customization.js';
import { cellOf } from './fixtures/scorecards.js';
import { expect, test } from './fixtures/test.js';
import { createBlueprint, uniqueName } from './fixtures/workflows.js';

test.use({ locale: 'en-US', signInBudget: 2 });

const EDITOR = /\/settings\/blueprints\/[a-zA-Z0-9_-]+$/;

const main = (page: Page): Locator => page.getByRole('main');
const button = (within: Locator, name: string): Locator =>
  within.getByRole('button', { name, exact: true });
const openTab = (page: Page, name: string): Promise<void> =>
  main(page).getByRole('tab', { name, exact: true }).click();
const choose = async (within: Locator, field: string, label: string): Promise<void> => {
  await within.getByLabel(field, { exact: true }).selectOption({ label });
};

/** Adds one of a kind, and gives its panel. */
async function add(page: Page, kind: string, title: string): Promise<Locator> {
  await main(page).getByLabel(`Title of the new ${kind}`, { exact: true }).fill(title);
  await button(main(page), `Add ${kind}`).click();
  const panel = main(page).getByRole('group', { name: title, exact: true });
  await expect(panel).toBeVisible();
  return panel;
}

async function openHome(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Catalog', exact: true })).toBeVisible();
}

test('An administrator makes a blueprint with the forms, and its table shows what they wrote', async ({
  page,
  seed,
}) => {
  test.setTimeout(240_000);
  await continueAsJustVerified(page, seed.tenants.customization.users.admin);
  await openHome(page);
  const domain = await createBlueprint(page, 'domain');
  const title = uniqueName('service');

  // GIVEN the form of a new blueprint, from the menu
  await page.getByRole('button', { name: 'User menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Blueprints', exact: true }).click();
  await expectAccessible(page, 'blueprints', main(page));
  await main(page).getByRole('link', { name: 'New blueprint', exact: true }).click();

  // WHEN they write a property, a relation and one of each that Tayzu works out
  await main(page).getByLabel('Title in English', { exact: true }).fill(title);
  // It is proposed from the title, and they want another one.
  const identifier = main(page).getByLabel('Identifier', { exact: true });
  await expect(identifier).toHaveValue(/^service[a-zA-Z0-9]+$/);
  await identifier.fill(title);
  const tier = await add(page, 'property', 'Tier');
  await tier.getByLabel('New value', { exact: true }).fill('gold');
  await button(tier, 'Add value').click();
  await choose(tier, 'Color of gold', 'Yellow');
  await expectAccessible(page, 'a property', tier);

  await openTab(page, 'Relations');
  const relation = await add(page, 'relation', 'Domain');
  await choose(relation, 'Blueprint that it points at', domain);

  await openTab(page, 'Worked out by Tayzu');
  const mirror = await add(page, 'mirror', 'Domain name');
  await choose(mirror, 'Step 1', 'Domain');
  await choose(mirror, 'Step 2', 'Title');
  const calculation = await add(page, 'calculation', 'Docs');
  await choose(calculation, 'Type', 'Link');
  await calculation
    .getByLabel('Expression', { exact: true })
    .fill('"https://docs.example.com/" + .properties.tier');
  const aggregation = await add(page, 'aggregation', 'Domains');
  await choose(aggregation, 'Blueprint whose entities are used', domain);
  await expectAccessible(page, 'what Tayzu works out', aggregation);

  // THEN it is saved, and its page says so
  await button(main(page), 'Create blueprint').click();
  await expect(page).toHaveURL(EDITOR);
  await expect(main(page).getByRole('heading', { level: 1 })).toHaveText(title);
  const blueprint = { identifier: title, title };

  // AND its table has the columns, with the values of an entity
  const payments = await apiPost(page, `/v1/blueprints/${domain}/entities`, {
    identifier: 'payments',
    title: 'Payments',
    spec: {},
  });
  expect(payments.status, 'the domain is created').toBeLessThan(300);
  const entity = { blueprint: title, identifier: 'api', title: 'Payments API' };
  const created = await apiPost(page, `/v1/blueprints/${title}/entities`, {
    identifier: entity.identifier,
    title: entity.title,
    spec: { properties: { tier: 'gold' }, relations: { domain: 'payments' } },
  });
  expect(created.status, 'the entity is created').toBeLessThan(300);
  const table = await openTable(page, blueprint);
  const columns = await openColumns(page);
  for (const name of ['Domain name', 'Docs', 'Domains']) {
    await columns.getByRole('checkbox', { name, exact: true }).check();
  }
  await closeColumns(page);
  for (const [column, value] of [
    ['Tier', 'gold'],
    ['Domain name', 'Payments'],
    ['Docs', 'https://docs.example.com/gold'],
    ['Domains', '1'],
  ] as const) {
    // The worker looks every 2 seconds, and the page asks every 3.
    await expect(await cellOf(table, entity, column)).toHaveText(value, { timeout: 60_000 });
  }
});

test('A property that nobody has is deleted after a question, and then the blueprint', async ({
  page,
  seed,
}) => {
  test.setTimeout(240_000);
  await continueAsJustVerified(page, seed.tenants.customization.users.admin);
  await openHome(page);
  const title = uniqueName('library');
  const created = await apiPost(page, '/v1/blueprints', {
    identifier: title,
    title: { en: title },
    schema: { properties: { tier: { type: 'string', title: { en: 'Tier' } } } },
    relations: {},
  });
  expect(created.status, 'the blueprint is created').toBeLessThan(300);

  // GIVEN the editor, from the table of the blueprint
  await page.goto(tablePath({ identifier: title, title }));
  await main(page).getByRole('link', { name: 'Edit blueprint', exact: true }).click();
  await expect(page).toHaveURL(EDITOR);

  // WHEN they delete a property and save
  await button(main(page), 'Delete Tier').click();
  await button(main(page), 'Save').click();

  // THEN the page asks, and saves when they confirm
  const question = page.getByRole('dialog');
  await expect(question).toContainText('Tier');
  await expectAccessible(page, 'the question before a save', question);
  await button(question, 'Save anyway').click();
  await expect(main(page).getByText('Saved.', { exact: true })).toBeVisible();
  await expect(main(page).getByText('It has no properties yet.', { exact: true })).toBeVisible();

  // AND the blueprint is deleted with its identifier
  await button(main(page), 'Delete').click();
  const deleting = page.getByRole('dialog');
  await deleting.getByRole('textbox').fill(title);
  await expectAccessible(page, 'the question before deleting', deleting);
  await button(deleting, 'Delete').click();
  await expect(page).toHaveURL(/\/settings\/blueprints$/);
  await expect(main(page).getByRole('heading', { name: 'Blueprints', level: 1 })).toBeVisible();
  await expect(main(page).getByText(title, { exact: true })).toHaveCount(0);
});
