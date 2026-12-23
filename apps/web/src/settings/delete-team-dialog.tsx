/**
 * "Delete team" (053 design D5 and D7). A team that something names is not deleted: the
 * refusal is the one of an entity, with no way to detach what the team owns, because that
 * would let every member edit it.
 */
import { useMutation } from '@tanstack/react-query';
import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';

import { useApiClient } from '../api/api-client-context.js';
import { toApiError } from '../api/errors.js';
import { ReferenceViolation } from '../catalog/reference-violation.js';
import { WriteDialog } from '../catalog/write-dialog.js';
import { withStepUp } from '../state/step-up.js';

import { FailureAlert } from './failure-alert.js';
import { failureKey } from './team-errors.js';
import { useDropEntityReads } from './team-queries.js';

function DeleteFailure({ error }: { readonly error: unknown }): React.JSX.Element {
  const { t } = useTranslation('common');
  const failure = toApiError(error);
  if (failure.kind !== 'reference_violation') {
    return (
      <FailureAlert
        messageKey={failureKey(error, {
          server: 'delete.error.server',
          limit: 'delete.error.limit',
        })}
      />
    );
  }
  const { referrers, notVisible } = failure;
  return (
    <ReferenceViolation
      blocked={t('teams.delete.blocked')}
      label={t('teams.delete.referrers')}
      referrers={referrers}
      hidden={notVisible > 0 && t('teams.delete.notVisible', { count: notVisible })}
    />
  );
}

export function DeleteTeamDialog(props: {
  readonly team: string;
  readonly fallbackFocus: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
  readonly onDeleted: () => void;
}): React.JSX.Element {
  const { t } = useTranslation('common');
  const apiClient = useApiClient();
  const dropEntityReads = useDropEntityReads();
  const mutation = useMutation({
    mutationFn: () => withStepUp(() => apiClient.teams.delete({ team: props.team })),
    onSuccess: () => {
      void dropEntityReads();
    },
  });

  return (
    <WriteDialog
      title={t('teams.delete.title')}
      description={t('teams.delete.description')}
      pending={mutation.isPending}
      onClose={props.onClose}
      fallbackFocus={props.fallbackFocus}
    >
      {mutation.isError && <DeleteFailure error={mutation.error} />}
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={mutation.isPending}
          onClick={props.onClose}
        >
          {t('teams.delete.cancel')}
        </Button>
        <Button
          type="button"
          variant="destructive"
          disabled={mutation.isPending}
          onClick={() => {
            mutation.mutate(undefined, { onSuccess: props.onDeleted });
          }}
        >
          {t('teams.delete.confirm')}
        </Button>
      </DialogFooter>
    </WriteDialog>
  );
}
