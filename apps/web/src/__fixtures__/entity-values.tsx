/** One entity with the values of a test, on its page and in the table (060 tasks 4.1 to 4.4). */
import { screen, within } from '@testing-library/react';
import { expect } from 'vitest';

import {
  blueprintFixture,
  createCatalogServer,
  entityFixture,
  renderCatalogApp,
} from './catalog-app.js';

type Values = Readonly<Record<string, unknown>>;

export interface EntityValues {
  readonly properties: Values;
  readonly values: Values;
  readonly statusProperties?: Values;
  readonly statusValues?: Values;
  /** Other keys of the answers of `entities.get` and `blueprints.get`. */
  readonly entity?: Values;
  readonly blueprint?: Values;
  /** What `entities.computed` answers. */
  readonly computed?: Values;
  readonly embedHosts?: readonly string[];
}

export const WAIT = { timeout: 4000 };
export const TABLE_PATH = '/catalog/service';
export const ENTITY_PATH = '/catalog/service/api';
export const tabPath = (tab: string): string => `${ENTITY_PATH}?tab=${encodeURIComponent(tab)}`;

/** The app at `path`, with the only entity "Payments API". */
export async function openAt(path: string, given: EntityValues) {
  const { properties, values, statusProperties, statusValues, embedHosts } = given;
  const server = createCatalogServer({
    blueprints: [
      {
        ...blueprintFixture('service', 'Service', {
          properties,
          ...(statusProperties && { statusProperties }),
        }),
        ...given.blueprint,
      },
    ],
    entities: [
      {
        ...entityFixture('service', 'api', 'Payments API', {
          properties: values,
          ...(statusValues && { statusProperties: statusValues }),
        }),
        ...given.entity,
      },
    ],
    ...(embedHosts && { embedHosts }),
  });
  const fetch = async (input: Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    return given.computed !== undefined && request.url.endsWith('/entities/computed')
      ? Response.json({ items: [{ identifier: 'api', values: given.computed }] })
      : server.fetch(request);
  };
  const app = await renderCatalogApp(path, { fetch });
  if (path === TABLE_PATH) await screen.findByRole('cell', { name: 'Payments API' }, WAIT);
  else await screen.findByRole('heading', { level: 1, name: 'Payments API' }, WAIT);
  return app;
}

export const tabNames = (): string[] =>
  screen.getAllByRole('tab').map(({ textContent }) => textContent);

/** The panel of the tab `name`, which has to be the selected one. */
export async function findPanel(name: string): Promise<HTMLElement> {
  const panel = await screen.findByRole('tabpanel', { name }, WAIT);
  expect(screen.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true');
  return panel;
}

/** The value of the property `title` in "Details". */
export async function findDetail(title: string): Promise<HTMLElement> {
  const panel = await screen.findByRole('tabpanel', {}, WAIT);
  const terms = await within(panel).findAllByRole('term', {}, WAIT);
  const value = terms.find(({ textContent }) => textContent === title)?.nextElementSibling;
  if (!(value instanceof HTMLElement)) throw new Error(`No value of ${title}`);
  return value;
}

/** The cell of the column `title` in the only row of the table. */
export function cellOf(title: string): HTMLElement {
  const at = screen
    .getAllByRole('columnheader')
    .findIndex(({ textContent }) => textContent === title);
  const row = screen.getByRole('cell', { name: 'Payments API' }).closest('tr');
  const cell = row?.children[at];
  if (!(cell instanceof HTMLElement)) throw new Error(`No column ${title}`);
  return cell;
}

/** The page and the `tab` that a link goes to. */
export function targetOf(link: HTMLElement): { path: string; tab: string | null } {
  const url = new URL(link.getAttribute('href') ?? '', window.location.origin);
  return { path: url.pathname, tab: url.searchParams.get('tab') };
}
