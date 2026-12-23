/**
 * 053 task 9.1 (design D3, D5 and D7; specs teams-and-membership and catalog-ui-core): teams
 * end to end, against the stack of `scripts/ci/e2e.sh`, through the shared fixture (every test
 * also fails on a CSP violation, a console error, an undeclared error answer or a request to
 * another origin). The accessibility of the pages is in `a11y.spec.ts`, and the step-up in
 * `step-up.spec.ts`: here the administrator has just signed in with a code, so none is asked.
 *
 * The tests use the blueprint `flows.teams` of the customization tenant: ten entities that
 * belong to its two teams in turn, and `users.member` is in the first one. The app has no form
 * to edit an entity, so an edit is the request that the page can send.
 */
import { randomUUID } from 'node:crypto';

import type { Page } from '@playwright/test';

import { apiGet, apiPut } from './fixtures/browser-api.js';
import { continueAs, continueAsJustVerified } from './fixtures/customization.js';
import { MINE, filterLink, firstCells, openLink } from './fixtures/filter.js';
import { TEAMS_PATH } from './fixtures/teams.js';
import { expect, test, type SeedEntity } from './fixtures/test.js';

test.use({ locale: 'en-US' });

function entityApiPath({ blueprint, identifier }: SeedEntity): string {
  return `/v1/blueprints/${blueprint}/entities/${identifier}`;
}

/** Changes a part of the entity as the user of the page, and gives the status. */
async function edit(page: Page, entity: SeedEntity, spec: object): Promise<number> {
  const body = { title: entity.title, mode: 'merge', spec };
  return (await apiPut(page, entityApiPath(entity), body)).status;
}

test.describe('an administrator and a person', () => {
  test.use({ signInBudget: 2 });

  test('A person is added to a new team, edits what it owns, and is removed', async ({
    page,
    seed,
    guard,
  }) => {
    test.setTimeout(180_000);
    const { users, catalog } = seed.tenants.customization;
    const { admin, member } = users;
    const blueprint = catalog.flows.teams;
    const entities = catalog.entities.filter((item) => item.blueprint === blueprint.identifier);
    const [, entity] = entities;
    if (entity === undefined) throw new Error('The seed has no entity of the second team.');
    const [, secondTeam] = catalog.teams;
    // New in each run, because the stack keeps what a failed test leaves.
    const tag = randomUUID().slice(0, 8);
    const team = `logistica-${tag}`;
    const teamPath = `${TEAMS_PATH}/${team}`;
    const main = page.getByRole('main');
    const members = page.getByRole('table', { name: 'Members', exact: true });

    /** Opens "My teams" as the person, with the session they have had since the start. */
    const expectOwned = async (owned: readonly SeedEntity[]): Promise<void> => {
      await continueAs(page, member);
      await openLink(page, filterLink(blueprint, MINE));
      const table = page.getByRole('table', { name: blueprint.title, exact: true });
      await expect(firstCells(table)).toHaveText(owned.map(({ identifier }) => identifier));
    };
    const ofFirstTeam = entities.filter((_, index) => index % 2 === 0);
    const withNewTeam = entities.filter((item, index) => index % 2 === 0 || item === entity);

    // GIVEN a person who is not in the team that owns the entity
    guard.expectApiError(403, entityApiPath(entity));
    await expectOwned(ofFirstTeam);
    expect(await edit(page, entity, { properties: { runbook: tag } })).toBe(403);

    // WHEN an administrator creates a team
    await continueAsJustVerified(page, admin);
    await page.goto(TEAMS_PATH);
    await page.getByRole('button', { name: 'Create team', exact: true }).click();
    const creating = page.getByRole('dialog', { name: 'Create a team', exact: true });
    await creating.getByLabel('Title', { exact: true }).fill(`Logística ${tag}`);
    await expect(creating.getByLabel('Identifier', { exact: true })).toHaveValue(team);
    await creating.getByRole('button', { name: 'Create', exact: true }).click();
    await expect(page).toHaveURL((url) => url.pathname === teamPath);

    // AND adds the person, and gives the team an entity
    await main.getByRole('button', { name: 'Add person', exact: true }).click();
    const adding = page.getByRole('dialog', { name: 'Add a person', exact: true });
    await adding.getByRole('combobox', { name: 'Search by name or email' }).fill(member.name);
    await adding.getByRole('option').filter({ hasText: member.email }).click();
    await expect(adding).toHaveCount(0);
    await expect(members.getByText(member.email, { exact: true })).toBeVisible();
    expect(await edit(page, entity, { relations: { ownerTeam: team } })).toBe(200);

    // THEN the person finds it by "My teams" and edits it, without signing in again
    await expectOwned(withNewTeam);
    expect(await edit(page, entity, { properties: { runbook: tag } })).toBe(200);

    // A team that cannot be deleted
    const teamApiPath = `/v1/teams/${team}`;
    guard.expectApiError(422, teamApiPath);
    await continueAs(page, admin);
    await page.goto(teamPath);
    await main.getByRole('button', { name: 'Delete team', exact: true }).click();
    const deletion = page.getByRole('dialog', { name: 'Delete this team?', exact: true });
    await deletion.getByRole('button', { name: 'Delete', exact: true }).click();
    const refusal = deletion.getByRole('alert');
    await expect(refusal).toContainText('This team cannot be deleted');
    await expect(
      refusal.getByRole('list', { name: 'Entities that name it' }).getByRole('listitem'),
    ).toHaveText([entity.identifier]);
    await deletion.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(deletion).toHaveCount(0);

    // The person is removed, and loses what the team still owns at once.
    await members.getByRole('button', { name: `Remove ${member.name}`, exact: true }).click();
    await expect(members.getByText('Nobody is in this team yet.', { exact: true })).toBeVisible();
    await expectOwned(ofFirstTeam);
    expect(await edit(page, entity, { properties: { runbook: 'removed' } })).toBe(403);

    // The team is deleted once it owns nothing.
    await continueAs(page, admin);
    await page.goto(teamPath);
    await expect(main.getByRole('heading', { level: 1, name: `Logística ${tag}` })).toBeVisible();
    expect(await edit(page, entity, { relations: { ownerTeam: secondTeam } })).toBe(200);
    await main.getByRole('button', { name: 'Delete team', exact: true }).click();
    await deletion.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page).toHaveURL((url) => url.pathname === TEAMS_PATH);
    const teams = page.getByRole('table', { name: 'Teams', exact: true });
    await expect(teams.getByRole('link', { name: secondTeam, exact: true })).toBeVisible();
    await expect(teams.getByText(team, { exact: true })).toHaveCount(0);
    const deleted = `/v1/blueprints/_team/entities/${team}`;
    guard.expectApiError(404, deleted);
    expect((await apiGet(page, deleted)).status).toBe(404);
  });
});

test('A member opens the address', async ({ page, seed }) => {
  const { users, catalog } = seed.tenants.customization;
  await continueAs(page, users.member);
  for (const path of [TEAMS_PATH, `${TEAMS_PATH}/${catalog.teams[0]}`]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  }
  await page.getByRole('button', { name: 'User menu', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Sign out', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Teams', exact: true })).toHaveCount(0);
});
