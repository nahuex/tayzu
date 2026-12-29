/** The accessibility of what a page shows, for the tests of one feature. */
import AxeBuilder from '@axe-core/playwright';
import type { Locator, Page } from '@playwright/test';

import { expectTheme, THEMES } from './app-tour.js';
import { checkBothWidths } from './filter.js';
import { expect } from './test.js';

const WCAG_22_A_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** axe with the WCAG 2.2 A and AA tags, in both themes and at both widths, with `shown` on screen. */
export async function expectAccessible(page: Page, label: string, shown: Locator): Promise<void> {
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
