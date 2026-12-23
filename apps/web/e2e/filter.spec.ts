/**
 * 005 task 10.1 (design D7 and Q10; spec "The catalog table can be filtered"): the filter of
 * the table end to end, against the stack of `scripts/ci/e2e.sh`, through the shared fixture
 * (every test also fails on a CSP violation, a console error, an undeclared error answer or a
 * request to another origin). The accessibility of the same parts is in `a11y.spec.ts`.
 *
 * Every test uses the blueprint `flows.filter` of the customization tenant: ten entities, each
 * with a tier of its own, which belong to the two teams in turn.
 */
import { randomUUID } from 'node:crypto';

import type { Locator, Page } from '@playwright/test';

import {
  activeViewId,
  continueAs,
  openColumns,
  openTable,
  tablePath,
} from './fixtures/customization.js';
import { STALE, and, filterLink, openLink, searchApiPath, tierIn } from './fixtures/filter.js';
import { tabTo } from './fixtures/keyboard.js';
import { expect, test, type E2eSeed } from './fixtures/test.js';

test.use({ locale: 'en-US' });

/** The identifiers of the entities, in the order of the table. */
function identifiers(seed: E2eSeed): string[] {
  const { entities, flows } = seed.tenants.customization.catalog;
  return entities
    .filter(({ blueprint }) => blueprint === flows.filter.identifier)
    .map(({ identifier }) => identifier);
}

/** The first cell of every row. The owner is a link too, so links do not count rows. */
function firstCells(table: Locator): Locator {
  return table.locator('tbody tr td:first-child');
}

/** The filter of the page's address; `undefined` when it has none. */
function addressFilter(page: Page): unknown {
  const written = /^#filter=(.+)$/.exec(new URL(page.url()).hash)?.[1];
  return written === undefined ? undefined : (JSON.parse(decodeURIComponent(written)) as unknown);
}

async function expectAddressFilter(page: Page, filter: unknown): Promise<void> {
  await expect.poll(() => addressFilter(page)).toEqual(filter);
}

interface SentRequest {
  /** Without the fragment: Playwright gives it, and the browser does not send it. */
  readonly address: string;
  /** Read at once, because a later page can no longer give the headers of an earlier one. */
  readonly headers: Promise<Readonly<Record<string, string>>>;
}

/** Every request of the page from now on. */
function recordRequests(page: Page): SentRequest[] {
  const requests: SentRequest[] = [];
  page.on('request', (request) => {
    requests.push({
      address: request.url().split('#')[0] ?? '',
      headers: request.allHeaders().catch(() => request.headers()),
    });
  });
  return requests;
}

/** No request has `text` in its address or its `Referer`. */
async function expectNeverInAddresses(
  requests: readonly SentRequest[],
  text: string,
): Promise<void> {
  expect(requests.length).toBeGreaterThan(0);
  for (const { address, headers } of requests) {
    const { pathname } = new URL(address);
    const referer = (await headers)['referer'] ?? '';
    expect(decodeURIComponent(address).includes(text), `address of ${pathname}`).toBe(false);
    expect(decodeURIComponent(referer).includes(text), `referer of ${pathname}`).toBe(false);
  }
}

/** Presses the down arrow in a focused `<select>` until the option `label` is chosen. */
async function arrowTo(page: Page, select: Locator, label: string): Promise<void> {
  await expect(select).toBeFocused();
  const chosen = select.locator('option:checked');
  const count = await select.locator('option').count();
  for (let presses = 0; presses < count; presses += 1) {
    if ((await chosen.textContent()) === label) return;
    await page.keyboard.press('ArrowDown');
  }
  await expect(chosen).toHaveText(label);
}

test('Filter by an enum, with the keyboard alone', async ({ page, seed }) => {
  test.setTimeout(90_000);
  const { users, catalog } = seed.tenants.customization;
  const blueprint = catalog.flows.filter;
  const all = identifiers(seed);
  await continueAs(page, users.member);
  const requests = recordRequests(page);
  // GIVEN a blueprint with an enum `tier`
  const table = await openTable(page, blueprint);
  await expect(firstCells(table)).toHaveText(all);

  // WHEN a user adds the condition `tier` is one of `tier-red`
  await tabTo(page, page.getByRole('button', { name: 'Filter', exact: true }), 'the filter');
  await page.keyboard.press('Enter');
  const panel = page.getByRole('dialog', { name: 'Filter', exact: true });
  await tabTo(page, panel.getByRole('button', { name: 'Add condition' }), 'the add button');
  await page.keyboard.press('Enter');
  const condition = panel.getByRole('group', { name: 'Condition 1', exact: true });
  await arrowTo(page, condition.getByLabel('Property', { exact: true }), 'Tier');
  const operator = condition.getByLabel('Operator', { exact: true });
  await tabTo(page, operator, 'the operator');
  await arrowTo(page, operator, 'is one of');
  const red = condition.getByRole('checkbox', { name: 'tier-red', exact: true });
  await tabTo(page, red, 'the value');
  await page.keyboard.press('Space');
  await expect(red).toBeChecked();
  await tabTo(page, panel.getByRole('button', { name: 'Apply', exact: true }), 'the apply button');
  const searched = page.waitForRequest(
    (request) => new URL(request.url()).pathname === searchApiPath(blueprint),
  );
  await page.keyboard.press('Enter');

  // THEN the table shows only those entities, from the first page
  const search = await searched;
  const filter = and(tierIn('tier-red'));
  expect(search.method()).toBe('POST');
  expect(search.postDataJSON()).toMatchObject({ query: filter });
  expect(search.postDataJSON()).not.toHaveProperty('cursor');
  // The colors of the seed are in the order of the entities, and red is the sixth.
  const matching = all.slice(5, 6);
  await expect(firstCells(table)).toHaveText(matching);
  await expect(page.getByRole('button', { name: 'Filter (1)', exact: true })).toBeVisible();
  await expectAddressFilter(page, filter);

  // The address is enough to see the same again.
  const { pathname, search: query } = new URL(page.url());
  await page.reload();
  await expect(firstCells(table)).toHaveText(matching);
  // The router may write the same filter with other characters encoded.
  await expect(page).toHaveURL((url) => url.pathname === pathname && url.search === query);
  await expectAddressFilter(page, filter);
  await expectNeverInAddresses(requests, 'tier-red');
});

test('A value that looks encoded is searched as it was typed', async ({ page, seed }) => {
  test.setTimeout(90_000);
  const { users, catalog } = seed.tenants.customization;
  const blueprint = catalog.flows.filter;
  const value = '100%5B%25 #&?ñ+';
  const filter = and({ property: 'language', operator: '=', value });
  await continueAs(page, users.member);
  await openTable(page, blueprint);

  /** What the page searches for after `action`. */
  const searchedAfter = async (action: () => Promise<unknown>): Promise<unknown> => {
    const searched = page.waitForRequest(
      (request) => new URL(request.url()).pathname === searchApiPath(blueprint),
    );
    await action();
    const body = (await searched).postDataJSON() as { readonly query?: unknown };
    await expect(page.getByText('No entities match the filter.', { exact: true })).toBeVisible();
    await expectAddressFilter(page, filter);
    return body.query;
  };

  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Filter', exact: true });
  await panel.getByRole('button', { name: 'Add condition', exact: true }).click();
  await panel.getByLabel('Property', { exact: true }).selectOption({ label: 'Language' });
  await panel.getByLabel('Operator', { exact: true }).selectOption({ label: 'is' });
  await panel.getByLabel('Value', { exact: true }).fill(value);
  const apply = panel.getByRole('button', { name: 'Apply', exact: true });
  expect(await searchedAfter(() => apply.click()), 'applied').toEqual(filter);

  const copied = page.url();
  expect(await searchedAfter(() => openLink(page, copied)), 'link').toEqual(filter);
  // Twice, because each load can write the address again.
  for (const time of ['first', 'second']) {
    expect(await searchedAfter(() => page.reload()), `${time} reload`).toEqual(filter);
  }
});

test.describe('two users', () => {
  test.use({ signInBudget: 2 });

  test('A shared link, also through sign-in', async ({ page, seed, guard }) => {
    test.setTimeout(90_000);
    const { users, catalog } = seed.tenants.customization;
    const blueprint = catalog.flows.filter;
    const all = identifiers(seed);
    // GIVEN a URL with a filter by "my teams"
    const mine = and({
      property: '$team',
      operator: 'in',
      value: { context: 'userTeams', property: '$identifier' },
    });
    const link = filterLink(blueprint, mine);
    const table = page.getByRole('table', { name: blueprint.title });

    // WHEN a user of another team opens it, not signed in yet
    guard.expectApiError(401, '/v1/me');
    const requests = recordRequests(page);
    await openLink(page, link);
    await expect(page).toHaveURL((url) => url.pathname === '/sign-in');
    const query = [...new URL(page.url()).searchParams];
    expect(query).toEqual([['returnTo', tablePath(blueprint)]]);
    await page.getByLabel('Email').fill(users.otherMember.email);
    await page.getByLabel('Password', { exact: true }).fill(users.otherMember.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();

    // THEN they see the entities of their own teams
    await expect(firstCells(table)).toHaveText(all.filter((_, index) => index % 2 === 1));
    await expectAddressFilter(page, mine);
    await expectNeverInAddresses(requests, 'userTeams');

    // The same link shows a user of the first team the others.
    await continueAs(page, users.member);
    await openLink(page, link);
    await expect(firstCells(table)).toHaveText(all.filter((_, index) => index % 2 === 0));
  });
});

test('A view keeps its filter, and "Discard changes" brings it back', async ({ page, seed }) => {
  test.setTimeout(90_000);
  const { users, catalog } = seed.tenants.customization;
  const blueprint = catalog.flows.filter;
  const all = identifiers(seed);
  await continueAs(page, users.member);
  const table = await openTable(page, blueprint, filterLink(blueprint, and(tierIn('tier-red'))));
  await expect(firstCells(table)).toHaveText(all.slice(5, 6));

  await page.getByRole('button', { name: 'Save as new view', exact: true }).click();
  const naming = page.getByRole('dialog', { name: 'Save as new view', exact: true });
  // New in each run, because the stack keeps the views and a name is used once.
  const name = `Red tier ${randomUUID().slice(0, 8)}`;
  await naming.getByLabel('Name', { exact: true }).fill(name);
  await naming.getByRole('button', { name: 'Save', exact: true }).click();
  const view = await activeViewId(page);
  await expect(naming).toHaveCount(0);

  // Opened again from the whole list, the view has its filter, and the address does not.
  await openLink(page, tablePath(blueprint));
  await expect(firstCells(table)).toHaveText(all);
  await page.getByRole('combobox', { name: 'View', exact: true }).selectOption(name);
  await expect(firstCells(table)).toHaveText(all.slice(5, 6));
  expect(await activeViewId(page)).toBe(view);
  expect(new URL(page.url()).hash).toBe('');

  // A change of the filter is in the address until it is discarded.
  await page.getByRole('button', { name: 'Filter (1)', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Filter', exact: true });
  await panel.getByRole('checkbox', { name: 'tier-red', exact: true }).uncheck();
  await panel.getByRole('checkbox', { name: 'tier-blue', exact: true }).check();
  await panel.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(firstCells(table)).toHaveText(all.slice(0, 1));
  await expectAddressFilter(page, and(tierIn('tier-blue')));

  const columns = await openColumns(page);
  await columns.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await expect(firstCells(table)).toHaveText(all.slice(5, 6));
  await expectAddressFilter(page, undefined);
  expect(await activeViewId(page)).toBe(view);
});

test('A property that no longer exists', async ({ page, seed, guard }) => {
  const { users, catalog } = seed.tenants.customization;
  const blueprint = catalog.flows.filter;
  const all = identifiers(seed);
  guard.expectApiError(400, searchApiPath(blueprint));
  await continueAs(page, users.member);
  const requests = recordRequests(page);

  // WHEN a user opens a link with a filter on a property that the blueprint does not have
  await openLink(page, filterLink(blueprint, STALE));

  // THEN the table shows no entity, names the problem, and offers to edit or remove the filter
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('The filter is not valid, so no entities are shown.');
  await expect(alert).toContainText('"lifecycle" no longer exists.');
  await expect(page.getByRole('button', { name: 'Edit filter', exact: true })).toBeVisible();
  for (const name of all) {
    await expect(page.getByRole('link', { name, exact: true })).toHaveCount(0);
  }
  // The unfiltered list was not even asked for.
  const listPath = `/v1/blueprints/${blueprint.identifier}/entities`;
  expect(requests.map(({ address }) => new URL(address).pathname)).not.toContain(listPath);

  await page.getByRole('button', { name: 'Remove filter', exact: true }).click();
  const table = page.getByRole('table', { name: blueprint.title });
  await expect(firstCells(table)).toHaveText(all);
  await expect(alert).toHaveCount(0);
  await expectAddressFilter(page, undefined);
});
