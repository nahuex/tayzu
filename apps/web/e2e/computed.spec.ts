/**
 * 011 task 7.1 (design D6): the properties that Tayzu works out, end to end, against the stack of
 * `scripts/ci/e2e.sh`, through the shared fixture (every test also fails on a CSP violation, a
 * console error, an undeclared error answer or a request to another origin). The workflows worker
 * is the real one. The accessibility is here too, in both themes and at both widths.
 *
 * The blueprints and their entities are of each test only. The app has no form to edit an entity,
 * so a change is the request that the page can send. How a value looks while it is being worked out
 * is in the tests of the components, because here the worker can be faster than the page.
 */
import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';

import { THEMES, entityApiPath, entityPath, expectTheme } from './fixtures/app-tour.js';
import { apiPost, apiPut } from './fixtures/browser-api.js';
import {
  activeViewId,
  closeColumns,
  continueAs,
  continueAsJustVerified,
  openColumns,
  openTable,
  tablePath,
} from './fixtures/customization.js';
import { checkBothWidths, firstCells, openLink } from './fixtures/filter.js';
import { cellOf } from './fixtures/scorecards.js';
import { expect, test, type SeedBlueprint, type SeedEntity } from './fixtures/test.js';
import { createBlueprint, uniqueName } from './fixtures/workflows.js';

test.use({ locale: 'en-US', signInBudget: 2 });

const WCAG_22_A_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const COMPUTED_TITLES = ['Domain name', 'Docs', 'Open incidents'];
/** The worker looks every 2 seconds, and the page asks every 3. */
const WORKED_OUT = { timeout: 60_000 };

interface Catalog {
  readonly blueprint: SeedBlueprint;
  /** Has a domain and two incidents. */
  readonly busy: SeedEntity;
  /** Has a domain and one incident. */
  readonly calm: SeedEntity;
  /** Has no domain and no incident. */
  readonly alone: SeedEntity;
}

async function create(
  page: Page,
  blueprint: string,
  name: string,
  title: string,
  spec: object,
): Promise<SeedEntity> {
  const entity = { identifier: `${blueprint}-${name}`, title };
  const path = `/v1/blueprints/${blueprint}/entities`;
  const { status } = await apiPost(page, path, { ...entity, spec });
  expect(status, 'the entity is created').toBeLessThan(300);
  return { blueprint, ...entity };
}

/**
 * Services with a mirror of their domain, a calculation of their address, and the count of the
 * incidents that point at them, as an administrator who has just been verified: a change of a
 * blueprint asks for it.
 */
async function createCatalog(page: Page): Promise<Catalog> {
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Catalog', exact: true })).toBeVisible();
  const domain = await createBlueprint(page, 'domain');
  const service = uniqueName('service');
  const incident = uniqueName('incident');
  const definition = {
    title: { en: service },
    schema: { properties: { address: { type: 'string', title: { en: 'Address' } } } },
    relations: { domain: { title: { en: 'Domain' }, target: domain } },
    mirrorProperties: { domainName: { title: 'Domain name', path: 'domain.$title' } },
    calculationProperties: {
      docs: {
        title: 'Docs',
        type: 'string',
        format: 'url',
        calculation: '"https://docs.example.com/" + .properties.address',
      },
    },
  };
  const created = await apiPost(page, '/v1/blueprints', { identifier: service, ...definition });
  expect(created.status, 'the blueprint is created').toBeLessThan(300);
  const pointing = await apiPost(page, '/v1/blueprints', {
    identifier: incident,
    title: { en: incident },
    schema: { properties: {} },
    relations: { service: { title: { en: 'Service' }, target: service } },
  });
  expect(pointing.status, 'the blueprint of the incidents is created').toBeLessThan(300);
  // Only now, because its target has to exist.
  const updated = await apiPut(page, `/v1/blueprints/${service}`, {
    ...definition,
    aggregationProperties: {
      openIncidents: {
        title: 'Open incidents',
        target: incident,
        calculationSpec: { calculationBy: 'entities', func: 'count' },
      },
    },
  });
  expect(updated.status, 'the blueprint is updated').toBe(200);

  const payments = await create(page, domain, 'payments', 'Payments', {});
  const relations = { domain: payments.identifier };
  const busy = await create(page, service, 'busy', 'Busy service', {
    properties: { address: 'north' },
    relations,
  });
  const calm = await create(page, service, 'calm', 'Calm service', {
    properties: { address: 'east' },
    relations,
  });
  const alone = await create(page, service, 'alone', 'Lone service', {
    properties: { address: 'west' },
  });
  for (const [name, { identifier }] of [
    ['one', busy],
    ['two', busy],
    ['three', calm],
  ] as const) {
    await create(page, incident, name, `Incident ${name}`, { relations: { service: identifier } });
  }
  return { blueprint: { identifier: service, title: service }, busy, calm, alone };
}

/** A mark that a new document does not have. */
async function markDocument(page: Page): Promise<void> {
  await page.evaluate('window.isSameDocument = true');
}

async function expectSameDocument(page: Page): Promise<void> {
  expect(await page.evaluate('window.isSameDocument'), 'the page was not loaded again').toBe(true);
}

/** axe with the WCAG 2.2 A and AA tags, in both themes and at both widths, with `shown` on screen. */
async function expectAccessible(page: Page, label: string, shown: Locator): Promise<void> {
  const check = async (stop: string): Promise<void> => {
    for (const theme of THEMES) {
      await page.emulateMedia({ colorScheme: theme });
      await expectTheme(page, theme);
      // The final colors, not the ones on the way.
      await expect
        .poll(() =>
          page.evaluate(
            `document.getAnimations().every(({ playState, effect }) => playState !== 'running' ||
              effect?.getComputedTiming().iterations === Infinity)`,
          ),
        )
        .toBe(true);
      const { violations } = await new AxeBuilder({ page }).withTags(WCAG_22_A_AA).analyze();
      const found = violations.map(({ id, nodes }) => ({
        rule: id,
        nodes: nodes.map(({ target }) => target.map(String).join(' ')),
      }));
      expect.soft(found, `no WCAG 2.2 A or AA violation: ${stop}, ${theme} theme`).toEqual([]);
    }
  };
  await checkBothWidths(page, label, check, shown);
}

test('A member shows the columns of the values that Tayzu works out, filters by an aggregation, and a view keeps both', async ({
  page,
  seed,
}) => {
  test.setTimeout(240_000);
  const { admin, member } = seed.tenants.customization.users;
  await continueAsJustVerified(page, admin);
  const { blueprint, busy, calm, alone } = await createCatalog(page);
  await continueAs(page, member);

  // GIVEN a table, which does not have the three columns
  const table = await openTable(page, blueprint);
  await markDocument(page);
  await expect(firstCells(table)).toHaveText(
    [alone, busy, calm].map(({ identifier }) => identifier),
  );
  const header = (name: string): Locator => table.getByRole('columnheader', { name, exact: true });
  await expect(header('Address')).toBeVisible();
  for (const title of COMPUTED_TITLES) await expect(header(title)).toHaveCount(0);

  // WHEN a member shows them
  const columns = await openColumns(page);
  for (const title of COMPUTED_TITLES) {
    const checkbox = columns.getByRole('checkbox', { name: title, exact: true });
    await expect(checkbox).not.toBeChecked();
    await checkbox.check();
  }
  await closeColumns(page);

  // THEN each row has its values, and the calculation arrives by itself
  const expectRow = async (entity: SeedEntity, values: readonly string[]): Promise<void> => {
    for (const [index, title] of COMPUTED_TITLES.entries()) {
      const cell = await cellOf(table, entity, title);
      await expect(cell).toHaveText(values[index] ?? '', WORKED_OUT);
    }
  };
  const ofBusy = ['Payments', 'https://docs.example.com/north', '2'];
  const ofCalm = ['Payments', 'https://docs.example.com/east', '1'];
  await expectRow(busy, ofBusy);
  await expectRow(calm, ofCalm);
  await expectRow(alone, ['—No value', 'https://docs.example.com/west', '0']);
  await expectSameDocument(page);
  await expectAccessible(page, 'table, the values worked out', page.getByRole('main'));

  // WHEN they filter by the aggregation
  await page.getByRole('button', { name: 'Filter', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Filter', exact: true });
  await panel.getByRole('button', { name: 'Add condition', exact: true }).click();
  const condition = panel.getByRole('group', { name: 'Condition 1', exact: true });
  await condition.getByLabel('Property', { exact: true }).selectOption({ label: 'Open incidents' });
  await condition
    .getByLabel('Operator', { exact: true })
    .selectOption({ label: 'is greater than' });
  await condition.getByLabel('Value', { exact: true }).fill('0');
  await panel.getByRole('button', { name: 'Apply', exact: true }).click();

  // THEN only the services with an incident are there
  const matching = [busy, calm].map(({ identifier }) => identifier);
  await expect(firstCells(table)).toHaveText(matching);

  // AND a view that they save keeps the columns and the filter
  await page.getByRole('button', { name: 'Save as new view', exact: true }).click();
  const naming = page.getByRole('dialog', { name: 'Save as new view', exact: true });
  const name = uniqueName('With incidents');
  await naming.getByLabel('Name', { exact: true }).fill(name);
  await naming.getByRole('button', { name: 'Save', exact: true }).click();
  const view = await activeViewId(page);
  await expect(naming).toHaveCount(0);

  await openLink(page, tablePath(blueprint));
  await expect(firstCells(table)).toHaveCount(3);
  for (const title of COMPUTED_TITLES) await expect(header(title)).toHaveCount(0);
  await page.getByRole('combobox', { name: 'View', exact: true }).selectOption(name);
  await expect(firstCells(table)).toHaveText(matching);
  expect(await activeViewId(page)).toBe(view);
  await expect(page.getByRole('button', { name: 'Filter (1)', exact: true })).toBeVisible();
  await expectRow(busy, ofBusy);
  await expectRow(calm, ofCalm);
});

test('The page of an entity has the values that Tayzu works out, and the calculation follows a change by itself', async ({
  page,
  seed,
}) => {
  test.setTimeout(240_000);
  const { admin, member } = seed.tenants.customization.users;
  await continueAsJustVerified(page, admin);
  const { busy } = await createCatalog(page);

  const spec = page.getByRole('region', { name: 'Spec', exact: true });
  const field = (title: string): Locator =>
    spec.locator('dl > div').filter({ has: page.locator('dt', { hasText: title }) });
  const expectValue = (title: string, value: string): Promise<void> =>
    expect(field(title).getByRole('definition')).toHaveText(value, WORKED_OUT);

  // GIVEN the page of an entity, with the three values and their mark
  await continueAs(page, member);
  await page.goto(entityPath(busy));
  await expectValue('Address', 'north');
  await expectValue('Domain name', 'Payments');
  await expectValue('Docs', 'https://docs.example.com/north');
  await expectValue('Open incidents', '2');
  for (const title of COMPUTED_TITLES) {
    await expect(field(title).getByRole('term')).toHaveText(`${title}Worked out by Tayzu`);
  }
  await expect(field('Address').getByRole('term')).toHaveText('Address');
  await expectAccessible(page, 'entity, the values worked out', page.getByRole('main'));

  // WHEN the address changes, and a member opens the page at once
  await continueAs(page, admin);
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Catalog', exact: true })).toBeVisible();
  const { status } = await apiPut(page, entityApiPath(busy), {
    title: busy.title,
    mode: 'merge',
    spec: { properties: { address: 'south' } },
  });
  expect(status, 'the entity is changed').toBe(200);
  await continueAs(page, member);
  await page.goto(entityPath(busy));
  await expectValue('Address', 'south');
  await markDocument(page);

  // THEN the calculation follows, without loading the page again
  await expectValue('Docs', 'https://docs.example.com/south');
  await expectSameDocument(page);
  await expectValue('Domain name', 'Payments');
  await expectValue('Open incidents', '2');
});
