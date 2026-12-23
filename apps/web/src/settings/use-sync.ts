/** Asking for a sync (004 design D9). The answer is the active run when there is one. */
import { useMutation } from '@tanstack/react-query';

import { useApiClient } from '../api/api-client-context.js';

import { failureKey } from './failure-key.js';
import { useRefreshIntegrations } from './integration-queries.js';

export function useSync(integration: string) {
  const apiClient = useApiClient();
  return useMutation({
    mutationFn: ({ acceptDeletions }: { readonly acceptDeletions: boolean }) =>
      apiClient.integrations.sync({ integration, ...(acceptDeletions && { acceptDeletions }) }),
    onSuccess: useRefreshIntegrations(),
  });
}

export function syncFailureKey(error: unknown): string | undefined {
  return failureKey(error, { server: 'sync.error.server', limit: 'sync.error.limit' });
}
