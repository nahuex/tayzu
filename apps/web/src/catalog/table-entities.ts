/**
 * The entities of one page of the table: the search with a filter, and the list without one
 * (005 design D7).
 */
import { skipToken, useQuery, type UseQueryResult } from '@tanstack/react-query';

import { useApiClient } from '../api/api-client-context.js';
import type { ApiClient } from '../api/client.js';

import type { ResolvedPaging } from './resolve-columns.js';

type EntityPage = Awaited<ReturnType<ApiClient['entities']['list']>>;
export type Entity = EntityPage['items'][number];

export function useEntityPage(input: {
  readonly blueprint: string;
  readonly paging: ResolvedPaging;
  readonly cursor: string | undefined;
  readonly enabled: boolean;
}): UseQueryResult<EntityPage> {
  const { blueprint, paging, cursor, enabled } = input;
  const { sort, order, pageSize, filter } = paging;
  const apiClient = useApiClient();
  // For the dates of the filter, such as "today".
  const timeZone =
    filter === undefined ? undefined : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const page = { blueprint, sort, order, pageSize, ...(cursor === undefined ? {} : { cursor }) };

  return useQuery({
    // The prefix of both, so that a deleted entity leaves both. A filter that cannot be read
    // is in the key too, so it never finds the unfiltered rows in the cache.
    queryKey: ['entities', 'list', { blueprint, sort, order, pageSize, cursor, filter, timeZone }],
    queryFn:
      filter?.state === 'invalid'
        ? skipToken
        : () =>
            filter === undefined
              ? apiClient.entities.list(page)
              : apiClient.entities.query({ ...page, query: filter.filter, timeZone }),
    enabled,
  });
}
