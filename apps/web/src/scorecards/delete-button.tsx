import type { UseMutationResult } from '@tanstack/react-query';
import { useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { ConfirmDialog } from '../settings/confirm-dialog.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

/** "Delete", of a scorecard or of a group, which asks first. */
export function DeleteButton(props: {
  readonly title: string;
  /** What is lost. */
  readonly description: string;
  readonly mutation: UseMutationResult<unknown, Error, void>;
  readonly fallbackFocus: RefObject<HTMLElement | null>;
  readonly onDeleted: () => void;
}): React.JSX.Element {
  const { mutation } = props;
  const { t } = useTranslation('scorecards');
  const [isOpen, setIsOpen] = useState(false);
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
          description={props.description}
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
              texts="scorecards"
              messageKey={failureKey(mutation.error, { server: 'delete.error' })}
            />
          )}
        </ConfirmDialog>
      )}
    </>
  );
}
