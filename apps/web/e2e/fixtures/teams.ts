/** What the specs of the teams pages share (053 tasks 8.7 and 9.1), and the tour of `a11y.spec.ts`. */
import type { Page } from '@playwright/test';

import type { Checkpoint } from './app-tour.js';
import { continueAs } from './customization.js';
import { checkBothWidths } from './filter.js';
import { expect, type E2eSeed } from './test.js';

export const TEAMS_PATH = '/settings/teams';

/** The texts of the tour. */
const TEXTS = {
  en: {
    teams: 'Teams',
    create: 'Create team',
    creating: 'Create a team',
    title: 'Title',
    identifier: 'Identifier',
    confirm: 'Create',
    refused: /^Use letters without accents/,
    members: 'Members',
    add: 'Add person',
    adding: 'Add a person',
    search: 'Search by name or email',
    remove: 'Delete team',
    removing: 'Delete this team?',
  },
  es: {
    teams: 'Equipos',
    create: 'Crear equipo',
    creating: 'Crear un equipo',
    title: 'Título',
    identifier: 'Identificador',
    confirm: 'Crear',
    refused: /^Usa letras sin acentos/,
    members: 'Miembros',
    add: 'Agregar persona',
    adding: 'Agregar una persona',
    search: 'Buscar por nombre o correo',
    remove: 'Eliminar equipo',
    removing: '¿Eliminar este equipo?',
  },
} as const;

/**
 * The list, the page of a team and their three dialogs, in both languages and also at the
 * width of a phone, as the customization tenant's admin (one sign-in). Nothing is saved.
 */
export async function tourTeams(page: Page, seed: E2eSeed, check: Checkpoint): Promise<void> {
  const { users, catalog } = seed.tenants.customization;
  const [team] = catalog.teams;
  const main = page.getByRole('main');
  await continueAs(page, users.admin);
  await page.goto(TEAMS_PATH);

  for (const locale of ['en', 'es'] as const) {
    const text = TEXTS[locale];
    // The stored choice, as the language menu writes it; the next document reads it.
    await page.evaluate(`localStorage.setItem('tayzu.locale', '${locale}')`);

    await page.goto(TEAMS_PATH);
    const teams = page.getByRole('table', { name: text.teams, exact: true });
    await expect(teams.getByRole('link', { name: team, exact: true })).toBeVisible();
    await checkBothWidths(page, `teams, ${locale}`, check, main);

    await page.getByRole('button', { name: text.create, exact: true }).click();
    const creating = page.getByRole('dialog', { name: text.creating, exact: true });
    await creating.getByLabel(text.title, { exact: true }).fill('Data');
    await creating.getByLabel(text.identifier, { exact: true }).fill('a/b');
    await creating.getByRole('button', { name: text.confirm, exact: true }).click();
    await expect(creating.getByText(text.refused)).toBeVisible();
    await checkBothWidths(page, `create team dialog, ${locale}`, check, creating);

    await page.goto(`${TEAMS_PATH}/${team}`);
    const members = page.getByRole('table', { name: text.members, exact: true });
    await expect(members.getByText(users.member.email, { exact: true })).toBeVisible();
    await checkBothWidths(page, `team, ${locale}`, check, main);

    await page.getByRole('button', { name: text.add, exact: true }).click();
    const adding = page.getByRole('dialog', { name: text.adding, exact: true });
    await adding.getByRole('combobox', { name: text.search, exact: true }).fill('e2e');
    await expect(
      adding.getByRole('option').filter({ hasText: users.otherMember.email }),
    ).toBeVisible();
    await checkBothWidths(page, `add person dialog, ${locale}`, check, adding);
    await page.keyboard.press('Escape');
    await expect(adding).toHaveCount(0);

    await page.getByRole('button', { name: text.remove, exact: true }).click();
    const removing = page.getByRole('dialog', { name: text.removing, exact: true });
    await expect(removing).toBeVisible();
    await checkBothWidths(page, `delete team dialog, ${locale}`, check, removing);
    await page.keyboard.press('Escape');
    await expect(removing).toHaveCount(0);
  }
}
