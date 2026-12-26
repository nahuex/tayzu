/** The reads of the integrations pages, and what a write does to the cache (004 design D9, D12). */
import { queryOptions, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import type { ApiClient } from '../api/client.js';

import { pollInterval } from './poll-interval.js';

type Integrations = Pick<ApiClient, 'integrations'>;

export type Integration = Awaited<ReturnType<ApiClient['integrations']['get']>>;
export type IntegrationSummary = Awaited<
  ReturnType<ApiClient['integrations']['list']>
>['items'][number];
export type Run = Awaited<ReturnType<ApiClient['integrations']['sync']>>;

const ALL = ['integrations'] as const;

const isActive = (newest: Run | null | undefined): boolean =>
  newest?.state === 'queued' || newest?.state === 'running';

export function integrationsQuery(apiClient: Integrations) {
  return queryOptions({
    queryKey: [...ALL, 'list'],
    queryFn: () => apiClient.integrations.list({}),
  });
}

export function integrationQuery(apiClient: Integrations, integration: string) {
  return queryOptions({
    queryKey: [...ALL, 'get', { integration }],
    queryFn: () => apiClient.integrations.get({ integration }),
    refetchInterval: ({ state }) => pollInterval(isActive(state.data?.lastRun), state.error),
  });
}

/** The syncs, the newest first. */
export function useRuns(apiClient: Integrations, integration: string) {
  return useInfiniteQuery({
    queryKey: [...ALL, 'runs', { integration }],
    queryFn: ({ pageParam }) =>
      apiClient.integrations.listRuns({
        integration,
        ...(pageParam !== undefined && { cursor: pageParam }),
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: ({ cursor }) => cursor,
    refetchInterval: ({ state }) =>
      pollInterval(isActive(state.data?.pages[0]?.items[0]), state.error),
  });
}

/** After a write: reads again what is on the page. */
export function useRefreshIntegrations(): () => Promise<void> {
  const queryClient = useQueryClient();
  return useCallback(() => queryClient.invalidateQueries({ queryKey: ALL }), [queryClient]);
}

/** After a disconnection: nothing that was read before may show. */
export function useDropIntegrationReads(): () => void {
  const queryClient = useQueryClient();
  return useCallback(() => {
    queryClient.removeQueries({ queryKey: ALL, type: 'inactive' });
  }, [queryClient]);
}
