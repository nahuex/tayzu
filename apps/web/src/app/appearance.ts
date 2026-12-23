/**
 * The organization's appearance (047 design D6), read once by the shell and shared, through
 * the query cache, by the header, the banner, the user menu and `/settings/appearance`.
 * Only signed-in pages mount it: before sign-in the organization is not known.
 */
import { queryOptions } from '@tanstack/react-query';

import type { ApiClient } from '../api/client.js';

export type Appearance = Awaited<ReturnType<ApiClient['appearance']['get']>>;

export const APPEARANCE_QUERY_KEY = ['appearance'] as const;

export function appearanceQuery(apiClient: Pick<ApiClient, 'appearance'>) {
  return queryOptions({
    queryKey: APPEARANCE_QUERY_KEY,
    queryFn: () => apiClient.appearance.get({}),
  });
}
