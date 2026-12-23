/** Keyboard walks shared by the specs (003 task 10.9, 047 task 14.1): `Tab` only, no click. */
import type { Locator, Page } from '@playwright/test';

import { expect } from './test.js';

/** The most `Tab` presses a walk may take to reach one control. */
const MAX_TABS = 80;

/** The page's own view of an element: only what `isFocused` reads. */
interface FocusableElement {
  readonly ownerDocument: { readonly activeElement: unknown };
}

async function isFocused(target: Locator): Promise<boolean> {
  return target.evaluate(
    (element: FocusableElement) => element === element.ownerDocument.activeElement,
  );
}

/**
 * Presses `Tab` (or `Shift`+`Tab`) until `target` has the focus; fails when it never
 * does. `name` names the control in the failure, never a value.
 */
export async function tabTo(
  page: Page,
  target: Locator,
  name: string,
  options: { readonly backward?: boolean } = {},
): Promise<void> {
  await expect(target).toBeVisible();
  const key = options.backward === true ? 'Shift+Tab' : 'Tab';
  for (let presses = 0; presses < MAX_TABS; presses += 1) {
    await page.keyboard.press(key);
    if (await isFocused(target)) return;
  }
  throw new Error(`${key} never reached ${name} within ${String(MAX_TABS)} presses.`);
}
