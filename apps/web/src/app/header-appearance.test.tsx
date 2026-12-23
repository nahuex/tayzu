/**
 * The organization's name and icon in the header (047 task 13.1, design D6; spec "The
 * organization sets its appearance").
 *
 * D6: "The header shows "Tayzu" next to the display name, never instead of it, and the
 * sign-in page never shows either: before sign-in the tenant is not known."
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BoxIcon, RocketIcon } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { blueprintFixture, renderCatalogApp, stubBrowser } from '../__fixtures__/catalog-app.js';
import {
  APPEARANCE_PATH,
  SERVER_TEXT,
  createCustomizationServer,
  type AppearanceAnswer,
} from '../__fixtures__/customization-server.js';
import { shapeOfIcon, shapesIn } from '../__fixtures__/icon-shapes.js';

const CATALOG = { blueprints: [blueprintFixture('service', 'Service')], entities: [] };
const ROCKET = shapeOfIcon(RocketIcon);
const DEFAULT = shapeOfIcon(BoxIcon);
const READ = `GET ${APPEARANCE_PATH}`;

const serverWith = (appearance: Partial<AppearanceAnswer>) =>
  createCustomizationServer({
    catalog: CATALOG,
    appearance: { version: 1, canUpdate: false, ...appearance },
  });

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the display name and icon in the header', () => {
  it('shows both next to "Tayzu"', async () => {
    await renderCatalogApp('/', serverWith({ displayName: 'Acme Platform', icon: 'rocket' }));

    const header = await screen.findByRole('banner');
    expect(await within(header).findByText('Acme Platform')).toBeVisible();
    expect(within(header).getByText('Tayzu')).toBeVisible();
    await waitFor(() => {
      expect(shapesIn(header)).toContain(ROCKET);
    });
  });

  it('shows the name alone, as plain text, when there is no icon', async () => {
    await renderCatalogApp('/', serverWith({ displayName: '<b>Acme</b> & co' }));

    const header = await screen.findByRole('banner');
    expect(await within(header).findByText('<b>Acme</b> & co')).toBeVisible();
    expect(within(header).getByText('Tayzu')).toBeVisible();
    expect(header.querySelector('b')).toBeNull();
    expect(shapesIn(header)).not.toContain(DEFAULT);
  });

  it('draws the default icon for a name the library does not have', async () => {
    await renderCatalogApp('/', serverWith({ icon: 'not-an-icon' }));

    const header = await screen.findByRole('banner');
    await waitFor(() => {
      expect(shapesIn(header)).toContain(DEFAULT);
    });
    expect(within(header).getByText('Tayzu')).toBeVisible();
  });

  it('shows only "Tayzu" when there is no appearance', async () => {
    const server = createCustomizationServer({ catalog: CATALOG });
    await renderCatalogApp('/', server);

    const header = await screen.findByRole('banner');
    await waitFor(() => {
      expect(server.calls()).toContain(READ);
    });
    expect(within(header).getByText('Tayzu')).toBeVisible();
    expect(shapesIn(header)).not.toContain(DEFAULT);
  });

  it.each([
    [500, 'INTERNAL_SERVER_ERROR'],
    [403, 'AUTH_FORBIDDEN'],
    [404, 'CATALOG_NOT_FOUND'],
  ])(
    'shows only "Tayzu" and keeps the page when appearance.get fails with %i',
    async (status, code) => {
      const server = serverWith({ displayName: 'Acme Platform' });
      server.fail(READ, { status, code });
      await renderCatalogApp('/', server);

      const main = await screen.findByRole('main');
      expect(await within(main).findByRole('link', { name: 'Service' })).toBeVisible();
      await waitFor(() => {
        expect(server.calls()).toContain(READ);
      });
      expect(within(screen.getByRole('banner')).getByText('Tayzu')).toBeVisible();
      expect(screen.queryByText('Acme Platform')).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(document.body).not.toHaveTextContent(SERVER_TEXT);
    },
  );
});

describe('the sign-in page', () => {
  const BANNER = { text: { en: 'Maintenance tonight' }, level: 'critical' } as const;

  it('shows no name, icon or banner, and asks for no appearance', async () => {
    const server = serverWith({ displayName: 'Acme Platform', icon: 'rocket', banner: BANNER });
    await renderCatalogApp('/sign-in', server);

    await screen.findByRole('heading', { level: 1 });
    // Gives a mounted query the chance to ask.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(server.calls()).not.toContain(READ);
    expect(screen.queryByText('Acme Platform')).not.toBeInTheDocument();
    expect(screen.queryByText('Maintenance tonight')).not.toBeInTheDocument();
    expect(shapesIn(document.body)).not.toContain(ROCKET);
  });

  it('forgets the dismissed announcement of a session that ended while the app was closed', async () => {
    sessionStorage.setItem('tayzu.dismissedAnnouncement', '1');
    await renderCatalogApp('/sign-in', serverWith({}));

    await screen.findByRole('heading', { level: 1 });
    expect(sessionStorage.getItem('tayzu.dismissedAnnouncement')).toBeNull();
  });

  it('shows none of them after signing out', async () => {
    const user = userEvent.setup();
    const server = serverWith({ displayName: 'Acme Platform', icon: 'rocket', banner: BANNER });
    await renderCatalogApp('/', server);
    await screen.findByText('Acme Platform');
    await screen.findByText('Maintenance tonight');
    const reads = server.calls().filter((call) => call === READ).length;

    await user.click(screen.getByRole('button', { name: 'User menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));

    await waitFor(() => {
      expect(screen.queryByRole('banner')).not.toBeInTheDocument();
    });
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByText('Acme Platform')).not.toBeInTheDocument();
    expect(screen.queryByText('Maintenance tonight')).not.toBeInTheDocument();
    expect(server.calls().filter((call) => call === READ)).toHaveLength(reads);
  });
});
