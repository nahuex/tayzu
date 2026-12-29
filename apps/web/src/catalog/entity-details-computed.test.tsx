/**
 * The properties that Tayzu works out on the page of an entity (011 task 6.2, design D6; spec
 * catalog-ui-core, "Worked out values are shown as the others").
 *
 * Decisions this test pins:
 *
 * - They are in the Spec region, after the written ones or where the layout says. The label has a
 *   mark with an accessible text; how it is drawn is left open.
 * - `hideEmpty` leaves out only the ones that are known to have no value.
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
  COMPUTED_NAMES,
  COMPUTED_TITLES,
  REVIEWED_AT,
  VALUES,
  pass,
  withComputed,
} from '../__fixtures__/computed-server.js';
import {
  createCustomizationServer,
  localeText,
  type LayoutAnswer,
} from '../__fixtures__/customization-server.js';
import { enumTokensAround, labelTokens } from '../__fixtures__/enum-colors.js';
import { formatDate } from '../lib/format.js';

const MARK = 'Worked out by Tayzu';
const WAIT = { timeout: 4000 };

const property = (en: string) => ({ type: 'string', title: { en } });
const CATALOG = {
  blueprints: [
    blueprintFixture('service', 'Service', {
      properties: { tier: property('Tier'), language: property('Language') },
    }),
  ],
  entities: [
    entityFixture('service', 'api', 'Payments API', {
      properties: { tier: 'gold', language: 'go' },
    }),
  ],
};

const shown = (id: string) => ({ id, hidden: false });
const hidden = (id: string) => ({ id, hidden: true });
const layoutOf = (
  properties: { id: string; hidden: boolean }[],
  hideEmpty = false,
): LayoutAnswer => ({
  layout: { table: { columns: [] }, details: { properties, hideEmpty } },
  version: 1,
  canUpdate: true,
});

async function open(
  options: Parameters<typeof withComputed>[1] & { readonly layout?: LayoutAnswer } = {},
  spec = 'Spec',
) {
  const { layout, ...answers } = options;
  const base = createCustomizationServer({ catalog: CATALOG, ...(layout && { layout }) });
  const server = withComputed(base, answers);
  await renderCatalogApp('/catalog/service/api', server);
  await screen.findByRole('region', { name: spec }, WAIT);
  return server;
}

const allTerms = () => within(screen.getByRole('region', { name: 'Spec' })).queryAllByRole('term');

/** The titles in order, without the mark. */
const titles = (): string[] => allTerms().map((term) => term.textContent.replace(MARK, '').trim());

async function expectTitles(expected: readonly string[]): Promise<void> {
  await waitFor(() => {
    expect(titles()).toEqual(expected);
  }, WAIT);
}

function term(title: string): HTMLElement {
  const found = allTerms()[titles().indexOf(title)];
  if (found === undefined) throw new Error(`No property ${title}`);
  return found;
}

function value(title: string): HTMLElement {
  const found = term(title).nextElementSibling;
  if (!(found instanceof HTMLElement)) throw new Error(`No value of ${title}`);
  return found;
}

async function expectValue(title: string, text: string): Promise<void> {
  await waitFor(() => {
    expect(value(title)).toHaveTextContent(text);
  }, WAIT);
}

const isMarked = (title: string): boolean => {
  const label = within(term(title));
  return [label.queryByText(MARK), label.queryByLabelText(MARK), label.queryByTitle(MARK)].some(
    (mark) => mark !== null,
  );
};

beforeEach(() => {
  stubBrowser();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the properties that Tayzu works out, on the page of an entity', () => {
  it('are after the written ones, with a mark and the format of their type', async () => {
    const server = await open();

    await expectTitles(['Tier', 'Language', ...COMPUTED_TITLES]);
    await expectValue('Deploys', '1,234');
    expect(value('Contacts')).toHaveTextContent('ana, bo');
    expect(within(value('Runbook')).getByRole('link')).toHaveAttribute(
      'href',
      'https://wiki.example.com/api',
    );
    expect(value('Reviewed')).toHaveTextContent(formatDate(REVIEWED_AT, 'en'));
    expect(enumTokensAround(within(value('Risk')).getByText('high'))).toEqual(labelTokens('red'));
    for (const title of COMPUTED_TITLES) expect(isMarked(title), title).toBe(true);
    expect(isMarked('Tier')).toBe(false);
    expect(
      server.computedCalls.map(({ identifiers, properties }) => ({ identifiers, properties })),
    ).toEqual([{ identifiers: ['api'], properties: COMPUTED_NAMES }]);
  });

  it('are where the layout says, and the hidden ones are left out', async () => {
    const hiddenOnes = ['contacts', 'runbook', 'reviewed'].map((name) =>
      hidden(`computed:${name}`),
    );
    const order = [shown('computed:deploys'), shown('property:language'), ...hiddenOnes];
    await open({ layout: layoutOf([...order, shown('property:tier'), shown('computed:risk')]) });

    await expectTitles(['Deploys', 'Language', 'Tier', 'Risk']);
    await expectValue('Deploys', '1,234');
    expect(screen.getByRole('button', { name: 'Show all properties (3)' })).toBeVisible();
  });

  it('A value that they cannot see, and the other reasons for no value', async () => {
    const values = () =>
      ({
        contacts: { problem: 'too_large' },
        runbook: { problem: 'failed' },
        risk: { problem: 'not_allowed' },
        reviewed: { problem: 'not_ready' },
      }) as const;
    await open({ values });

    await expectValue('Risk', 'You cannot see this value');
    expect(value('Risk')).not.toHaveTextContent('No value');
    expect(value('Contacts')).toHaveTextContent('Too large to show');
    expect(value('Runbook')).toHaveTextContent('Could not be worked out');
    expect(value('Reviewed')).toHaveTextContent('Being worked out…');
    expect(value('Deploys')).toHaveTextContent('No value');
  });

  it('say that they could not be loaded, with the written ones there', async () => {
    await open({
      respond: () => Response.json({ code: 'INTERNAL_SERVER_ERROR' }, { status: 500 }),
    });

    await expectValue('Deploys', 'Could not be loaded');
    expect(value('Risk')).toHaveTextContent('Could not be loaded');
    expect(value('Tier')).toHaveTextContent('gold');
  });

  it('A value that is not ready is there later, without loading the page again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const risks = [
      { problem: 'not_ready' },
      { value: 'low', stale: true },
      { value: 'high' },
    ] as const;
    const values = (_entity: string, call: number) => ({
      ...VALUES,
      risk: risks[call - 1] ?? risks[2],
    });
    const server = await open({ values });
    await expectValue('Risk', 'Being worked out…');

    await pass(3000);
    await expectValue('Risk', 'Updating…');
    expect(value('Risk')).toHaveTextContent('low');

    await pass(3000);
    await expectValue('Risk', 'high');
    expect(value('Risk')).not.toHaveTextContent('Updating…');

    await pass(10_000);
    expect(server.computedCalls).toHaveLength(3);
  });

  it('are left out with no value when the layout says so, but not with a problem or loading', async () => {
    let release: (response: Response) => void = () => undefined;
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    await open({ layout: layoutOf([], true), respond: () => pending });
    await expectTitles(['Tier', 'Language', ...COMPUTED_TITLES]);
    expect(value('Deploys')).toHaveTextContent('Loading value');

    const values = { risk: { problem: 'failed' }, contacts: { value: [] }, deploys: { value: 0 } };
    release(Response.json({ items: [{ identifier: 'api', values }] }));

    await expectTitles(['Tier', 'Language', 'Risk', 'Deploys']);
    expect(value('Risk')).toHaveTextContent('Could not be worked out');
  });

  it('are not asked for when the blueprint has none', async () => {
    const server = createCustomizationServer({ catalog: CATALOG });
    await renderCatalogApp('/catalog/service/api', server);
    await screen.findByRole('region', { name: 'Spec' }, WAIT);
    await waitFor(() => {
      expect(server.calls()).toContain(`GET ${server.layoutPath}`);
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(titles()).toEqual(['Tier', 'Language']);
    expect(server.calls().filter((call) => call.endsWith('/entities/computed'))).toEqual([]);
  });

  it('have their title in the dialog of the layout', async () => {
    const user = userEvent.setup();
    await open({ layout: layoutOf([hidden('computed:risk')]) });
    await user.click(await screen.findByRole('button', { name: 'Edit layout' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit layout' });

    const group = within(within(dialog).getByRole('group', { name: 'Spec' }));
    for (const name of COMPUTED_TITLES) {
      const box = group.getByRole<HTMLInputElement>('checkbox', { name });
      expect(box.checked, name).toBe(name !== 'Risk');
    }
  });

  it('say it in Spanish for a Spanish user', async () => {
    window.localStorage.setItem('tayzu.locale', 'es');
    const values = () =>
      ({ deploys: { problem: 'not_ready' }, risk: { problem: 'not_allowed' } }) as const;
    await open({ values }, localeText('es', 'catalog', 'entity.details.spec.title'));

    expect(await screen.findByText('Calculando…', {}, WAIT)).toBeVisible();
    expect(screen.getByText('No puedes ver este valor')).toBeVisible();
    expect(screen.getByText('Despliegues')).toBeVisible();
  });
});
