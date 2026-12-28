/** The reads of the scorecards, and what a write does to the cache (012 design D8). */
import { queryOptions, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { useApiClient } from '../api/api-client-context.js';
import type { ApiClient } from '../api/client.js';

type Scorecards = Pick<ApiClient, 'scorecards'>;

export type ScorecardItem = Awaited<ReturnType<ApiClient['scorecards']['list']>>['items'][number];
export type ScorecardDetail = Awaited<ReturnType<ApiClient['scorecards']['get']>>;
export type ScorecardSummary = Awaited<ReturnType<ApiClient['scorecards']['summary']>>;
export type EntityScorecard = Awaited<
  ReturnType<ApiClient['scorecards']['ofEntity']>
>['items'][number];

/** The maximum of the API, and more than a blueprint can have. */
const PAGE_SIZE = 100;

/** The start of every key of the scorecards and their groups. */
export const ALL_SCORECARDS = ['scorecards'] as const;

const FIRST_PAGE = undefined as string | undefined;

export function useAllScorecards() {
  const apiClient = useApiClient();
  return useInfiniteQuery({
    queryKey: [...ALL_SCORECARDS, 'all'],
    queryFn: ({ pageParam }) =>
      apiClient.scorecards.list(pageParam === undefined ? {} : { cursor: pageParam }),
    initialPageParam: FIRST_PAGE,
    getNextPageParam: ({ cursor }) => cursor,
  });
}

export function blueprintScorecardsQuery(apiClient: Scorecards, blueprint: string) {
  return queryOptions({
    queryKey: [...ALL_SCORECARDS, 'list', { blueprint }],
    queryFn: () => apiClient.scorecards.list({ blueprint, pageSize: PAGE_SIZE }),
  });
}

export function levelsQuery(apiClient: Scorecards, blueprint: string, entities: readonly string[]) {
  return queryOptions({
    queryKey: [...ALL_SCORECARDS, 'levels', { blueprint, entities }],
    queryFn: () => apiClient.scorecards.levels({ blueprint, entities: [...entities] }),
  });
}

export function entityScorecardsQuery(apiClient: Scorecards, blueprint: string, entity: string) {
  return queryOptions({
    queryKey: [...ALL_SCORECARDS, 'entity', { blueprint, entity }],
    queryFn: () => apiClient.scorecards.ofEntity({ blueprint, entity }),
  });
}

export function scorecardQuery(apiClient: Scorecards, blueprint: string, scorecard: string) {
  return queryOptions({
    queryKey: [...ALL_SCORECARDS, 'get', { blueprint, scorecard }],
    queryFn: () => apiClient.scorecards.get({ blueprint, scorecard }),
  });
}

export function summaryQuery(apiClient: Scorecards, blueprint: string, scorecard: string) {
  return queryOptions({
    queryKey: [...ALL_SCORECARDS, 'summary', { blueprint, scorecard }],
    queryFn: () => apiClient.scorecards.summary({ blueprint, scorecard }),
  });
}

/** After a write: what is read of the scorecards, and the tables, whose filter can name one. */
export function useRefreshScorecards() {
  const queryClient = useQueryClient();
  return useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ALL_SCORECARDS }),
      queryClient.invalidateQueries({ queryKey: ['entities', 'list'] }),
    ]);
  }, [queryClient]);
}
