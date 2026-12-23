/**
 * The URL of the catalog table (047 design D8, 005 design D7): the search params, and the
 * filter after the `#`. Every navigation inside the table goes through `go`, which keeps the
 * filter unless it is told another one, so that none can lose it.
 */
import { useRouteContext, useRouter, useSearch } from '@tanstack/react-router';
import { useCallback, useMemo } from 'react';

import { readFilterHash, writtenFilter, type LinkFilter } from '../app/filter-hash.js';
import { tableSearchSchema, type TableSearch } from '../app/search-params.js';

export interface TableUrl {
  readonly search: TableSearch;
  readonly filter: LinkFilter;
  /** Goes to the URL with `next` in place of what the user chose; no cursor is page 1. */
  readonly go: (
    next: Partial<TableSearch>,
    options?: {
      /** What goes after the `#`, in place of the filter of now; `''` for nothing. */
      readonly hash?: string;
      readonly replace?: boolean;
    },
  ) => Promise<void>;
}

export function useTableUrl(blueprint: string): TableUrl {
  const router = useRouter();
  // `unknown`: the hooks are typed `any` inside the tree that the router type comes from.
  const rawSearch: unknown = useSearch({ strict: false });
  const context: unknown = useRouteContext({ strict: false });
  const { tableHash } = context as { tableHash: string };

  const search = useMemo(() => tableSearchSchema.parse(rawSearch), [rawSearch]);
  const filter = useMemo(() => readFilterHash(tableHash), [tableHash]);
  const go = useCallback<TableUrl['go']>(
    (next, { hash = writtenFilter(tableHash), replace = false } = {}) =>
      router.navigate({
        to: '/catalog/$blueprint',
        params: { blueprint },
        search: { ...search, cursor: undefined, ...next },
        hash,
        replace,
      }),
    [router, blueprint, search, tableHash],
  );
  return { search, filter, go };
}
