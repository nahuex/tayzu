/**
 * What the specs of the table's filter share (005 tasks 9.8 and 10.1): the links, the panel,
 * and the tour that `a11y.spec.ts` checks. The teams specs use the links and the widths.
 */
import type { Locator, Page } from '@playwright/test';

import type { Checkpoint } from './app-tour.js';
import { continueAs, openTable, tablePath } from './customization.js';
import { expect, type E2eSeed, type PageGuard, type SeedBlueprint } from './test.js';

export const and = (...rules: unknown[]) => ({ combinator: 'and', rules });
export const tierIn = (...value: string[]) => ({ property: 'tier', operator: 'in', value });
/** "My teams". */
export const MINE = and({
  property: '$team',
  operator: 'in',
  value: { context: 'userTeams', property: '$identifier' },
});
/** No blueprint of the seed has the property `lifecycle`. */
export const STALE = and(tierIn('tier-red'), {
  property: 'lifecycle',
  operator: '=',
  value: 'old',
});

export function filterLink(blueprint: SeedBlueprint, filter: unknown): string {
  return `${tablePath(blueprint)}#filter=${encodeURIComponent(JSON.stringify(filter))}`;
}

/** The first cell of every row. The owner is a link too, so links do not count rows. */
export function firstCells(table: Locator): Locator {
  return table.locator('tbody tr td:first-child');
}

export function searchApiPath(blueprint: SeedBlueprint): string {
  return `/v1/blueprints/${blueprint.identifier}/entities/search`;
}

/** Opens a link as from outside the app: a change of the fragment alone loads no document. */
export async function openLink(page: Page, path: string): Promise<void> {
  await page.goto('about:blank');
  await page.goto(path);
}

const PHONE = { width: 360, height: 740 };

/** The texts of the tour. Those of the refused filter are only in the alert. */
const TEXTS = {
  en: {
    table: 'Library',
    filter: 'Filter',
    add: 'Add condition',
    condition: (number: number) => `Condition ${String(number)}`,
    property: 'Property',
    operator: 'Operator',
    tier: 'Tier',
    language: 'Language',
    isOneOf: 'is one of',
    is: 'is',
    apply: 'Apply',
    noValue: 'Enter a value.',
    missing: '"lifecycle" no longer exists.',
  },
  es: {
    table: 'Biblioteca',
    filter: 'Filtrar',
    add: 'Agregar condición',
    condition: (number: number) => `Condición ${String(number)}`,
    property: 'Propiedad',
    operator: 'Operador',
    tier: 'Nivel',
    language: 'Lenguaje',
    isOneOf: 'es uno de',
    is: 'es',
    apply: 'Aplicar',
    noValue: 'Escribe un valor.',
    missing: '"lifecycle" ya no existe.',
  },
} as const;

/** Checks what is on screen as it is, then at the width of a phone. */
export async function checkBothWidths(
  page: Page,
  label: string,
  check: Checkpoint,
  shown: Locator,
): Promise<void> {
  await check(label);
  const desktop = page.viewportSize();
  if (desktop === null) throw new Error('The page has no viewport.');
  await page.setViewportSize(PHONE);
  await expect(shown).toBeVisible();
  await expect
    .poll(
      () =>
        page.evaluate<number>(
          'document.documentElement.scrollWidth - document.documentElement.clientWidth',
        ),
      { message: `no horizontal scroll: ${label}` },
    )
    .toBeLessThanOrEqual(0);
  // Something that sticks out on the left, or is fixed, makes no scroll.
  await expect
    .poll(
      async () => {
        const box = await shown.boundingBox();
        return box !== null && box.x >= 0 && box.x + box.width <= PHONE.width;
      },
      { message: `inside the width of a phone: ${label}` },
    )
    .toBe(true);
  await check(`${label}, phone`);
  await page.setViewportSize(desktop);
}

/**
 * The open panel with two conditions, one of them with an error, and a filter that is not
 * valid any more, in both languages, as the customization tenant's member (one sign-in).
 * Nothing is saved.
 */
export async function tourFilter(
  page: Page,
  seed: E2eSeed,
  guard: PageGuard,
  check: Checkpoint,
): Promise<void> {
  const { users, catalog } = seed.tenants.customization;
  const blueprint = catalog.flows.accessibility;
  guard.expectApiError(400, searchApiPath(blueprint));
  await continueAs(page, users.member);
  await openTable(page, blueprint);

  for (const locale of ['en', 'es'] as const) {
    const text = TEXTS[locale];
    // The stored choice, as the language menu writes it; the next document reads it.
    await page.evaluate(`localStorage.setItem('tayzu.locale', '${locale}')`);
    await openLink(page, tablePath(blueprint));
    const table = page.getByRole('table', { name: text.table });
    await expect(table.getByRole('link').first()).toBeVisible();

    await page.getByRole('button', { name: text.filter, exact: true }).click();
    const panel = page.getByRole('dialog', { name: text.filter, exact: true });
    const add = panel.getByRole('button', { name: text.add, exact: true });
    const condition = (number: number): Locator =>
      panel.getByRole('group', { name: text.condition(number), exact: true });
    const choose = async (number: number, property: string, operator: string): Promise<void> => {
      await add.click();
      const selects = condition(number);
      await selects.getByLabel(text.property, { exact: true }).selectOption({ label: property });
      await selects.getByLabel(text.operator, { exact: true }).selectOption({ label: operator });
    };
    await choose(1, text.tier, text.isOneOf);
    await condition(1).getByRole('checkbox', { name: 'tier-red', exact: true }).check();
    await choose(2, text.language, text.is);
    await panel.getByRole('button', { name: text.apply, exact: true }).click();
    await expect(condition(2).getByText(text.noValue, { exact: true })).toBeVisible();
    await checkBothWidths(page, `filter panel, ${locale}`, check, panel);

    await openLink(page, filterLink(blueprint, STALE));
    const alert = page.getByRole('alert').filter({ hasText: text.missing });
    await expect(alert).toBeVisible();
    await checkBothWidths(page, `filter not valid, ${locale}`, check, alert);
  }
}
