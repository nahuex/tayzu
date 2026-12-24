/**
 * The way on from a sync that deleted nothing because it was too much (004 design D5 and D12):
 * another one that accepts the deletions, after a confirmation.
 */
import { useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { ConfirmDialog } from './confirm-dialog.js';
import { FailureAlert } from './failure-alert.js';
import { syncFailureKey, useAcceptDeletions } from './use-sync.js';

export function AcceptDeletions(props: {
  readonly integration: string;
  readonly fallbackFocus: RefObject<HTMLElement | null>;
}): React.JSX.Element {
  const { t } = useTranslation('common');
  const [isOpen, setIsOpen] = useState(false);
  const sync = useAcceptDeletions(props.integration);
  const close = (): void => {
    setIsOpen(false);
    sync.reset();
  };
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="self-start"
        onClick={() => {
          setIsOpen(true);
        }}
      >
        {t('integrations.tooManyDeletions.open')}
      </Button>
      {isOpen && (
        <ConfirmDialog
          title={t('integrations.tooManyDeletions.title')}
          description={t('integrations.tooManyDeletions.description')}
          confirm={t('integrations.tooManyDeletions.confirm')}
          cancel={t('integrations.tooManyDeletions.cancel')}
          pending={sync.isPending}
          onConfirm={() => {
            sync.mutate(undefined, { onSuccess: close });
          }}
          onClose={close}
          fallbackFocus={props.fallbackFocus}
        >
          {sync.isError && (
            <FailureAlert texts="integrations" messageKey={syncFailureKey(sync.error)} />
          )}
        </ConfirmDialog>
      )}
    </>
  );
}
