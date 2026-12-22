/**
 * The columns, sort and page size of a blueprint's table (047 design D8).
 *
 * Each value comes from the first source that has it: the URL (sort and page size only),
 * the active view, the blueprint's layout, then the defaults of `003`.
 *
 * A view or a layout may be older than the blueprint, so stale ids are handled here: an id
 * the blueprint does not have is left out, a repeated one counts once, and a column that
 * the stored list does not name comes last, shown, in the authored order. The identifier
 * is the link to the entity, so it is never hidden.
 */
import type { CatalogContractClient } from '@tayzu/catalog/contract';

import { SORT_FIELDS, TABLE_SEARCH_DEFAULTS, type TableSearch } from '../app/search-params.js';

type Blueprint = Awaited<ReturnType<CatalogContractClient['blueprints']['get']>>;
type LayoutAnswer = Awaited<ReturnType<CatalogContractClient['layouts']['get']>>;
type SavedView = Awaited<ReturnType<CatalogContractClient['views']['get']>>;

type SortField = TableSearch['sort'];
type SortOrder = TableSearch['order'];

interface Sort {
  readonly field: SortField;
  readonly order: SortOrder;
}

export interface ResolvedColumn {
  /** The id of a `CatalogColumn`. */
  readonly id: string;
  readonly hidden: boolean;
}

export interface ResolvedTable {
  /** Every column of the blueprint, hidden ones included, in the order to show. */
  readonly columns: ResolvedColumn[];
  readonly sort: SortField;
  readonly order: SortOrder;
  readonly pageSize: number;
}

const DEFAULT_SORT: Sort = {
  field: TABLE_SEARCH_DEFAULTS.sort,
  order: TABLE_SEARCH_DEFAULTS.order,
};

function isSortField(field: string | undefined): field is SortField {
  return (SORT_FIELDS as readonly (string | undefined)[]).includes(field);
}

/** The ids of `columnsFor`, in the same authored order. */
function authoredIds({ schema, relations }: Pick<Blueprint, 'schema' | 'relations'>): string[] {
  return [
    'identifier',
    'title',
    ...Object.keys(schema.properties).map((key) => `property:${key}`),
    ...Object.keys(relations).map((key) => `relation:${key}`),
    'updatedAt',
  ];
}

function mergeColumns(
  authored: readonly string[],
  stored: readonly ResolvedColumn[],
): ResolvedColumn[] {
  const missing = new Set(authored);
  const columns: ResolvedColumn[] = [];
  for (const { id, hidden } of stored) {
    // `delete` answers false for an unknown id and for one already placed.
    if (missing.delete(id)) columns.push({ id, hidden: hidden && id !== 'identifier' });
  }
  return [...columns, ...Array.from(missing, (id) => ({ id, hidden: false }))];
}

/** The stored sort as one value: with an unknown field, its order is ignored too. */
function knownSort(
  sort: { readonly field: string; readonly order: SortOrder } | undefined,
): Sort | undefined {
  return sort !== undefined && isSortField(sort.field)
    ? { field: sort.field, order: sort.order }
    : undefined;
}

export function resolveColumns(input: {
  readonly blueprint: Pick<Blueprint, 'schema' | 'relations'>;
  readonly layout: LayoutAnswer | undefined;
  readonly view: SavedView | undefined;
  readonly search: {
    readonly sort?: string | undefined;
    readonly order?: SortOrder | undefined;
    readonly pageSize?: number | undefined;
  };
}): ResolvedTable {
  const { blueprint, search } = input;
  const view = input.view?.config;
  const table = input.layout?.layout?.table;

  // The order of a view or a layout belongs to its own sort, so a sort that the URL gives
  // with no order is ascending.
  const sort: Sort = isSortField(search.sort)
    ? { field: search.sort, order: 'asc' }
    : (knownSort(view?.sort) ?? knownSort(table?.sort) ?? DEFAULT_SORT);

  return {
    columns: mergeColumns(authoredIds(blueprint), view?.columns ?? table?.columns ?? []),
    sort: sort.field,
    order: search.order ?? sort.order,
    pageSize: search.pageSize ?? view?.pageSize ?? TABLE_SEARCH_DEFAULTS.pageSize,
  };
}
