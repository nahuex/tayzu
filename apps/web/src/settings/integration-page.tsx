/**
 * `/settings/integrations/$integration` (004 design D12): the state of an integration, its
 * syncs, its mapping, "Sync now" and "Disconnect". One that does not exist, or of another
 * organization, is the not-found page.
 */
import { useQuery } from '@tanstack/react-query';
import { useParams, useRouter } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

import { useApiClient } from '../api/api-client-context.js';
import { toApiError } from '../api/errors.js';
import { NotFoundPage } from '../app/not-found-page.js';

import { BackLink } from './back-link.js';
import { FailureAlert } from './failure-alert.js';
import { failureKey } from './failure-key.js';
import { IntegrationHeader } from './integration-header.js';
import { integrationQuery, useDropIntegrationReads, useRuns } from './integration-queries.js';
import { IntegrationRuns } from './integration-runs.js';
import { MappingEditor } from './mapping-editor.js';

function IntegrationContent({ id }: { readonly id: string }): React.JSX.Element {
  const { t } = useTranslation('common');
  const router = useRouter();
  const dropReads = useDropIntegrationReads();
  const apiClient = useApiClient();
  const query = useQuery(integrationQuery(apiClient, id));
  // Here, so that it does not wait for the integration.
  const runs = useRuns(apiClient, id);
  // The mapping starts from a fresh read.
  const integration = query.isFetchedAfterMount ? query.data : undefined;

  // One that disappears later stays on the page, with what the person wrote.
  if (integration === undefined && query.isError && toApiError(query.error).kind === 'not_found') {
    return <NotFoundPage />;
  }

  const leaveDisconnected = async (): Promise<void> => {
    dropReads();
    // Its mapping is gone, so there is nothing to ask about.
    await router.navigate({ to: '/settings/integrations', ignoreBlocker: true });
    dropReads();
  };

  const loadSaved = async () => {
    const { isSuccess, data } = await query.refetch();
    return isSuccess ? data : undefined;
  };

  return (
    <div className="flex w-full max-w-4xl flex-col gap-8 p-6">
      <div className="flex flex-col gap-3">
        <BackLink to="/settings/integrations">{t('integrations.title')}</BackLink>
        {integration !== undefined && (
          <IntegrationHeader
            integration={integration}
            onDisconnected={() => {
              void leaveDisconnected();
            }}
          />
        )}
      </div>
      {query.isError ? (
        <FailureAlert
          texts="integrations"
          messageKey={failureKey(query.error, { server: 'error.loadOne' })}
        />
      ) : (
        integration === undefined && (
          <p role="status" aria-busy="true">
            {t('integrations.loadingOne')}
          </p>
        )
      )}
      {integration !== undefined && (
        <>
          <IntegrationRuns integration={id} query={runs} />
          <MappingEditor integration={integration} loadSaved={loadSaved} />
        </>
      )}
    </div>
  );
}

export function IntegrationPage(): React.JSX.Element {
  // `unknown`: the hook is typed `any` inside the tree that the router type comes from.
  const params: unknown = useParams({ strict: false });
  const { integration } = params as { integration: string };
  // Another integration starts with nothing of this one.
  return <IntegrationContent key={integration} id={integration} />;
}
