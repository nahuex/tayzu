/** The API of the blueprints for one person, and what a test does in their editor (061). */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { expect } from 'vitest';

import {
  blueprintFixture,
  createCatalogServer,
  renderCatalogApp,
} from '../../__fixtures__/catalog-app.js';
import { button, main } from '../../__fixtures__/integrations-ui.js';
import TEXTS from '../../i18n/locales/en/blueprints.json' with { type: 'json' };

export type Json = Readonly<Record<string, unknown>>;
type Blueprint = ReturnType<typeof blueprintFixture>;
export type Queries = ReturnType<typeof main>;
export type Role = 'owner' | 'admin' | 'member';

export const LIST_PATH = '/settings/blueprints';
export const NEW_PATH = '/new-blueprint';
export const editorPath = (blueprint: string): string => `${LIST_PATH}/${blueprint}`;

export const VERSION = 3;

/** `parts` has any part of a definition, and `computed`. */
export const blueprint = (identifier: string, title: string, parts: Json = {}): Blueprint => ({
  ...blueprintFixture(identifier, title),
  version: VERSION,
  ...parts,
});

export const property = (title: string, rest: Json = {}): Json => ({
  type: 'string',
  title: { en: title },
  ...rest,
});
export const relation = (title: string, target: string, rest: Json = {}): Json => ({
  title: { en: title },
  target,
  many: false,
  required: false,
  ...rest,
});
export const schemaOf = (properties: Json, required: readonly string[] = []): Json => ({
  schema: { properties, required },
});

const withoutVersion = (body: Json): Json =>
  Object.fromEntries(Object.entries(body).filter(([name]) => name !== 'expectedVersion'));

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

export function createBlueprintsServer(blueprints: readonly Blueprint[], role: Role = 'admin') {
  const catalog = { blueprints: [...blueprints], entities: [] };
  const base = createCatalogServer(catalog);
  const updates: Json[] = [];
  const creations: Json[] = [];
  const me = {
    user: { id: 'u_1', name: 'Mia Moreno', email: 'mia@example.com' },
    organization: { id: 'org_1', name: 'Acme' },
    role,
    signInMethod: 'password',
    mfa: { enrolled: true },
    gate: 'none',
  };

  const fetch = async (input: Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    if (pathname === '/v1/me') return json(200, me);
    if (request.method === 'POST' && pathname === '/v1/blueprints') {
      const body = (await request.json()) as Json;
      creations.push(body);
      const created = blueprint(String(body['identifier']), '', { ...body, version: 1 });
      catalog.blueprints.push(created);
      return json(200, created);
    }
    const identifier = /^\/v1\/blueprints\/([^/]+)$/.exec(pathname)?.[1];
    const at = catalog.blueprints.findIndex((item) => item.identifier === identifier);
    const stored = catalog.blueprints[at];
    if (request.method !== 'PUT' || stored === undefined) return base.fetch(request);
    const body = (await request.json()) as Json;
    updates.push(body);
    const saved = blueprint(stored.identifier, '', {
      ...withoutVersion(body),
      version: stored.version + 1,
    });
    catalog.blueprints[at] = saved;
    return json(200, saved);
  };
  return { fetch, updates, creations };
}

export type BlueprintsServer = ReturnType<typeof createBlueprintsServer>;

export type Tab = keyof Omit<(typeof TEXTS)['tab'], 'label'>;
export const tab = (name: Tab): HTMLElement => main().getByRole('tab', { name: TEXTS.tab[name] });

/** The editor of the first one, in `at`. */
export async function openEditor(blueprints: readonly Blueprint[], at: Tab = 'properties') {
  const user = userEvent.setup();
  const server = createBlueprintsServer(blueprints);
  const app = await renderCatalogApp(editorPath(blueprints[0]?.identifier ?? ''), server);
  await screen.findByRole('main');
  await main().findByRole('tab', { name: TEXTS.tab.properties });
  if (at !== 'properties') await user.click(tab(at));
  return { ...app, user, server };
}

export const fill = (field: HTMLElement, value: string): void => {
  fireEvent.change(field, { target: { value } });
};

export const definitionField = (): HTMLTextAreaElement =>
  main().getByRole('textbox', { name: TEXTS.json.label });

/** What the tab "JSON" shows. It is the open tab afterwards. */
export async function shown(user: UserEvent): Promise<Json> {
  await user.click(tab('json'));
  return JSON.parse(definitionField().value) as Json;
}

/** A part of it, such as `schema.properties.tier`. */
export async function shownAt(user: UserEvent, path: string): Promise<unknown> {
  return path
    .split('.')
    .reduce<unknown>((value, name) => (value as Json | undefined)?.[name], await shown(user));
}

export const panel = (title: string): Queries => within(main().getByRole('group', { name: title }));

export async function edit(user: UserEvent, title: string): Promise<Queries> {
  await user.click(button(`Edit ${title}`));
  return panel(title);
}

export type Kind = keyof (typeof TEXTS)['kind'];
export async function add(user: UserEvent, kind: Kind, title: string): Promise<Queries> {
  fill(main().getByRole('textbox', { name: TEXTS.kind[kind].new }), title);
  await user.click(button(TEXTS.kind[kind].add));
  return panel(title);
}

/** The titles of the rows, in their order. */
export const rows = (): (string | undefined)[] =>
  main()
    .getAllByRole('button', { name: /^Edit / })
    .map((item) => item.getAttribute('aria-label')?.replace('Edit ', ''));

export const select = (within_: Queries, name: string | RegExp): HTMLSelectElement =>
  within_.getByRole('combobox', { name });
export const text = (within_: Queries, name: string): HTMLElement =>
  within_.getByRole('textbox', { name });

/** What a select offers, without what only asks to choose. */
export const optionsOf = (element: HTMLElement): (string | null)[] =>
  within(element)
    .getAllByRole('option', { hidden: true })
    .map(({ textContent }) => textContent)
    .filter((name) => name !== TEXTS.choose);

/** The same, below the label of its group. */
export const groupsOf = (element: HTMLElement): Record<string, (string | null)[]> =>
  Object.fromEntries(
    [...element.querySelectorAll('optgroup')].map((group) => [
      group.label,
      optionsOf(group).toSorted(),
    ]),
  );

export const chosen = (element: HTMLSelectElement): string | null | undefined =>
  element.selectedOptions[0]?.textContent;

/** Saves, and gives what was sent, without the version. */
export async function save(user: UserEvent, server: BlueprintsServer): Promise<Json> {
  const before = server.updates.length;
  await user.click(button(TEXTS.save));
  await waitFor(() => {
    expect(server.updates).toHaveLength(before + 1);
  });
  return withoutVersion(server.updates.at(-1) ?? {});
}

/** "Save" sends nothing, and the focus goes to `field`. */
export async function expectStopped(
  user: UserEvent,
  server: BlueprintsServer,
  field: () => HTMLElement,
): Promise<void> {
  await user.click(button(TEXTS.save));
  await waitFor(() => {
    expect(field()).toHaveFocus();
  });
  expect(server.updates).toEqual([]);
}
