/**
 * "Create team" (053 design D7). The identifier is proposed from the title until the user
 * writes one. One that has no address in the app, such as one with a `/`, is refused here.
 */
import { useMutation } from '@tanstack/react-query';
import { useState, type RefObject, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';

import { useApiClient } from '../api/api-client-context.js';
import { isAddressableIdentifier } from '../catalog/columns.js';
import { WriteDialog } from '../catalog/write-dialog.js';

import { FailureAlert } from './failure-alert.js';
import { failureKey } from './failure-key.js';
import { TeamTextField, refusedFields, useFieldErrors } from './team-fields.js';
import { textsToSend } from './team-form.js';
import { useDropEntityReads } from './team-queries.js';

/** "Atención al Cliente" becomes "atencion-al-cliente". */
function proposedIdentifier(title: string): string {
  return title
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

export function CreateTeamDialog(props: {
  readonly fallbackFocus: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
  readonly onCreated: (team: string) => void;
}): React.JSX.Element {
  const { t } = useTranslation('common');
  const apiClient = useApiClient();
  const dropEntityReads = useDropEntityReads();
  const { formRef, errors, refuse, clear } = useFieldErrors();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [written, setWritten] = useState<string>();
  const identifier = written ?? proposedIdentifier(title);

  const mutation = useMutation({
    mutationFn: () =>
      apiClient.teams.create({ identifier, ...textsToSend({ title, description }) }),
    onSuccess: () => {
      void dropEntityReads();
    },
    onError: (error) => {
      refuse(refusedFields(error));
    },
  });

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    if (mutation.isPending) return;
    if (!isAddressableIdentifier(identifier)) {
      mutation.reset();
      refuse({ identifier: 'identifier' });
      return;
    }
    mutation.mutate(undefined, {
      onSuccess: (team) => {
        props.onCreated(team.identifier);
      },
    });
  }

  const hasRefusedField = Object.keys(refusedFields(mutation.error)).length > 0;
  return (
    <WriteDialog
      title={t('teams.create.title')}
      pending={mutation.isPending}
      onClose={props.onClose}
      fallbackFocus={props.fallbackFocus}
    >
      <form ref={formRef} noValidate className="contents" onSubmit={submit}>
        {mutation.isError && !hasRefusedField && (
          <FailureAlert
            messageKey={failureKey(mutation.error, {
              server: 'create.error.server',
              limit: 'create.error.limit',
            })}
          />
        )}
        <TeamTextField
          name="title"
          value={title}
          errors={errors}
          onChange={(value) => {
            setTitle(value);
            clear('title');
            if (written === undefined) clear('identifier');
          }}
        />
        <TeamTextField
          name="identifier"
          value={identifier}
          errors={errors}
          onChange={(value) => {
            setWritten(value);
            clear('identifier');
          }}
        />
        <TeamTextField
          name="description"
          value={description}
          errors={errors}
          onChange={(value) => {
            setDescription(value);
            clear('description');
          }}
        />
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={mutation.isPending}
            onClick={props.onClose}
          >
            {t('teams.create.cancel')}
          </Button>
          <Button type="submit" disabled={mutation.isPending}>
            {t('teams.create.confirm')}
          </Button>
        </DialogFooter>
      </form>
    </WriteDialog>
  );
}
