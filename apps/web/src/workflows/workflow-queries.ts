/** The reads of the workflows pages, and what a write does to the cache (006 design D12, D14). */
import {
  keepPreviousData,
  queryOptions,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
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
export type RunsFilter = Omit<
  Parameters<ApiClient['workflows']['listRuns']>[0],
  'workflow' | 'pageSize' | 'cursor'
>;
export type RunLogLine = Awaited<
  ReturnType<ApiClient['workflows']['listRunLogs']>
>['items'][number];
export type EntityRun = Awaited<
  ReturnType<ApiClient['workflows']['listEntityRuns']>
>['items'][number];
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

/** The most pages that a menu needs. */
const MAX_OFFERED_PAGES = 4;

/** What is offered on the entities of a blueprint, or when one is created. */
export function offeredQuery(apiClient: Workflows, blueprint: string) {
  return queryOptions({
    queryKey: [...ALL, 'offered', { blueprint }],
    queryFn: async () => {
      const items: WorkflowSummary[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_OFFERED_PAGES; page += 1) {
        const read = await apiClient.workflows.list({
          offeredFor: blueprint,
          ...(cursor !== undefined && { cursor }),
        });
        items.push(...read.items);
        ({ cursor } = read);
        if (cursor === undefined) break;
      }
      return items;
    },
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
export function useRuns(filter: RunsFilter, workflow?: string) {
  const apiClient = useApiClient();
  return useInfiniteQuery({
    queryKey: [...ALL, 'runs', { workflow, filter }],
    queryFn: ({ pageParam }) =>
      apiClient.workflows.listRuns({
        ...filter,
        ...(workflow !== undefined && { workflow }),
        ...(pageParam !== undefined && { cursor: pageParam }),
      }),
    initialPageParam: FIRST_PAGE,
    getNextPageParam: ({ cursor }) => cursor,
    // The list stays while the one of another filter comes.
    placeholderData: keepPreviousData,
  });
}

const END_STATES: readonly RunSummary['state'][] = ['succeeded', 'failed', 'cancelled'];

export const hasEnded = ({ state }: Pick<RunSummary, 'state'>): boolean =>
  END_STATES.includes(state);

export function runQuery(apiClient: Workflows, run: string) {
  return queryOptions({
    queryKey: [...ALL, 'run', { run }],
    queryFn: () => apiClient.workflows.getRun({ run }),
    refetchInterval: ({ state }) =>
      pollInterval(state.data !== undefined && !hasEnded(state.data), state.error),
  });
}

interface RunLogs {
  readonly lines: readonly RunLogLine[];
  readonly cursor: string | null;
  /** How many times it was read since the run ended. */
  readonly lastReads: number;
}

/** The last lines are seen some seconds after they arrive, so also after the run ended. */
const LAST_READS = 2;

/** All the lines of a run. Each read only asks for what came after the one before. */
export function useRunLogs(run: string, isActive: boolean) {
  const apiClient = useApiClient();
  const queryClient = useQueryClient();
  const queryKey = [...ALL, 'logs', { run }];
  return useQuery({
    queryKey,
    queryFn: async ({ signal }): Promise<RunLogs> => {
      const before = queryClient.getQueryData<RunLogs>(queryKey);
      const lines = [...(before?.lines ?? [])];
      let cursor = before?.cursor ?? null;
      for (let hasMore = true; hasMore;) {
        const page = await apiClient.workflows.listRunLogs(
          { run, ...(cursor !== null && { cursor }) },
          { signal },
        );
        lines.push(...page.items);
        ({ cursor, hasMore } = page);
      }
      return { lines, cursor, lastReads: isActive ? 0 : (before?.lastReads ?? 0) + 1 };
    },
    refetchInterval: ({ state: { data, error } }) =>
      pollInterval(data !== undefined && (isActive || data.lastReads < LAST_READS), error),
  });
}

export function entityRunsQuery(
  apiClient: Workflows,
  { blueprint, entity }: { readonly blueprint: string; readonly entity: string },
) {
  return queryOptions({
    queryKey: [...ALL, 'of-entity', { blueprint, entity }],
    queryFn: () => apiClient.workflows.listEntityRuns({ blueprint, entity }),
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
