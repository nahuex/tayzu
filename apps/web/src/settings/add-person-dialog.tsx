/**
 * "Add person" (053 design D7): a search by name or email. Choosing someone adds them at once,
 * after the step-up of the shell, and the dialog closes when they are in the team.
 */
import { useMutation } from '@tanstack/react-query';
import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';

import { useApiClient } from '../api/api-client-context.js';
import type { Entity } from '../catalog/table-entities.js';
import { WriteDialog } from '../catalog/write-dialog.js';
import { withStepUp } from '../state/step-up.js';

import { EntitySearchList, useSearchText } from './entity-search-list.js';
import { FailureAlert } from './failure-alert.js';
import { failureKey } from './failure-key.js';
import { useDropEntityReads, usePeopleToAdd } from './team-queries.js';

export function AddPersonDialog(props: {
  readonly team: string;
  readonly fallbackFocus: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
  readonly onAdded: (name: string) => void;
}): React.JSX.Element {
  const { team } = props;
  const { t } = useTranslation('common');
  const apiClient = useApiClient();
  const dropEntityReads = useDropEntityReads();
  const { typed, setTyped, text, isCurrent } = useSearchText();
  const search = usePeopleToAdd(team, text, isCurrent);
  const people = isCurrent ? search.data?.items : undefined;
  const searchError = isCurrent ? search.error : null;

  const addition = useMutation({
    mutationFn: (person: Entity) =>
      withStepUp(() => apiClient.teams.addMember({ team, user: person.identifier })),
    onSuccess: dropEntityReads,
  });

  const add = (person: Entity): void => {
    if (addition.isPending) return;
    addition.mutate(person, {
      onSuccess: () => {
        props.onAdded(person.title);
      },
    });
  };

  function note(): string {
    if (addition.isPending) return t('teams.add.adding', { name: addition.variables.title });
    if (searchError !== null) return '';
    if (people === undefined) return t('teams.add.loading');
    if (people.length === 0) return t('teams.add.empty');
    return search.data?.cursor === undefined ? '' : t('teams.add.more');
  }

  return (
    <WriteDialog
      title={t('teams.add.title')}
      description={t('teams.add.description')}
      pending={addition.isPending}
      onClose={props.onClose}
      fallbackFocus={props.fallbackFocus}
    >
      {addition.isError && (
        <FailureAlert
          messageKey={failureKey(addition.error, {
            server: 'add.error.server',
            limit: 'add.error.limit',
            validation: 'add.error.notAllowed',
            notFound: 'members.error.notFound',
          })}
        />
      )}
      {searchError !== null && (
        <FailureAlert messageKey={failureKey(searchError, { server: 'add.error.search' })} />
      )}
      <EntitySearchList
        typed={typed}
        onTyped={(value) => {
          setTyped(value);
          if (addition.isError) addition.reset();
        }}
        search={t('teams.add.search')}
        results={t('teams.add.people')}
        note={note()}
        entities={people}
        onSelect={add}
      />
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={addition.isPending}
          onClick={props.onClose}
        >
          {t('teams.add.cancel')}
        </Button>
      </DialogFooter>
    </WriteDialog>
  );
}
