/**
 * 014 task 6.1 (design D1, D2, D4 and D6): who writes the entities of a blueprint, end to end, against
 * the stack of `scripts/ci/e2e.sh`, through the shared fixture (every test also fails on a CSP
 * violation, a console error, an undeclared error answer or a request to another origin). The
 * accessibility is here too, in both themes and at both widths.
 *
 * The blueprints are of each test only. The app has no form to edit an entity, so an edit is the
 * request that the page can send.
 */
import type { Locator, Page } from '@playwright/test';

import { expectAccessible } from './fixtures/accessible.js';
import { apiGet, apiPost, apiPut, type BrowserAnswer } from './fixtures/browser-api.js';
import { continueAs, continueAsJustVerified } from './fixtures/customization.js';
import { tabTo } from './fixtures/keyboard.js';
import { expect, test, type SeedUser } from './fixtures/test.js';
import { createEntity, uniqueName } from './fixtures/workflows.js';

test.use({ locale: 'en-US', signInBudget: 2 });

const ENTITY = { identifier: 'api', title: 'Payments API' };

const button = (within: Locator, name: string): Locator =>
  within.getByRole('button', { name, exact: true });
const tab = (page: Page): Locator =>
  page.getByRole('tabpanel', { name: 'Permissions', exact: true });
const listOfTier = (page: Page): Locator =>
  tab(page).getByRole('group', { name: 'Tier', exact: true });
const checking = (page: Page): Locator =>
  tab(page).getByRole('region', { name: 'Check a person', exact: true });

/** A blueprint with `tier` and `note`, and an entity that nobody owns, made by the administrator of the page. */
async function createCatalog(page: Page): Promise<string> {
  // A session that is used again starts with an empty page.
  await page.goto('/');
  const blueprint = uniqueName('guarded');
  const { status } = await apiPost(page, '/v1/blueprints', {
    identifier: blueprint,
    title: { en: blueprint },
    schema: {
      properties: {
        tier: { type: 'string', title: { en: 'Tier' } },
        note: { type: 'string', title: { en: 'Note' } },
      },
    },
  });
  expect(status, 'the blueprint is created').toBeLessThan(300);
  await createEntity(page, blueprint, ENTITY);
  return blueprint;
}

async function openPermissions(page: Page, blueprint: string): Promise<void> {
  await page.goto(`/settings/blueprints/${blueprint}`);
  await page.getByRole('tab', { name: 'Permissions', exact: true }).click();
  await expect(checking(page)).toBeVisible();
}

async function addListOfTier(page: Page): Promise<void> {
  await tab(page)
    .getByLabel('Property or relation', { exact: true })
    .selectOption({ label: 'Tier' });
  await button(tab(page), 'Add list').click();
  await expect(listOfTier(page)).toContainText('With nobody in the list');
}

/** Looks for a person by their email in the open dialog, and gives the one that it finds. */
async function findPerson(dialog: Locator, person: SeedUser): Promise<Locator> {
  await dialog.getByRole('combobox', { name: 'Name or identifier' }).fill(person.email);
  const found = dialog.getByRole('option');
  await expect(found).toHaveCount(1);
  await expect(found).toContainText(person.email);
  return found;
}

async function choosePerson(page: Page, person: SeedUser): Promise<void> {
  await button(checking(page), 'Choose person').click();
  const dialog = page.getByRole('dialog', { name: 'Choose a person', exact: true });
  await (await findPerson(dialog, person)).click();
  await expect(dialog).toHaveCount(0);
}

/** Checks who is chosen, and expects these answers, each one as "what: yes or no, and why". */
async function expectChecked(
  page: Page,
  person: SeedUser,
  answers: Readonly<Record<string, string>>,
): Promise<void> {
  await button(checking(page), 'Check').click();
  const list = checking(page).getByRole('list', { name: `What ${person.name} can do` });
  for (const [title, answer] of Object.entries(answers)) {
    await expect(list.getByRole('listitem').filter({ hasText: title })).toHaveText(
      `${title} ${answer}`,
    );
  }
}

async function save(page: Page): Promise<void> {
  await button(tab(page), 'Save permissions').click();
  await expect(tab(page).getByText('Permissions saved.', { exact: true })).toBeVisible();
}

test('An administrator protects a property, checks a person before saving, and that person is refused and then allowed', async ({
  page,
  seed,
  guard,
}) => {
  test.setTimeout(240_000);
  const { admin, member } = seed.tenants.customization.users;

  // GIVEN a blueprint, an entity that nobody owns, and an empty list for a property
  await continueAsJustVerified(page, admin);
  const blueprint = await createCatalog(page);
  const entityPath = `/v1/blueprints/${blueprint}/entities/${ENTITY.identifier}`;
  const change = (properties: object): Promise<BrowserAnswer> =>
    apiPut(page, entityPath, { title: ENTITY.title, mode: 'merge', spec: { properties } });
  const expectStored = async (properties: object): Promise<void> => {
    const { body } = await apiGet(page, entityPath);
    expect(body).toMatchObject({ spec: { properties } });
  };
  expect((await change({ tier: 'gold', note: 'first' })).status).toBe(200);
  await openPermissions(page, blueprint);
  await addListOfTier(page);

  // WHEN the administrator checks a member before saving, THEN it says what they could do and why
  await choosePerson(page, member);
  await expectChecked(page, member, {
    'Change Tier': 'No: they are not in the list',
    'Change an entity': 'Yes: by the general rule',
  });
  // AND nothing is saved
  const { status, body } = await apiGet(page, `/v1/blueprints/${blueprint}/permissions`);
  expect(status).toBe(200);
  expect(body).toMatchObject({ permissions: null });

  // WHEN it is saved, THEN the member changes the rest, and not that property
  await save(page);
  await continueAs(page, member);
  await page.goto('/');
  expect((await change({ note: 'second' })).status).toBe(200);
  guard.expectApiError(403, entityPath);
  const refused = await change({ tier: 'silver' });
  expect(refused.status).toBe(403);
  expect(refused.body).toMatchObject({
    code: 'AUTH_FORBIDDEN',
    data: { fields: ['/spec/properties/tier'] },
  });
  await expectStored({ tier: 'gold', note: 'second' });

  // WHEN the administrator adds the member to the list
  await continueAs(page, admin);
  await openPermissions(page, blueprint);
  await button(listOfTier(page), 'Add person').click();
  const adding = page.getByRole('dialog', { name: 'Add a person', exact: true });
  await (await findPerson(adding, member)).click();
  await expect(
    listOfTier(page).getByRole('list', { name: 'People', exact: true }).getByRole('listitem'),
  ).toHaveText([member.email]);
  await choosePerson(page, member);
  await expectChecked(page, member, { 'Change Tier': 'Yes: they are in the list' });
  await save(page);

  // THEN the member changes it
  await continueAs(page, member);
  await page.goto('/');
  expect((await change({ tier: 'silver' })).status).toBe(200);
  await expectStored({ tier: 'silver', note: 'second' });
});

test('The permissions are accessible, and a person is chosen with the keyboard', async ({
  page,
  seed,
}) => {
  test.setTimeout(180_000);
  const { admin, member } = seed.tenants.customization.users;
  await continueAs(page, admin);
  const blueprint = await createCatalog(page);
  await openPermissions(page, blueprint);
  await addListOfTier(page);

  // The dialog, and the focus when somebody is chosen with no mouse
  const choose = button(checking(page), 'Choose person');
  await tabTo(page, choose, 'the button to choose a person');
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Choose a person', exact: true });
  await expect(dialog.getByRole('combobox', { name: 'Name or identifier' })).toBeFocused();
  await page.keyboard.type(member.email);
  const found = dialog.getByRole('option');
  await expect(found).toHaveCount(1);
  await expect(found).toHaveAttribute('aria-selected', 'true');
  await expectAccessible(page, 'the dialog to choose a person', dialog);
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(choose).toBeFocused();
  await expect(checking(page)).toContainText(`${member.name} (${member.email})`);

  // The tab, with a list and the answer about a person
  await expectChecked(page, member, { 'Change Tier': 'No: they are not in the list' });
  await expectAccessible(page, 'the permissions, with a person checked', tab(page));
});
