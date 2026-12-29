/**
 * 008 task 6.1 (design D1 to D7; specs workflows and catalog-ui-core): an administrator writes a
 * workflow with its steps and no JSON, launches it, and sees the way that it took. Once with the
 * mouse, on the drawing, and once with only the keyboard, on the list. The API, the worker and the
 * receiver are the real ones of `scripts/ci/e2e.sh`.
 *
 * The accessibility of these pages is in `a11y.spec.ts`.
 */
import { randomUUID } from 'node:crypto';

import type { Locator, Page } from '@playwright/test';

import { continueAsJustVerified } from './fixtures/customization.js';
import { tabTo } from './fixtures/keyboard.js';
import { RECEIVER_HOST, receivedAt } from './fixtures/receiver-control.js';
import { expect, test } from './fixtures/test.js';
import {
  NEW_WORKFLOW_PATH,
  drawnSteps,
  expectDrawn,
  expectRunState,
  stepButton,
  stepOf,
  stepPanel,
  uniqueName,
} from './fixtures/workflows.js';

test.use({ locale: 'en-US' });

/** Where a line starts, or where it ends. */
async function middleOf(handle: Locator): Promise<{ x: number; y: number }> {
  const box = await handle.boundingBox();
  if (box === null) throw new Error('It is not in the page.');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** A form that asks for nothing asks before it starts. */
function confirmation(page: Page): Locator {
  return page.getByRole('dialog').getByRole('button', { name: 'Run', exact: true });
}

/** The run ended by the way "Yes", and never by the other one. */
async function expectTheWay(page: Page, address: string): Promise<void> {
  await expectRunState(page, 'Succeeded');
  await expect(stepOf(page, 'Is it ready?')).toContainText('Succeeded');
  await expect(stepOf(page, 'Tell the pier')).toContainText('Succeeded');
  await expect(stepOf(page, 'Tell nobody')).toContainText('Not done');
  expect(await receivedAt(address)).toHaveLength(1);
}

test('With the mouse: steps, a line between two of them, and the way of a run', async ({
  page,
  seed,
}) => {
  test.setTimeout(180_000);
  await continueAsJustVerified(page, seed.tenants.customization.users.admin);
  const [address, never] = [`/pier/${randomUUID()}`, `/pier/${randomUUID()}`];
  const add = async (item: string, title: string): Promise<Locator> => {
    await page.getByRole('button', { name: 'Add a step', exact: true }).click();
    await page.getByRole('menuitem', { name: item, exact: true }).click();
    const field = stepPanel(page, item).getByLabel('Title', { exact: true });
    // The menu that leaves does not keep it.
    await expect(field).toBeFocused();
    await field.fill(title);
    return stepPanel(page, title);
  };

  // GIVEN a new workflow, which has a form
  await page.goto(NEW_WORKFLOW_PATH);
  await page.getByLabel('Title of the workflow', { exact: true }).fill('Open a pier');
  await page
    .getByLabel('Identifier of the workflow', { exact: true })
    .fill(uniqueName('open-pier'));
  await expectDrawn(page, 1);

  // WHEN the form is opened in the drawing, what is added follows it
  await drawnSteps(page).filter({ hasText: 'Form' }).click();
  await expect(stepPanel(page, 'Form')).toBeVisible();
  await add('Condition', 'Is it ready?');
  const tell = await add('Send a request', 'Tell the pier');
  await tell.getByLabel('Address', { exact: true }).fill(`https://${RECEIVER_HOST}${address}`);
  const nobody = await add('Send a request', 'Tell nobody');
  await nobody.getByLabel('Address', { exact: true }).fill(`https://${RECEIVER_HOST}${never}`);
  await nobody.getByRole('button', { name: 'Close', exact: true }).click();
  await expectDrawn(page, 4);

  // The second request followed the first one. Not any more.
  await drawnSteps(page).filter({ hasText: 'Tell the pier' }).click();
  await tell.getByRole('button', { name: 'Disconnect Tell nobody', exact: true }).click();
  await tell.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'See all of it', exact: true }).click();

  // Each way of the condition has its own line, that somebody draws.
  const question = drawnSteps(page).filter({ hasText: 'Is it ready?' });
  for (const [way, target] of [
    ['outlet:yes', 'Tell the pier'],
    ['fallback', 'Tell nobody'],
  ] as const) {
    await expect(async () => {
      // The mouse goes to a place of the window, and a longer page can be scrolled past it.
      await question.scrollIntoViewIfNeeded();
      const from = await middleOf(question.locator(`[data-handleid="${way}"]`));
      const to = await middleOf(
        drawnSteps(page).filter({ hasText: target }).locator('.react-flow__handle.target'),
      );
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 10 });
      await page.mouse.up();
      await expect(
        page
          .getByRole('list', { name: 'Steps of the workflow', exact: true })
          .getByRole('listitem')
          .filter({ has: page.getByRole('button', { name: 'Is it ready?', exact: true }) }),
      ).toContainText(target, { timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
  }
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Open a pier', exact: true }),
  ).toBeVisible();

  // THEN a run takes the way "Yes", and its page draws it
  await page.getByRole('main').getByRole('button', { name: 'Run', exact: true }).click();
  await confirmation(page).click();
  await expectTheWay(page, address);
  expect(await receivedAt(never)).toHaveLength(0);
  await expectDrawn(page, 4);
  await expect(page.locator('.react-flow__edge')).toHaveCount(3);
  await expect(page.locator('.react-flow__edge.is-faded')).toHaveCount(1);
  await expect(drawnSteps(page).filter({ hasText: 'Tell nobody' })).toContainText('Not done');
});

test('With only the keyboard: the same workflow and its run', async ({ page, seed }) => {
  test.setTimeout(180_000);
  await continueAsJustVerified(page, seed.tenants.customization.users.admin);
  const [address, never] = [`/pier/${randomUUID()}`, `/pier/${randomUUID()}`];
  const { keyboard } = page;
  const main = page.getByRole('main');
  const button = (name: string): Locator => main.getByRole('button', { name, exact: true });
  /** The keyboard starts at the beginning of the page: no walk depends on the one before. */
  const goTo = async (target: Locator, name: string): Promise<void> => {
    await page.evaluate('document.activeElement?.blur(); window.getSelection()?.removeAllRanges()');
    await tabTo(page, target, name);
  };
  const press = async (target: Locator, name: string): Promise<void> => {
    await goTo(target, name);
    await keyboard.press('Enter');
  };
  const write = async (target: Locator, name: string, text: string): Promise<void> => {
    await goTo(target, name);
    await keyboard.press('ControlOrMeta+a');
    await keyboard.type(text);
  };
  /** Adds a step by its place in the menu, and writes its title, which has the focus. */
  const add = async (item: string, title: string): Promise<Locator> => {
    await press(button('Add a step'), 'the button to add a step');
    await expect(page.getByRole('menuitem', { name: item, exact: true })).toBeVisible();
    await keyboard.type(item.slice(0, 4));
    await expect(page.getByRole('menuitem', { name: item, exact: true })).toBeFocused();
    await keyboard.press('Enter');
    await expect(stepPanel(page, item).getByLabel('Title', { exact: true })).toBeFocused();
    await keyboard.press('ControlOrMeta+a');
    await keyboard.type(title);
    return stepPanel(page, title);
  };
  /** Chooses an option of a select by its text. */
  const choose = async (panel: Locator, label: string, option: string): Promise<void> => {
    const select = panel.getByLabel(label, { exact: true });
    await goTo(select, `the select ${label}`);
    await keyboard.type(option);
    await expect(select.locator('option:checked')).toHaveText(option);
  };

  // GIVEN the steps, each one with nothing before it
  await page.goto(NEW_WORKFLOW_PATH);
  await write(main.getByLabel('Title of the workflow', { exact: true }), 'title', 'Open a pier');
  await write(
    main.getByLabel('Identifier of the workflow', { exact: true }),
    'identifier',
    uniqueName('open-pier'),
  );
  await press(stepButton(page, 'Form'), 'the step Form');
  await expect(stepPanel(page, 'Form').getByRole('heading', { level: 3 })).toBeFocused();
  const question = await add('Condition', 'Is it ready?');
  for (const [title, path] of [
    ['Tell the pier', address],
    ['Tell nobody', never],
  ] as const) {
    const panel = await add('Send a request', title);
    await write(
      panel.getByLabel('Address', { exact: true }),
      'the address',
      `https://${RECEIVER_HOST}${path}`,
    );
    await keyboard.press('Escape');
    await expect(stepButton(page, title)).toBeFocused();
  }

  // WHEN each way of the condition is connected
  await press(stepButton(page, 'Is it ready?'), 'the condition');
  for (const [way, target] of [
    ['Yes', 'Tell the pier'],
    ['None of them', 'Tell nobody'],
  ] as const) {
    await choose(question, 'Which way', way);
    await choose(question, 'Next step', target);
    await press(question.getByRole('button', { name: 'Connect', exact: true }), 'Connect');
    await expect(
      question.getByRole('button', { name: `Disconnect ${target}, ${way}`, exact: true }),
    ).toBeVisible();
  }
  await press(button('Create'), 'Create');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Open a pier', exact: true }),
  ).toBeVisible();

  // THEN a run takes the way "Yes", and the list says it
  await press(button('Run'), 'Run');
  await tabTo(page, confirmation(page), 'the confirmation');
  await keyboard.press('Enter');
  await expectTheWay(page, address);
  expect(await receivedAt(never)).toHaveLength(0);
});
