/** The reads of a definition, and what a write of it does to the cache (061 design D2). */
import { queryOptions, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { useApiClient } from '../api/api-client-context.js';
import type { ApiClient } from '../api/client.js';
import { blueprintScorecardsQuery, scorecardQuery } from '../scorecards/scorecard-queries.js';

import { type Loss, usersOf } from './compare.js';

export function blueprintQuery(apiClient: Pick<ApiClient, 'blueprints'>, blueprint: string) {
  return queryOptions({
    queryKey: ['blueprints', 'get', { blueprint }],
    queryFn: () => apiClient.blueprints.get({ blueprint }),
  });
}

/** After a write: the definitions, and what is read with them. */
export function useRefreshBlueprints() {
  const queryClient = useQueryClient();
  return useCallback(async () => {
    await Promise.all(
      ['blueprints', 'entities'].map((key) => queryClient.invalidateQueries({ queryKey: [key] })),
    );
  }, [queryClient]);
}

/** Which scorecards of `blueprint` use what is lost, or `undefined` when they cannot be read. */
export function useFindScorecards(blueprint: string) {
  const apiClient = useApiClient();
  const queryClient = useQueryClient();
  return useCallback(
    async (losses: readonly Loss[]) => {
      try {
        const { items } = await queryClient.query(blueprintScorecardsQuery(apiClient, blueprint));
        // The API has at most 10 in one blueprint.
        const scorecards = await Promise.all(
          items.map(({ identifier }) =>
            queryClient.query(scorecardQuery(apiClient, blueprint, identifier)),
          ),
        );
        return usersOf(losses, scorecards);
      } catch {
        return undefined;
      }
    },
    [apiClient, queryClient, blueprint],
  );
}
