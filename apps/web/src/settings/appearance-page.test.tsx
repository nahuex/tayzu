/**
 * `/settings/appearance` (047 task 13.3, design D6 and D8; spec "The organization sets its
 * appearance").
 *
 * Decisions this test pins:
 *
 * - The page is a form with the level-1 heading "Appearance" and the controls of `NAMES`.
 *   "Icon" and "Level" are native selects, as "Rows per page" is. "Show an announcement"
 *   is a checkbox: without it the banner's fields are not there, and none is sent.
 * - A part left empty is not sent, because the write replaces the whole appearance.
 * - A stored icon that the library does not have is kept until the user picks another.
 * - The end time is local in the form and one instant, with `Z` or an offset, in the request.
 * - `appearance.get` decides who sees the page and the link, never the role.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { RocketIcon, ServerIcon } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { blueprintFixture, renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import {
  APPEARANCE_PATH,
  SERVER_TEXT,
  createCustomizationServer,
  localeText,
  type AppearanceAnswer,
} from '../__fixtures__/customization-server.js';
import { shapeOfIcon, shapesIn } from '../__fixtures__/icon-shapes.js';
import { ICONS } from '../lib/icons/icon-map.js';

const CATALOG = { blueprints: [blueprintFixture('service', 'Service')], entities: [] };

/** The key of each control's name in `common.json`, and its English text. */
const NAMES = {
  'appearance.displayName': 'Display name',
  'appearance.icon': 'Icon',
  'appearance.showBanner': 'Show an announcement',
  'appearance.textEn': 'Text in English',
  'appearance.textEs': 'Text in Spanish',
  'appearance.level': 'Level',
  'appearance.endsAt': 'End time',
} as const;

const EMPTY: AppearanceAnswer = { version: null, canUpdate: true };

/** 18:30 in Buenos Aires (UTC-3), the time zone of these tests. */
const ENDS_AT = '2027-03-01T21:30:00.000Z';
const ENDS_AT_LOCAL = '2027-03-01T18:30';

const STORED: AppearanceAnswer = {
  displayName: 'Acme Platform',
  icon: 'rocket',
  banner: {
    text: { en: 'Maintenance', es: 'Mantenimiento' },
    level: 'warning',
    endsAt: ENDS_AT,
  },
  version: 3,
  canUpdate: true,
};

const en = (key: string): string => localeText('en', 'common', key);

const serverWith = (appearance: AppearanceAnswer) =>
  createCustomizationServer({ catalog: CATALOG, appearance });

async function open(appearance: AppearanceAnswer) {
  const server = serverWith(appearance);
  await renderCatalogApp('/settings/appearance', server);
  const main = await screen.findByRole('main');
  await within(main).findByRole('heading', { level: 1, name: 'Appearance' });
  await within(main).findByLabelText('Display name');
  return { server, main };
}

const field = (name: string): HTMLElement => within(screen.getByRole('main')).getByLabelText(name);

async function chooseIcon(user: UserEvent, name: string): Promise<void> {
  const select = field('Icon');
  // The library is a chunk of its own.
  await within(select).findByRole('option', { name });
  await user.selectOptions(select, name);
}

async function save(user: UserEvent): Promise<void> {
  await user.click(within(screen.getByRole('main')).getByRole('button', { name: 'Save' }));
}

async function findAlert(text: string): Promise<void> {
  await waitFor(
    () => {
      const alerts = within(screen.getByRole('main')).getAllByRole('alert');
      expect(alerts.map((alert) => alert.textContent)).toContainEqual(
        expect.stringContaining(text),
      );
    },
    { timeout: 4000 },
  );
  expect(document.body).not.toHaveTextContent(SERVER_TEXT);
}

const processEnv = (
  globalThis as unknown as { process: { env: Record<string, string | undefined> } }
).process.env;
let originalTimeZone: string | undefined;

beforeEach(() => {
  originalTimeZone = processEnv['TZ'];
  processEnv['TZ'] = 'America/Argentina/Buenos_Aires';
  stubBrowser();
  window.sessionStorage.clear();
});

afterEach(() => {
  if (originalTimeZone === undefined) delete processEnv['TZ'];
  else processEnv['TZ'] = originalTimeZone;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the appearance form', () => {
  it('shows the stored appearance, with the end time in local time', async () => {
    const { main } = await open(STORED);

    expect(field('Display name')).toHaveValue('Acme Platform');
    await waitFor(() => {
      expect(field('Icon')).toHaveValue('rocket');
      expect(shapesIn(main)).toContain(shapeOfIcon(RocketIcon));
    });
    expect(field('Show an announcement')).toBeChecked();
    expect(field('Text in English')).toHaveValue('Maintenance');
    expect(field('Text in Spanish')).toHaveValue('Mantenimiento');
    expect(field('Level')).toHaveValue('warning');
    expect((field('End time') as HTMLInputElement).value.slice(0, 16)).toBe(ENDS_AT_LOCAL);
  });

  it('An administrator publishes a banner: sends the whole first appearance, and the app shows it', async () => {
    const user = userEvent.setup();
    const { server, main } = await open(EMPTY);
    expect(field('Show an announcement')).not.toBeChecked();
    expect(within(main).queryByLabelText('Text in English')).not.toBeInTheDocument();

    await user.type(field('Display name'), 'Acme');
    await chooseIcon(user, 'server');
    expect(shapesIn(main)).toContain(shapeOfIcon(ServerIcon));
    await user.click(field('Show an announcement'));
    await user.type(field('Text in English'), 'Down tonight');
    await user.type(field('Text in Spanish'), 'Corte hoy');
    await user.selectOptions(field('Level'), 'Critical');
    fireEvent.change(field('End time'), { target: { value: ENDS_AT_LOCAL } });
    await save(user);

    await waitFor(() => {
      const texts = screen.getAllByRole('status').map((status) => status.textContent);
      expect(texts).toContainEqual(expect.stringContaining(en('appearance.saved')));
    });
    expect(server.writes()).toEqual([
      {
        path: APPEARANCE_PATH,
        body: {
          displayName: 'Acme',
          icon: 'server',
          banner: {
            text: { en: 'Down tonight', es: 'Corte hoy' },
            level: 'critical',
            endsAt: expect.stringMatching(/T.*(?:Z|[+-]\d{2}:\d{2})$/) as unknown,
          },
        },
      },
    ]);
    const { banner } = server.writes()[0]?.body as { banner: { endsAt: string } };
    expect(Date.parse(banner.endsAt)).toBe(Date.parse(ENDS_AT));

    // The header follows, without a reload.
    const header = screen.getByRole('banner');
    expect(await within(header).findByText('Acme')).toBeVisible();
    expect(shapesIn(header)).toContain(shapeOfIcon(ServerIcon));
  });

  it('sends the parts the user did not touch, with the version read', async () => {
    const user = userEvent.setup();
    const { server } = await open({ ...STORED, icon: 'not-an-icon' });
    // The options have arrived, so the stored name is known not to be one of them.
    await within(field('Icon')).findByRole('option', { name: 'server' });

    await user.clear(field('Display name'));
    await user.type(field('Display name'), 'Acme Cloud');
    await save(user);

    await waitFor(() => {
      expect(server.writes()).toHaveLength(1);
    });
    const { banner, ...rest } = server.writes()[0]?.body as {
      banner: { text: unknown; level: string; endsAt: string };
    };
    expect(rest).toEqual({ displayName: 'Acme Cloud', icon: 'not-an-icon', expectedVersion: 3 });
    expect(banner).toMatchObject({ text: STORED.banner?.text, level: 'warning' });
    expect(Date.parse(banner.endsAt)).toBe(Date.parse(ENDS_AT));
  });

  it('leaves out the optional parts the user empties', async () => {
    const user = userEvent.setup();
    const { server, main } = await open(STORED);

    await user.clear(field('Display name'));
    await chooseIcon(user, 'No icon');
    expect(shapesIn(main)).not.toContain(shapeOfIcon(RocketIcon));
    await user.clear(field('Text in Spanish'));
    fireEvent.change(field('End time'), { target: { value: '' } });
    await save(user);

    await waitFor(() => {
      expect(server.writes().map(({ body }) => body)).toEqual([
        { banner: { text: { en: 'Maintenance' }, level: 'warning' }, expectedVersion: 3 },
      ]);
    });
  });

  it('removes the banner', async () => {
    const user = userEvent.setup();
    const { server } = await open(STORED);

    await user.click(field('Show an announcement'));
    await save(user);

    await waitFor(() => {
      expect(server.writes().map(({ body }) => body)).toEqual([
        { displayName: 'Acme Platform', icon: 'rocket', expectedVersion: 3 },
      ]);
    });
    await waitFor(() => {
      expect(screen.queryByText('Maintenance')).not.toBeInTheDocument();
    });
  });

  it('offers every icon of the library, and none', async () => {
    await open(EMPTY);
    const select = field('Icon') as HTMLSelectElement;

    await within(select).findByRole('option', { name: 'server' });
    const names = Array.from(select.options, (option) => option.text);
    expect([...names].sort()).toEqual(['No icon', ...Object.keys(ICONS)].sort());
    expect(select.selectedOptions[0]?.text).toBe('No icon');
  });

  it('is in Spanish for a Spanish user', async () => {
    window.localStorage.setItem('tayzu.locale', 'es');
    await renderCatalogApp('/settings/appearance', serverWith(STORED));
    const es = (key: string): string => localeText('es', 'common', key);

    const main = await screen.findByRole('main');
    expect(es('appearance.title')).not.toBe('Appearance');
    expect(
      await within(main).findByRole('heading', { level: 1, name: es('appearance.title') }),
    ).toBeVisible();
    for (const [key, english] of Object.entries(NAMES)) {
      expect(en(key)).toBe(english);
      expect(await within(main).findByLabelText(es(key))).toBeInTheDocument();
    }
    expect(within(main).getByRole('button', { name: es('appearance.save') })).toBeVisible();
  });
});

describe('a refused appearance', () => {
  it.each(['', '   '])('asks for the English text of a banner when it is %j', async (text) => {
    const user = userEvent.setup();
    const { server } = await open(EMPTY);
    await user.click(field('Show an announcement'));
    if (text !== '') await user.type(field('Text in English'), text);
    await save(user);

    await waitFor(() => {
      expect(field('Text in English')).toBeInvalid();
    });
    expect(field('Text in English')).toHaveAccessibleDescription(
      expect.stringContaining(en('appearance.validation.textEnRequired')),
    );
    expect(field('Display name')).not.toBeInvalid();
    expect(server.writes()).toEqual([]);
  });

  it.each([
    ['/displayName', 'Display name', 'displayName'],
    ['/banner/text/en', 'Text in English', 'text'],
    ['/banner/text/es', 'Text in Spanish', 'text'],
    ['/banner/endsAt', 'End time', 'endsAt'],
  ])('ties a refusal of %s to its field', async (path, name, key) => {
    const user = userEvent.setup();
    const { server } = await open(STORED);
    server.fail(`PUT ${APPEARANCE_PATH}`, {
      status: 400,
      code: 'CATALOG_VALIDATION_FAILED',
      data: { issues: [{ path, message: SERVER_TEXT }] },
    });
    await save(user);

    await waitFor(() => {
      expect(field(name)).toBeInvalid();
    });
    expect(field(name)).toHaveAccessibleDescription(
      expect.stringContaining(en(`appearance.validation.${key}`)),
    );
    for (const other of Object.values(NAMES).filter((label) => label !== name)) {
      expect(field(other)).not.toBeInvalid();
    }
    expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  });

  it('Two writes from the same version: explains it, keeps the input and loads the new version', async () => {
    const user = userEvent.setup();
    const { server, main } = await open(STORED);
    await user.clear(field('Display name'));
    await user.type(field('Display name'), 'Mine');
    server.setAppearance({ displayName: 'Theirs', version: 4, canUpdate: true });

    await save(user);

    await findAlert(en('appearance.conflict'));
    expect(field('Display name')).toHaveValue('Mine');
    expect(field('Text in English')).toHaveValue('Maintenance');
    expect(server.writes()[0]?.body).toMatchObject({ expectedVersion: 3 });

    await user.click(within(main).getByRole('button', { name: 'Load the new version' }));

    await waitFor(() => {
      expect(field('Display name')).toHaveValue('Theirs');
    });
    expect(field('Show an announcement')).not.toBeChecked();
    expect(within(main).queryByRole('alert')).not.toBeInTheDocument();

    await save(user);

    await waitFor(() => {
      expect(server.writes()[1]?.body).toEqual({ displayName: 'Theirs', expectedVersion: 4 });
    });
  });

  it.each([
    [500, 'INTERNAL_SERVER_ERROR', 'server'],
    [403, 'AUTH_FORBIDDEN', 'forbidden'],
  ])('keeps the input when the write fails with %i', async (status, code, kind) => {
    const user = userEvent.setup();
    const { server } = await open(EMPTY);
    server.fail(`PUT ${APPEARANCE_PATH}`, { status, code });
    await user.type(field('Display name'), 'Mine');
    await save(user);

    await findAlert(en(`appearance.error.${kind}`));
    expect(field('Display name')).toHaveValue('Mine');
  });
});

describe('who may change the appearance', () => {
  async function expectNotFound(): Promise<void> {
    const main = await screen.findByRole('main');
    expect(await within(main).findByRole('heading', { name: 'Page not found' })).toBeVisible();
    expect(within(main).queryByRole('textbox')).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  }

  async function openUserMenu(): Promise<void> {
    await userEvent.setup().click(await screen.findByRole('button', { name: 'User menu' }));
    await screen.findByRole('menuitem', { name: 'Sign out' });
  }

  const link = () => screen.queryByRole('menuitem', { name: 'Appearance' });

  it('A member cannot change the appearance: the page is not found, inside the app', async () => {
    const server = serverWith({ ...STORED, canUpdate: false });
    await renderCatalogApp('/settings/appearance', server);

    await expectNotFound();
    expect(server.calls()).toContain(`GET ${APPEARANCE_PATH}`);
  });

  it.each([
    [404, 'CATALOG_NOT_FOUND'],
    [403, 'AUTH_FORBIDDEN'],
  ])('shows the not-found page when the read fails with %i', async (status, code) => {
    const server = serverWith(STORED);
    server.fail(`GET ${APPEARANCE_PATH}`, { status, code });
    await renderCatalogApp('/settings/appearance', server);

    await expectNotFound();
  });

  it('says that the appearance could not be loaded when the read fails with 500', async () => {
    const server = serverWith(STORED);
    server.fail(`GET ${APPEARANCE_PATH}`, { status: 500, code: 'INTERNAL_SERVER_ERROR' });
    await renderCatalogApp('/settings/appearance', server);

    await screen.findByRole('main');
    await findAlert(en('appearance.error.load'));
  });

  it('links to the page from the user menu for an administrator', async () => {
    await renderCatalogApp('/', serverWith(STORED));
    await screen.findByText('Acme Platform');
    await openUserMenu();

    await userEvent.setup().click(screen.getByRole('menuitem', { name: 'Appearance' }));

    expect(
      await within(screen.getByRole('main')).findByRole('heading', {
        level: 1,
        name: 'Appearance',
      }),
    ).toBeVisible();
  });

  it('has no link for a member', async () => {
    await renderCatalogApp('/', serverWith({ ...STORED, canUpdate: false }));
    await screen.findByText('Acme Platform');
    await openUserMenu();

    expect(link()).not.toBeInTheDocument();
  });

  it('has no link when the appearance cannot be read', async () => {
    const server = serverWith(STORED);
    server.fail(`GET ${APPEARANCE_PATH}`, { status: 403, code: 'AUTH_FORBIDDEN' });
    await renderCatalogApp('/', server);
    await waitFor(() => {
      expect(server.calls()).toContain(`GET ${APPEARANCE_PATH}`);
    });
    await openUserMenu();

    expect(link()).not.toBeInTheDocument();
  });
});
