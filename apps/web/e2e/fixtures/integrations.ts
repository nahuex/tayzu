/** What the specs of the integrations pages share (004 task 11.1), and the tour of `a11y.spec.ts`. */
import { randomUUID } from 'node:crypto';

import type { Locator, Page } from '@playwright/test';

import type { Checkpoint } from './app-tour.js';
import { continueAsJustVerified } from './customization.js';
import { addOrganization, readGithubState, type NewOrganization } from './github-control.js';
import { expect, type E2eSeed, type PageGuard } from './test.js';

export const INTEGRATIONS_PATH = '/settings/integrations';

const DETAIL_PATH = /^\/settings\/integrations\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;

/** Over the time that a worker takes to see a sync, and the page to ask again (5 seconds). */
export const SYNC_TIMEOUT_MS = 60_000;

/** An organization that no other test has, because the stack keeps what a test leaves. */
export function newOrganization(): NewOrganization {
  return {
    login: `aurora-${randomUUID().slice(0, 8)}`,
    repositories: [
      { name: 'harbor', pullRequests: ['Paint the lighthouse'] },
      { name: 'orchard', pullRequests: [] },
    ],
    teams: ['Gardeners'],
  };
}

/**
 * Answers for `https://github.com` in this page. The only thing that a person does there is to
 * install the App: the stub makes the `code`, and its answer sends the browser back to Tayzu.
 */
export async function answerAsGithub(page: Page): Promise<void> {
  const { githubUrl } = readGithubState();
  await page.route('https://github.com/**', async (route) => {
    const { pathname, search } = new URL(route.request().url());
    if (!/^\/apps\/[^/]+\/installations\/new$/.test(pathname)) {
      await route.abort();
      return;
    }
    const answer = await fetch(`${githubUrl}${pathname}${search}`, { redirect: 'manual' });
    const location = answer.headers.get('location') ?? '';
    await route.fulfill({ status: answer.status, headers: { location } });
  });
}

/** Connects, from the list to the page of the new integration, and gives the path of that page. */
export async function connectGithub(page: Page): Promise<string> {
  await page.goto(INTEGRATIONS_PATH);
  await page.getByRole('button', { name: 'Connect GitHub', exact: true }).click();
  // Nothing of what GitHub added to the address stays in it.
  await expect(page).toHaveURL((url) => DETAIL_PATH.test(url.pathname) && url.search === '');
  return new URL(page.url()).pathname;
}

export function syncsOf(page: Page): Locator {
  return page.getByRole('list', { name: 'Syncs', exact: true });
}

/** Waits until there are `count` syncs, all without a problem. */
export async function expectCompletedSyncs(page: Page, count: number): Promise<void> {
  const completed = syncsOf(page).getByText('Completed', { exact: true });
  await expect(completed).toHaveCount(count, { timeout: SYNC_TIMEOUT_MS });
  await expect(syncsOf(page).getByRole('listitem')).toHaveCount(count);
}

export function mappingArea(page: Page): Locator {
  return page.getByRole('textbox', { name: 'Mapping (YAML)', exact: true });
}

/** Writes `title` as the title of a repository, and gives the number of its line. */
export async function writeRepositoryTitle(page: Page, title: string): Promise<number> {
  const area = mappingArea(page);
  await expect(area).toHaveValue(/githubRepository/);
  const lines = (await area.inputValue()).split('\n');
  // The first resource is the one of the repositories.
  const index = lines.findIndex((line) => line.trimStart().startsWith('title:'));
  if (index === -1) throw new Error('The mapping has no title.');
  const indent = /^ */.exec(lines[index] ?? '')?.[0] ?? '';
  lines[index] = `${indent}title: '${title}'`;
  await area.fill(lines.join('\n'));
  return index + 1;
}

/** Saves a title that jq cannot compile. The API refuses it, and the page says its line. */
export async function saveBrokenTitle(
  page: Page,
  guard: PageGuard,
  detailPath: string,
): Promise<void> {
  const line = await writeRepositoryTitle(page, '.name |');
  const area = mappingArea(page);
  const written = await area.inputValue();
  guard.expectApiError(400, `${detailPath.replace('/settings/', '/v1/')}/mapping`);
  await page.getByRole('button', { name: 'Save mapping', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText(
    `Line ${String(line)}: this part of the mapping is not valid.`,
  );
  await expect(area).toHaveValue(written);
}

/** Opens the dialog of "Disconnect". */
export async function openDisconnection(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Disconnect GitHub?', exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

export async function confirmDisconnection(page: Page, dialog: Locator): Promise<void> {
  await dialog.getByRole('button', { name: 'Disconnect GitHub', exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === INTEGRATIONS_PATH);
  await expect(page.getByRole('button', { name: 'Connect GitHub', exact: true })).toBeVisible();
}

/**
 * The list, the page of an integration with a refused mapping, and the dialog that disconnects,
 * as the customization tenant's admin (one sign-in). It leaves nothing connected.
 */
export async function tourIntegrations(
  page: Page,
  seed: E2eSeed,
  guard: PageGuard,
  check: Checkpoint,
): Promise<void> {
  const organization = newOrganization();
  await addOrganization(organization);
  await answerAsGithub(page);
  await continueAsJustVerified(page, seed.tenants.customization.users.admin);
  const detailPath = await connectGithub(page);
  await expectCompletedSyncs(page, 1);

  await page.goto(INTEGRATIONS_PATH);
  const card = page.getByRole('link', { name: `GitHub: ${organization.login}`, exact: true });
  await expect(card).toBeVisible();
  await check('integrations');

  await card.click();
  await expectCompletedSyncs(page, 1);
  await saveBrokenTitle(page, guard, detailPath);
  await check('integration, refused mapping');

  const dialog = await openDisconnection(page);
  await check('disconnect dialog');
  await confirmDisconnection(page, dialog);
}
