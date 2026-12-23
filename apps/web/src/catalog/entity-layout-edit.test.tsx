/**
 * Editing the layout of the entity page (047 task 11.6, design D4 and D8; spec "Each
 * blueprint has one page layout").
 *
 * Decisions this test pins:
 *
 * - "Edit layout" opens a dialog of the same name, with a group for each region ("Spec",
 *   "Status"). A property is a checkbox named by its title (checked: shown), and the
 *   buttons "Move <title> up" and "Move <title> down". Positions count inside the region.
 * - A move keeps the focus on the pressed button. At an end, where that button does
 *   nothing more, the focus may go to the property's other button, never away from it.
 * - The dialog holds the live region, because the page behind a modal is hidden.
 * - Saving sends every property of both regions, and the `table` part as it was read. With
 *   nothing stored there is no `table` part, so the authored order is not frozen.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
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

const property = (en: string) => ({ type: 'string', title: { en } });

const CATALOG = {
  blueprints: [
    blueprintFixture('service', 'Service', {
      properties: { tier: property('Tier'), language: property('Language'), url: property('URL') },
      statusProperties: { health: property('Health'), phase: property('Phase') },
    }),
  ],
  entities: [
    entityFixture('service', 'api', 'Payments API', {
      properties: { tier: 'gold', language: 'go', url: 'u' },
      statusProperties: { health: 'ok', phase: 'live' },
    }),
  ],
};

const shown = (id: string) => ({ id, hidden: false });
const hidden = (id: string) => ({ id, hidden: true });

const TABLE = {
  columns: [shown('property:tier'), shown('identifier'), hidden('updatedAt')],
  sort: { field: 'title', order: 'desc' as const },
};

/** `status:phase` is a property that the stored layout does not know. */
const STORED: LayoutAnswer = {
  layout: {
    table: TABLE,
    details: {
      properties: [
        shown('property:tier'),
        shown('property:language'),
        shown('property:url'),
        shown('status:health'),
      ],
      hideEmpty: false,
    },
  },
  version: 4,
  canUpdate: true,
};

/** Someone else's write, after `STORED` was read. */
const NEWER: LayoutAnswer = {
  layout: {
    table: { columns: [shown('title')] },
    details: {
      properties: [shown('property:language'), shown('property:url'), hidden('property:tier')],
      hideEmpty: true,
    },
  },
  version: 5,
  canUpdate: true,
};

const SPEC_TITLES = ['Tier', 'Language', 'URL'];
const STATUS_TITLES = ['Health', 'Phase'];

async function open(layout: LayoutAnswer, spec = 'Spec') {
  const server = createCustomizationServer({ catalog: CATALOG, layout });
  await renderCatalogApp('/catalog/service/api', server);
  await screen.findByRole('region', { name: spec });
  return server;
}

async function openDialog(user: UserEvent): Promise<HTMLElement> {
  await user.click(await screen.findByRole('button', { name: 'Edit layout' }));
  return screen.findByRole('dialog', { name: 'Edit layout' });
}

/** `titles` in the order of their checkboxes in the group of `region`. */
function order(dialog: HTMLElement, region: string, titles: readonly string[]): string[] {
  const group = within(within(dialog).getByRole('group', { name: region }));
  expect(group.getAllByRole('checkbox')).toHaveLength(titles.length);
  return titles
    .map((title) => ({ title, box: group.getByRole('checkbox', { name: title }) }))
    .sort((a, b) =>
      a.box.compareDocumentPosition(b.box) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
    )
    .map(({ title }) => title);
}

function button(dialog: HTMLElement, name: string): HTMLElement {
  return within(dialog).getByRole('button', { name });
}

/** Presses Tab until `element` has the focus. */
async function tabTo(user: UserEvent, element: HTMLElement): Promise<void> {
  for (let i = 0; i < 80 && document.activeElement !== element; i += 1) await user.tab();
  expect(element).toHaveFocus();
}

async function expectAnnounced(dialog: HTMLElement, text: RegExp): Promise<void> {
  await waitFor(() => {
    const texts = within(dialog)
      .getAllByRole('status')
      .map((region) => region.textContent);
    expect(texts).toContainEqual(expect.stringMatching(text));
  });
}

/** The ids sent for one region, in order: how the two regions mix is not fixed. */
function sentDetails(body: Readonly<Record<string, unknown>> | undefined, prefix: string) {
  const { layout } = body as {
    layout: { details: { properties: { id: string; hidden: boolean }[] } };
  };
  return layout.details.properties.filter(({ id }) => id.startsWith(prefix));
}

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('who may edit the layout', () => {
  it('offers "Edit layout" only when layouts.get says that the user may', async () => {
    const server = await open({ ...STORED, canUpdate: false });
    await waitFor(() => {
      expect(server.calls()).toContain(`GET ${server.layoutPath}`);
    });
    expect(screen.queryByRole('button', { name: 'Edit layout' })).not.toBeInTheDocument();
  });

  it('uses the Spanish texts for a Spanish user', async () => {
    const user = userEvent.setup();
    window.localStorage.setItem('tayzu.locale', 'es');
    await open(STORED, localeText('es', 'catalog', 'entity.details.spec.title'));
    const es = (key: string) =>
      localeText('es', 'catalog', `entity.layout.${key}`, { property: 'Tier' });

    expect(es('edit')).not.toBe('Edit layout');
    await user.click(await screen.findByRole('button', { name: es('edit') }));

    const dialog = await screen.findByRole('dialog', { name: es('edit') });
    for (const key of ['moveUp', 'moveDown', 'save', 'cancel']) {
      expect(button(dialog, es(key))).toBeInTheDocument();
    }
    expect(within(dialog).getByRole('checkbox', { name: es('hideEmpty') })).not.toBeChecked();
  });
});

describe('the layout dialog', () => {
  it('orders, hides and saves with the keyboard alone', async () => {
    const user = userEvent.setup();
    const server = await open(STORED);

    await tabTo(user, await screen.findByRole('button', { name: 'Edit layout' }));
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', { name: 'Edit layout' });
    expect(order(dialog, 'Spec', SPEC_TITLES)).toEqual(['Tier', 'Language', 'URL']);
    expect(order(dialog, 'Status', STATUS_TITLES)).toEqual(['Health', 'Phase']);

    // The first one cannot go up, and the last one cannot go down.
    for (const name of ['Move Tier up', 'Move URL down', 'Move Health up', 'Move Phase down']) {
      const end = button(dialog, name);
      expect(end.matches(':disabled, [aria-disabled="true"]'), name).toBe(true);
    }

    await tabTo(user, button(dialog, 'Move URL up'));
    await user.keyboard('{Enter}');
    expect(order(dialog, 'Spec', SPEC_TITLES)).toEqual(['Tier', 'URL', 'Language']);
    expect(button(dialog, 'Move URL up')).toHaveFocus();
    await expectAnnounced(dialog, /URL.*\b2\b.*\b3\b/);

    await user.keyboard('{Enter}');
    expect(order(dialog, 'Spec', SPEC_TITLES)).toEqual(['URL', 'Tier', 'Language']);
    expect([button(dialog, 'Move URL up'), button(dialog, 'Move URL down')]).toContain(
      document.activeElement,
    );
    await expectAnnounced(dialog, /URL.*\b1\b.*\b3\b/);

    await tabTo(user, button(dialog, 'Move Health down'));
    await user.keyboard(' ');
    expect(order(dialog, 'Status', STATUS_TITLES)).toEqual(['Phase', 'Health']);
    await expectAnnounced(dialog, /Health.*\b2\b.*\b2\b/);

    const language = within(dialog).getByRole('checkbox', { name: 'Language' });
    expect(language).toBeChecked();
    await tabTo(user, language);
    await user.keyboard(' ');
    expect(language).not.toBeChecked();
    await tabTo(user, within(dialog).getByRole('checkbox', { name: 'Hide empty properties' }));
    await user.keyboard(' ');
    expect(server.writes()).toEqual([]);

    await tabTo(user, button(dialog, 'Save'));
    await user.keyboard('{Enter}');

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Edit layout' })).toHaveFocus();
    });
    expect(server.writes()).toHaveLength(1);
    const body = server.writes()[0]?.body;
    expect(body).toEqual({
      expectedVersion: 4,
      layout: {
        table: TABLE,
        details: { hideEmpty: true, properties: expect.any(Array) as unknown },
      },
    });
    expect(sentDetails(body, 'property:')).toEqual([
      shown('property:url'),
      shown('property:tier'),
      hidden('property:language'),
    ]);
    expect(sentDetails(body, 'status:')).toEqual([shown('status:phase'), shown('status:health')]);

    // The page shows the new layout.
    await waitFor(() => {
      const terms = within(screen.getByRole('region', { name: 'Spec' })).getAllByRole('term');
      expect(terms.map((term) => term.textContent)).toEqual(['URL', 'Tier']);
    });
  });

  it('sends no version and no table part for the first layout', async () => {
    const user = userEvent.setup();
    const server = await open({ layout: null, version: null, canUpdate: true });
    const dialog = await openDialog(user);

    await user.click(within(dialog).getByRole('checkbox', { name: 'URL' }));
    await user.click(button(dialog, 'Save'));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    const body = server.writes()[0]?.body;
    expect(body).toEqual({
      layout: { details: { hideEmpty: false, properties: expect.any(Array) as unknown } },
    });
    expect(sentDetails(body, 'property:')).toEqual([
      shown('property:tier'),
      shown('property:language'),
      hidden('property:url'),
    ]);
    expect(sentDetails(body, 'status:')).toEqual([shown('status:health'), shown('status:phase')]);
  });

  it('Two writes from the same version: explains it, keeps the changes and loads the new version', async () => {
    const user = userEvent.setup();
    const server = await open(STORED);
    const dialog = await openDialog(user);
    await user.click(button(dialog, 'Move URL up'));
    server.setLayout(NEWER);

    await user.click(button(dialog, 'Save'));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      localeText('en', 'catalog', 'entity.layout.conflict'),
    );
    expect(dialog).not.toHaveTextContent(SERVER_TEXT);
    expect(order(dialog, 'Spec', SPEC_TITLES)).toEqual(['Tier', 'URL', 'Language']);
    expect(server.writes()[0]?.body).toMatchObject({ expectedVersion: 4 });

    await user.click(button(dialog, 'Load the new version'));

    await waitFor(() => {
      expect(order(dialog, 'Spec', SPEC_TITLES)).toEqual(['Language', 'URL', 'Tier']);
    });
    expect(within(dialog).getByRole('checkbox', { name: 'Tier' })).not.toBeChecked();
    expect(within(dialog).getByRole('checkbox', { name: 'Hide empty properties' })).toBeChecked();
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();

    await user.click(button(dialog, 'Save'));

    await waitFor(() => {
      expect(server.writes()).toHaveLength(2);
    });
    expect(server.writes()[1]?.body).toMatchObject({
      expectedVersion: 5,
      layout: { table: NEWER.layout?.table },
    });
  });

  it.each([
    [500, 'INTERNAL_SERVER_ERROR', 'server'],
    [403, 'AUTH_FORBIDDEN', 'forbidden'],
  ])('keeps the changes when the write fails with %i', async (status, code, kind) => {
    const user = userEvent.setup();
    const server = await open(STORED);
    server.fail(`PUT ${server.layoutPath}`, { status, code });
    const dialog = await openDialog(user);
    await user.click(button(dialog, 'Move URL up'));

    await user.click(button(dialog, 'Save'));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      localeText('en', 'catalog', `entity.layout.error.${kind}`),
    );
    expect(dialog).not.toHaveTextContent(SERVER_TEXT);
    expect(order(dialog, 'Spec', SPEC_TITLES)).toEqual(['Tier', 'URL', 'Language']);
  });
});
