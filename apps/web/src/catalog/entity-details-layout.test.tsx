/**
 * The entity page follows the layout (047 task 11.5, design D4 and D8; spec "The catalog
 * pages follow the layout and the active view": "The entity page MUST show the properties
 * of the layout in its order, and MUST let the user show the hidden ones").
 *
 * Decisions this test pins:
 *
 * - An empty value is one the page shows as "No value": absent, `null` or an empty array.
 *   `false` and `0` are values.
 * - One toggle button for both regions, "Show all properties (N)". Its name does not
 *   change; `aria-pressed` says its state. N counts what pressing it adds, each property
 *   once, so not the status properties of an entity that has no status.
 * - Shown again, a hidden property is at its place in the layout.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  blueprintFixture,
  entityFixture,
  renderCatalogApp,
  stubBrowser,
} from '../__fixtures__/catalog-app.js';
import {
  SERVER_TEXT,
  createCustomizationServer,
  localeText,
  type LayoutAnswer,
} from '../__fixtures__/customization-server.js';

const property = (en: string, type = 'string') => ({ type, title: { en } });

const CATALOG = {
  blueprints: [
    blueprintFixture('service', 'Service', {
      properties: {
        tier: property('Tier'),
        language: property('Language'),
        url: property('URL'),
        notes: property('Notes'),
        owners: { ...property('Owners', 'array'), items: { type: 'string' } },
        active: property('Active', 'boolean'),
        replicas: property('Replicas', 'integer'),
      },
      statusProperties: {
        health: property('Health'),
        phase: property('Phase'),
        ready: property('Ready', 'boolean'),
      },
    }),
  ],
  entities: [
    entityFixture('service', 'api', 'Payments API', {
      properties: {
        tier: 'gold',
        language: 'go',
        url: 'u',
        owners: [],
        active: false,
        replicas: 0,
      },
      statusProperties: { health: 'ok', phase: null, ready: false },
    }),
    entityFixture('service', 'worker', 'Payments worker', { properties: { tier: 'gold' } }),
  ],
};

const SPEC = ['Tier', 'Language', 'URL', 'Notes', 'Owners', 'Active', 'Replicas'];
const STATUS = ['Health', 'Phase', 'Ready'];
/** What the Status region always ends with. */
const OBSERVED = ['Observed generation', 'Source', 'Observed'];

const shown = (id: string) => ({ id, hidden: false });
const hidden = (id: string) => ({ id, hidden: true });

function layoutOf(properties: { id: string; hidden: boolean }[], hideEmpty = false): LayoutAnswer {
  return {
    layout: { table: { columns: [] }, details: { properties, hideEmpty } },
    version: 1,
    canUpdate: false,
  };
}

async function open(layout: LayoutAnswer, entity = 'api', spec = 'Spec') {
  const server = createCustomizationServer({ catalog: CATALOG, layout });
  await renderCatalogApp(`/catalog/service/${entity}`, server);
  await screen.findByRole('region', { name: spec });
  return server;
}

function terms(region: 'Spec' | 'Status'): string[] {
  return within(screen.getByRole('region', { name: region }))
    .queryAllByRole('term')
    .map((term) => term.textContent);
}

async function expectTerms(spec: string[], status: string[]): Promise<void> {
  await waitFor(
    () => {
      expect({ spec: terms('Spec'), status: terms('Status') }).toEqual({
        spec,
        status: [...status, ...OBSERVED],
      });
    },
    { timeout: 4000 },
  );
}

const showAll = () => screen.queryByRole('button', { name: /show all properties/i });

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the entity page follows the layout', () => {
  it('shows each region in the order of the layout, without stale ids and with new ones last', async () => {
    await open(
      layoutOf([
        shown('status:ready'),
        shown('property:removed'),
        shown('property:url'),
        shown('property:language'),
        shown('status:health'),
        shown('property:tier'),
        shown('property:notes'),
        shown('property:owners'),
      ]),
    );

    await expectTerms(
      ['URL', 'Language', 'Tier', 'Notes', 'Owners', 'Active', 'Replicas'],
      ['Ready', 'Health', 'Phase'],
    );
    // Nothing is hidden, so there is nothing more to show.
    expect(showAll()).not.toBeInTheDocument();
  });

  it('leaves out the hidden properties', async () => {
    await open(layoutOf([hidden('property:url'), hidden('status:health')]));

    await expectTerms(
      SPEC.filter((title) => title !== 'URL'),
      ['Phase', 'Ready'],
    );
  });

  it('leaves out the empty properties when the layout says so, and keeps false and 0', async () => {
    await open(layoutOf([], true));

    await expectTerms(['Tier', 'Language', 'URL', 'Active', 'Replicas'], ['Health', 'Ready']);
    expect(screen.getByRole('button', { name: 'Show all properties (3)' })).toBeVisible();
  });
});

describe('"Show all properties"', () => {
  it('shows the hidden and the empty ones in their place, and hides them again', async () => {
    const user = userEvent.setup();
    // `notes` is both hidden and empty, and counts once.
    await open(
      layoutOf(
        [hidden('property:url'), shown('property:language'), hidden('property:notes')],
        true,
      ),
    );
    const spec = ['Language', 'Tier', 'Active', 'Replicas'];
    await expectTerms(spec, ['Health', 'Ready']);
    const button = screen.getByRole('button', { name: 'Show all properties (4)' });
    expect(button).toHaveAttribute('aria-pressed', 'false');

    await user.click(button);

    await expectTerms(['URL', 'Language', 'Notes', 'Tier', 'Owners', 'Active', 'Replicas'], STATUS);
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(button).toHaveFocus();

    await user.keyboard('{Enter}');

    await expectTerms(spec, ['Health', 'Ready']);
    expect(button).toHaveAttribute('aria-pressed', 'false');
  });

  it('does not count the status properties of an entity with no status', async () => {
    await open(layoutOf([hidden('property:url'), hidden('status:health')]), 'worker');

    expect(
      await screen.findByRole('button', { name: 'Show all properties (1)' }),
    ).toBeInTheDocument();
  });

  it('is in Spanish for a Spanish user', async () => {
    window.localStorage.setItem('tayzu.locale', 'es');
    const spec = localeText('es', 'catalog', 'entity.details.spec.title');
    await open(layoutOf([hidden('property:url')]), 'api', spec);

    const name = localeText('es', 'catalog', 'entity.details.showAll', { count: '1' });
    expect(name).not.toBe('Show all properties (1)');
    expect(await screen.findByRole('button', { name })).toBeInTheDocument();
  });
});

describe('the entity page without a layout', () => {
  it('shows every property in the authored order when there is none', async () => {
    const server = await open({ layout: null, version: null, canUpdate: false });

    await waitFor(() => {
      expect(server.calls()).toContain(`GET ${server.layoutPath}`);
    });
    await expectTerms(SPEC, STATUS);
    expect(showAll()).not.toBeInTheDocument();
  });

  it.each([
    [500, 'INTERNAL_SERVER_ERROR'],
    [403, 'AUTH_FORBIDDEN'],
    [404, 'CATALOG_NOT_FOUND'],
  ])('shows the same when layouts.get fails with %i', async (status, code) => {
    const server = createCustomizationServer({
      catalog: CATALOG,
      layout: { ...layoutOf([hidden('property:tier')]), canUpdate: true },
    });
    server.fail(`GET ${server.layoutPath}`, { status, code });
    await renderCatalogApp('/catalog/service/api', server);

    await screen.findByRole('region', { name: 'Spec' }, { timeout: 4000 });
    await waitFor(() => {
      expect(server.calls()).toContain(`GET ${server.layoutPath}`);
    });
    await expectTerms(SPEC, STATUS);
    expect(showAll()).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit layout' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(SERVER_TEXT);
  });
});
