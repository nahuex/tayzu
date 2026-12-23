/** `/settings/integrations` (004 design D12): what is connected, and "Connect GitHub". */
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

import { useApiClient } from '../api/api-client-context.js';
import { currentLocale } from '../i18n/i18n.js';
import { formatDate } from '../lib/format.js';

import { ConnectGithub } from './connect-github.js';
import { FailureAlert } from './failure-alert.js';
import { failureKey } from './failure-key.js';
import { integrationsQuery, type IntegrationSummary } from './integration-queries.js';
import { IntegrationState } from './integration-state.js';

function IntegrationCard({
  integration,
}: {
  readonly integration: IntegrationSummary;
}): React.JSX.Element {
  const { t, i18n } = useTranslation('common');
  const { id, title, accountName, state, lastRun } = integration;
  return (
    <li className="flex flex-col gap-2 rounded-lg border p-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <Link
          to="/settings/integrations/$integration"
          params={{ integration: id }}
          className="min-w-0 font-medium wrap-anywhere underline-offset-4 hover:underline"
        >
          {title}: {accountName}
        </Link>
        <IntegrationState state={state} />
      </div>
      <p className="text-sm text-muted-foreground">
        {lastRun === null
          ? t('integrations.neverSynced')
          : `${t('integrations.lastSync')} ${t(`integrations.run.state.${lastRun.state}`)}, ${formatDate(lastRun.createdAt, currentLocale(i18n))}`}
      </p>
    </li>
  );
}

export function IntegrationsPage(): React.JSX.Element {
  const { t } = useTranslation('common');
  const { data, error } = useQuery(integrationsQuery(useApiClient()));
  // GitHub is the only source.
  const isAvailable = data?.sources.some(({ available }) => available);
  return (
    <div className="flex w-full max-w-4xl flex-col gap-6 p-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">{t('integrations.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('integrations.description')}</p>
      </div>
      {error !== null && (
        <FailureAlert
          texts="integrations"
          messageKey={failureKey(error, { server: 'error.load' })}
        />
      )}
      {data === undefined && error === null && (
        <p role="status" aria-busy="true">
          {t('integrations.loading')}
        </p>
      )}
      {data !== undefined && data.items.length > 0 && (
        <ul className="flex flex-col gap-3">
          {data.items.map((integration) => (
            <IntegrationCard key={integration.id} integration={integration} />
          ))}
        </ul>
      )}
      {isAvailable === true && <ConnectGithub />}
      {isAvailable === false && <p>{t('integrations.notAvailable')}</p>}
    </div>
  );
}
