/**
 * Writing the answer of a save to the query cache, only while the session that asked for it
 * lasts (047 task 14.3). Sign-out clears the cache, and the next session in the same tab may
 * belong to another organization, so an answer that arrives later must not be put back.
 */
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useCallback, useState } from 'react';

/** Counts the sessions of this tab; `resetSessionStores()` starts the next one. */
let currentSession = 0;

export function startNextSession(): void {
  currentSession += 1;
}

/**
 * Returns the write, bound to the session in which the component was mounted. A read that is
 * under way is cancelled first: its answer may be older than the save.
 */
export function useSessionCacheWrite() {
  const queryClient = useQueryClient();
  const [session] = useState(() => currentSession);

  return useCallback(
    async <T>(queryKey: QueryKey, change: (current: T | undefined) => T): Promise<void> => {
      await queryClient.cancelQueries({ queryKey });
      // After the wait, so nothing can end the session between the check and the write.
      if (session === currentSession) queryClient.setQueryData<T>(queryKey, change);
    },
    [queryClient, session],
  );
}
