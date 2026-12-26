/** The reads of the workflows pages, and what a write does to the cache (006 design D12, D14). */
import { queryOptions, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { useApiClient } from '../api/api-client-context.js';
import type { ApiClient } from '../api/client.js';
import { pollInterval } from '../settings/poll-interval.js';

type Workflows = Pick<ApiClient, 'workflows'>;

export type WorkflowSummary = Awaited<ReturnType<ApiClient['workflows']['list']>>['items'][number];
export type WorkflowDetail = Awaited<ReturnType<ApiClient['workflows']['get']>>;
export type LaunchTrigger = WorkflowSummary['triggers'][number];
export type LaunchInput = LaunchTrigger['inputs'][number];
export type RunDetail = Awaited<ReturnType<ApiClient['workflows']['getRun']>>;
export type RunSummary = Awaited<ReturnType<ApiClient['workflows']['run']>>;
export type NodeRun = RunDetail['nodes'][number];
export type Secrets = Awaited<ReturnType<ApiClient['workflowSecrets']['list']>>;

const ALL = ['workflows'] as const;
const SECRETS = ['workflow-secrets'] as const;

const FIRST_PAGE = undefined as string | undefined;

export function useWorkflows() {
  const apiClient = useApiClient();
  return useInfiniteQuery({
    queryKey: [...ALL, 'list'],
    queryFn: ({ pageParam }) =>
      apiClient.workflows.list(pageParam === undefined ? {} : { cursor: pageParam }),
    initialPageParam: FIRST_PAGE,
    getNextPageParam: ({ cursor }) => cursor,
  });
}

/** What the person can do with one workflow. `null` when there is none for them. */
export function workflowQuery(apiClient: Workflows, workflow: string) {
  return queryOptions({
    queryKey: [...ALL, 'one', { workflow }],
    queryFn: async () => (await apiClient.workflows.list({ workflow })).items[0] ?? null,
  });
}

/** Only for administrators. */
export function definitionQuery(apiClient: Workflows, workflow: string) {
  return queryOptions({
    queryKey: [...ALL, 'get', { workflow }],
    queryFn: () => apiClient.workflows.get({ workflow }),
  });
}

/** The runs, the newest first, of one workflow or of all. */
export function useRuns(workflow?: string) {
  const apiClient = useApiClient();
  return useInfiniteQuery({
    queryKey: [...ALL, 'runs', { workflow }],
    queryFn: ({ pageParam }) =>
      apiClient.workflows.listRuns({
        ...(workflow !== undefined && { workflow }),
        ...(pageParam !== undefined && { cursor: pageParam }),
      }),
    initialPageParam: FIRST_PAGE,
    getNextPageParam: ({ cursor }) => cursor,
  });
}

const hasEnded = ({ state }: RunSummary): boolean => state === 'succeeded' || state === 'failed';

export function runQuery(apiClient: Workflows, run: string) {
  return queryOptions({
    queryKey: [...ALL, 'run', { run }],
    queryFn: () => apiClient.workflows.getRun({ run }),
    refetchInterval: ({ state }) =>
      pollInterval(state.data !== undefined && !hasEnded(state.data), state.error),
  });
}

export function secretsQuery(apiClient: Pick<ApiClient, 'workflowSecrets'>) {
  return queryOptions({
    queryKey: SECRETS,
    queryFn: () => apiClient.workflowSecrets.list({}),
  });
}

/** After a write: reads again what is on the page. */
export function useRefreshWorkflows(): () => Promise<void> {
  const queryClient = useQueryClient();
  return useCallback(() => queryClient.invalidateQueries({ queryKey: ALL }), [queryClient]);
}

export function useRefreshSecrets(): () => Promise<void> {
  const queryClient = useQueryClient();
  return useCallback(() => queryClient.invalidateQueries({ queryKey: SECRETS }), [queryClient]);
}

/** After a deletion: nothing that was read before may show. */
export function useDropWorkflowReads(): () => void {
  const queryClient = useQueryClient();
  return useCallback(() => {
    queryClient.removeQueries({ queryKey: ALL, type: 'inactive' });
  }, [queryClient]);
}
