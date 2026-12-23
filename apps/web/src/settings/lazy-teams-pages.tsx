/**
 * `/settings/teams` and `/settings/teams/$team` (053 design D7), for administrators: anyone
 * else gets the not-found page, and never loads the chunk of the pages. The role only decides
 * what is shown; the server decides what is allowed.
 */
import { useQuery } from '@tanstack/react-query';
import { Suspense, lazy, type ComponentType } from 'react';

import { useAuthClient } from '../api/auth-client-context.js';
import { NotFoundPage } from '../app/not-found-page.js';
import { isAdministrator, sessionQueryOptions } from '../app/session-gate.js';

function administratorPage(name: 'TeamPage' | 'TeamsPage'): ComponentType {
  const Page = lazy(async () => ({ default: (await import('./teams-pages.js'))[name] }));
  return function AdministratorPage(): React.JSX.Element | null {
    // The gate has read the session and the shell keeps it fresh: this only observes it.
    const me = useQuery({ ...sessionQueryOptions(useAuthClient()), enabled: false }).data;
    if (me === undefined) return null;
    if (!isAdministrator(me)) return <NotFoundPage />;
    return (
      <Suspense fallback={null}>
        <Page />
      </Suspense>
    );
  };
}

export const TeamsPage = administratorPage('TeamsPage');
export const TeamPage = administratorPage('TeamPage');
