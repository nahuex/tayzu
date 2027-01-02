/** The reads of the audit log and of the history of an entity (015 design D5). */
import { useInfiniteQuery } from '@tanstack/react-query';

import { useApiClient } from '../api/api-client-context.js';
import type { ApiClient } from '../api/client.js';

export type AuditFilters = Omit<
  Parameters<ApiClient['auditLog']['list']>[0],
  'pageSize' | 'cursor'
>;
type AuditPage = Awaited<ReturnType<ApiClient['auditLog']['list']>>;
export type AuditRecord = AuditPage['items'][number];
export type AuditAuthor = AuditRecord['actor'];

const FIRST_PAGE = undefined as string | undefined;
const nextPage = ({ cursor }: Pick<AuditPage, 'cursor'>): string | undefined => cursor;

/** What the changes of other filters are never shown for: there is no data of before. */
export function useAuditLog(filters: AuditFilters) {
  const apiClient = useApiClient();
  return useInfiniteQuery({
    queryKey: ['audit-log', 'list', filters],
    queryFn: ({ pageParam }) =>
      apiClient.auditLog.list({
        ...filters,
        ...(pageParam !== undefined && { cursor: pageParam }),
      }),
    initialPageParam: FIRST_PAGE,
    getNextPageParam: nextPage,
  });
}

export function useEntityHistory(blueprint: string, entity: string) {
  const apiClient = useApiClient();
  return useInfiniteQuery({
    queryKey: ['audit-log', 'entity', { blueprint, entity }],
    queryFn: async ({ pageParam }): Promise<AuditPage> =>
      apiClient.auditLog.ofEntity({
        blueprint,
        entity,
        ...(pageParam !== undefined && { cursor: pageParam }),
      }),
    initialPageParam: FIRST_PAGE,
    getNextPageParam: nextPage,
  });
}

export type AuditQuery = ReturnType<typeof useAuditLog>;
