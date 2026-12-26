/** Asking for a sync (004 design D9). The answer is the active run when there is one. */
import { useMutation } from '@tanstack/react-query';

import { useApiClient } from '../api/api-client-context.js';
import { withStepUp } from '../state/step-up.js';

import { failureKey } from './failure-key.js';
import { useRefreshIntegrations } from './integration-queries.js';

export function useSync(integration: string) {
  const apiClient = useApiClient();
  return useMutation({
    mutationFn: () => apiClient.integrations.sync({ integration }),
    onSuccess: useRefreshIntegrations(),
  });
}

/** A sync that may delete more than its limit. It asks for a recent verification. */
export function useAcceptDeletions(integration: string) {
  const apiClient = useApiClient();
  return useMutation({
    mutationFn: () => withStepUp(() => apiClient.integrations.acceptDeletions({ integration })),
    onSuccess: useRefreshIntegrations(),
  });
}

export function syncFailureKey(error: unknown): string | undefined {
  return failureKey(error, { server: 'sync.error.server', limit: 'sync.error.limit' });
}
