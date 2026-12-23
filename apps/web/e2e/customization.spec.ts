/**
 * 047 task 14.1 (design D4 to D6 and D8): the catalog customization end to end, against
 * the stack of `scripts/ci/e2e.sh`, through the shared fixture (every test also fails on a
 * CSP violation, a console error, an undeclared error answer or a request to another
 * origin). The accessibility of the same pages is in `a11y.spec.ts`.
 *
 * Everything is saved in the customization tenant of `fixtures/seed.ts`, whose other
 * readers are `a11y.spec.ts` and `filter.spec.ts`, and each test has a blueprint of its own.
 * Its columns, in the authored order, are in `ALL_COLUMNS`.
 */
import { randomUUID } from 'node:crypto';

import type { Locator, Page } from '@playwright/test';

import { entityPath, signInWithoutMfa } from './fixtures/app-tour.js';
import {
  LEVEL_NAMES,
  activeViewId,
  closeColumns,
  continueAs,
  entityOf,
  layoutApiPath,
  leaveSession,
  nextAnswer,
  openColumns,
  openLayoutDialog,
  openTable,
  saveAppearance,
  tablePath,
} from './fixtures/customization.js';
import { tabTo } from './fixtures/keyboard.js';
import { expect, test, type E2eSeed, type SeedBlueprint } from './fixtures/test.js';

test.use({ locale: 'en-US', signInBudget: 2 });

const ALL_COLUMNS = ['Identifier', 'Title', 'Language', 'Tier', 'Runbook', 'Updated'];

function identifiersOf(seed: E2eSeed, blueprint: SeedBlueprint): string[] {
  return seed.tenants.customization.catalog.entities
    .filter((entity) => entity.blueprint === blueprint.identifier)
    .map((entity) => entity.identifier);
}

/** The terms of the description list of a region of the entity page. */
function terms(page: Page, region: 'Spec' | 'Status'): Locator {
  return page.getByRole('region', { name: region, exact: true }).locator('dt');
}

test('A layout an administrator saves with the keyboard is the table of every user', async ({
  page,
  seed,
}) => {
  test.setTimeout(90_000);
  const { users, catalog } = seed.tenants.customization;
  const blueprint = catalog.flows.layout;
  await continueAs(page, users.admin);
  const table = await openTable(page, blueprint);
  const headers = table.getByRole('columnheader');
  await expect(headers).toHaveText(ALL_COLUMNS);

  // WHEN a user opens the column menu and moves a column up with the keyboard
  await tabTo(page, page.getByRole('button', { name: 'Columns', exact: true }), 'the columns');
  await page.keyboard.press('Enter');
  const panel = page.getByRole('dialog', { name: 'Columns', exact: true });
  const moveUp = panel.getByRole('button', { name: 'Move Tier up', exact: true });
  await tabTo(page, moveUp, 'the button that moves Tier up');
  // THEN the column moves, and the new position is announced
  for (const position of [3, 2, 1]) {
    await page.keyboard.press('Enter');
    await expect(panel.getByRole('status')).toHaveText(`Tier, position ${String(position)} of 6`);
  }
  await expect(headers).toHaveText([
    'Tier',
    'Identifier',
    'Title',
    'Language',
    'Runbook',
    'Updated',
  ]);
  await tabTo(page, panel.getByRole('checkbox', { name: 'Runbook' }), 'the Runbook checkbox');
  await page.keyboard.press('Space');
  const laidOut = ['Tier', 'Identifier', 'Title', 'Language', 'Updated'];
  await expect(headers).toHaveText(laidOut);

  const save = panel.getByRole('button', { name: 'Save for everyone', exact: true });
  await tabTo(page, save, 'the save button');
  const saved = nextAnswer(page, 'PUT', layoutApiPath(blueprint));
  await page.keyboard.press('Enter');
  expect((await saved).status()).toBe(200);
  await expect(save).toHaveAttribute('aria-disabled', 'true');
  await expect(panel.getByRole('alert')).toHaveCount(0);

  // AND another user opens the table with no view
  await continueAs(page, users.member);
  await openTable(page, blueprint);
  // THEN `tier` is the first column and `runbook` is not shown
  await expect(headers).toHaveText(laidOut);
  // A member may change what they see, and has no control to save it for everyone.
  await openColumns(page);
  await expect(panel.getByRole('button', { name: 'Discard changes', exact: true })).toBeVisible();
  await panel.getByRole('checkbox', { name: 'Runbook' }).check();
  await expect(headers).toHaveText([...laidOut.slice(0, 4), 'Runbook', 'Updated']);
  await expect(save).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Reset layout', exact: true })).toHaveCount(0);
});

test('A shared view opens by its link, and a personal one of someone else does not exist', async ({
  page,
  seed,
}) => {
  test.setTimeout(90_000);
  const { users, catalog } = seed.tenants.customization;
  const blueprint = catalog.flows.views;
  const inOrder = identifiersOf(seed, blueprint);
  await continueAs(page, users.admin);
  const table = await openTable(page, blueprint);
  const headers = table.getByRole('columnheader');
  const rows = table.locator('tbody').getByRole('link');
  const updated = table.getByRole('columnheader', { name: 'Updated' });
  const selector = page.getByRole('combobox', { name: 'View', exact: true });

  // A layout that is not the default, so that falling back to it is visible.
  let panel = await openColumns(page);
  await panel.getByRole('checkbox', { name: 'Runbook' }).uncheck();
  const saved = nextAnswer(page, 'PUT', layoutApiPath(blueprint));
  await panel.getByRole('button', { name: 'Save for everyone', exact: true }).click();
  expect((await saved).status()).toBe(200);
  await closeColumns(page);
  const layoutColumns = ['Identifier', 'Title', 'Language', 'Tier', 'Updated'];
  await expect(headers).toHaveText(layoutColumns);

  // GIVEN a personal view, and a shared copy of it, that sorts by update time
  const sort = updated.getByRole('button', { name: 'Updated', exact: true });
  await sort.click();
  await expect(updated).toHaveAttribute('aria-sort', 'ascending');
  await sort.click();
  await expect(updated).toHaveAttribute('aria-sort', 'descending');
  panel = await openColumns(page);
  await panel.getByRole('checkbox', { name: 'Language' }).uncheck();
  await closeColumns(page);
  await page.getByRole('button', { name: 'Save as new view', exact: true }).click();
  const naming = page.getByRole('dialog', { name: 'Save as new view', exact: true });
  await naming.getByLabel('Name', { exact: true }).fill('Admin only');
  await expect(naming.getByLabel('Share with everyone', { exact: true })).not.toBeChecked();
  await naming.getByRole('button', { name: 'Save', exact: true }).click();
  const personal = await activeViewId(page);
  await expect(naming).toHaveCount(0);

  await page.getByRole('button', { name: 'Share a copy', exact: true }).click();
  const sharing = page.getByRole('dialog', { name: 'Share a copy', exact: true });
  await expect(sharing.getByLabel('Name', { exact: true })).toHaveValue('Admin only');
  await sharing.getByLabel('Name', { exact: true }).fill('Recently updated');
  await sharing.getByRole('button', { name: 'Share', exact: true }).click();
  const shared = await activeViewId(page, personal);
  await expect(sharing).toHaveCount(0);
  await expect(selector.locator('option')).toHaveText([
    'Default',
    'Admin only',
    'Recently updated',
  ]);

  // WHEN another user of the tenant opens the table's URL with the shared view
  await continueAs(page, users.member);
  await openTable(page, blueprint, `${tablePath(blueprint)}?view=${shared}`);
  // THEN the table shows that view's columns and sort
  await expect(headers).toHaveText(['Identifier', 'Title', 'Tier', 'Updated']);
  await expect(updated).toHaveAttribute('aria-sort', 'descending');
  await expect(rows).toHaveText([...inOrder].reverse());
  await expect(selector).toHaveValue(shared);
  // The personal view is not in the list, and the shared one is not theirs to change.
  await expect(selector.locator('option')).toHaveText(['Default', 'Recently updated']);
  for (const name of ['Update view', 'Rename view', 'Share a copy', 'Delete view']) {
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
  }

  // WHEN a user opens a URL with a personal view that is not theirs, or with no view at all
  for (const view of [personal, randomUUID()]) {
    await openTable(page, blueprint, `${tablePath(blueprint)}?view=${view}`);
    // THEN the table uses the layout and says that the view does not exist
    await expect(
      page.getByRole('status').filter({ hasText: 'This view does not exist.' }),
    ).toBeVisible();
    await expect(headers).toHaveText(layoutColumns);
    await expect(table.getByRole('columnheader', { name: 'Identifier' })).toHaveAttribute(
      'aria-sort',
      'ascending',
    );
    await expect(rows).toHaveText(inOrder);
    await expect(selector.locator('option')).toHaveText(['Default', 'Recently updated']);
  }
});

test('The entity page follows the layout, and "Show all" shows the hidden properties', async ({
  page,
  seed,
}) => {
  test.setTimeout(90_000);
  const { users, catalog } = seed.tenants.customization;
  const blueprint = catalog.flows.entityPage;
  const entity = entityOf(seed, blueprint);
  const statusFields = ['Observed generation', 'Source', 'Observed'];
  await continueAs(page, users.admin);

  // GIVEN a layout of the entity page that an administrator edits there
  const dialog = await openLayoutDialog(page, entity);
  const spec = dialog.getByRole('group', { name: 'Spec', exact: true });
  await expect(spec.getByRole('listitem')).toHaveText(['Language', 'Tier', 'Runbook']);
  await spec.getByRole('button', { name: 'Move Tier up', exact: true }).click();
  await expect(spec.getByRole('status')).toHaveText('Tier moved to position 1 of 3');
  await spec.getByRole('checkbox', { name: 'Language' }).uncheck();
  await dialog
    .getByRole('group', { name: 'Status', exact: true })
    .getByRole('checkbox', { name: 'Region' })
    .uncheck();
  const saved = nextAnswer(page, 'PUT', layoutApiPath(blueprint));
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  expect((await saved).status()).toBe(200);
  await expect(dialog).toHaveCount(0);

  // WHEN a member opens the page of an entity
  await continueAs(page, users.member);
  await page.goto(entityPath(entity));
  // THEN it shows the properties of the layout in its order
  await expect(terms(page, 'Spec')).toHaveText(['Tier', 'Runbook']);
  await expect(terms(page, 'Status')).toHaveText(['Health', ...statusFields]);
  await expect(page.getByRole('button', { name: 'Edit layout', exact: true })).toHaveCount(0);

  // AND lets the user show the hidden ones, in their place
  const showAll = page.getByRole('button', { name: 'Show all properties (2)', exact: true });
  await expect(showAll).toHaveAttribute('aria-pressed', 'false');
  await showAll.click();
  await expect(showAll).toHaveAttribute('aria-pressed', 'true');
  await expect(terms(page, 'Spec')).toHaveText(['Tier', 'Language', 'Runbook']);
  await expect(terms(page, 'Status')).toHaveText(['Health', 'Region', ...statusFields]);
  await showAll.click();
  await expect(terms(page, 'Spec')).toHaveText(['Tier', 'Runbook']);
});

test.describe('appearance', () => {
  test.use({ signInBudget: 3 });

  test("The organization's appearance is for its own signed-in users", async ({ page, seed }) => {
    test.setTimeout(120_000);
    const { users, catalog } = seed.tenants.customization;
    const displayName = 'Acme Engineering';
    // An address and markup are shown as the same characters.
    const text = 'Maintenance on Friday: https://example.com <b>now</b>';
    const header = page.getByRole('banner');
    const announcement = page.getByRole('paragraph').filter({ hasText: text });
    const icon = header.locator('svg.lucide-building');
    const expectNoAppearance = async (): Promise<void> => {
      await expect(page.getByText(displayName)).toHaveCount(0);
      await expect(page.getByText(text)).toHaveCount(0);
      await expect(page.locator('svg.lucide-building')).toHaveCount(0);
    };

    // WHEN an administrator saves a display name, an icon and a banner
    await continueAs(page, users.admin);
    await page.goto('/');
    await header.getByRole('button', { name: 'User menu', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Appearance', exact: true }).click();
    await expect(page).toHaveURL((url) => url.pathname === '/settings/appearance');
    await saveAppearance(page, { displayName, icon: 'building', text, level: 'info' });
    await expect(header.getByText(displayName, { exact: true })).toBeVisible();

    // THEN another user of the tenant sees them on another page, next to "Tayzu"
    // The session is not one the other tests keep, because this one signs it out.
    await leaveSession(page);
    await signInWithoutMfa(page, users.member);
    await openTable(page, catalog.flows.accessibility);
    await expect(header.getByText('Tayzu', { exact: true })).toBeVisible();
    await expect(header.getByText(displayName, { exact: true })).toBeVisible();
    await expect(icon).toBeVisible();
    await expect(announcement.getByText(LEVEL_NAMES.info, { exact: true })).toBeVisible();
    await expect(announcement.getByText(text, { exact: true })).toBeVisible();
    await expect(announcement.locator('a, b')).toHaveCount(0);

    // A banner of level `info` can be dismissed, for the session.
    await page.getByRole('button', { name: 'Dismiss announcement', exact: true }).click();
    await expect(announcement).toHaveCount(0);
    await openTable(page, catalog.flows.accessibility);
    await expect(header.getByText(displayName, { exact: true })).toBeVisible();
    await expect(announcement).toHaveCount(0);

    // A member has no way to the settings, and their address is the not-found page.
    await header.getByRole('button', { name: 'User menu', exact: true }).click();
    const signOut = page.getByRole('menuitem', { name: 'Sign out', exact: true });
    await expect(signOut).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Appearance', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.goto('/settings/appearance');
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
    await expect(main.getByRole('textbox')).toHaveCount(0);

    // The sign-in page shows none of it: the organization is not known there.
    await header.getByRole('button', { name: 'User menu', exact: true }).click();
    await signOut.click();
    await expect(page).toHaveURL((url) => url.pathname === '/sign-in');
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in to Tayzu' })).toBeVisible();
    await expectNoAppearance();

    // A user of another organization sees none of it, nor the layout of its `service`.
    const other = seed.tenants.a;
    const theirs = other.catalog.blueprints.find(
      ({ identifier }) => identifier === catalog.flows.layout.identifier,
    );
    if (theirs === undefined) throw new Error('Tenant A has no blueprint of this identifier.');
    const appearance = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/v1/appearance',
    );
    await signInWithoutMfa(page, other.users.member);
    expect((await appearance).status()).toBe(200);
    const table = await openTable(page, theirs);
    await expect(table.getByRole('columnheader').first()).toHaveText('Identifier');
    await expect(header.getByText('Tayzu', { exact: true })).toBeVisible();
    await expectNoAppearance();
  });
});
