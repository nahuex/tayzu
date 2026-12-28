/**
 * The table page of a blueprint with a layout and saved views (047 design D4, D5, D8): a
 * stateful fake API over `createCatalogServer`, the texts the tests pin, and what the
 * layout and the view tests share to read and drive the page.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CatalogContractClient } from '@tayzu/catalog/contract';
import { expect } from 'vitest';

import {
  blueprintFixture,
  createCatalogServer,
  entityFixture,
  renderCatalogApp,
} from './catalog-app.js';

export type LayoutAnswer = Awaited<ReturnType<CatalogContractClient['layouts']['get']>>;
export type Layout = NonNullable<LayoutAnswer['layout']>;
export type SavedView = Awaited<ReturnType<CatalogContractClient['views']['get']>>;
type Client = CatalogContractClient['scorecards'];
export type ListedScorecard = Awaited<ReturnType<Client['list']>>['items'][number];
export type EntityLevels = Awaited<ReturnType<Client['levels']>>['items'][number];
export type User = ReturnType<typeof userEvent.setup>;

// ---------------------------------------------------------------------------
// Texts

/** The English text of every new `catalog` key. The names below are the tests' queries. */
export const TEXT = {
  'table.columnMenu.open': 'Columns',
  'table.columnMenu.moveUp': 'Move {{column}} up',
  'table.columnMenu.moveDown': 'Move {{column}} down',
  'table.columnMenu.moved': '{{column}}, position {{position}} of {{total}}',
  'table.columnMenu.discard': 'Discard changes',
  'table.layout.save': 'Save for everyone',
  'table.layout.loadNewVersion': 'Load the new version',
  'table.layout.reset.open': 'Reset layout',
  'table.layout.reset.title': 'Reset the layout?',
  'table.layout.reset.confirm': 'Reset',
  'table.layout.error.conflict':
    'Someone else changed this layout. Your changes are still here, but they are not saved.',
  'table.layout.error.forbidden': 'You do not have permission to change this layout.',
  'table.layout.error.server': 'The layout could not be saved. Try again later.',
  'table.notice.layoutUnavailable':
    'The layout could not be loaded. The table shows the columns in their default order.',
  'table.notice.viewsUnavailable': 'The saved views could not be loaded.',
  'table.notice.viewNotFound': 'This view does not exist.',
  'table.views.label': 'View',
  'table.views.default': 'Default',
  'table.views.mine': 'My views',
  'table.views.shared': 'Shared views',
  'table.views.active': 'View: {{name}}',
  'table.views.name': 'Name',
  'table.views.save.open': 'Save as new view',
  'table.views.save.shared': 'Share with everyone',
  'table.views.save.confirm': 'Save',
  'table.views.update': 'Update view',
  'table.views.rename.open': 'Rename view',
  'table.views.rename.confirm': 'Save',
  'table.views.share.open': 'Share a copy',
  'table.views.share.confirm': 'Share',
  'table.views.delete.open': 'Delete view',
  'table.views.delete.title': 'Delete this view?',
  'table.views.delete.confirm': 'Delete',
  'table.views.error.limit': 'You have the maximum number of views. Delete one and try again.',
  'table.views.error.nameTaken': 'A view with this name already exists.',
  'table.views.error.invalidName': 'Enter a name of 1 to 80 characters.',
  'table.views.error.conflict':
    'Someone else changed this view. Your changes are still here, but they are not saved.',
  'table.views.error.forbidden': 'You do not have permission to change this view.',
  'table.views.error.server': 'The view could not be saved. Try again later.',
} as const;

// ---------------------------------------------------------------------------
// Data

/** In every error's `message` and issue: it must never be shown (003 D4, D15). */
export const SERVER_TEXT = 'Internal detail: catalog_saved_view on 10.0.0.7';

/** The columns of `service` in the authored order. */
export const AUTHORED = ['Identifier', 'Title', 'Tier', 'Language', 'URL', 'Updated'] as const;

const TIME = '2026-11-01T10:00:00.000Z';
const text = (title: string) => ({ type: 'string', title: { en: title } });

const CATALOG = {
  blueprints: [
    blueprintFixture('service', 'Service', {
      properties: {
        tier: { ...text('Tier'), enum: ['critical', 'high', 'low'] },
        language: text('Language'),
        url: text('URL'),
      },
    }),
    blueprintFixture('deployment', 'Deployment', { properties: { stage: text('Stage') } }),
  ],
  entities: [
    entityFixture('service', 'api', 'Payments API'),
    entityFixture('service', 'worker', 'Payments worker'),
    entityFixture('deployment', 'api-1', 'API 1'),
  ],
};

/** Stored columns: the ids in order, a hidden one with a leading `-`. */
export function columns(...ids: readonly string[]): { id: string; hidden: boolean }[] {
  return ids.map((id) =>
    id.startsWith('-') ? { id: id.slice(1), hidden: true } : { id, hidden: false },
  );
}

/** `tier` first and `url` hidden, by title descending. */
export const LAYOUT: Layout = {
  table: {
    columns: columns(
      'property:tier',
      'identifier',
      'title',
      'property:language',
      '-property:url',
      'updatedAt',
    ),
    sort: { field: 'title', order: 'desc' },
  },
  details: {
    properties: columns('property:url', '-property:tier', 'property:language'),
    hideEmpty: true,
  },
};
export const LAYOUT_HEADERS = ['Tier', 'Identifier', 'Title', 'Language', 'Updated'];

/** The newest first, with `language` and with neither `tier` nor `url`. */
export const VIEW_CONFIG: SavedView['config'] = {
  formatVersion: 1,
  columns: columns(
    'identifier',
    'updatedAt',
    'title',
    'property:language',
    '-property:tier',
    '-property:url',
  ),
  sort: { field: 'updatedAt', order: 'desc' },
  pageSize: 25,
};
export const VIEW_HEADERS = ['Identifier', 'Updated', 'Title', 'Language'];

export const MINE_ID = '1b8f7c1e-3d52-4a6b-9c1d-2e3f4a5b6c71';
export const SHARED_ID = '2b8f7c1e-3d52-4a6b-9c1d-2e3f4a5b6c72';
export const FOREIGN_ID = '3b8f7c1e-3d52-4a6b-9c1d-2e3f4a5b6c73';
export const OTHER_BLUEPRINT_ID = '4b8f7c1e-3d52-4a6b-9c1d-2e3f4a5b6c74';
export const CREATED_ID = '5b8f7c1e-3d52-4a6b-9c1d-2e3f4a5b6c75';

export function savedView(id: string, name: string, extra: Partial<SavedView> = {}): SavedView {
  return {
    id,
    blueprint: 'service',
    visibility: 'personal',
    name,
    config: VIEW_CONFIG,
    version: 4,
    createdAt: TIME,
    updatedAt: TIME,
    canUpdate: true,
    ...extra,
  };
}

function scorecard(
  identifier: string,
  title: string,
  ...levels: ListedScorecard['levels']
): ListedScorecard {
  const written = { ruleCount: 1, version: 1, updatedAt: TIME };
  return { blueprint: 'service', identifier, title, levels, ...written };
}

/** The scorecards of `service` in the order of the API, which is not the one of their titles. */
export const SCORECARDS: readonly ListedScorecard[] = [
  scorecard(
    'readiness',
    'Production readiness',
    { title: 'Basic', color: 'paleBlue' },
    { title: 'Bronze', color: 'bronze' },
    { title: 'Gold', color: 'gold' },
  ),
  scorecard(
    'docs',
    'Documentation',
    { title: 'Poor', color: 'red' },
    { title: 'Good', color: 'green' },
  ),
];

/** Both have a level in `readiness`; `worker` has none in `docs`. */
export const LEVELS: readonly EntityLevels[] = [
  {
    entity: 'api',
    levels: [
      { scorecard: 'readiness', level: 'Gold' },
      { scorecard: 'docs', level: 'Poor' },
    ],
  },
  {
    entity: 'worker',
    levels: [
      { scorecard: 'readiness', level: 'Basic' },
      { scorecard: 'docs', level: null },
    ],
  },
];

// ---------------------------------------------------------------------------
// The fake API

export type Operation =
  | 'entities.list'
  | 'entities.query'
  | 'layouts.get'
  | 'layouts.set'
  | 'layouts.reset'
  | 'views.list'
  | 'views.create'
  | 'views.get'
  | 'views.update'
  | 'views.delete'
  | 'scorecards.list'
  | 'scorecards.levels';

export interface Call {
  readonly operation: Operation;
  /** The blueprint, or the view's id. Empty for `scorecards.list`, which has it in `search`. */
  readonly target: string;
  readonly search: Readonly<Record<string, string>>;
  readonly body: unknown;
}

const OPERATIONS: Readonly<Partial<Record<string, Operation>>> = {
  'GET entities': 'entities.list',
  'POST entities/search': 'entities.query',
  'GET layout': 'layouts.get',
  'PUT layout': 'layouts.set',
  'DELETE layout': 'layouts.reset',
  'GET views': 'views.list',
  'POST views': 'views.create',
  'GET view': 'views.get',
  'PUT view': 'views.update',
  'DELETE view': 'views.delete',
  'GET scorecards': 'scorecards.list',
  'POST entities/scorecards': 'scorecards.levels',
};

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** An error as the API sends it, with `SERVER_TEXT` wherever free text can be. */
export function apiError(status: number, code: string, path?: string): Response {
  return json(status, {
    defined: false,
    code,
    status,
    message: SERVER_TEXT,
    ...(path === undefined ? {} : { data: { issues: [{ path, message: SERVER_TEXT }] } }),
  });
}

/** A limit that was exceeded, as the API sends it (005 design D5). */
export function limitError(limit: string): Response {
  return json(422, {
    defined: false,
    code: 'CATALOG_LIMIT_EXCEEDED',
    status: 422,
    message: SERVER_TEXT,
    data: { details: { limit } },
  });
}

/** What `jsonb` gives back: the same document, with its keys by length and then by name. */
function storedAsJsonb<T>(document: T): T {
  if (typeof document !== 'object' || document === null) return document;
  if (Array.isArray(document)) return document.map(storedAsJsonb) as T;
  const entries = Object.entries(document)
    .sort(([a], [b]) => a.length - b.length || (a < b ? -1 : 1))
    .map(([key, value]) => [key, storedAsJsonb<unknown>(value)]);
  return Object.fromEntries(entries) as T;
}

/**
 * The API of a signed-in member, over the `service` and `deployment` blueprints. Its writes
 * change what the next reads answer. A view that is not the caller's is one this server
 * was not given: it is in no list, and not found by id.
 */
export function createTableServer(
  options: {
    layout?: Partial<LayoutAnswer>;
    views?: readonly SavedView[];
    /** Answers an operation instead of the server; `undefined` keeps its own answer. */
    override?: (operation: Operation, call: Call) => Response | Promise<Response> | undefined;
    /** Every first page has a next one. */
    paged?: boolean;
    /** The identifiers of the entities that a search finds; `api` only without it. */
    matches?: (query: unknown) => readonly string[];
    /** The scorecards of `service`; none without it. */
    scorecards?: readonly ListedScorecard[];
    /** The levels of the entities of `service`; `LEVELS` without it. */
    levels?: readonly EntityLevels[];
  } = {},
) {
  const base = createCatalogServer(CATALOG);
  const calls: Call[] = [];
  let layout: LayoutAnswer = { layout: null, version: null, canUpdate: false, ...options.layout };
  let views = [...(options.views ?? [])];

  const view = (id: string, change: (found: SavedView) => Response): Response => {
    const found = views.find((item) => item.id === id);
    return found === undefined ? apiError(404, 'CATALOG_NOT_FOUND') : change(found);
  };

  const answer = (call: Call, request: Request): Response | Promise<Response> => {
    const { operation, target } = call;
    switch (operation) {
      case 'entities.list': {
        if (options.paged !== true || call.search.cursor !== undefined) return base.fetch(request);
        const items = CATALOG.entities.filter((item) => item.blueprint === target);
        return json(200, { items, cursor: 'second-page' });
      }
      case 'entities.query': {
        const { query, cursor } = call.body as { query?: unknown; cursor?: string };
        const found = options.matches?.(query) ?? ['api'];
        const items = CATALOG.entities.filter(
          (item) => item.blueprint === target && found.includes(item.identifier),
        );
        const hasNext = options.paged === true && cursor === undefined;
        return json(200, { items, ...(hasNext ? { cursor: 'second-page' } : {}) });
      }
      case 'layouts.get':
        return json(
          200,
          target === 'service' ? layout : { layout: null, version: null, canUpdate: false },
        );
      case 'layouts.set': {
        const { layout: sent } = call.body as { layout: Partial<Layout> };
        layout = {
          ...layout,
          layout: {
            table: { columns: sent.table?.columns ?? [], sort: sent.table?.sort },
            details: {
              properties: sent.details?.properties ?? [],
              hideEmpty: sent.details?.hideEmpty ?? false,
            },
          },
          version: (layout.version ?? 0) + 1,
        };
        return json(200, layout);
      }
      case 'layouts.reset':
        layout = { ...layout, layout: null, version: null };
        return new Response(null, { status: 204 });
      case 'views.list':
        return json(200, { items: views.filter((item) => item.blueprint === target) });
      case 'views.get':
        return view(target, (found) => json(200, found));
      case 'views.create': {
        const input = call.body as Pick<SavedView, 'name' | 'visibility' | 'config'>;
        const config = storedAsJsonb(input.config);
        const created = savedView(CREATED_ID, input.name, { ...input, config, version: 1 });
        views = [...views, created];
        return json(200, created);
      }
      case 'views.update':
        return view(target, (found) => {
          const { name, config } = call.body as Pick<SavedView, 'name' | 'config'>;
          const version = found.version + 1;
          const updated = { ...found, name, config: storedAsJsonb(config), version };
          views = views.map((item) => (item.id === target ? updated : item));
          return json(200, updated);
        });
      case 'views.delete':
        return view(target, () => {
          views = views.filter((item) => item.id !== target);
          return new Response(null, { status: 204 });
        });
      case 'scorecards.list': {
        const items = call.search['blueprint'] === 'service' ? (options.scorecards ?? []) : [];
        return json(200, { items, canCreate: false });
      }
      case 'scorecards.levels': {
        const { entities } = call.body as { entities: readonly string[] };
        const known = options.levels ?? LEVELS;
        return json(200, { items: known.filter(({ entity }) => entities.includes(entity)) });
      }
    }
  };

  const fetch = async (input: Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const { pathname, searchParams } = new URL(request.url);
    const onBlueprint =
      /^\/v1\/blueprints\/([^/]+)\/(entities|entities\/search|entities\/scorecards|layout|views)$/.exec(
        pathname,
      );
    const onView = /^\/v1\/views\/([^/]+)$/.exec(pathname);
    const path = pathname === '/v1/scorecards' ? 'scorecards' : (onBlueprint?.[2] ?? '');
    const operation = OPERATIONS[`${request.method} ${onView ? 'view' : path}`];
    if (operation === undefined) return base.fetch(request);
    const body = await request.clone().text();
    const call: Call = {
      operation,
      target: decodeURIComponent(onView?.[1] ?? onBlueprint?.[1] ?? ''),
      search: Object.fromEntries(searchParams),
      body: body === '' ? undefined : (JSON.parse(body) as unknown),
    };
    calls.push(call);
    return options.override?.(operation, call) ?? answer(call, request);
  };

  return {
    fetch,
    calls: (operation: Operation): Call[] => calls.filter((call) => call.operation === operation),
    /** The query of every `entities.list` of `service`, in order. */
    entityQueries: (): Call['search'][] =>
      calls
        .filter((call) => call.operation === 'entities.list' && call.target === 'service')
        .map((call) => call.search),
    /** The body of every `entities.query` of `service`, in order. */
    searches: (): unknown[] =>
      calls
        .filter((call) => call.operation === 'entities.query' && call.target === 'service')
        .map((call) => call.body),
    writes: (): Call[] =>
      calls.filter((call) => !/\.(get|list|query|levels)$/.test(call.operation)),
    /** Another person saves the layout. */
    changeLayout: (next: Layout): void => {
      layout = { ...layout, layout: next, version: (layout.version ?? 0) + 1 };
    },
  };
}

export type TableServer = ReturnType<typeof createTableServer>;

// ---------------------------------------------------------------------------
// Reading and driving the page

/** Longer than the query client's one retry of a 5xx. */
export const WAIT = { timeout: 4000 };

/** Opens the table, and waits for the entity `row`. */
export async function openTable(path: string, server: Pick<TableServer, 'fetch'>, row = 'worker') {
  const user = userEvent.setup();
  const { history } = await renderCatalogApp(path, server);
  await screen.findByRole('table', { name: 'Service' }, WAIT);
  await screen.findByRole('link', { name: row }, WAIT);
  return {
    user,
    history,
    urlSearch: (): Record<string, string> =>
      Object.fromEntries(new URLSearchParams(history.location.search)),
  };
}

/** The column headers in order, also while an open panel or dialog hides the page. */
export function headers(table = 'Service'): string[] {
  return within(screen.getByRole('table', { name: table, hidden: true }))
    .getAllByRole('columnheader', { hidden: true })
    .map((header) => header.textContent.trim());
}

export async function expectHeaders(expected: readonly string[], table?: string): Promise<void> {
  await waitFor(() => {
    expect(headers(table)).toEqual(expected);
  }, WAIT);
}

export function button(name: string): HTMLElement {
  return screen.getByRole('button', { name });
}

/** Whether a control can be used now: a missing one and a disabled one are alike. */
export function isOffered(name: string): boolean {
  return screen
    .queryAllByRole('button', { name })
    .some((control) => !control.matches(':disabled, [aria-disabled="true"]'));
}

/** Opens the column panel. */
export async function openColumns(user: User): Promise<HTMLElement> {
  await user.click(button(TEXT['table.columnMenu.open']));
  return screen.findByRole('dialog', { name: TEXT['table.columnMenu.open'] });
}

/** Shows or hides a column in the panel, and closes it. */
export async function toggleColumn(user: User, column: string): Promise<void> {
  const panel = await openColumns(user);
  await user.click(within(panel).getByRole('checkbox', { name: column }));
  await user.keyboard('{Escape}');
}

/** A polite live region says `message`. */
export async function expectAnnounced(message: string): Promise<void> {
  await waitFor(() => {
    expect(
      screen.queryAllByRole('status').some((region) => region.textContent.includes(message)),
      `a status with "${message}"`,
    ).toBe(true);
  }, WAIT);
}

/** An alert says `message`, and nothing of the server's text is on the page. */
export async function expectAlert(message: string): Promise<void> {
  await waitFor(() => {
    expect(
      screen.queryAllByRole('alert').some((alert) => alert.textContent.includes(message)),
      `an alert with "${message}"`,
    ).toBe(true);
  }, WAIT);
  expect(document.body.textContent).not.toContain(SERVER_TEXT);
}

/** Lets pending effects and requests run before something is said not to happen. */
export async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50));
}
