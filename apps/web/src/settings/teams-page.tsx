/** `/settings/teams` (053 design D7): the teams by title, and "Create team". */
import { Link, useRouter } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { TableCell, TableRow } from '@/components/ui/table';

import { isAddressableIdentifier } from '../catalog/columns.js';
import type { Entity } from '../catalog/table-entities.js';

import { CreateTeamDialog } from './create-team-dialog.js';
import { FailureAlert } from './failure-alert.js';
import { PagedTable } from './paged-table.js';
import { failureKey } from './team-errors.js';
import { descriptionOf } from './team-form.js';
import { useTeams } from './team-queries.js';

function TeamTitle({ team }: { readonly team: Entity }): React.JSX.Element {
  const { t } = useTranslation('common');
  // Only the API can create one with a `/`.
  if (!isAddressableIdentifier(team.identifier)) {
    return (
      <>
        {team.title}
        <p className="text-xs text-muted-foreground">{t('teams.notAddressable')}</p>
      </>
    );
  }
  return (
    <Link
      to="/settings/teams/$team"
      params={{ team: team.identifier }}
      className="font-medium underline-offset-4 hover:underline"
    >
      {team.title}
    </Link>
  );
}

export function TeamsPage(): React.JSX.Element {
  const { t } = useTranslation('common');
  const router = useRouter();
  const page = useTeams();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [creating, setCreating] = useState(false);

  return (
    <div className="flex w-full max-w-4xl flex-col gap-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
          <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-semibold outline-none">
            {t('teams.title')}
          </h1>
          <p className="text-sm text-muted-foreground">{t('teams.description')}</p>
        </div>
        <Button
          type="button"
          onClick={() => {
            setCreating(true);
          }}
        >
          {t('teams.create.open')}
        </Button>
      </div>
      {page.error !== null ? (
        <FailureAlert messageKey={failureKey(page.error, { server: 'error.load' })} />
      ) : (
        <PagedTable
          name={t('teams.title')}
          columns={[t('teams.fields.title'), t('teams.fields.identifier')]}
          page={page}
          loading={t('teams.loading')}
          empty={t('teams.empty')}
        >
          {(team) => (
            <TableRow key={team.identifier}>
              <TableCell className="wrap-anywhere whitespace-normal">
                <TeamTitle team={team} />
                <p className="text-muted-foreground">{descriptionOf(team)}</p>
              </TableCell>
              <TableCell className="w-1/3 font-mono text-xs wrap-anywhere whitespace-normal">
                {team.identifier}
              </TableCell>
            </TableRow>
          )}
        </PagedTable>
      )}
      {creating && (
        <CreateTeamDialog
          fallbackFocus={headingRef}
          onClose={() => {
            setCreating(false);
          }}
          onCreated={(team) => {
            void router.navigate({ to: '/settings/teams/$team', params: { team } });
          }}
        />
      )}
    </div>
  );
}
