/**
 * `/settings/teams/$team` (053 design D7): the texts of a team, its members, and "Delete
 * team". A team that does not exist, or of another organization, is the not-found page.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useRouter } from '@tanstack/react-router';
import { ChevronLeftIcon } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { useApiClient } from '../api/api-client-context.js';
import { toApiError } from '../api/errors.js';
import { NotFoundPage } from '../app/not-found-page.js';

import { DeleteTeamDialog } from './delete-team-dialog.js';
import { FailureAlert } from './failure-alert.js';
import { failureKey } from './team-errors.js';
import { TeamForm } from './team-form.js';
import { TeamMembers } from './team-members.js';
import { teamQuery } from './team-queries.js';

function TeamContent({ identifier }: { readonly identifier: string }): React.JSX.Element {
  const { t } = useTranslation('common');
  const router = useRouter();
  const queryClient = useQueryClient();
  const options = teamQuery(useApiClient(), identifier);
  const query = useQuery(options);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Each new version the user asks for starts a new form.
  const [loads, setLoads] = useState(0);
  const [deleting, setDeleting] = useState(false);

  if (query.isError && toApiError(query.error).kind === 'not_found') return <NotFoundPage />;

  const loadNew = async (): Promise<void> => {
    const { isSuccess } = await query.refetch();
    if (!isSuccess) return;
    setLoads((count) => count + 1);
    headingRef.current?.focus();
  };

  const leaveDeleted = async (): Promise<void> => {
    await router.navigate({ to: '/settings/teams' });
    queryClient.removeQueries({ queryKey: options.queryKey });
  };

  // The catalog may have read the team long ago: the form starts from a fresh read.
  const team = query.isFetchedAfterMount ? query.data : undefined;
  return (
    <div className="flex w-full max-w-4xl flex-col gap-8 p-6">
      <div className="flex flex-col gap-3">
        <Link
          to="/settings/teams"
          className="flex items-center gap-1 self-start text-sm text-muted-foreground underline-offset-4 hover:underline"
        >
          <ChevronLeftIcon aria-hidden="true" className="size-4" />
          {t('teams.title')}
        </Link>
        {team !== undefined && (
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex min-w-0 flex-col gap-1">
              <h1
                ref={headingRef}
                tabIndex={-1}
                className="text-2xl font-semibold break-words outline-none"
              >
                {team.title}
              </h1>
              <p className="font-mono text-sm break-all text-muted-foreground">{team.identifier}</p>
            </div>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                setDeleting(true);
              }}
            >
              {t('teams.delete.open')}
            </Button>
          </div>
        )}
      </div>
      {query.isError ? (
        <FailureAlert messageKey={failureKey(query.error, { server: 'error.loadTeam' })} />
      ) : (
        team === undefined && (
          <p role="status" aria-busy="true">
            {t('teams.loadingTeam')}
          </p>
        )
      )}
      {team !== undefined && (
        <>
          <TeamForm
            key={loads}
            team={team}
            onLoadNew={() => {
              void loadNew();
            }}
          />
          <TeamMembers team={identifier} />
        </>
      )}
      {deleting && (
        <DeleteTeamDialog
          team={identifier}
          fallbackFocus={headingRef}
          onClose={() => {
            setDeleting(false);
          }}
          onDeleted={() => {
            void leaveDeleted();
          }}
        />
      )}
    </div>
  );
}

export function TeamPage(): React.JSX.Element {
  // `unknown`: the hook is typed `any` inside the tree that the router type comes from.
  const params: unknown = useParams({ strict: false });
  const { team } = params as { team: string };
  // Another team starts with nothing of this one.
  return <TeamContent key={team} identifier={team} />;
}
