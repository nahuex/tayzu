/**
 * `/settings/integrations/github/connected` (004 design D2 and D12), where GitHub sends the
 * browser back. What it adds to the address leaves it before anything else, is sent once, and
 * is kept nowhere else.
 */
import { useMutation } from '@tanstack/react-query';
import { Link, useRouter, useSearch } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useApiClient } from '../api/api-client-context.js';
import { distinctErrorCode } from '../api/errors.js';
import type { ConnectionReturnSearch } from '../app/search-params.js';

import { BackLink } from './back-link.js';
import { FailureAlert } from './failure-alert.js';

function proofOf({ state, code, installation_id: installationId }: ConnectionReturnSearch) {
  if (state === undefined || code === undefined || installationId === undefined) return undefined;
  return { state, code, installationId };
}

/** Why it was refused is never said (004 design D2). A limit is not a refusal. */
function failureText(error: unknown): string {
  switch (distinctErrorCode(error)) {
    case 'INTEGRATION_NOT_AVAILABLE':
      return 'notAvailable';
    case 'CATALOG_LIMIT_EXCEEDED':
      return 'connected.limit';
    default:
      return 'connected.failed';
  }
}

export function IntegrationConnectedPage(): React.JSX.Element {
  const { t } = useTranslation('common');
  const router = useRouter();
  const apiClient = useApiClient();
  // `unknown`: the hook is typed `any` inside the tree that the router type comes from.
  const search: unknown = useSearch({ strict: false });
  // The one of the first render: the address loses it.
  const [returned] = useState(() => search as ConnectionReturnSearch);
  const isRequest = returned.setup_action === 'request';
  const proof = isRequest ? undefined : proofOf(returned);

  const { mutate, error } = useMutation({
    // With no variables, and forgotten at once: the cache of mutations never has the code.
    mutationFn: async () => {
      if (proof === undefined) throw new Error('Something is missing');
      return apiClient.integrations.finishConnection(proof);
    },
    gcTime: 0,
  });

  const hasStarted = useRef(false);
  useEffect(() => {
    // Strict mode runs it twice.
    if (hasStarted.current) return;
    hasStarted.current = true;
    const finish = async (): Promise<void> => {
      await router.navigate({
        to: '/settings/integrations/github/connected',
        search: {},
        replace: true,
      });
      if (isRequest) return;
      mutate(undefined, {
        onSuccess: ({ id }) => {
          void router.navigate({
            to: '/settings/integrations/$integration',
            params: { integration: id },
            replace: true,
          });
        },
      });
    };
    void finish();
  }, [router, isRequest, mutate]);

  return (
    <div className="flex w-full max-w-4xl flex-col gap-6 p-6">
      <div className="flex flex-col gap-3">
        <BackLink to="/settings/integrations">{t('integrations.title')}</BackLink>
        <h1 className="text-2xl font-semibold">{t('integrations.connected.title')}</h1>
      </div>
      <p role="status" aria-busy={!isRequest && error === null} className="empty:hidden">
        {isRequest
          ? t('integrations.connected.requested')
          : error === null && t('integrations.connected.working')}
      </p>
      {error !== null && (
        <>
          <FailureAlert texts="integrations" messageKey={failureText(error)} />
          <Link
            to="/settings/integrations"
            className="self-start font-medium underline underline-offset-4"
          >
            {t('integrations.connected.startAgain')}
          </Link>
        </>
      )}
    </div>
  );
}
