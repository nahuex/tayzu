/** What waits for the answer of the person (055 design D8), for its page and for the navigation. */
import { queryOptions, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import type { ApiClient } from '../api/client.js';
import { pollInterval } from '../settings/poll-interval.js';

type Waiting = Awaited<ReturnType<ApiClient['workflowInputs']['list']>>;
export type WaitingInput = Waiting['items'][number];

const POLL_MS = 30_000;
/** What the API gives at most. */
export const MAX_WAITING = 50;

/** Below the one of the workflows, so that what reads them again reads this too. */
const WAITING = ['workflows', 'waiting'] as const;

/** Nobody asks while the page is hidden. */
export function waitingQuery(apiClient: Pick<ApiClient, 'workflowInputs'>) {
  return queryOptions({
    queryKey: WAITING,
    queryFn: () => apiClient.workflowInputs.list({}),
    // The navigation and the page are often mounted one after the other.
    staleTime: 5_000,
    refetchInterval: ({ state }) => pollInterval(true, state.error, POLL_MS),
  });
}

/** Takes one off the list at once, also when a read that is on its way still has it. */
export function useDropWaiting(): (id: string) => Promise<void> {
  const queryClient = useQueryClient();
  return useCallback(
    async (id) => {
      await queryClient.cancelQueries({ queryKey: WAITING });
      queryClient.setQueryData<Waiting>(
        WAITING,
        (waiting) => waiting && { items: waiting.items.filter((item) => item.id !== id) },
      );
    },
    [queryClient],
  );
}
