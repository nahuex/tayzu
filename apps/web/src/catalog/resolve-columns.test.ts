/**
 * The resolution of view, layout and blueprint into the table (047 task 11.1, design D8;
 * spec "The catalog pages follow the layout and the active view").
 *
 * Spec: "The table MUST show the columns, the order and the sort of the active saved view,
 * else of the blueprint's layout, else every column in the authored order."
 * D8: "**Precedence**: the URL's sort and page size, then the view, then the layout, then
 * the defaults of `003`. [...] An absent sort, order or page size now means "from the view
 * or the layout", and one the user chose stays in the URL even when it equals a default."
 * "One pure function resolves view, layout and blueprint into the list of columns [...]
 * and it is where stale ids are handled in the browser."
 *
 * Assumed API of `./resolve-columns.js`:
 *
 * ```ts
 * export function resolveColumns(input: {
 *   readonly blueprint: Pick<Blueprint, 'schema' | 'relations'>;
 *   readonly layout: LayoutAnswer | undefined; // `layouts.get`; its `layout` may be null
 *   readonly view: SavedView | undefined; // `views.get`, or an item of `views.list`
 *   readonly search: { readonly sort?: string | undefined;
 *     readonly order?: 'asc' | 'desc' | undefined; readonly pageSize?: number | undefined };
 * }): {
 *   columns: { id: string; hidden: boolean }[]; // hidden ones included, in order
 *   sort: 'identifier' | 'title' | 'updatedAt';
 *   order: 'asc' | 'desc';
 *   pageSize: number;
 * };
 * ```
 *
 * Decisions this test pins:
 *
 * - A URL with a sort and no order means ascending, as in `003`: the order of a view or a
 *   layout belongs to its own sort. A URL with only an order changes the order of that sort.
 * - The sort of a view or a layout is one value: with an unknown field it is ignored with
 *   its order, and the next source decides.
 * - A column may carry more than `id` and `hidden`; only those two are checked.
 */
import type { CatalogContractClient } from '@tayzu/catalog/contract';
import { describe, expect, it } from 'vitest';

import { COMPUTED, COMPUTED_IDS } from '../__fixtures__/computed-server.js';

import { resolveColumns } from './resolve-columns.js';

type Client = CatalogContractClient;
type Blueprint = Awaited<ReturnType<Client['blueprints']['get']>>;
type LayoutAnswer = Awaited<ReturnType<Client['layouts']['get']>>;
type SavedView = Awaited<ReturnType<Client['views']['get']>>;
type Table = NonNullable<LayoutAnswer['layout']>['table'];
type Item = Table['columns'][number];
type Input = Parameters<typeof resolveColumns>[0];

const BLUEPRINT: Pick<Blueprint, 'schema' | 'relations'> = {
  schema: {
    properties: {
      url: { type: 'string', title: { en: 'URL' } },
      tier: { type: 'string', title: { en: 'Tier' } },
      language: { type: 'string', title: { en: 'Language' } },
    },
    required: [],
  },
  relations: {
    // The same key as a property: the two columns are different.
    tier: { title: { en: 'Tier team' }, target: '_team', many: false, required: false },
  },
};

const AUTHORED = [
  'identifier',
  'title',
  'property:url',
  'property:tier',
  'property:language',
  'relation:tier',
  'updatedAt',
];

/** `-id` is a hidden item. */
function items(...ids: string[]): Item[] {
  return ids.map((id) =>
    id.startsWith('-') ? { id: id.slice(1), hidden: true } : { id, hidden: false },
  );
}

function layout(table: Table): LayoutAnswer {
  return {
    layout: { table, details: { properties: [], hideEmpty: false } },
    version: 1,
    canUpdate: false,
  };
}

function view(config: Omit<SavedView['config'], 'formatVersion'>): SavedView {
  return {
    id: '0190a000-0000-7000-8000-000000000001',
    blueprint: 'service',
    visibility: 'shared',
    name: 'Mine',
    config: { formatVersion: 1, ...config },
    version: 1,
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-01T10:00:00.000Z',
    canUpdate: false,
  };
}

function resolve(input: Partial<Input> = {}) {
  return resolveColumns({
    blueprint: BLUEPRINT,
    layout: undefined,
    view: undefined,
    search: {},
    ...input,
  });
}

/** The columns as `items` writes them: `-id` for a hidden one. */
function columnsOf(input: Partial<Input>): string[] {
  return resolve(input).columns.map(({ id, hidden }) => (hidden ? `-${id}` : id));
}

/** The sort, order and page size. */
function pagingOf(input: Partial<Input>) {
  const { sort, order, pageSize } = resolve(input);
  return { sort, order, pageSize };
}

const LAYOUT_COLUMNS = items(
  'property:tier',
  'identifier',
  'title',
  '-property:url',
  'property:language',
  'relation:tier',
  'updatedAt',
);
const VIEW_COLUMNS = items(
  'updatedAt',
  'identifier',
  '-title',
  'relation:tier',
  '-property:tier',
  'property:url',
  'property:language',
);

const LAYOUT = layout({ columns: LAYOUT_COLUMNS, sort: { field: 'title', order: 'desc' } });
const VIEW = view({
  columns: VIEW_COLUMNS,
  sort: { field: 'updatedAt', order: 'desc' },
  pageSize: 100,
});

describe('resolveColumns: the columns', () => {
  it.each([
    ['no layout answer', undefined],
    ['a blueprint with no layout', { layout: null, version: null, canUpdate: false }],
  ])('shows every column in the authored order with %s', (_label, answer) => {
    expect(columnsOf({ layout: answer })).toEqual(AUTHORED);
  });

  it('follows the layout with no view', () => {
    expect(resolve({ layout: LAYOUT }).columns).toMatchObject(LAYOUT_COLUMNS);
    expect(columnsOf({ layout: LAYOUT })).toHaveLength(LAYOUT_COLUMNS.length);
  });

  it('follows the view over the layout', () => {
    expect(resolve({ layout: LAYOUT, view: VIEW }).columns).toMatchObject(VIEW_COLUMNS);
  });

  it('follows the layout for a view with no columns of its own', () => {
    const sortOnly = view({ sort: { field: 'updatedAt', order: 'desc' } });
    expect(resolve({ layout: LAYOUT, view: sortOnly }).columns).toMatchObject(LAYOUT_COLUMNS);
    expect(columnsOf({ view: sortOnly })).toEqual(AUTHORED);
  });
});

describe.each([
  ['a layout', (columns: Item[]): Partial<Input> => ({ layout: layout({ columns }) })],
  ['a view', (columns: Item[]): Partial<Input> => ({ layout: LAYOUT, view: view({ columns }) })],
])('resolveColumns: stale ids of %s', (_source, stored) => {
  it('leaves out the ids the blueprint does not have', () => {
    const columns = items(
      'property:gone',
      'property:tier',
      'relation:url',
      'property:constructor',
      'relation:toString',
      'status:tier',
      '__proto__',
      'tier',
      '',
      'identifier',
      'title',
      'property:url',
      'property:language',
      'relation:tier',
      'updatedAt',
    );
    expect(columnsOf(stored(columns))).toEqual([
      'property:tier',
      'identifier',
      'title',
      'property:url',
      'property:language',
      'relation:tier',
      'updatedAt',
    ]);
  });

  it('puts the new columns last, shown, in the authored order', () => {
    expect(columnsOf(stored(items('updatedAt', '-property:tier', 'identifier', '-title')))).toEqual(
      [
        'updatedAt',
        '-property:tier',
        'identifier',
        '-title',
        'property:url',
        'property:language',
        'relation:tier',
      ],
    );
  });

  it('never hides the identifier, and keeps its place', () => {
    const columns = columnsOf(stored(items('title', '-identifier', '-updatedAt')));
    expect(columns.slice(0, 3)).toEqual(['title', 'identifier', '-updatedAt']);
  });

  it('keeps the first of a repeated id', () => {
    const columns = columnsOf(stored(items('-property:url', 'identifier', 'property:url')));
    expect(columns.slice(0, 2)).toEqual(['-property:url', 'identifier']);
    expect(columns.filter((id) => id.endsWith('property:url'))).toHaveLength(1);
  });
});

// 011 design D6: "a column for each one, hidden until somebody shows it".
describe('resolveColumns: the properties that Tayzu works out', () => {
  const blueprint = { ...BLUEPRINT, ...COMPUTED };
  const hiddenIds = COMPUTED_IDS.map((id) => `-${id}`);

  it('hides them in their authored place when nothing is stored', () => {
    expect(columnsOf({ blueprint })).toEqual([
      ...AUTHORED.filter((id) => id !== 'updatedAt'),
      ...hiddenIds,
      'updatedAt',
    ]);
  });

  it('hides the ones that the stored list does not name, and shows a written property', () => {
    const stored = items('identifier', 'computed:deploys', '-computed:risk', 'computed:gone');
    const expected = [
      ...['identifier', 'computed:deploys', '-computed:risk', 'title', 'property:url'],
      ...['property:tier', 'property:language', 'relation:tier', '-computed:contacts'],
      ...['-computed:runbook', '-computed:reviewed', 'updatedAt'],
    ];
    expect(columnsOf({ blueprint, layout: layout({ columns: stored }) })).toEqual(expected);
    expect(columnsOf({ blueprint, layout: LAYOUT, view: view({ columns: stored }) })).toEqual(
      expected,
    );
  });
});

describe('resolveColumns: sort, order and page size', () => {
  it('uses the defaults of 003 with nothing else', () => {
    expect(pagingOf({})).toEqual({ sort: 'identifier', order: 'asc', pageSize: 50 });
  });

  it('uses the layout over the defaults', () => {
    expect(pagingOf({ layout: LAYOUT })).toEqual({ sort: 'title', order: 'desc', pageSize: 50 });
  });

  it('uses the view over the layout', () => {
    expect(pagingOf({ layout: LAYOUT, view: VIEW })).toEqual({
      sort: 'updatedAt',
      order: 'desc',
      pageSize: 100,
    });
  });

  it('uses the layout for what the view does not say', () => {
    expect(pagingOf({ layout: LAYOUT, view: view({ pageSize: 25 }) })).toEqual({
      sort: 'title',
      order: 'desc',
      pageSize: 25,
    });
  });

  it('uses the URL over the view, also when it equals a default', () => {
    const search = { sort: 'identifier', order: 'asc', pageSize: 50 } as const;
    expect(pagingOf({ layout: LAYOUT, view: VIEW, search })).toEqual(search);
  });

  it('resolves the URL value by value; a sort with no order is ascending', () => {
    const sources = { layout: LAYOUT, view: VIEW };
    expect(pagingOf({ ...sources, search: { pageSize: 25 } })).toEqual({
      sort: 'updatedAt',
      order: 'desc',
      pageSize: 25,
    });
    expect(pagingOf({ ...sources, search: { order: 'asc' } })).toEqual({
      sort: 'updatedAt',
      order: 'asc',
      pageSize: 100,
    });
    expect(pagingOf({ ...sources, search: { sort: 'title' } })).toEqual({
      sort: 'title',
      order: 'asc',
      pageSize: 100,
    });
  });

  it('keeps the meaning of a link while the blueprint has no layout', () => {
    expect(pagingOf({ search: { sort: 'updatedAt' } })).toEqual({
      sort: 'updatedAt',
      order: 'asc',
      pageSize: 50,
    });
  });

  it.each(['property:tier', 'createdAt', 'constructor', '__proto__', ''])(
    'ignores a sort on the unknown field "%s"',
    (field) => {
      const unknown = { field, order: 'desc' } as const;
      const stale = view({ sort: unknown });
      expect(pagingOf({ layout: LAYOUT, view: stale })).toMatchObject({
        sort: 'title',
        order: 'desc',
      });
      expect(
        pagingOf({ layout: layout({ columns: [], sort: unknown }), view: stale }),
      ).toMatchObject({ sort: 'identifier', order: 'asc' });
      expect(pagingOf({ view: VIEW, search: { sort: field } })).toMatchObject({
        sort: 'updatedAt',
        order: 'desc',
      });
    },
  );

  it('keeps a stored page size that the app does not offer', () => {
    expect(pagingOf({ view: view({ pageSize: 30 }) }).pageSize).toBe(30);
  });
});

describe('resolveColumns: purity', () => {
  it('changes none of its inputs and answers the same twice', () => {
    const input = { layout: LAYOUT, view: VIEW, search: { pageSize: 25 } };
    const before = structuredClone(input);
    const first = resolve(input);
    expect(resolve(input)).toEqual(first);
    expect(input).toEqual(before);
  });
});
