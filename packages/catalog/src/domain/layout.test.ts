/**
 * Assumed API of `./layout.js` (047 tasks 6.1 and 6.2; design D4):
 *
 * ```ts
 * interface LayoutItem { id: string; hidden: boolean }
 * interface LayoutSort { field: string; order: 'asc' | 'desc' }
 * interface CatalogLayout {
 *   table?: { columns?: LayoutItem[]; sort?: LayoutSort };
 *   details?: { properties?: LayoutItem[]; hideEmpty?: boolean };
 * }
 * interface ResolvedLayout {
 *   table: { columns: LayoutItem[]; sort?: LayoutSort };
 *   details: { properties: LayoutItem[]; hideEmpty: boolean };
 * }
 *
 * function parseLayout(input: unknown): CatalogLayout;
 * function assertLayoutIds(layout: CatalogLayout, blueprint: LayoutBlueprint): void;
 * function resolveLayout(layout: CatalogLayout | undefined, blueprint: LayoutBlueprint): ResolvedLayout;
 * ```
 *
 * `LayoutBlueprint` is the part of `ParsedBlueprintDefinition` the ids need:
 * `schema`, `statusSchema` and `relations`.
 *
 * Ids. The table takes the ids of the web app's `columnsFor`: `identifier`,
 * `title`, `property:<spec property>`, `relation:<relation>`, `updatedAt`. The
 * status schema is not a column source there, so the table refuses it. The
 * details take `property:<spec property>` and `status:<status property>`.
 *
 * Failures: issue paths are JSON Pointers into the layout document. A document
 * above 64 KiB (UTF-8 bytes of its JSON) and a list above 256 items fail with
 * `CATALOG_LIMIT_EXCEEDED` and `details.limit` `layout.maxBytes` or
 * `layout.maxItems`; everything else with `CATALOG_VALIDATION_FAILED`. An
 * unknown key is reported at the object that holds it, so it is never echoed.
 */
import { describe, expect, it } from 'vitest';
import { parseBlueprintDefinition } from './blueprint-definition.js';
import { isCatalogError, type CatalogError } from './errors.js';
import {
  assertLayoutIds,
  knownColumns,
  parseLayout,
  resolveLayout,
  type CatalogLayout,
} from './layout.js';

/** Tenant text that no error may repeat. */
const MARKER = 'tenant-marker-7f3a';

const shown = (id: string) => ({ id, hidden: false });
const hidden = (id: string) => ({ id, hidden: true });

function items(count: number, prefix = 'property:p') {
  return Array.from({ length: count }, (_, index) => shown(`${prefix}${String(index)}`));
}

function catchError(run: () => unknown): CatalogError {
  let thrown: unknown;
  try {
    run();
  } catch (error: unknown) {
    thrown = error;
  }
  if (!isCatalogError(thrown)) {
    throw new Error(`expected a CatalogError, got ${String(thrown)}`);
  }
  const text = JSON.stringify([thrown.message, thrown.issues, thrown.details]);
  expect(text).not.toContain(MARKER);
  return thrown;
}

function expectInvalid(run: () => unknown, path: string): void {
  const error = catchError(run);
  expect(error.code).toBe('CATALOG_VALIDATION_FAILED');
  expect(error.issues?.map((issue) => issue.path)).toContain(path);
}

function expectLimit(run: () => unknown, limit: string): void {
  const error = catchError(run);
  expect(error.code).toBe('CATALOG_LIMIT_EXCEEDED');
  expect(error.details).toMatchObject({ limit });
}

const property = { type: 'string', title: { en: 'Property' } };
const relation = { title: { en: 'Relation' }, target: 'team' };

const service = parseBlueprintDefinition({
  identifier: 'service',
  title: { en: 'Service' },
  schema: { properties: { url: property, tier: property, language: property } },
  statusSchema: { properties: { health: property } },
  relations: { team: relation },
});

const bare = parseBlueprintDefinition({
  identifier: 'bare',
  title: { en: 'Bare' },
  schema: { properties: {} },
});

const ALL_COLUMNS = [
  'identifier',
  'title',
  'property:url',
  'property:tier',
  'property:language',
  'relation:team',
  'updatedAt',
];
const ALL_DETAILS = ['property:url', 'property:tier', 'property:language', 'status:health'];

describe('parseLayout (6.1)', () => {
  it('accepts the document of design D4', () => {
    const layout = {
      table: { columns: [hidden('property:tier')], sort: { field: 'title', order: 'asc' } },
      details: { properties: [shown('property:tier')], hideEmpty: true },
    };

    expect(parseLayout(layout)).toEqual(layout);
  });

  it.each([
    ['an empty document', {}],
    ['empty sections', { table: {}, details: {} }],
    ['empty lists', { table: { columns: [] }, details: { properties: [] } }],
  ])('accepts %s, because every part is optional', (_label, layout) => {
    expect(parseLayout(layout)).toEqual(layout);
  });

  it('accepts `identifier` as a shown column', () => {
    const layout = { table: { columns: [shown('title'), shown('identifier')] } };

    expect(parseLayout(layout)).toEqual(layout);
  });

  it('refuses to hide the column `identifier`', () => {
    expectInvalid(
      () => parseLayout({ table: { columns: [shown('title'), hidden('identifier')] } }),
      '/table/columns/1/hidden',
    );
  });

  it.each<[string, unknown, string]>([
    ['undefined', undefined, ''],
    ['null', null, ''],
    ['a string', MARKER, ''],
    ['a list', [], ''],
    ['a table that is null', { table: null }, '/table'],
    ['a table that is a list', { table: [] }, '/table'],
    ['details that are text', { details: MARKER }, '/details'],
    ['columns that are an object', { table: { columns: {} } }, '/table/columns'],
    ['properties that are text', { details: { properties: MARKER } }, '/details/properties'],
    ['an item that is text', { table: { columns: [MARKER] } }, '/table/columns/0'],
    ['an item that is null', { details: { properties: [null] } }, '/details/properties/0'],
    ['an item with no id', { table: { columns: [{ hidden: false }] } }, '/table/columns/0/id'],
    [
      'an id that is a number',
      { table: { columns: [{ id: 1, hidden: false }] } },
      '/table/columns/0/id',
    ],
    ['an item with no hidden', { table: { columns: [{ id: MARKER }] } }, '/table/columns/0/hidden'],
    [
      'a hidden that is text',
      { details: { properties: [{ id: 'property:tier', hidden: MARKER }] } },
      '/details/properties/0/hidden',
    ],
    ['a sort that is text', { table: { sort: MARKER } }, '/table/sort'],
    ['a sort with no field', { table: { sort: { order: 'asc' } } }, '/table/sort/field'],
    [
      'a sort field that is a number',
      { table: { sort: { field: 1, order: 'asc' } } },
      '/table/sort/field',
    ],
    ['a sort with no order', { table: { sort: { field: 'title' } } }, '/table/sort/order'],
    [
      'an unknown order',
      { table: { sort: { field: 'title', order: MARKER } } },
      '/table/sort/order',
    ],
    ['a hideEmpty that is text', { details: { hideEmpty: MARKER } }, '/details/hideEmpty'],
  ])('refuses %s', (_label, layout, path) => {
    expectInvalid(() => parseLayout(layout), path);
  });

  it.each<[string, unknown, string]>([
    ['the document', { [MARKER]: 1 }, ''],
    ['the table', { table: { [MARKER]: 1 } }, '/table'],
    ['the details', { details: { [MARKER]: 1 } }, '/details'],
    ['the sort', { table: { sort: { field: 'title', order: 'asc', [MARKER]: 1 } } }, '/table/sort'],
    ['an item', { table: { columns: [{ ...shown('title'), [MARKER]: 1 }] } }, '/table/columns/0'],
  ])('refuses an unknown key in %s and does not repeat it', (_label, layout, path) => {
    expectInvalid(() => parseLayout(layout), path);
  });

  it('refuses a duplicate id in either list, at the second one', () => {
    expectInvalid(
      () => parseLayout({ table: { columns: [shown('title'), hidden('title')] } }),
      '/table/columns/1/id',
    );
    expectInvalid(
      () =>
        parseLayout({
          details: { properties: [shown('property:a'), shown('property:b'), shown('property:a')] },
        }),
      '/details/properties/2/id',
    );
  });

  it('accepts the same id once in each list', () => {
    const layout = {
      table: { columns: [shown('property:tier')] },
      details: { properties: [hidden('property:tier')] },
    };

    expect(parseLayout(layout)).toEqual(layout);
  });

  it.each(['__proto__', 'constructor', 'prototype'])(
    'refuses the unsafe key %s at any depth',
    (key) => {
      // `JSON.parse` creates `__proto__` as an own key, as a request body would.
      const unsafe = `{"${key}":{}}`;
      const parse = (json: string) => () => parseLayout(JSON.parse(json));

      expectInvalid(parse(unsafe), `/${key}`);
      expectInvalid(parse(`{"table":${unsafe}}`), `/table/${key}`);
      expectInvalid(
        parse(`{"table":{"columns":[{"id":"title","hidden":false,"${key}":{}}]}}`),
        `/table/columns/0/${key}`,
      );
      expectInvalid(
        parse(`{"details":{"properties":[{"id":${unsafe},"hidden":false}]}}`),
        `/details/properties/0/id/${key}`,
      );
    },
  );

  it('accepts 256 items with the longest ids in each list', () => {
    const longest = Array.from({ length: 256 }, (_, index) =>
      shown(`property:p${String(index).padStart(63, '0')}`),
    );
    const layout = { table: { columns: longest }, details: { properties: longest } };

    expect(parseLayout(layout)).toEqual(layout);
  });

  it('refuses 257 items in either list', () => {
    expectLimit(() => parseLayout({ table: { columns: items(257) } }), 'layout.maxItems');
    expectLimit(() => parseLayout({ details: { properties: items(257) } }), 'layout.maxItems');
  });

  it('refuses a document above 64 KiB, counted in bytes', () => {
    // 40 Ki characters, 80 KiB in UTF-8.
    const id = `property:${'é'.repeat(40 * 1024)}`;

    expectLimit(() => parseLayout({ table: { columns: [shown(id)] } }), 'layout.maxBytes');
  });
});

describe('assertLayoutIds (6.1)', () => {
  it('accepts every id the blueprint has', () => {
    const layout: CatalogLayout = {
      table: { columns: ALL_COLUMNS.map(shown), sort: { field: 'updatedAt', order: 'desc' } },
      details: { properties: ALL_DETAILS.map(hidden), hideEmpty: true },
    };

    expect(() => {
      assertLayoutIds(layout, service);
    }).not.toThrow();
  });

  it('accepts a layout that names only some ids, or none', () => {
    expect(() => {
      assertLayoutIds({ table: { columns: [hidden('property:url')] } }, service);
      assertLayoutIds({}, service);
      assertLayoutIds({}, bare);
    }).not.toThrow();
  });

  it.each([
    ['a property the blueprint does not have', `property:${MARKER}`],
    ['a relation the blueprint does not have', `relation:${MARKER}`],
    ['a name with no prefix', 'tier'],
    ['an unknown prefix', 'spec:tier'],
    ['a prefix with no name', 'property:'],
    ['another case', 'Property:tier'],
    ['a relation named as a property', 'property:team'],
    ['a property named as a relation', 'relation:tier'],
    ['a status property named as a property', 'property:health'],
    ['a status property, which the table does not offer', 'status:health'],
    ['a fixed field the table does not offer', 'createdAt'],
    ['a name every object inherits', 'property:toString'],
    ['the name of the prototype', 'relation:__proto__'],
    ['an empty id', ''],
  ])('refuses as a column %s', (_label, id) => {
    expectInvalid(() => {
      assertLayoutIds({ table: { columns: [shown('title'), shown(id)] } }, service);
    }, '/table/columns/1/id');
  });

  it.each([
    ['a property the blueprint does not have', `property:${MARKER}`],
    ['a status property the blueprint does not have', `status:${MARKER}`],
    ['a status property named as a property', 'property:health'],
    ['a property named as a status property', 'status:tier'],
    ['a relation, which is not a property', 'relation:team'],
    ['a fixed field', 'title'],
    ['a name every object inherits', 'status:toString'],
  ])('refuses in the details %s', (_label, id) => {
    expectInvalid(() => {
      assertLayoutIds({ details: { properties: [shown('property:tier'), shown(id)] } }, service);
    }, '/details/properties/1/id');
  });

  it('refuses a status property when the blueprint has no status schema', () => {
    expectInvalid(() => {
      assertLayoutIds({ details: { properties: [shown('status:health')] } }, bare);
    }, '/details/properties/0/id');
  });

  it.each(['identifier', 'title', 'updatedAt'])('accepts a sort by %s', (field) => {
    expect(() => {
      assertLayoutIds({ table: { sort: { field, order: 'asc' } } }, service);
    }).not.toThrow();
  });

  it.each(['property:tier', 'tier', 'relation:team', 'createdAt', 'toString', '', MARKER])(
    'refuses a sort by "%s", which the entity list cannot sort by',
    (field) => {
      expectInvalid(() => {
        assertLayoutIds({ table: { sort: { field, order: 'asc' } } }, service);
      }, '/table/sort/field');
    },
  );
});

describe('resolveLayout (6.2)', () => {
  it('shows everything in the default order when there is no layout', () => {
    expect(resolveLayout(undefined, service)).toEqual({
      table: { columns: ALL_COLUMNS.map(shown) },
      details: { properties: ALL_DETAILS.map(shown), hideEmpty: false },
    });
  });

  it('keeps the order, the hidden items, the sort and hideEmpty of a complete layout', () => {
    const columns = [...ALL_COLUMNS]
      .reverse()
      .map((id) => ({ id, hidden: id === 'property:url' || id === 'relation:team' }));
    const properties = [...ALL_DETAILS]
      .reverse()
      .map((id) => ({ id, hidden: id === 'status:health' }));
    const layout: CatalogLayout = {
      table: { columns, sort: { field: 'updatedAt', order: 'desc' } },
      details: { properties, hideEmpty: true },
    };

    expect(resolveLayout(layout, service)).toEqual(layout);
  });

  it('"A property removed from the blueprint": it is left out, and an unknown one comes last and is shown', () => {
    const layout: CatalogLayout = {
      table: {
        columns: [
          shown('property:tier'),
          shown('property:removed'),
          hidden('property:url'),
          hidden('relation:removed'),
          shown('identifier'),
        ],
      },
      details: {
        properties: [
          hidden('status:health'),
          shown('status:removed'),
          shown('property:removed'),
          hidden('property:tier'),
        ],
      },
    };

    const resolved = resolveLayout(layout, service);

    expect(resolved.table.columns).toEqual([
      shown('property:tier'),
      hidden('property:url'),
      shown('identifier'),
      // Not in the layout: last, shown, in the default order.
      shown('title'),
      shown('property:language'),
      shown('relation:team'),
      shown('updatedAt'),
    ]);
    expect(resolved.details.properties).toEqual([
      hidden('status:health'),
      hidden('property:tier'),
      shown('property:url'),
      shown('property:language'),
    ]);
  });

  it('leaves out every property of a blueprint that has none left', () => {
    const layout: CatalogLayout = {
      table: { columns: ALL_COLUMNS.map(shown) },
      details: { properties: ALL_DETAILS.map(shown) },
    };

    const resolved = resolveLayout(layout, bare);

    expect(resolved.table.columns).toEqual(['identifier', 'title', 'updatedAt'].map(shown));
    expect(resolved.details.properties).toEqual([]);
  });

  it('leaves out an id that only names something every object inherits', () => {
    const layout: CatalogLayout = {
      table: { columns: [shown('property:toString'), shown('relation:constructor')] },
      details: { properties: [shown('status:toString')] },
    };

    expect(resolveLayout(layout, service)).toEqual(resolveLayout(undefined, service));
  });

  it('drops a sort on a missing field and keeps the columns', () => {
    const resolved = resolveLayout(
      {
        table: {
          columns: [hidden('property:url')],
          sort: { field: 'property:removed', order: 'desc' },
        },
      },
      service,
    );

    expect(resolved.table.sort).toBeUndefined();
    expect(resolved.table.columns[0]).toEqual(hidden('property:url'));
  });

  it('shows `identifier` even when a stored layout hides it', () => {
    const resolved = resolveLayout({ table: { columns: [hidden('identifier')] } }, service);

    expect(resolved.table.columns[0]).toEqual(shown('identifier'));
  });

  it('keeps the first of two items with the same id', () => {
    const resolved = resolveLayout(
      { table: { columns: [hidden('title'), shown('property:url'), shown('title')] } },
      service,
    );

    expect(resolved.table.columns.slice(0, 2)).toEqual([hidden('title'), shown('property:url')]);
    expect(resolved.table.columns.filter(({ id }) => id === 'title')).toHaveLength(1);
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['text', 'layout'],
    ['a list', []],
    ['null sections', { table: null, details: null }],
    ['lists of another type', { table: { columns: 'x' }, details: { properties: {} } }],
    ['malformed items', { table: { columns: [null, 1, {}, { id: 1, hidden: true }] } }],
    ['a malformed sort', { table: { sort: 'title' } }],
    ['a sort with an unknown order', { table: { sort: { field: 'title', order: 'up' } } }],
    ['a malformed hideEmpty', { details: { hideEmpty: 'yes' } }],
  ])('never throws for a stored layout: %s counts as absent', (_label, stored) => {
    expect(resolveLayout(stored as CatalogLayout, service)).toEqual(
      resolveLayout(undefined, service),
    );
  });

  it('does not change the stored layout', () => {
    const layout: CatalogLayout = {
      table: { columns: [hidden('property:removed'), hidden('identifier')] },
      details: { properties: [hidden('status:removed')] },
    };
    const before = structuredClone(layout);

    resolveLayout(layout, service);

    expect(layout).toEqual(before);
  });
});

/** The columns of the levels (012 design D8). Which scorecards exist is for the app to know. */
describe('the columns of the scorecards (012 5.4)', () => {
  it('accepts one in the table, and gives it back at its place without adding any', () => {
    const columns = [
      shown('scorecard:a.b:c@d'),
      ...ALL_COLUMNS.map(shown),
      hidden('scorecard:old'),
    ];

    expect(() => {
      assertLayoutIds({ table: { columns } }, service);
    }).not.toThrow();
    expect(resolveLayout({ table: { columns } }, service).table.columns).toEqual(columns);
    expect(knownColumns([hidden('scorecard:old')], service)).toEqual([hidden('scorecard:old')]);
  });

  it.each(['scorecard:', 'scorecard:-a', 'scorecard:a b', `scorecard:${'a'.repeat(101)}`])(
    'refuses %s, which no scorecard can be named, and leaves it out of what was stored',
    (id) => {
      expectInvalid(() => {
        assertLayoutIds({ table: { columns: [shown(id)] } }, service);
      }, '/table/columns/0/id');
      expect(knownColumns([shown(id)], service)).toEqual([]);
    },
  );

  it('refuses one in the details, and leaves it out of the stored ones', () => {
    const details = { properties: [shown('scorecard:ready')] };

    expectInvalid(() => {
      assertLayoutIds({ details }, service);
    }, '/details/properties/0/id');
    expect(resolveLayout({ details }, service).details.properties).toEqual(ALL_DETAILS.map(shown));
  });
});
