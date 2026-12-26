/**
 * A page of the settings for administrators (053 design D7, 004 design D12): anyone else gets
 * the not-found page, and never loads the chunk of the page. The role only decides what is
 * shown; the server decides what is allowed.
 */
import { useQuery } from '@tanstack/react-query';
import { Suspense, lazy, type ComponentType } from 'react';

import { useAuthClient } from '../api/auth-client-context.js';
import { NotFoundPage } from '../app/not-found-page.js';
import { isAdministrator, sessionQueryOptions } from '../app/session-gate.js';

export function administratorPage(load: () => Promise<ComponentType>): ComponentType {
  const Page = lazy(async () => ({ default: await load() }));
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
