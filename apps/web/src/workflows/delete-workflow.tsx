import { useMutation } from '@tanstack/react-query';
import { useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { useApiClient } from '../api/api-client-context.js';
import { ConfirmDialog } from '../settings/confirm-dialog.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';
import { withStepUp } from '../state/step-up.js';

/** "Delete", which asks first. */
export function DeleteWorkflow(props: {
  readonly workflow: string;
  readonly title: string;
  readonly fallbackFocus: RefObject<HTMLElement | null>;
  readonly onDeleted: () => void;
}): React.JSX.Element {
  const { workflow } = props;
  const { t } = useTranslation('workflows');
  const apiClient = useApiClient();
  const [isOpen, setIsOpen] = useState(false);
  const mutation = useMutation({
    mutationFn: () => withStepUp(() => apiClient.workflows.delete({ workflow })),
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
        {t('delete.open')}
      </Button>
      {isOpen && (
        <ConfirmDialog
          title={t('delete.title', { title: props.title })}
          description={t('delete.description')}
          confirm={t('delete.open')}
          cancel={t('cancel')}
          pending={mutation.isPending}
          onConfirm={() => {
            mutation.mutate(undefined, { onSuccess: props.onDeleted });
          }}
          onClose={() => {
            setIsOpen(false);
            mutation.reset();
          }}
          fallbackFocus={props.fallbackFocus}
        >
          {mutation.isError && (
            <FailureAlert
              texts="workflows"
              messageKey={failureKey(mutation.error, {
                server: 'delete.error.server',
                codes: { WORKFLOW_IN_USE: 'delete.error.inUse' },
              })}
            />
          )}
        </ConfirmDialog>
      )}
    </>
  );
}
