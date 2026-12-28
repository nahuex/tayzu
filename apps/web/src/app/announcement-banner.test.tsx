/**
 * The organization's announcement banner (047 task 13.2, design D6; spec "The organization
 * sets its appearance").
 *
 * D6: "The banner is React text in a live region. It has no link [...]. `info` and
 * `warning` can be dismissed for the session, by version. A `critical` banner stays."
 *
 * Decisions this test pins:
 *
 * - The live region (any of `role="status"`, `role="alert"` or `aria-live`) holds the text
 *   and the visible name of the level: "Information", "Warning" or "Critical".
 * - Before both, in an element of its own, a fixed label says who speaks: "Message from
 *   your organization" (`common.json`, `announcement.source`), so a banner never reads as a
 *   message from Tayzu (D6, task 14.3).
 * - "Dismiss announcement" is the button. The dismissal survives a reload of the page, is
 *   not in `localStorage`, and ends with the session: the next one to sign in in the same
 *   tab may belong to another organization, whose banner can have the same version.
 */
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  blueprintFixture,
  entityFixture,
  renderCatalogApp,
  stubBrowser,
} from '../__fixtures__/catalog-app.js';
import {
  createCustomizationServer,
  localeText,
  type AppearanceAnswer,
} from '../__fixtures__/customization-server.js';

const CATALOG = {
  blueprints: [blueprintFixture('service', 'Service')],
  entities: [entityFixture('service', 'api', 'Payments API')],
};

type Banner = NonNullable<AppearanceAnswer['banner']>;

const TEXT = 'Maintenance on Saturday';

const appearanceWith = (banner: Partial<Banner>, version = 1): AppearanceAnswer => ({
  // The name in the header shows that the appearance has arrived.
  displayName: 'Acme Platform',
  banner: { text: { en: TEXT }, level: 'warning', ...banner },
  version,
  // No form at `/settings/appearance`, which would repeat the text.
  canUpdate: false,
});

const serverWith = (banner: Partial<Banner>) =>
  createCustomizationServer({ catalog: CATALOG, appearance: appearanceWith(banner) });

/** The live region that holds `text`. */
async function findBanner(text = TEXT): Promise<HTMLElement> {
  const region = (await screen.findByText(text)).closest<HTMLElement>(
    '[role="status"], [role="alert"], [aria-live]',
  );
  if (region === null) throw new Error('The banner is not in a live region');
  expect(region).not.toHaveAttribute('aria-live', 'off');
  return region;
}

async function expectNoBanner(): Promise<void> {
  await screen.findByText('Acme Platform');
  expect(screen.queryByText(TEXT)).not.toBeInTheDocument();
}

const dismissButton = () => screen.queryByRole('button', { name: 'Dismiss announcement' });

/** Opens the app again in the same tab. */
async function reload(server: ReturnType<typeof serverWith>): Promise<void> {
  cleanup();
  await renderCatalogApp('/', server);
}

beforeEach(() => {
  stubBrowser();
  window.sessionStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});

describe('An administrator publishes a banner', () => {
  it.each(['/', '/catalog/service', '/catalog/service/api', '/search', '/settings/appearance'])(
    'shows it below the header at %s',
    async (path) => {
      await renderCatalogApp(path, serverWith({}));

      const banner = await findBanner();
      const header = screen.getByRole('banner');
      expect(header).not.toContainElement(banner);
      expect(
        header.compareDocumentPosition(banner) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    },
  );

  it('shows the English text to a Spanish user when there is no Spanish one', async () => {
    window.localStorage.setItem('tayzu.locale', 'es');
    await renderCatalogApp('/', serverWith({}));

    const banner = await findBanner();
    expect(banner).toHaveTextContent(localeText('es', 'common', 'announcement.level.warning'));
    expect(
      screen.getByRole('button', { name: localeText('es', 'common', 'announcement.dismiss') }),
    ).toBeVisible();
  });

  it('shows the Spanish text to a Spanish user', async () => {
    window.localStorage.setItem('tayzu.locale', 'es');
    await renderCatalogApp('/', serverWith({ text: { en: TEXT, es: 'Mantenimiento el sábado' } }));

    await findBanner('Mantenimiento el sábado');
    expect(screen.queryByText(TEXT)).not.toBeInTheDocument();
  });

  it.each([
    ['info', 'Information'],
    ['warning', 'Warning'],
    ['critical', 'Critical'],
  ] as const)('names the level %s with a visible text', async (level, label) => {
    await renderCatalogApp('/', serverWith({ level }));

    const name = within(await findBanner()).getByText(label);
    expect(name).toBeVisible();
    // Seen as well as heard: the color is not the only visual signal.
    expect(name.closest('.sr-only, [hidden]')).toBeNull();
  });

  it.each([
    ['info', 'Information'],
    ['warning', 'Warning'],
    ['critical', 'Critical'],
  ] as const)('starts a banner of level %s with who it is from', async (level, label) => {
    await renderCatalogApp('/', serverWith({ level }));

    const banner = within(await findBanner());
    const source = banner.getByText('Message from your organization');
    expect(source).toBeVisible();
    expect(source.closest('.sr-only, [hidden]')).toBeNull();
    for (const text of [label, TEXT]) {
      expect(
        source.compareDocumentPosition(banner.getByText(text)) & Node.DOCUMENT_POSITION_FOLLOWING,
        text,
      ).toBeTruthy();
    }
  });

  it('says who the banner is from in Spanish to a Spanish user', async () => {
    window.localStorage.setItem('tayzu.locale', 'es');
    await renderCatalogApp('/', serverWith({}));

    const banner = within(await findBanner());
    const source = localeText('es', 'common', 'announcement.source');
    expect(source).not.toBe('Message from your organization');
    expect(banner.getByText(source)).toBeVisible();
    expect(banner.queryByText('Message from your organization')).not.toBeInTheDocument();
  });
});

describe('A banner past its end time', () => {
  const NOW = new Date('2026-12-01T12:00:00.000Z');
  const DAY = 24 * 60 * 60 * 1000;
  const after = (ms: number): string => new Date(NOW.getTime() + ms).toISOString();

  const pass = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  /** The same with the page hidden, where the navigation does not ask every 30 seconds. */
  const passHidden = async (ms: number) => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await pass(ms);
    visibility.mockRestore();
    expect(document.visibilityState).toBe('visible');
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true });
  });

  it('is not shown', async () => {
    await renderCatalogApp('/', serverWith({ endsAt: '2026-12-01T12:59:00+01:00' }));

    await expectNoBanner();
  });

  it('goes away when the end passes while the page is open', async () => {
    await renderCatalogApp('/', serverWith({ endsAt: after(10 * 60 * 1000) }));
    await findBanner();

    await pass(9 * 60 * 1000);
    expect(screen.getByText(TEXT)).toBeVisible();

    await pass(2 * 60 * 1000);
    await expectNoBanner();
  });

  it('stays until an end that is beyond the range of a timer', async () => {
    // A timer of more than 2^31 - 1 ms, about 24.8 days, fires at once.
    await renderCatalogApp('/', serverWith({ endsAt: after(60 * DAY) }));
    await findBanner();

    await pass(60 * 1000);
    expect(screen.getByText(TEXT)).toBeVisible();
    await passHidden(58 * DAY);
    expect(screen.getByText(TEXT)).toBeVisible();

    await passHidden(3 * DAY);
    await expectNoBanner();
  });
});

describe('A banner with an address or markup', () => {
  it.each(['See https://example.com', 'Upgrade <b>now</b>', 'Read [this](https://example.com)'])(
    'shows %j as the same characters',
    async (text) => {
      await renderCatalogApp('/', serverWith({ text: { en: text } }));

      const banner = await findBanner(text);
      expect(within(banner).queryByRole('link')).not.toBeInTheDocument();
      expect(banner.querySelector('a, b')).toBeNull();
    },
  );
});

describe('dismissing the banner', () => {
  it.each(['info', 'warning'] as const)(
    'hides an %s banner for the session, until a new version',
    async (level) => {
      const user = userEvent.setup();
      const server = serverWith({ level });
      await renderCatalogApp('/', server);
      await findBanner();
      const stored = Object.entries(window.localStorage);

      await user.click(screen.getByRole('button', { name: 'Dismiss announcement' }));

      await expectNoBanner();
      expect(dismissButton()).not.toBeInTheDocument();
      expect(Object.entries(window.localStorage)).toEqual(stored);

      await reload(server);
      await expectNoBanner();

      server.setAppearance(appearanceWith({ level }, 2));
      await reload(server);
      await findBanner();
    },
  );

  it('shows the banner again after signing out', async () => {
    const user = userEvent.setup();
    const server = serverWith({});
    await renderCatalogApp('/', server);
    await findBanner();
    await user.click(screen.getByRole('button', { name: 'Dismiss announcement' }));
    await expectNoBanner();

    await user.click(screen.getByRole('button', { name: 'User menu' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
    await waitFor(() => {
      expect(screen.queryByRole('banner')).not.toBeInTheDocument();
    });

    await reload(server);
    await findBanner();
  });

  it('works when the storage throws', async () => {
    const user = userEvent.setup();
    const denied = (): never => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    };
    vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(denied);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(denied);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(denied);
    await renderCatalogApp('/', serverWith({}));
    await findBanner();

    await user.click(screen.getByRole('button', { name: 'Dismiss announcement' }));

    await expectNoBanner();
    expect(screen.getByRole('main')).toBeVisible();
    // The other tests clear the storage after each test.
    vi.restoreAllMocks();
  });

  it('offers no dismissal for a critical banner', async () => {
    await renderCatalogApp('/', serverWith({ level: 'critical' }));

    await findBanner();
    expect(dismissButton()).not.toBeInTheDocument();
  });
});
