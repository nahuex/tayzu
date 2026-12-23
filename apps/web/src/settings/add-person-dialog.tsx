/**
 * "Add person" (053 design D7): a search by name or email. Choosing someone adds them at once,
 * after the step-up of the shell, and the dialog closes when they are in the team.
 */
import { useMutation } from '@tanstack/react-query';
import { useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Command, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { DialogFooter } from '@/components/ui/dialog';

import { useApiClient } from '../api/api-client-context.js';
import type { Entity } from '../catalog/table-entities.js';
import { WriteDialog } from '../catalog/write-dialog.js';
import { useDebouncedValue } from '../lib/use-debounced-value.js';
import { withStepUp } from '../state/step-up.js';

import { FailureAlert } from './failure-alert.js';
import { failureKey } from './team-errors.js';
import { useDropEntityReads, usePeopleToAdd } from './team-queries.js';

const DEBOUNCE_MS = 250;

/** The longest text that a rule of a filter compares (005 D5). */
const MAX_TEXT_LENGTH = 256;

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
  const [typed, setTyped] = useState('');
  const text = useDebouncedValue(typed, DEBOUNCE_MS);
  // Only an answer to what is typed now is shown.
  const isCurrent = text === typed;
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
      <Command
        label={t('teams.add.search')}
        shouldFilter={false}
        vimBindings={false}
        className="h-72 max-h-[45svh] gap-2 p-0 **:data-[slot=input-group]:focus-within:border-ring **:data-[slot=input-group]:focus-within:ring-3 **:data-[slot=input-group]:focus-within:ring-ring/50"
      >
        <CommandInput
          value={typed}
          maxLength={MAX_TEXT_LENGTH}
          placeholder={t('teams.add.search')}
          onValueChange={(value) => {
            setTyped(value);
            if (addition.isError) addition.reset();
          }}
        />
        <p role="status" className="px-2 text-sm text-muted-foreground empty:-mt-2">
          {note()}
        </p>
        <CommandList label={t('teams.add.people')} className="max-h-none min-h-0 flex-1">
          {people?.map((person) => (
            <CommandItem
              key={person.identifier}
              value={person.identifier}
              onSelect={() => {
                add(person);
              }}
            >
              <div className="flex min-w-0 flex-col">
                <span className="truncate">{person.title}</span>{' '}
                <span className="truncate text-xs text-muted-foreground">{person.identifier}</span>
              </div>
            </CommandItem>
          ))}
        </CommandList>
      </Command>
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
