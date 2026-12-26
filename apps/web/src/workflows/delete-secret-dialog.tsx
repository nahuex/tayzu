import { useMutation } from '@tanstack/react-query';
import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { useApiClient } from '../api/api-client-context.js';
import { workflowInUse } from '../api/errors.js';
import { ConfirmDialog } from '../settings/confirm-dialog.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';
import { withStepUp } from '../state/step-up.js';

import { useRefreshSecrets } from './workflow-queries.js';

/** Asks before it deletes a secret. */
export function DeleteSecretDialog(props: {
  readonly name: string;
  readonly fallbackFocus: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
  readonly onDeleted: () => void;
}): React.JSX.Element {
  const { name } = props;
  const { t } = useTranslation('workflows');
  const apiClient = useApiClient();
  const refresh = useRefreshSecrets();
  const mutation = useMutation({
    mutationFn: () => withStepUp(() => apiClient.workflowSecrets.delete({ name })),
    // The dialog waits for the list, so that the focus does not go back to a button that leaves.
    onSuccess: refresh,
  });
  const workflow = workflowInUse(mutation.error);
  return (
    <ConfirmDialog
      title={t('secrets.deleteTitle', { name })}
      description={t('secrets.deleteDescription')}
      confirm={t('secrets.delete')}
      cancel={t('cancel')}
      pending={mutation.isPending}
      onConfirm={() => {
        mutation.mutate(undefined, { onSuccess: props.onDeleted });
      }}
      onClose={props.onClose}
      fallbackFocus={props.fallbackFocus}
    >
      {mutation.isError && (
        <FailureAlert
          texts="workflows"
          messageKey={failureKey(mutation.error, {
            server: 'secrets.error.delete',
            codes: {
              WORKFLOW_IN_USE:
                workflow === undefined ? 'secrets.error.inUse' : 'secrets.error.inUseBy',
            },
          })}
          {...(workflow !== undefined && { values: { workflow } })}
        />
      )}
    </ConfirmDialog>
  );
}
