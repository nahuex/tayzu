/** What the scorecards specs share (012 task 5.6), and the tour of `a11y.spec.ts`. */
import type { Locator, Page } from '@playwright/test';

import { entityApiPath, entityPath, type Checkpoint } from './app-tour.js';
import { apiPost, apiPut } from './browser-api.js';
import { continueAs, openTable } from './customization.js';
import { checkBothWidths } from './filter.js';
import { expect, type E2eSeed, type SeedBlueprint, type SeedEntity } from './test.js';
import { createBlueprint, definitionArea, submitDefinition, uniqueName } from './workflows.js';

export const SCORECARDS_PATH = '/scorecards';
export const NEW_SCORECARD_PATH = '/new-scorecard';
export const NEW_GROUP_PATH = '/new-scorecard-group';

/** The only rule of `scorecardFor`, of its last level. */
export const RULE = 'Has an address';

export interface ScorecardCatalog {
  readonly blueprint: SeedBlueprint;
  /** Has an address. */
  readonly complete: SeedEntity;
  /** Has none, until `repair`. */
  readonly incomplete: SeedEntity;
}

export interface Scorecard {
  readonly identifier: string;
  readonly title: string;
  readonly levels: readonly { readonly title: string; readonly color: string }[];
  readonly rules: readonly unknown[];
}

/**
 * A blueprint of this test only, so that no column of a scorecard is in the table of another spec,
 * with two entities. The page becomes one of the app, of the administrator who has the session.
 */
export async function createCatalog(page: Page): Promise<ScorecardCatalog> {
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Catalog', exact: true })).toBeVisible();
  const identifier = await createBlueprint(page, 'pier');
  const create = async (name: string, properties: object): Promise<SeedEntity> => {
    const entity = { identifier: `${identifier}-${name}`, title: `Pier ${name}` };
    const path = `/v1/blueprints/${identifier}/entities`;
    const { status } = await apiPost(page, path, { ...entity, spec: { properties } });
    expect(status, 'the entity is created').toBeLessThan(300);
    return { blueprint: identifier, ...entity };
  };
  return {
    // `createBlueprint` titles it with its identifier.
    blueprint: { identifier, title: identifier },
    complete: await create('complete', { address: 'North harbor' }),
    incomplete: await create('incomplete', {}),
  };
}

/** Basic for every entity, and Gold for the ones with an address. */
export function newScorecard(): Scorecard {
  return {
    identifier: uniqueName('readiness'),
    title: uniqueName('Readiness'),
    levels: [
      { title: 'Basic', color: 'paleBlue' },
      { title: 'Gold', color: 'gold' },
    ],
    rules: [
      {
        identifier: 'has-address',
        title: RULE,
        level: 'Gold',
        query: {
          combinator: 'and',
          conditions: [{ property: 'address', operator: 'isNotEmpty' }],
        },
      },
    ],
  };
}

export function scorecardText(scorecard: Scorecard): string {
  return JSON.stringify(scorecard, null, 2);
}

export function scorecardPath(blueprint: SeedBlueprint, { identifier }: Scorecard): string {
  return `${SCORECARDS_PATH}/${blueprint.identifier}/${identifier}`;
}

/** The page that "Create" goes to. */
export async function expectScorecardPage(
  page: Page,
  blueprint: SeedBlueprint,
  scorecard: Scorecard,
): Promise<void> {
  await expect(page).toHaveURL((url) => url.pathname === scorecardPath(blueprint, scorecard));
  await expect(
    page.getByRole('heading', { level: 1, name: scorecard.title, exact: true }),
  ).toBeVisible();
}

/** Gives the entity its address, as the person of the page: the app has no form for it. */
export async function repair(page: Page, entity: SeedEntity): Promise<void> {
  const { status } = await apiPut(page, entityApiPath(entity), {
    title: entity.title,
    mode: 'merge',
    spec: { properties: { address: 'South harbor' } },
  });
  expect(status, 'the entity is repaired').toBe(200);
}

/** Takes its address away again. */
export async function breakRule(page: Page, entity: SeedEntity): Promise<void> {
  const { status } = await apiPut(page, entityApiPath(entity), {
    title: entity.title,
    mode: 'replace',
    spec: { properties: {} },
  });
  expect(status, 'the entity loses its address').toBe(200);
}

/** The definition of a group with the rule of `newScorecard` for each blueprint (013 design D4). */
export function newGroup(blueprints: readonly SeedBlueprint[]): Group {
  const { levels, rules } = newScorecard();
  return {
    // The name of its scorecards has it, after the one of the blueprint.
    identifier: uniqueName('ready'),
    title: uniqueName('Ready'),
    levels,
    blueprints: blueprints.map(({ identifier }) => identifier),
    rules,
  };
}

export interface Group extends Scorecard {
  readonly blueprints: readonly string[];
}

export function groupPath({ identifier }: Group): string {
  return `/scorecard-groups/${identifier}`;
}

/** Writes the group in its page, of an administrator, and waits for the page that "Create" goes to. */
export async function createGroup(page: Page, group: Group): Promise<void> {
  await page.goto(NEW_GROUP_PATH);
  await submitDefinition(page, JSON.stringify(group, null, 2));
  await expect(page).toHaveURL((url) => url.pathname === groupPath(group));
  await expect(
    page.getByRole('heading', { level: 1, name: group.title, exact: true }),
  ).toBeVisible();
}

/** Opens the tab "Scorecards" of the entity from its page, and gives the part of `scorecard`. */
export async function openEntityScorecard(
  page: Page,
  entity: SeedEntity,
  scorecard: Scorecard,
): Promise<Locator> {
  await page.goto(entityPath(entity));
  await page.getByRole('tab', { name: 'Scorecards', exact: true }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get('tab') === 'scorecards');
  const region = page.getByRole('region', { name: scorecard.title, exact: true });
  await expect(region).toBeVisible();
  return region;
}

/** The cell of the row of `entity` in the column named `column`, wherever that column is. */
export async function cellOf(table: Locator, entity: SeedEntity, column: string): Promise<Locator> {
  await expect(table.getByRole('columnheader', { name: column, exact: true })).toBeVisible();
  const headers = await table.getByRole('columnheader').allTextContents();
  return table
    .getByRole('row')
    .filter({ hasText: entity.identifier })
    .getByRole('cell')
    .nth(headers.findIndex((header) => header.trim() === column));
}

export async function openDeletion(page: Page, { title }: Scorecard): Promise<Locator> {
  await page.getByRole('main').getByRole('button', { name: 'Delete', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `Delete ${title}?`, exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Confirms the open dialog: the list has the scorecard no more. */
export async function confirmDeletion(
  page: Page,
  dialog: Locator,
  { title }: Scorecard,
): Promise<void> {
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === SCORECARDS_PATH);
  const main = page.getByRole('main');
  await expect(main.getByRole('link', { name: 'New scorecard', exact: true })).toBeVisible();
  await expect(main.getByRole('link', { name: title, exact: true })).toHaveCount(0);
}

/**
 * The pages of the scorecards, the tab of an entity and the table with a column of levels, also at
 * the width of a phone, as the customization tenant's admin (one sign-in). The scorecard is deleted.
 */
export async function tourScorecards(page: Page, seed: E2eSeed, check: Checkpoint): Promise<void> {
  const main = page.getByRole('main');
  const checkPage = (label: string, shown = main) => checkBothWidths(page, label, check, shown);
  await continueAs(page, seed.tenants.customization.users.admin);
  const { blueprint, incomplete } = await createCatalog(page);
  const scorecard = newScorecard();

  await page.goto(`${NEW_SCORECARD_PATH}?blueprint=${blueprint.identifier}`);
  await expect(main.getByRole('combobox', { name: 'Blueprint', exact: true })).toHaveValue(
    blueprint.identifier,
  );
  await expect(definitionArea(page)).toHaveValue(/"has-address"/);
  await checkPage('new scorecard, the example');
  await submitDefinition(page, '{\n  "identifier": oops\n}');
  await expect(main.getByRole('alert')).toHaveText('Line 2: this is not valid JSON.');
  await checkPage('new scorecard, an error');
  await submitDefinition(page, scorecardText(scorecard));

  await expectScorecardPage(page, blueprint, scorecard);
  await expect(main.getByRole('region', { name: 'Levels', exact: true })).toBeVisible();
  await expect(definitionArea(page)).toBeVisible();
  await checkPage('scorecard, with its definition');

  await page.goto(SCORECARDS_PATH);
  await expect(main.getByRole('link', { name: scorecard.title, exact: true })).toBeVisible();
  await expect(main.getByRole('link', { name: 'New scorecard', exact: true })).toBeVisible();
  await checkPage('scorecards');

  const region = await openEntityScorecard(page, incomplete, scorecard);
  await expect(region.getByRole('group', { name: 'Missing for Gold', exact: true })).toBeVisible();
  await checkPage('entity, scorecards tab');

  const table = await openTable(page, blueprint);
  await expect(await cellOf(table, incomplete, scorecard.title)).toHaveText('Basic');
  await checkPage('table, a column of levels');

  await page.goto(scorecardPath(blueprint, scorecard));
  const deletion = await openDeletion(page, scorecard);
  await checkPage('delete scorecard dialog', deletion);
  await confirmDeletion(page, deletion, scorecard);

  await page.goto(NEW_GROUP_PATH);
  await expect(definitionArea(page)).toHaveValue(/"has-team"/);
  await checkPage('new group, the example');
  const other = await createCatalog(page);
  const group = newGroup([blueprint, other.blueprint]);
  await createGroup(page, group);
  await expect(main.getByRole('table', { name: 'Blueprints', exact: true })).toBeVisible();
  await expect(main.getByRole('status').filter({ hasText: 'Counting...' })).toHaveCount(0);
  await expect(definitionArea(page)).toBeVisible();
  await checkPage('group, with its definition');
  await page.goto(`${SCORECARDS_PATH}?tab=groups`);
  await expect(main.getByRole('link', { name: group.title, exact: true })).toBeVisible();
  await checkPage('groups');
  await page.goto(`${SCORECARDS_PATH}/${blueprint.identifier}/${memberName(blueprint, group)}`);
  await expect(main.getByRole('link', { name: group.title, exact: true })).toBeVisible();
  await checkPage('scorecard of a group');
  await page.goto(groupPath(group));
  const groupDeletion = await openDeletion(page, group);
  await checkPage('delete group dialog', groupDeletion);
  await groupDeletion.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(main.getByRole('link', { name: 'New group', exact: true })).toBeVisible();
  await expect(main.getByRole('link', { name: group.title, exact: true })).toHaveCount(0);
}

/** The scorecard that a group has in a blueprint. */
export function memberName(blueprint: SeedBlueprint, group: Group): string {
  return `${blueprint.identifier}_${group.identifier}`;
}
