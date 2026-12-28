/**
 * The app shell (design D12, Shell, D4 and Q68, Q69): a skip link, the header (product
 * name, search trigger, locale selector, theme toggle, user menu), the blueprint sidebar
 * and the `main` landmark holding the page. Only the signed-in routes render it.
 *
 * The shell's session observer is the app's only query that refetches on window focus
 * (D4). When that refetch reports a gate, the session guards run again and move to the
 * gate's page; when it answers `401`, the session ends as below.
 *
 * The session ends here in two ways, both clearing the query cache and the
 * session-bound stores and landing on `/sign-in`: sign-out, and any `unauthenticated`
 * answer of a query or mutation while the shell is mounted, which keeps the current
 * path as `returnTo`. Theme and locale stay.
 *
 * The shell mounts the app's one step-up dialog (D11, Q75), which reads this session, and
 * shows the notice of a Visma Connect step-up return above the page (Q76). Its header
 * holds the search trigger and the command dialog it opens (D14, Q90).
 *
 * The organization's appearance (047 D6) is read here, once: its name and icon follow
 * "Tayzu" in the header, and its announcement is below it. When it cannot be read, the
 * shell shows neither and goes on.
 *
 * The page reads the catalog through the shell's API client, which the shell provides
 * to its children with `ApiClientProvider` (Q83).
 */
import { useQuery } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { ApiClientProvider } from '../api/api-client-context.js';
import type { AuthClient } from '../api/auth-client.js';
import type { ApiClient } from '../api/client.js';
import { StepUpDialog } from '../auth/step-up-dialog.js';
import { CommandSearch } from '../search/command-search.js';
import type { ThemeStore } from '../state/theme.js';

import { AnnouncementBanner } from './announcement-banner.js';
import { appearanceQuery } from './appearance.js';
import { AutomationNav, BlueprintSidebar, StandardsNav } from './blueprint-sidebar.js';
import { LocaleSelector } from './locale-selector.js';
import { OrganizationBrand } from './organization-brand.js';
import { sessionQueryOptions, type SessionSource } from './session-gate.js';
import { subscribeToUnauthenticated } from './session-end.js';
import { StepUpReturnNotice } from './step-up-return-notice.js';
import { ThemeToggle } from './theme-toggle.js';
import { useEndSession } from './use-end-session.js';
import { UserMenu } from './user-menu.js';

/** What the shell needs besides the session source; `main.tsx` passes all of it. */
export interface ShellSources {
  /** The sidebar's `blueprints.list`, and every catalog call of the page (Q83). */
  readonly apiClient: ApiClient;
  readonly authClient: Pick<AuthClient, 'signOut'>;
  readonly themeStore: ThemeStore;
}

const MAIN_ID = 'main-content';

export function AppShell({
  apiClient,
  authClient,
  themeStore,
  session,
  children,
}: ShellSources & { session: SessionSource; children: ReactNode }): React.JSX.Element {
  const { t } = useTranslation('common');
  const { queryClient } = session;
  const { onUnauthenticated, signOut } = useEndSession(queryClient);
  const mainRef = useRef<HTMLElement>(null);
  const router = useRouter();
  // The gate has just read the session, so mounting does not read it again. D4: this is
  // the only query that refetches on window focus ('always', whatever its staleness);
  // `staleTime: 'static'` would block that refetch, so the data is only never stale.
  const me = useQuery(
    {
      ...sessionQueryOptions(session.authClient),
      staleTime: Infinity,
      refetchOnWindowFocus: 'always',
    },
    queryClient,
  );
  const gate = me.data?.gate;
  const appearance = useQuery(appearanceQuery(apiClient), queryClient).data;

  // D12: a refetch that reports a gate reruns the session guards, which read the fresh
  // cached session and redirect to the gate's page before any catalog route is called.
  useEffect(() => {
    if (gate !== undefined && gate !== 'none') void router.invalidate();
  }, [gate, router]);

  useEffect(
    () => subscribeToUnauthenticated(queryClient, onUnauthenticated),
    [queryClient, onUnauthenticated],
  );

  /** The skip link moves focus to `main` itself, so the URL and the router stay put. */
  const onSkip = (event: MouseEvent<HTMLAnchorElement>): void => {
    event.preventDefault();
    mainRef.current?.focus();
  };

  return (
    <div className="flex min-h-svh flex-col">
      <a
        href={`#${MAIN_ID}`}
        onClick={onSkip}
        className="sr-only rounded-md bg-background px-3 py-2 focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:ring-3 focus:ring-ring/50"
      >
        {t('skipToContent')}
      </a>
      <header className="flex items-center gap-2 border-b px-4 py-2">
        <span className="text-lg font-semibold">{t('appName')}</span>
        <OrganizationBrand appearance={appearance} />
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <CommandSearch apiClient={apiClient} queryClient={queryClient} />
          <LocaleSelector />
          <ThemeToggle store={themeStore} />
          <UserMenu
            me={me.data}
            canUpdateAppearance={appearance?.canUpdate === true}
            onSignOut={() => {
              void signOut(authClient);
            }}
          />
        </div>
      </header>
      <AnnouncementBanner
        appearance={appearance}
        onDismissed={() => {
          mainRef.current?.focus();
        }}
      />
      <div className="flex flex-1 flex-col md:flex-row">
        <aside className="max-h-44 shrink-0 overflow-y-auto border-b md:max-h-none md:w-60 md:border-r md:border-b-0">
          <AutomationNav apiClient={apiClient} queryClient={queryClient} />
          <StandardsNav />
          <BlueprintSidebar apiClient={apiClient} queryClient={queryClient} />
        </aside>
        <main id={MAIN_ID} ref={mainRef} tabIndex={-1} className="min-w-0 flex-1 outline-none">
          <StepUpReturnNotice />
          <ApiClientProvider client={apiClient}>{children}</ApiClientProvider>
        </main>
      </div>
      <StepUpDialog me={me.data} />
    </div>
  );
}
