/** The top of the page of an integration: what it is, how it is, and what can be done with it. */
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { DisconnectIntegration } from './disconnect-integration.js';
import { FailureAlert } from './failure-alert.js';
import type { Integration } from './integration-queries.js';
import { IntegrationState } from './integration-state.js';
import { syncFailureKey, useSync } from './use-sync.js';

export function IntegrationHeader(props: {
  readonly integration: Integration;
  readonly onDisconnected: () => void;
}): React.JSX.Element {
  const { id, title, accountName, state, lastRun } = props.integration;
  const { t } = useTranslation('common');
  const headingRef = useRef<HTMLHeadingElement>(null);
  const sync = useSync(id);
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="text-2xl font-semibold wrap-anywhere outline-none"
          >
            {title}
          </h1>
          <p className="text-sm wrap-anywhere text-muted-foreground">{accountName}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            disabled={sync.isPending}
            onClick={() => {
              sync.mutate({ acceptDeletions: false });
            }}
          >
            {t('integrations.sync.open')}
          </Button>
          <DisconnectIntegration
            integration={id}
            accountName={accountName}
            fallbackFocus={headingRef}
            onDisconnected={props.onDisconnected}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
        <IntegrationState state={state} />
        {/* It stays on the page, so a screen reader says each new state of the sync. */}
        <p role="status">
          {lastRun === null
            ? t('integrations.neverSynced')
            : `${t('integrations.lastSync')} ${t(`integrations.run.state.${lastRun.state}`)}`}
        </p>
      </div>
      {state !== 'active' && <p className="text-sm">{t(`integrations.stateHelp.${state}`)}</p>}
      {sync.isError && (
        <FailureAlert texts="integrations" messageKey={syncFailureKey(sync.error)} />
      )}
    </>
  );
}
