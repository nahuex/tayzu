/**
 * What the specs of the catalog customization share (047 task 14.1): the sessions of the
 * customization tenant, its table page and its appearance form, and the tour that
 * `a11y.spec.ts` checks.
 *
 * Several users look at the same data in one test, one after the other in the test's own
 * context, so that the shared guard sees every page. A session is signed in through the
 * form once and its cookies are kept in memory for the next test of the worker: each
 * sign-in of the admin costs a TOTP step, and each sign-in counts for the API's limit.
 */
import type { BrowserContext, Locator, Page, Response } from '@playwright/test';

import { entityPath, signInWithoutMfa, submitSignIn, type Checkpoint } from './app-tour.js';
import {
  expect,
  totpCode,
  type E2eSeed,
  type SeedBlueprint,
  type SeedEntity,
  type SeedTotpUser,
  type SeedUser,
} from './test.js';

const TOTP_STEP_MS = 30_000;

type Cookies = Awaited<ReturnType<BrowserContext['cookies']>>;
const sessions = new Map<string, Cookies>();

/** Signs in with the code of the next TOTP step, which no one has used. */
async function signInWithTotp(page: Page, user: SeedTotpUser): Promise<void> {
  await submitSignIn(page, user.email, user.password);
  const code = page.getByLabel('Authentication code');
  await expect(code).toBeVisible();
  const next = (Math.floor(Date.now() / TOTP_STEP_MS) + 1) * TOTP_STEP_MS;
  await new Promise((resolve) => setTimeout(resolve, next - Date.now() + 250));
  await code.fill(totpCode(user.totpSecret, Date.now() / 1000));
  await page.getByRole('button', { name: 'Verify', exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/');
  await expect(page.getByRole('navigation', { name: 'Catalog' })).toBeVisible();
}

/** Leaves the page, then its session, so no request of the page goes out without cookies. */
export async function leaveSession(page: Page): Promise<void> {
  await page.goto('about:blank');
  await page.context().clearCookies();
}

/** Leaves the page's session, if any, and goes on as `user`, signed in at most once. */
export async function continueAs(page: Page, user: SeedUser | SeedTotpUser): Promise<void> {
  const context = page.context();
  await leaveSession(page);
  const kept = sessions.get(user.email);
  if (kept !== undefined) {
    await context.addCookies(kept);
    return;
  }
  if ('totpSecret' in user) await signInWithTotp(page, user);
  else await signInWithoutMfa(page, user);
  sessions.set(user.email, await context.cookies());
}

/**
 * The same, always through a new sign-in. That is itself a verification, so for five minutes
 * no high-risk operation asks for another one.
 */
export async function continueAsJustVerified(page: Page, user: SeedTotpUser): Promise<void> {
  sessions.delete(user.email);
  await continueAs(page, user);
}

/** The next answer to `method` on `path`, which is the exact pathname. */
export function nextAnswer(
  page: Page,
  method: 'POST' | 'PUT' | 'DELETE',
  path: string | RegExp,
): Promise<Response> {
  return page.waitForResponse((response) => {
    const { pathname } = new URL(response.url());
    return (
      response.request().method() === method &&
      (typeof path === 'string' ? pathname === path : path.test(pathname))
    );
  });
}

export function tablePath(blueprint: SeedBlueprint): string {
  return `/catalog/${blueprint.identifier}`;
}

export function layoutApiPath(blueprint: SeedBlueprint): string {
  return `/v1/blueprints/${blueprint.identifier}/layout`;
}

/** Opens a table URL and waits for its rows. */
export async function openTable(
  page: Page,
  blueprint: SeedBlueprint,
  path: string = tablePath(blueprint),
): Promise<Locator> {
  await page.goto(path);
  const table = page.getByRole('table', { name: blueprint.title });
  await expect(table.getByRole('link').first()).toBeVisible();
  return table;
}

/** Opens the column panel. */
export async function openColumns(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Columns', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Columns', exact: true });
  await expect(panel).toBeVisible();
  return panel;
}

export async function closeColumns(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Columns', exact: true })).toHaveCount(0);
}

/** The id of the active view, from the URL, once it is not `previous`. */
export async function activeViewId(page: Page, previous?: string): Promise<string> {
  await expect(page).toHaveURL((url) => {
    const id = url.searchParams.get('view');
    return id !== null && id !== previous;
  });
  return new URL(page.url()).searchParams.get('view') ?? '';
}

export function entityOf(seed: E2eSeed, blueprint: SeedBlueprint): SeedEntity {
  const entity = seed.tenants.customization.catalog.entities.find(
    (candidate) => candidate.blueprint === blueprint.identifier,
  );
  if (entity === undefined) throw new Error('The seed has no entity of this blueprint.');
  return entity;
}

/** Opens "Edit layout" on the page of `entity`. */
export async function openLayoutDialog(page: Page, entity: SeedEntity): Promise<Locator> {
  await page.goto(entityPath(entity));
  await page.getByRole('button', { name: 'Edit layout', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit layout', exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

export const LEVEL_NAMES = {
  info: 'Information',
  warning: 'Warning',
  critical: 'Critical',
} as const;

/** Fills the whole form of `/settings/appearance`, which is open, and saves it. */
export async function saveAppearance(
  page: Page,
  appearance: {
    readonly displayName: string;
    readonly icon: string;
    readonly text: string;
    readonly level: keyof typeof LEVEL_NAMES;
  },
): Promise<void> {
  const main = page.getByRole('main');
  await main.getByLabel('Display name', { exact: true }).fill(appearance.displayName);
  await main.getByLabel('Icon', { exact: true }).selectOption(appearance.icon);
  await main.getByLabel('Show an announcement', { exact: true }).check();
  await main.getByLabel('Text in English', { exact: true }).fill(appearance.text);
  await main.getByLabel('Level', { exact: true }).selectOption(appearance.level);
  const saved = nextAnswer(page, 'PUT', '/v1/appearance');
  await main.getByRole('button', { name: 'Save', exact: true }).click();
  expect((await saved).status()).toBe(200);
  await expect(
    main.getByRole('status').filter({ hasText: 'The appearance was saved.' }),
  ).toBeVisible();
}

/**
 * Every page and dialog of the customization, as the tenant's admin (one sign-in). The
 * layout is never saved and the view is deleted at the end; only the appearance stays,
 * and every test that looks at it saves its own first.
 */
export async function tourCustomization(
  page: Page,
  seed: E2eSeed,
  tag: string,
  check: Checkpoint,
): Promise<void> {
  const { users, catalog } = seed.tenants.customization;
  const blueprint = catalog.flows.accessibility;
  await continueAs(page, users.admin);

  // The table's column panel, with a change to discard or to save.
  const table = await openTable(page, blueprint);
  const panel = await openColumns(page);
  await panel.getByRole('checkbox', { name: 'Runbook' }).uncheck();
  await expect(table.getByRole('columnheader', { name: 'Runbook' })).toHaveCount(0);
  await check('column panel');
  await closeColumns(page);

  // The dialog that names a view, then the view it creates.
  await page.getByRole('button', { name: 'Save as new view', exact: true }).click();
  const naming = page.getByRole('dialog', { name: 'Save as new view', exact: true });
  await naming.getByLabel('Name', { exact: true }).fill(`Accessibility ${tag}`);
  await check('view name dialog');
  await naming.getByRole('button', { name: 'Save', exact: true }).click();
  await activeViewId(page);
  await expect(naming).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Rename view', exact: true })).toBeVisible();
  await expect(table.getByRole('link').first()).toBeVisible();
  await check('table, active view');
  await page.getByRole('button', { name: 'Delete view', exact: true }).click();
  const deletion = page.getByRole('dialog', { name: 'Delete this view?' });
  await expect(deletion).toBeVisible();
  await check('view delete dialog');
  await deletion.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(deletion).toHaveCount(0);

  // The entity page's layout dialog, cancelled.
  const layout = await openLayoutDialog(page, entityOf(seed, blueprint));
  await check('entity layout dialog');
  await layout.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(layout).toHaveCount(0);

  // The appearance form, with an announcement of each level above it.
  await page.goto('/settings/appearance');
  await expect(page.getByRole('heading', { level: 1, name: 'Appearance' })).toBeVisible();
  for (const level of ['info', 'warning', 'critical'] as const) {
    const text = `Announcement ${level} ${tag}`;
    await saveAppearance(page, { displayName: 'Platform of C', icon: 'rocket', text, level });
    const shown = page.getByRole('paragraph').filter({ hasText: text });
    await expect(shown).toContainText(LEVEL_NAMES[level]);
    await check(`appearance settings, ${level} announcement`);
  }
}
