/** The reads of the deadlines and the exceptions, and what a decision does to the cache (057 design D6). */
import { queryOptions, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { useApiClient } from '../api/api-client-context.js';
import type { ApiClient } from '../api/client.js';

import { ALL_SCORECARDS } from './scorecard-queries.js';

type EntityDeadlines = Awaited<ReturnType<ApiClient['ruleDeadlines']['ofEntity']>>;
type DeadlinesPage = Awaited<ReturnType<ApiClient['ruleDeadlines']['list']>>;

export type EntityDeadline = EntityDeadlines['items'][number];
export type RuleException = NonNullable<EntityDeadline['exception']>;
export type DeadlineItem = DeadlinesPage['items'][number];

export interface OfScorecard {
  readonly blueprint: string;
  readonly scorecard: string;
}

const DEADLINES = [...ALL_SCORECARDS, 'deadlines'] as const;
const FIRST_PAGE = undefined as string | undefined;

export function entityDeadlinesQuery(
  apiClient: Pick<ApiClient, 'ruleDeadlines'>,
  blueprint: string,
  entity: string,
) {
  return queryOptions({
    queryKey: [...DEADLINES, 'entity', { blueprint, entity }],
    queryFn: () => apiClient.ruleDeadlines.ofEntity({ blueprint, entity }),
  });
}

export function useDeadlines(
  { blueprint, scorecard }: OfScorecard,
  only: { readonly late: boolean; readonly mine: boolean },
) {
  const apiClient = useApiClient();
  return useInfiniteQuery({
    queryKey: [...DEADLINES, 'list', { blueprint, scorecard, ...only }],
    queryFn: ({ pageParam }) =>
      apiClient.ruleDeadlines.list({
        blueprint,
        scorecard,
        ...only,
        ...(pageParam !== undefined && { cursor: pageParam }),
      }),
    initialPageParam: FIRST_PAGE,
    getNextPageParam: ({ cursor }) => cursor,
  });
}

export function useExceptions({ blueprint, scorecard }: OfScorecard) {
  const apiClient = useApiClient();
  return useInfiniteQuery({
    queryKey: [...DEADLINES, 'exceptions', { blueprint, scorecard }],
    queryFn: ({ pageParam }) =>
      apiClient.ruleExceptions.list({
        blueprint,
        scorecard,
        ...(pageParam !== undefined && { cursor: pageParam }),
      }),
    initialPageParam: FIRST_PAGE,
    getNextPageParam: ({ cursor }) => cursor,
  });
}

/** How many exceptions of a scorecard wait for the person. Nothing while nobody knows. */
export function useWaitingExceptions(): (scorecard: OfScorecard) => number {
  const apiClient = useApiClient();
  const { data } = useQuery({
    queryKey: [...DEADLINES, 'waiting'],
    queryFn: () => apiClient.ruleExceptions.waiting({}),
  });
  return ({ blueprint, scorecard }) =>
    data?.items.find((item) => item.blueprint === blueprint && item.scorecard === scorecard)
      ?.count ?? 0;
}

/** After somebody asks or decides. No level and no number changes. */
export function useRefreshDeadlines(): () => Promise<void> {
  const queryClient = useQueryClient();
  return useCallback(() => queryClient.invalidateQueries({ queryKey: DEADLINES }), [queryClient]);
}
