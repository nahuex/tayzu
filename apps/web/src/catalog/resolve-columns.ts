/**
 * The columns, sort, page size and filter of a blueprint's table (047 design D8, 005 design D7).
 *
 * Each value comes from the first source that has it: the URL (all but the columns), the
 * active view, the blueprint's layout, then the defaults of `003`.
 *
 * A view or a layout may be older than the blueprint, so stale ids are handled here: an id
 * the blueprint does not have is left out, a repeated one counts once, and a column that
 * the stored list does not name comes last, shown, in the authored order, and hidden when
 * Tayzu works it out. The identifier
 * is the link to the entity, so it is never hidden. A filter is never corrected: without a
 * part of it, the table would show more than was asked for.
 */
import type { CatalogContractClient } from '@tayzu/catalog/contract';
import { hashKey } from '@tanstack/react-query';

import type { LinkFilter } from '../app/filter-hash.js';
import {
  SORT_FIELDS,
  TABLE_SEARCH_DEFAULTS,
  type SortField,
  type SortOrder,
} from '../app/search-params.js';

import { SCORECARD_PREFIX } from './columns.js';
import { COMPUTED_PREFIX, computedIds, type WithComputed } from './computed-properties.js';

type Blueprint = Awaited<ReturnType<CatalogContractClient['blueprints']['get']>>;
export type LayoutAnswer = Awaited<ReturnType<CatalogContractClient['layouts']['get']>>;
export type SavedView = Awaited<ReturnType<CatalogContractClient['views']['get']>>;

interface Sort {
  readonly field: SortField;
  readonly order: SortOrder;
}

/** An item of a stored list that says the order and what is hidden. */
export interface ShownItem {
  readonly id: string;
  readonly hidden: boolean;
}

/** Its id is the one of a `CatalogColumn`. */
export type ResolvedColumn = ShownItem;

/** The filter of the table. One that cannot be read is not the same as none. */
export type ShownFilter = Extract<LinkFilter, { state: 'filter' | 'invalid' }>;

export interface ResolvedPaging {
  readonly sort: SortField;
  readonly order: SortOrder;
  readonly pageSize: number;
  /** Absent for no filter. */
  readonly filter?: ShownFilter | undefined;
}

export interface ResolvedTable extends ResolvedPaging {
  /** Every column of the blueprint, hidden ones included, in the order to show. */
  readonly columns: ResolvedColumn[];
}

/** What the URL, the view and the layout say, whatever the blueprint. */
interface PagingSources {
  readonly layout: LayoutAnswer | undefined;
  readonly view: SavedView | undefined;
  readonly search: {
    readonly sort?: string | undefined;
    readonly order?: SortOrder | undefined;
    readonly pageSize?: number | undefined;
    readonly filter?: LinkFilter | undefined;
  };
}

const DEFAULT_SORT: Sort = {
  field: TABLE_SEARCH_DEFAULTS.sort,
  order: TABLE_SEARCH_DEFAULTS.order,
};

function isSortField(field: string | undefined): field is SortField {
  return (SORT_FIELDS as readonly (string | undefined)[]).includes(field);
}

/** The ids of `columnsFor`, in the same authored order. */
function authoredIds(
  blueprint: Pick<Blueprint, 'schema' | 'relations'> & WithComputed,
  scorecards: readonly string[],
): string[] {
  return [
    'identifier',
    'title',
    ...Object.keys(blueprint.schema.properties).map((key) => `property:${key}`),
    ...Object.keys(blueprint.relations).map((key) => `relation:${key}`),
    ...computedIds(blueprint),
    'updatedAt',
    ...scorecards.map((identifier) => `${SCORECARD_PREFIX}${identifier}`),
  ];
}

/** The scorecards that `stored` names, for when nobody knows which ones exist. */
function storedScorecards(stored: readonly ShownItem[]): string[] {
  return stored.flatMap(({ id }) =>
    id.startsWith(SCORECARD_PREFIX) ? [id.slice(SCORECARD_PREFIX.length)] : [],
  );
}

/** The stored items that are still known, each once, then the ones they do not name. */
export function mergeStored(
  authored: readonly string[],
  stored: readonly ShownItem[],
  isHidden: (id: string) => boolean = () => false,
): ShownItem[] {
  const missing = new Set(authored);
  // `delete` answers false for an unknown id and for one already placed.
  const known = stored.filter(({ id }) => missing.delete(id));
  return [
    ...known.map(({ id, hidden }) => ({ id, hidden })),
    ...Array.from(missing, (id) => ({ id, hidden: isHidden(id) })),
  ];
}

/** The stored sort as one value: with an unknown field, its order is ignored too. */
function knownSort(
  sort: { readonly field: string; readonly order: SortOrder } | undefined,
): Sort | undefined {
  return sort !== undefined && isSortField(sort.field)
    ? { field: sort.field, order: sort.order }
    : undefined;
}

/** By content: a stored filter comes back with its keys in another order. */
export function isSameFilter(a: ShownFilter | undefined, b: ShownFilter | undefined): boolean {
  return hashKey([a]) === hashKey([b]);
}

function shownFilter({ view, search }: PagingSources): ShownFilter | undefined {
  const link = search.filter ?? { state: 'absent' };
  if (link.state === 'none') return undefined;
  if (link.state !== 'absent') return link;
  const stored = view?.config.filter;
  return stored === undefined ? undefined : { state: 'filter', filter: stored };
}

/** All but the columns, which needs no blueprint: the entities can be asked for. */
export function resolvePaging(sources: PagingSources): ResolvedPaging {
  const { layout, view, search } = sources;
  // The order of a view or a layout belongs to its own sort, so a sort that the URL gives
  // with no order is ascending.
  const sort: Sort = isSortField(search.sort)
    ? { field: search.sort, order: 'asc' }
    : (knownSort(view?.config.sort) ?? knownSort(layout?.layout?.table.sort) ?? DEFAULT_SORT);

  return {
    sort: sort.field,
    order: search.order ?? sort.order,
    pageSize: search.pageSize ?? view?.config.pageSize ?? TABLE_SEARCH_DEFAULTS.pageSize,
    filter: shownFilter(sources),
  };
}

export function resolveColumns(
  input: PagingSources & {
    readonly blueprint: Pick<Blueprint, 'schema' | 'relations'> & WithComputed;
    /** The identifiers of its scorecards. Without them, the stored ones are kept. */
    readonly scorecards?: readonly string[] | undefined;
    /** The unsaved columns of the column panel; they come before the view's. */
    readonly unsaved?: readonly ResolvedColumn[] | undefined;
  },
): ResolvedTable {
  const stored =
    input.unsaved ?? input.view?.config.columns ?? input.layout?.layout?.table.columns ?? [];
  const authored = authoredIds(input.blueprint, input.scorecards ?? storedScorecards(stored));
  return {
    // Each one costs a query, so they are shown only where somebody wants them (011 design D6).
    columns: mergeStored(authored, stored, (id) => id.startsWith(COMPUTED_PREFIX)).map(
      ({ id, hidden }) => ({
        id,
        hidden: hidden && id !== 'identifier',
      }),
    ),
    ...resolvePaging(input),
  };
}
