/** The reads of a blueprint's layout and saved views, and what a write puts in their cache. */
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';

import { useApiClient } from '../api/api-client-context.js';
import type { ApiClient } from '../api/client.js';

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
 * Puts the answer of a write in the cache, so the page shows it without another read. A
 * read that is under way is cancelled first: its answer may be older than the write.
 */
export function useCustomizationCache(blueprint: string) {
  const queryClient = useQueryClient();
  const apiClient = useApiClient();

  const changeViews = async (
    change: (items: readonly SavedView[]) => readonly SavedView[],
  ): Promise<void> => {
    const queryKey = viewsKey(blueprint);
    await queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData<SavedViews>(queryKey, (views) => ({
      items: change(views?.items ?? []),
    }));
  };

  return {
    setLayout: async (layout: LayoutAnswer): Promise<void> => {
      const queryKey = layoutKey(blueprint);
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<LayoutAnswer>(queryKey, layout);
    },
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
