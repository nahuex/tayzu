/**
 * The members of a team (053 design D7): their name, email and status, "Add person" and
 * "Remove". Removing asks for no confirmation, because adding the person again undoes it; the
 * step-up of the shell comes before both.
 */
import { useMutation } from '@tanstack/react-query';
import { XIcon } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { TableCell, TableRow } from '@/components/ui/table';

import { useApiClient } from '../api/api-client-context.js';
import { SteadyButton } from '../catalog/steady-button.js';
import type { Entity } from '../catalog/table-entities.js';
import { withStepUp } from '../state/step-up.js';

import { AddPersonDialog } from './add-person-dialog.js';
import { FailureAlert } from './failure-alert.js';
import { PagedTable } from './paged-table.js';
import { failureKey } from './team-errors.js';
import { useDropEntityReads, useMembers } from './team-queries.js';

const STATUSES = ['Staged', 'Invited', 'Active', 'Disabled'] as const;

function Status({ person }: { readonly person: Entity }): React.JSX.Element | null {
  const { t } = useTranslation('common');
  const status = STATUSES.find((known) => known === person.spec.properties['status']);
  return status === undefined ? null : <>{t(`teams.members.status.${status}`)}</>;
}

export function TeamMembers({ team }: { readonly team: string }): React.JSX.Element {
  const { t } = useTranslation('common');
  const apiClient = useApiClient();
  const dropEntityReads = useDropEntityReads();
  const page = useMembers(team);
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [adding, setAdding] = useState(false);
  const [news, setNews] = useState('');

  const removal = useMutation({
    mutationFn: (person: Entity) =>
      withStepUp(() => apiClient.teams.removeMember({ team, user: person.identifier })),
    onSuccess: dropEntityReads,
  });

  const remove = (person: Entity): void => {
    if (removal.isPending) return;
    setNews('');
    removal.mutate(person, {
      onSuccess: () => {
        setNews(t('teams.members.removed', { name: person.title }));
        // The button that had the focus is gone with its row.
        headingRef.current?.focus();
      },
    });
  };

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2
          id={headingId}
          ref={headingRef}
          tabIndex={-1}
          className="text-lg font-semibold outline-none"
        >
          {t('teams.members.title')}
        </h2>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setNews('');
            removal.reset();
            setAdding(true);
          }}
        >
          {t('teams.add.open')}
        </Button>
      </div>
      {removal.isError && (
        <FailureAlert
          messageKey={failureKey(removal.error, {
            server: 'members.error.remove',
            notFound: 'members.error.notFound',
          })}
        />
      )}
      <p role="status" className="text-sm text-muted-foreground empty:-mt-4">
        {news}
      </p>
      {page.error !== null ? (
        <FailureAlert messageKey={failureKey(page.error, { server: 'members.error.load' })} />
      ) : (
        <PagedTable
          name={t('teams.members.title')}
          columns={[
            t('teams.members.person'),
            t('teams.members.state'),
            <span key="actions" className="sr-only">
              {t('teams.members.actions')}
            </span>,
          ]}
          page={page}
          loading={t('teams.members.loading')}
          empty={t('teams.members.empty')}
        >
          {(person) => (
            <TableRow key={person.identifier}>
              <TableCell className="wrap-anywhere whitespace-normal">
                <p>{person.title}</p>
                <p className="text-xs text-muted-foreground">{person.identifier}</p>
              </TableCell>
              <TableCell>
                <Status person={person} />
              </TableCell>
              <TableCell className="text-right">
                <SteadyButton
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('teams.members.remove', { name: person.title })}
                  title={t('teams.members.remove', { name: person.title })}
                  inactive={removal.isPending}
                  onClick={() => {
                    remove(person);
                  }}
                >
                  <XIcon aria-hidden="true" />
                </SteadyButton>
              </TableCell>
            </TableRow>
          )}
        </PagedTable>
      )}
      {adding && (
        <AddPersonDialog
          team={team}
          fallbackFocus={headingRef}
          onClose={() => {
            setAdding(false);
          }}
          onAdded={(name) => {
            setAdding(false);
            setNews(t('teams.members.added', { name }));
          }}
        />
      )}
    </section>
  );
}
