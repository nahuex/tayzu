/**
 * "Disconnect" (004 design D9 and D12). It does not remove the App in GitHub, so the dialog
 * says where the person does it.
 */
import { useMutation } from '@tanstack/react-query';
import { useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { useApiClient } from '../api/api-client-context.js';
import { SAFE_LINK_REL, SAFE_LINK_TARGET } from '../lib/safe-link.js';
import { withStepUp } from '../state/step-up.js';

import { ConfirmDialog } from './confirm-dialog.js';
import { FailureAlert } from './failure-alert.js';
import { failureKey } from './failure-key.js';

function RemoveApp({ accountName }: { readonly accountName: string }): React.JSX.Element {
  const { t } = useTranslation('common');
  return (
    <div className="flex flex-col gap-2 text-sm text-muted-foreground">
      <a
        href={`https://github.com/organizations/${encodeURIComponent(accountName)}/settings/installations`}
        rel={SAFE_LINK_REL}
        target={SAFE_LINK_TARGET}
        className="self-start text-foreground underline underline-offset-4"
      >
        {t('integrations.disconnect.github')}
      </a>
      <p>{t('integrations.disconnect.personal')}</p>
    </div>
  );
}

export function DisconnectIntegration(props: {
  readonly integration: string;
  readonly accountName: string;
  readonly fallbackFocus: RefObject<HTMLElement | null>;
  readonly onDisconnected: () => void;
}): React.JSX.Element {
  const { t } = useTranslation('common');
  const apiClient = useApiClient();
  const [isOpen, setIsOpen] = useState(false);
  const mutation = useMutation({
    mutationFn: () =>
      withStepUp(() => apiClient.integrations.disconnect({ integration: props.integration })),
  });
  return (
    <>
      <Button
        type="button"
        variant="destructive"
        onClick={() => {
          setIsOpen(true);
        }}
      >
        {t('integrations.disconnect.open')}
      </Button>
      {isOpen && (
        <ConfirmDialog
          title={t('integrations.disconnect.title')}
          description={t('integrations.disconnect.description')}
          confirm={t('integrations.disconnect.confirm')}
          cancel={t('integrations.disconnect.cancel')}
          pending={mutation.isPending}
          onConfirm={() => {
            mutation.mutate(undefined, { onSuccess: props.onDisconnected });
          }}
          onClose={() => {
            setIsOpen(false);
            mutation.reset();
          }}
          fallbackFocus={props.fallbackFocus}
        >
          <RemoveApp accountName={props.accountName} />
          {mutation.isError && (
            <FailureAlert
              texts="integrations"
              messageKey={failureKey(mutation.error, { server: 'disconnect.error.server' })}
            />
          )}
        </ConfirmDialog>
      )}
    </>
  );
}
