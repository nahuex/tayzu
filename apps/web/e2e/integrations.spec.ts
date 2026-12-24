/**
 * 004 task 11.1 (design D2, D6, D9, D11 and D12; specs integrations and catalog-ui-core): GitHub
 * end to end, against the stack of `scripts/ci/e2e.sh`, through the shared fixture (every test
 * also fails on a CSP violation, a console error, an undeclared error answer or a request to
 * another origin). The API and the worker are the real ones, and reach a stub of GitHub.
 *
 * The accessibility of the pages is in `a11y.spec.ts`, and the step-up in `step-up.spec.ts`: here
 * the administrator has just signed in with a code, which is the verification that connecting,
 * changing the mapping and disconnecting need, so none is asked.
 */
import type { Page } from '@playwright/test';

import { entityPath } from './fixtures/app-tour.js';
import { continueAs, continueAsJustVerified } from './fixtures/customization.js';
import { addOrganization, openPullRequest, whileGithubWaits } from './fixtures/github-control.js';
import {
  INTEGRATIONS_PATH,
  SYNC_TIMEOUT_MS,
  answerAsGithub,
  confirmDisconnection,
  connectGithub,
  expectCompletedSyncs,
  mappingArea,
  newOrganization,
  openDisconnection,
  saveBrokenTitle,
  syncsOf,
  writeRepositoryTitle,
} from './fixtures/integrations.js';
import { expect, test } from './fixtures/test.js';

test.use({ locale: 'en-US' });

type GithubBlueprint = 'githubRepository' | 'githubPullRequest';

/** The entity is in the table of its blueprint, now or soon: the table does not ask again. */
async function expectEntity(
  page: Page,
  blueprint: GithubBlueprint,
  identifier: string,
  title: string,
): Promise<void> {
  const row = page
    .getByRole('row')
    .filter({ has: page.getByText(identifier, { exact: true }) })
    .filter({ has: page.getByText(title, { exact: true }) });
  await expect(async () => {
    await page.goto(`/catalog/${blueprint}`);
    await expect(row).toBeVisible();
  }).toPass({ timeout: SYNC_TIMEOUT_MS });
}

/** From the table of its blueprint to the page of the entity. */
async function openFromItsRow(
  page: Page,
  blueprint: GithubBlueprint,
  identifier: string,
  title: string,
): Promise<void> {
  await page.getByRole('row').getByRole('link', { name: identifier, exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === entityPath({ blueprint, identifier }));
  await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible();
}

/** In the page of a repository: the pull request points at it, so it is a backward relation. */
async function expectRelatedPullRequest(
  page: Page,
  identifier: string,
  title: string,
): Promise<void> {
  await page.getByRole('tab', { name: 'Related', exact: true }).click();
  await page.getByRole('radio', { name: 'Backward', exact: true }).check();
  const row = page
    .getByRole('table', { name: 'Related entities', exact: true })
    .getByRole('row')
    .filter({ has: page.getByRole('link', { name: identifier, exact: true }) });
  await expect(row.getByRole('cell')).toHaveText([
    'repository',
    identifier,
    title,
    'githubPullRequest',
    'Spec',
  ]);
}

/** The browser itself asks before it leaves, and the person stays. */
async function expectAskedBeforeLeaving(page: Page): Promise<void> {
  const asked = page.waitForEvent('dialog');
  await page.close({ runBeforeUnload: true });
  const dialog = await asked;
  expect(dialog.type()).toBe('beforeunload');
  await dialog.dismiss();
}

test.describe('an administrator', () => {
  test.use({ allowGithubOrigin: true });

  test('GitHub is connected, synced, mapped, followed by its events and disconnected', async ({
    page,
    seed,
    guard,
  }) => {
    test.setTimeout(240_000);
    const organization = newOrganization();
    const { login } = organization;
    const repository = `${login}:harbor`;
    await addOrganization(organization);
    await answerAsGithub(page);
    await continueAsJustVerified(page, seed.tenants.customization.users.admin);

    // Connect and see the first data: the sync advances, and then the counts of each kind.
    let detailPath = '';
    await whileGithubWaits(async () => {
      detailPath = await connectGithub(page);
      await expect(page.getByText(login, { exact: true })).toBeVisible();
      await expect(syncsOf(page).getByText('Syncing', { exact: true })).toBeVisible({
        timeout: SYNC_TIMEOUT_MS,
      });
    });
    await expectCompletedSyncs(page, 1);
    const counts = page.getByRole('table', { name: 'What the sync did', exact: true });
    await expect(counts.getByRole('columnheader').nth(1)).toHaveText('Created');
    for (const [kind, created] of [
      ['Repositories', '2'],
      ['Pull requests', '1'],
      ['Teams', '1'],
    ] as const) {
      const row = counts
        .getByRole('row')
        .filter({ has: page.getByRole('rowheader', { name: kind, exact: true }) });
      await expect(row.getByRole('cell').first()).toHaveText(created);
    }
    await expectEntity(page, 'githubRepository', repository, 'harbor');
    await openFromItsRow(page, 'githubRepository', repository, 'harbor');
    await expectRelatedPullRequest(page, `${repository}:pull:1`, 'Paint the lighthouse');
    await expectEntity(page, 'githubPullRequest', `${repository}:pull:1`, 'Paint the lighthouse');

    // A mapping with an error: its line, and what they wrote stays, also when they try to leave.
    await page.goto(detailPath);
    await saveBrokenTitle(page, guard, detailPath);
    const broken = await mappingArea(page).inputValue();
    await expectAskedBeforeLeaving(page);
    await expect(mappingArea(page)).toHaveValue(broken);

    // A mapping that is right starts a sync, which changes the entity.
    await writeRepositoryTitle(page, '.name + " of " + .owner.login');
    await page.getByRole('button', { name: 'Save mapping', exact: true }).click();
    await expect(
      page.getByText('The mapping was saved. A sync starts with it.', { exact: true }),
    ).toBeVisible();
    await expectCompletedSyncs(page, 2);
    await expectEntity(page, 'githubRepository', repository, `harbor of ${login}`);

    // A new pull request: its entity exists without another full sync.
    const title = 'Repair the pier';
    const opened = await openPullRequest({ organization: login, repository: 'harbor', title });
    expect(opened.webhookStatus).toBe(202);
    const pullRequest = `${repository}:pull:${String(opened.number)}`;
    await expectEntity(page, 'githubPullRequest', pullRequest, title);
    await page.goto(detailPath);
    await expectCompletedSyncs(page, 2);

    // Disconnect: the page asks first, says that the entities stay, and where to remove the App.
    const dialog = await openDisconnection(page);
    await expect(dialog).toContainText('The entities stay in the catalog.');
    await expect(
      dialog.getByRole('link', { name: 'Remove the App in GitHub', exact: true }),
    ).toHaveAttribute('href', `https://github.com/organizations/${login}/settings/installations`);
    await confirmDisconnection(page, dialog);
    await expect(page.getByRole('link', { name: `GitHub: ${login}`, exact: true })).toHaveCount(0);
    await expectEntity(page, 'githubRepository', repository, `harbor of ${login}`);
    await expectEntity(page, 'githubPullRequest', pullRequest, title);
  });
});

test('A member opens the address', async ({ page, seed }) => {
  await continueAs(page, seed.tenants.customization.users.member);
  for (const path of [
    INTEGRATIONS_PATH,
    `${INTEGRATIONS_PATH}/00000000-0000-4000-8000-000000000000`,
    `${INTEGRATIONS_PATH}/github/connected`,
  ]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
  }
  await page.getByRole('button', { name: 'User menu', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Sign out', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Integrations', exact: true })).toHaveCount(0);
});
