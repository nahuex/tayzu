/** The reads of a blueprint's layout and saved views, and what a write puts in their cache. */
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';

import { useApiClient } from '../api/api-client-context.js';
import type { ApiClient } from '../api/client.js';
import { useSessionCacheWrite } from '../state/session-cache.js';

import type { LayoutAnswer, SavedView } from './resolve-columns.js';

type SavedViews = { readonly items: readonly SavedView[] };

const layoutKey = (blueprint: string) => ['layouts', 'get', { blueprint }] as const;
const viewsKey = (blueprint: string) => ['views', 'list', { blueprint }] as const;

const layoutQuery = (apiClient: ApiClient, blueprint: string) => ({
  queryKey: layoutKey(blueprint),
  queryFn: () => apiClient.layouts.get({ blueprint }),
});

export function useLayoutQuery(blueprint: string): UseQueryResult<LayoutAnswer> {
  const apiClient = useApiClient();
  return useQuery(layoutQuery(apiClient, blueprint));
}

export function useViewsQuery(blueprint: string): UseQueryResult<SavedViews> {
  const apiClient = useApiClient();
  return useQuery({
    queryKey: viewsKey(blueprint),
    queryFn: () => apiClient.views.list({ blueprint }),
  });
}

/**
 * Puts the answer of a write in the cache, so the page shows it without another read. An
 * answer that arrives after the session ended is dropped.
 */
export function useCustomizationCache(blueprint: string) {
  const queryClient = useQueryClient();
  const apiClient = useApiClient();
  const write = useSessionCacheWrite();

  const changeViews = (
    change: (items: readonly SavedView[]) => readonly SavedView[],
  ): Promise<void> =>
    write<SavedViews>(viewsKey(blueprint), (views) => ({ items: change(views?.items ?? []) }));

  return {
    setLayout: (layout: LayoutAnswer): Promise<void> =>
      write<LayoutAnswer>(layoutKey(blueprint), () => layout),
    /** Reads the layout again, for the page too. It rejects when it cannot be read. */
    readLayout: async (): Promise<LayoutAnswer> => {
      await queryClient.cancelQueries({ queryKey: layoutKey(blueprint) });
      return queryClient.query(layoutQuery(apiClient, blueprint));
    },
    /** Adds the view, or replaces the one with its id. */
    setView: (view: SavedView): Promise<void> =>
      changeViews((items) =>
        items.some(({ id }) => id === view.id)
          ? items.map((item) => (item.id === view.id ? view : item))
          : [...items, view],
      ),
    removeView: (view: SavedView): Promise<void> =>
      changeViews((items) => items.filter(({ id }) => id !== view.id)),
  };
}
