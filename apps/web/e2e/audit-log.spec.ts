/**
 * 015 task 5.1 (design D4, D6, Q15 to Q17): who changed what, end to end, against the stack of
 * `scripts/ci/e2e.sh`, through the shared fixture (every test also fails on a CSP violation, a
 * console error, an undeclared error answer or a request to another origin). The accessibility is
 * here too, in both themes and at both widths.
 *
 * The blueprints are of each test only, and the log is filtered by them, because the other specs of
 * the tenant write in it too.
 */
import type { Locator, Page } from '@playwright/test';

import { expectAccessible } from './fixtures/accessible.js';
import { apiPost, apiPut } from './fixtures/browser-api.js';
import { continueAs, continueAsJustVerified } from './fixtures/customization.js';
import { expect, test } from './fixtures/test.js';
import { createEntity, uniqueName } from './fixtures/workflows.js';

test.use({ locale: 'en-US', signInBudget: 2 });

const ENTITY = { identifier: 'api', title: 'Payments API' };
const LOG = '/settings/audit-log';
const SEARCH = '/v1/audit-log/search';

const changesIn = (within: Locator): Locator =>
  within.getByRole('list', { name: 'Changes', exact: true }).locator(':scope > li');

/** Opens the comparison of a change, and gives its row of `field`. */
async function openRow(change: Locator, field: string): Promise<Locator> {
  await change.getByRole('button', { name: 'Show what changed', exact: true }).click();
  return change
    .getByRole('row')
    .filter({ has: change.page().getByRole('rowheader', { name: field, exact: true }) });
}

/** A blueprint with `tier`, and an entity whose tier changes once, by the administrator of the page. */
async function createCatalog(page: Page): Promise<string> {
  // A session that is used again starts with an empty page.
  await page.goto('/');
  const blueprint = uniqueName('audited');
  const { status } = await apiPost(page, '/v1/blueprints', {
    identifier: blueprint,
    title: { en: blueprint },
    schema: { properties: { tier: { type: 'string', title: { en: 'Tier' } } } },
  });
  expect(status, 'the blueprint is created').toBeLessThan(300);
  await createEntity(page, blueprint, ENTITY);
  for (const tier of ['silver', 'gold']) {
    const changed = await apiPut(
      page,
      `/v1/blueprints/${blueprint}/entities/${ENTITY.identifier}`,
      { title: ENTITY.title, mode: 'merge', spec: { properties: { tier } } },
    );
    expect(changed.status).toBe(200);
  }
  return blueprint;
}

test('An administrator changes the permissions of a blueprint and finds it in the log, and a member sees the history of an entity and not the log', async ({
  page,
  seed,
  guard,
}) => {
  test.setTimeout(240_000);
  const { admin, member } = seed.tenants.customization.users;
  const main = page.getByRole('main');

  // GIVEN a blueprint whose permissions the administrator changes in the app
  await continueAsJustVerified(page, admin);
  const blueprint = await createCatalog(page);
  await page.goto(`/settings/blueprints/${blueprint}`);
  await page.getByRole('tab', { name: 'Permissions', exact: true }).click();
  const permissions = page.getByRole('tabpanel', { name: 'Permissions', exact: true });
  await permissions
    .getByLabel('Property or relation', { exact: true })
    .selectOption({ label: 'Tier' });
  await permissions.getByRole('button', { name: 'Add list', exact: true }).click();
  await permissions.getByRole('button', { name: 'Save permissions', exact: true }).click();
  await expect(permissions.getByText('Permissions saved.', { exact: true })).toBeVisible();

  // WHEN they open the log from the menu, and filter it
  await page.getByRole('button', { name: 'User menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Audit log', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Audit log' })).toBeVisible();
  const filters = main.getByRole('group', { name: 'Filters', exact: true });
  await filters.getByLabel('Blueprint', { exact: true }).selectOption(blueprint);
  // The blueprint, the entity twice changed, and its permissions
  await expect(changesIn(main)).toHaveCount(5);
  await filters.getByLabel('Kind', { exact: true }).selectOption({ label: 'Permissions' });

  // THEN the change is there, with who did it and what was before
  const change = changesIn(main);
  await expect(change).toHaveCount(1);
  await expect(change).toContainText('Permissions · Created');
  await expect(change).toContainText(admin.name);
  // A list with nobody, where there was none
  const list = await openRow(change, 'entities.updateProperties.tier');
  await expect(list.getByRole('cell')).toHaveText(['No value', 'Empty']);

  // AND the address finds it again, with only what the administrator did
  await change.getByRole('button', { name: `Only what ${admin.name} did`, exact: true }).click();
  await expect(page).toHaveURL(
    (url) => url.searchParams.get('author')?.startsWith('user:') === true,
  );
  await page.reload();
  await expect(main.getByText(`Done by ${admin.name}`, { exact: true })).toBeVisible();
  await expect(changesIn(main)).toHaveCount(1);

  // WHEN a member opens the history of the entity
  await continueAs(page, member);
  await page.goto(`/catalog/${blueprint}/${ENTITY.identifier}`);
  await page.getByRole('tab', { name: 'History', exact: true }).click();
  const history = page.getByRole('tabpanel', { name: 'History', exact: true });

  // THEN they see who changed the tier, and its value before and after
  await expect(changesIn(history)).toHaveCount(3);
  const tier = changesIn(history).first();
  await expect(tier).toContainText(admin.name);
  await expect(history).not.toContainText(admin.email);
  const values = await openRow(tier, 'properties.tier');
  await expect(values.getByRole('cell')).toHaveText(['silver', 'gold']);

  // AND not the log: neither the page nor the answer of the server
  await page.goto(LOG);
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  guard.expectApiError(403, SEARCH);
  expect((await apiPost(page, SEARCH, {})).status).toBe(403);
});

test('The log and the history of an entity are accessible', async ({ page, seed }) => {
  test.setTimeout(180_000);
  const { admin } = seed.tenants.customization.users;
  await continueAs(page, admin);
  const blueprint = await createCatalog(page);
  const main = page.getByRole('main');

  await page.goto(`${LOG}?blueprint=${blueprint}&kind=entity`);
  await expect(changesIn(main)).toHaveCount(3);
  await expect(await openRow(changesIn(main).first(), 'properties.tier')).toBeVisible();
  await expectAccessible(page, 'the audit log, with a change open', main);

  await page.goto(`/catalog/${blueprint}/${ENTITY.identifier}?tab=history`);
  const history = page.getByRole('tabpanel', { name: 'History', exact: true });
  await expect(await openRow(changesIn(history).first(), 'properties.tier')).toBeVisible();
  await expectAccessible(page, 'the history of an entity, with a change open', history);
});
