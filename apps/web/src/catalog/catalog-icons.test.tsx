/**
 * Icons on the catalog pages (047 task 10.2, design D2; spec "Icons and enum colors are
 * drawn from fixed sets").
 *
 * Decisions this test pins:
 *
 * - A blueprint's icon is inside its item of the sidebar and of the home page.
 * - An entity's icon is inside the title cell of the table and of the search page, inside
 *   the level-1 heading of its page, and inside its option of the command dialog. An entity
 *   without an icon shows its blueprint's, else the default. The search answer carries no
 *   icon, so a result shows the one of its blueprint in the sidebar's cached list.
 * - A property's icon is inside its column header, and inside its `<dt>` on the Details
 *   tab, for the spec and for the status. A property without an icon shows none.
 * - A name the library does not have draws the default icon everywhere, also for an entity
 *   whose blueprint has a known one.
 * - Icons are decorative: hidden from assistive technology, with every name unchanged.
 * - Left open: an icon next to the blueprints of the command dialog, and in the blueprint
 *   column of the search page.
 *
 * The default icon is read from the page itself: the sidebar's blueprint with no icon.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ActivityIcon, RocketIcon, ServerIcon, ShieldIcon, UsersIcon } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  blueprintFixture,
  createCatalogServer,
  entityFixture,
  renderCatalogApp,
  stubBrowser,
} from '../__fixtures__/catalog-app.js';
import { shapeOfIcon, shapesIn } from '../__fixtures__/icon-shapes.js';

const SERVER = shapeOfIcon(ServerIcon);
const ROCKET = shapeOfIcon(RocketIcon);

const CATALOG = {
  blueprints: [
    blueprintFixture('service', 'Service', {
      icon: 'server',
      properties: {
        tier: { type: 'string', title: { en: 'Tier' }, icon: 'shield' },
        language: { type: 'string', title: { en: 'Language' } },
        region: { type: 'string', title: { en: 'Region' }, icon: 'not-an-icon' },
      },
      statusProperties: {
        health: { type: 'string', title: { en: 'Health' }, icon: 'activity' },
        phase: { type: 'string', title: { en: 'Phase' } },
      },
    }),
    blueprintFixture('odd', 'Odd', { icon: 'not-an-icon' }),
    blueprintFixture('plain', 'Plain'),
    blueprintFixture('_team', 'Team', { icon: 'users' }),
  ],
  entities: [
    entityFixture('service', 'api', 'Payments API', {
      icon: 'rocket',
      statusProperties: { health: 'ok', phase: 'live' },
    }),
    entityFixture('service', 'worker', 'Payments worker'),
    entityFixture('service', 'strange', 'Payments strange', { icon: 'not-an-icon' }),
    entityFixture('plain', 'thing', 'Payments thing'),
  ],
  searchItems: [
    { blueprint: 'service', identifier: 'worker', title: 'Payments worker', match: 'title' },
    { blueprint: 'plain', identifier: 'thing', title: 'Payments thing', match: 'title' },
    // A blueprint the sidebar's list does not hold.
    { blueprint: 'legacy', identifier: 'old', title: 'Payments old', match: 'title' },
  ],
} as const;

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(path: string) {
  const server = createCatalogServer(CATALOG);
  await renderCatalogApp(path, server);
  await within(await screen.findByRole('navigation', { name: 'Catalog' })).findByRole('link', {
    name: 'Service',
  });
  return server;
}

/** The list item of a blueprint, inside the sidebar or the home page. */
function blueprintItem(area: HTMLElement, name: string): Element {
  const item = within(area).getByRole('link', { name }).closest('li');
  if (item === null) throw new Error(`${name} is not in a list item`);
  return item;
}

function sidebar(): HTMLElement {
  return screen.getByRole('navigation', { name: 'Catalog' });
}

/** The default icon: what the sidebar draws for a blueprint with no icon. */
function defaultShape(): string {
  const [shape] = shapesIn(blueprintItem(sidebar(), 'Plain'));
  expect(shape, 'the default icon').toBeDefined();
  expect(shape).not.toBe(SERVER);
  return shape ?? '';
}

/** Waits until `element` draws exactly `shapes`, each hidden from assistive technology. */
async function expectIcons(element: () => Element, shapes: () => string[]): Promise<void> {
  await waitFor(() => {
    expect(shapesIn(element())).toEqual(shapes());
  });
  for (const svg of element().querySelectorAll('svg')) {
    expect(svg).toHaveAttribute('aria-hidden', 'true');
  }
}

function titleCell(title: string): Element {
  const cell = within(screen.getByRole('main')).getByText(title).closest('td');
  if (cell === null) throw new Error(`${title} is not in a cell`);
  return cell;
}

describe('blueprint icons', () => {
  it('draws them in the sidebar', async () => {
    await open('/catalog/plain');
    await expectIcons(
      () => blueprintItem(sidebar(), 'Service'),
      () => [SERVER],
    );
    await expectIcons(
      () => blueprintItem(sidebar(), 'Team'),
      () => [shapeOfIcon(UsersIcon)],
    );
    await expectIcons(
      () => blueprintItem(sidebar(), 'Plain'),
      () => [defaultShape()],
    );
  });

  it('An unknown icon name: the sidebar draws the default icon, and no request leaves for it', async () => {
    const globalFetch = vi.fn();
    vi.stubGlobal('fetch', globalFetch);
    const server = await open('/catalog/plain');
    await expectIcons(
      () => blueprintItem(sidebar(), 'Service'),
      () => [SERVER],
    );
    await expectIcons(
      () => blueprintItem(sidebar(), 'Odd'),
      () => [defaultShape()],
    );
    expect(globalFetch).not.toHaveBeenCalled();
    expect(server.urls().filter((url) => url.includes('not-an-icon'))).toEqual([]);
    expect(document.querySelector('img, image, use, [href*="not-an-icon"]')).toBeNull();
    expect(document.querySelector('[class*="not-an-icon"], [src*="not-an-icon"]')).toBeNull();
  });

  it('draws them on the home page', async () => {
    await open('/');
    const main = screen.getByRole('main');
    await within(main).findByRole('link', { name: 'Service' });
    await expectIcons(
      () => blueprintItem(main, 'Service'),
      () => [SERVER],
    );
    await expectIcons(
      () => blueprintItem(main, 'Odd'),
      () => [defaultShape()],
    );
    await expectIcons(
      () => blueprintItem(main, 'Plain'),
      () => [defaultShape()],
    );
  });
});

describe('the table', () => {
  it("draws an entity's icon in its title cell, else its blueprint's", async () => {
    await open('/catalog/service');
    await screen.findByText('Payments API');
    await expectIcons(
      () => titleCell('Payments API'),
      () => [ROCKET],
    );
    await expectIcons(
      () => titleCell('Payments worker'),
      () => [SERVER],
    );
    await expectIcons(
      () => titleCell('Payments strange'),
      () => [defaultShape()],
    );
    expect(screen.getByRole('cell', { name: 'Payments API' })).toBeInTheDocument();
  });

  it('draws the default icon when neither the entity nor its blueprint has one', async () => {
    await open('/catalog/plain');
    await screen.findByText('Payments thing');
    await expectIcons(
      () => titleCell('Payments thing'),
      () => [defaultShape()],
    );
  });

  it("draws a property's icon in its header, and none for a property without one", async () => {
    await open('/catalog/service');
    await screen.findByText('Payments API');
    const header = (name: string) => screen.getByRole('columnheader', { name });
    await expectIcons(
      () => header('Tier'),
      () => [shapeOfIcon(ShieldIcon)],
    );
    await expectIcons(
      () => header('Region'),
      () => [defaultShape()],
    );
    expect(shapesIn(header('Language'))).toEqual([]);
  });
});

describe('the entity page', () => {
  it.each([
    ['service/api', 'Payments API', () => ROCKET],
    ['service/worker', 'Payments worker', () => SERVER],
    ['service/strange', 'Payments strange', defaultShape],
    ['plain/thing', 'Payments thing', defaultShape],
  ])('draws the icon of %s in its heading', async (path, title, shape) => {
    await open(`/catalog/${path}`);
    const heading = await screen.findByRole('heading', { level: 1, name: title });
    await expectIcons(
      () => heading,
      () => [shape()],
    );
  });

  it("draws a property's icon next to its name in the details, and none without one", async () => {
    await open('/catalog/service/api');
    const term = (name: string): Element => {
      const element = screen.getByText(name).closest('dt');
      if (element === null) throw new Error(`${name} is not a term`);
      return element;
    };
    await screen.findByText('Tier');
    await expectIcons(
      () => term('Tier'),
      () => [shapeOfIcon(ShieldIcon)],
    );
    await expectIcons(
      () => term('Region'),
      () => [defaultShape()],
    );
    await expectIcons(
      () => term('Health'),
      () => [shapeOfIcon(ActivityIcon)],
    );
    expect(shapesIn(term('Language'))).toEqual([]);
    expect(shapesIn(term('Phase'))).toEqual([]);
    expect(term('Tier').textContent).toBe('Tier');
  });
});

describe('search results', () => {
  it("draws the blueprint's icon in the title cell of the search page, else the default", async () => {
    await open('/search?q=payments');
    await screen.findByText('Payments worker');
    await expectIcons(
      () => titleCell('Payments worker'),
      () => [SERVER],
    );
    await expectIcons(
      () => titleCell('Payments thing'),
      () => [defaultShape()],
    );
    await expectIcons(
      () => titleCell('Payments old'),
      () => [defaultShape()],
    );
  });

  it("draws the blueprint's icon in the results of the command dialog, else the default", async () => {
    await open('/catalog/plain');
    // The dialog hides the page from assistive technology, so this is read before it opens.
    const fallback = defaultShape();
    const user = userEvent.setup();
    await user.keyboard('{Control>}k{/Control}');
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('combobox'), 'payments');
    const option = (title: string): Element => {
      const element = within(dialog).getByText(title).closest('[role="option"]');
      if (element === null) throw new Error(`${title} is not an option`);
      return element;
    };
    await within(dialog).findByText('Payments worker');
    // The option may hold the dialog's own check mark too.
    await waitFor(() => {
      expect(shapesIn(option('Payments worker'))).toContain(SERVER);
    });
    expect(shapesIn(option('Payments worker'))).not.toContain(fallback);
    expect(shapesIn(option('Payments thing'))).toContain(fallback);
    expect(shapesIn(option('Payments old'))).toContain(fallback);
  });
});
