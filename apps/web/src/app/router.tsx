/**
 * The router (design D12 and Q36, Q67): TanStack Router's code-based tree of every
 * D12 route, plus the not-found page for any other path.
 *
 * Each route renders one page slot. `createAppRouter` lays the given pages over the
 * defaults (the real sign-in, forgot-password, reset-password, accept-invitation,
 * change-password, expired-password, MFA enrolment and step-up completion pages, the home
 * page, the catalog table page, the entity page, the search page, the appearance page, and
 * the teams, the integrations and the workflows pages, which are three chunks of their own). Path params may hold `@`, `:` and `=` unencoded, like the API calls of D4, so an entity such as
 * `team@example.com:prod=1` opens. Search params go through `./search-params.js`, and the
 * filter of the table, after the `#`, through `./filter-hash.js` (005 D7).
 *
 * Given a `session` source (task 5.8, Q68), every protected route runs the session
 * gate of `./session-gate.js` before its page renders; the public pages (sign-in,
 * forgot, reset, accept, step-up complete) never read the session. Without one, no
 * route reads a session.
 *
 * Given `shell` sources as well (task 5.9, Q69), the signed-in routes (`/`, the table,
 * the entity page, `/search`, the workflows, and those under `/settings`) render their page inside the `AppShell` of a pathless
 * layout route; the public and gate pages never do. Without them, the layout renders
 * the page alone.
 *
 * Errors (task 5.11, D15): the root route renders every route inside `AppErrorBoundary`,
 * so a failing page or session read shows the generic `ErrorPage` before TanStack
 * Router's own boundary (which warns on the console) sees it. No child route has an
 * error component and the router sets no default one; the root's `errorComponent`
 * covers a failure of the root itself.
 */
import {
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
  stripSearchParams,
  useRouteContext,
} from '@tanstack/react-router';
import type { RouteComponent, RouterHistory } from '@tanstack/react-router';
import type { ComponentType } from 'react';

import { AcceptInvitationPage } from '../auth/accept-invitation-page.js';
import { ChangePasswordPage } from '../auth/change-password-page.js';
import { ForgotPasswordPage } from '../auth/forgot-password-page.js';
import { MfaEnrolPage } from '../auth/mfa-enrol-page.js';
import { PasswordExpiredPage } from '../auth/password-expired-page.js';
import { ResetPasswordPage } from '../auth/reset-password-page.js';
import { SignInPage } from '../auth/sign-in-page.js';
import { StepUpCompletePage } from '../auth/step-up-complete-page.js';
import {
  BlueprintPage,
  BlueprintsPage,
  NewBlueprintPage,
} from '../blueprints/lazy-blueprints-pages.js';
import { CatalogTablePage } from '../catalog/catalog-table-page.js';
import { EntityPage } from '../catalog/entity-page.js';
import { HomePage } from '../catalog/home-page.js';
import { SearchPage } from '../search/search-page.js';
import { AppearancePage } from '../settings/appearance-page.js';
import {
  IntegrationConnectedPage,
  IntegrationPage,
  IntegrationsPage,
} from '../settings/lazy-integrations-pages.js';
import { AuditLogPage } from '../settings/lazy-audit-log-page.js';
import { TeamPage, TeamsPage } from '../settings/lazy-teams-pages.js';
import {
  NewWorkflowPage,
  WorkflowPage,
  WorkflowRunPage,
  WorkflowSecretsPage,
  WorkflowsPage,
} from '../workflows/lazy-workflows-pages.js';
import {
  GroupPage,
  NewGroupPage,
  NewScorecardPage,
  ScorecardPage,
  ScorecardsPage,
} from '../scorecards/lazy-scorecards-pages.js';

import { AppShell, type ShellSources } from './app-shell.js';
import { AppErrorBoundary, ErrorPage } from './error-boundary.js';
import { NotFoundPage } from './not-found-page.js';
import {
  ENTITY_SEARCH_DEFAULTS,
  SCORECARDS_SEARCH_DEFAULTS,
  connectionReturnSearchSchema,
  auditLogSearchSchema,
  entitySearchSchema,
  gatePageSearchSchema,
  newScorecardSearchSchema,
  omitDefaultReturnTo,
  parseSearch,
  runsSearchSchema,
  scorecardsSearchSchema,
  searchPageSearchSchema,
  signInSearchSchema,
  stepUpCompleteSearchSchema,
  stringifySearch,
  tableSearchSchema,
  workflowSearchSchema,
} from './search-params.js';
import { isPasswordExpired, sessionGuard, type SessionSource } from './session-gate.js';

export { SESSION_QUERY_KEY, type SessionSource } from './session-gate.js';
export type { ShellSources } from './app-shell.js';

/** One page slot per D12 route; the not-found page is not a slot. */
export const PAGE_NAMES = [
  'signIn',
  'forgotPassword',
  'resetPassword',
  'acceptInvitation',
  'changePassword',
  'mfaEnrol',
  'stepUpComplete',
  'home',
  'catalogTable',
  'entity',
  'search',
  'settingsAppearance',
  'settingsBlueprints',
  'settingsBlueprint',
  'newBlueprint',
  'settingsTeams',
  'settingsTeam',
  'settingsIntegrations',
  'settingsIntegration',
  'settingsIntegrationConnected',
  'workflows',
  'workflow',
  'workflowRun',
  'newWorkflow',
  'settingsWorkflowSecrets',
  'settingsAuditLog',
  'scorecards',
  'scorecard',
  'newScorecard',
  'scorecardGroup',
  'newScorecardGroup',
] as const;

export type PageName = (typeof PAGE_NAMES)[number];

/** The page of each slot: a component with no props, reading the route through hooks. */
export type AppPages = Record<PageName, ComponentType>;

/**
 * The pages `createAppRouter` accepts: one per slot, plus the expired-password page,
 * which `/change-password` renders instead of `changePassword` under the
 * `password_expired` gate (D11, Q68). It is not a route, so not in `PAGE_NAMES`.
 */
export type AppPageOptions = AppPages & { passwordExpired: ComponentType };

const DEFAULT_PAGES: AppPageOptions = {
  signIn: SignInPage,
  forgotPassword: ForgotPasswordPage,
  resetPassword: ResetPasswordPage,
  acceptInvitation: AcceptInvitationPage,
  changePassword: ChangePasswordPage,
  mfaEnrol: MfaEnrolPage,
  stepUpComplete: StepUpCompletePage,
  home: HomePage,
  catalogTable: CatalogTablePage,
  entity: EntityPage,
  search: SearchPage,
  settingsAppearance: AppearancePage,
  settingsBlueprints: BlueprintsPage,
  settingsBlueprint: BlueprintPage,
  newBlueprint: NewBlueprintPage,
  settingsTeams: TeamsPage,
  settingsTeam: TeamPage,
  settingsIntegrations: IntegrationsPage,
  settingsIntegration: IntegrationPage,
  settingsIntegrationConnected: IntegrationConnectedPage,
  workflows: WorkflowsPage,
  workflow: WorkflowPage,
  workflowRun: WorkflowRunPage,
  newWorkflow: NewWorkflowPage,
  settingsWorkflowSecrets: WorkflowSecretsPage,
  settingsAuditLog: AuditLogPage,
  scorecards: ScorecardsPage,
  scorecard: ScorecardPage,
  newScorecard: NewScorecardPage,
  scorecardGroup: GroupPage,
  newScorecardGroup: NewGroupPage,
  passwordExpired: PasswordExpiredPage,
};

/** A route component rendering `Page`: route components are function components only. */
function routeComponent(Page: ComponentType): RouteComponent {
  return function PageSlot(): React.JSX.Element {
    return <Page />;
  };
}

/**
 * The `/change-password` slot: the expired-password page under the `password_expired`
 * gate, the change form otherwise (and always without a session source).
 */
function changePasswordComponent(pages: AppPageOptions): RouteComponent {
  const { changePassword: ChangePassword, passwordExpired: PasswordExpired } = pages;
  return function ChangePasswordSlot(): React.JSX.Element {
    // `unknown`: the hook is typed `any` inside the tree that the router type comes from.
    const context: unknown = useRouteContext({ from: '/change-password' });
    return isPasswordExpired(context) ? <PasswordExpired /> : <ChangePassword />;
  };
}

/** The root route's component: every route renders inside the app's error boundary. */
function RootLayout(): React.JSX.Element {
  return (
    <AppErrorBoundary>
      <Outlet />
    </AppErrorBoundary>
  );
}

/**
 * The signed-in routes' layout: the shell around the page, when both the session source
 * and the shell sources are given; the page alone otherwise.
 */
function shellComponent(
  session: SessionSource | undefined,
  shell: ShellSources | undefined,
): RouteComponent {
  if (session === undefined || shell === undefined) return Outlet;
  return function ShellLayout(): React.JSX.Element {
    return (
      <AppShell {...shell} session={session}>
        <Outlet />
      </AppShell>
    );
  };
}

function buildRouteTree(
  history: RouterHistory,
  pages: AppPageOptions,
  session: SessionSource | undefined,
  shell: ShellSources | undefined,
) {
  const rootRoute = createRootRoute({
    component: RootLayout,
    errorComponent: ErrorPage,
    notFoundComponent: NotFoundPage,
  });
  /** The session gate of the protected route at `path`; none without a session source. */
  const guard = (path: string) =>
    session === undefined ? undefined : sessionGuard(session, history, path);
  const tableGuard = guard('/catalog/$blueprint');
  /**
   * The gate, and the fragment as the history has it: the router's own copy is decoded in
   * part. In the route's context it changes in one step with the search, so the page never
   * sees the view of one URL with the filter of another.
   */
  const beforeTable = async () => {
    const tableHash = history.location.hash;
    return { ...(await tableGuard?.()), tableHash };
  };
  const page = <P extends string>(path: P, name: PageName) =>
    createRoute({ getParentRoute: () => rootRoute, path, component: routeComponent(pages[name]) });
  const shellRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: 'signed-in',
    component: shellComponent(session, shell),
  });

  return rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: 'sign-in',
      validateSearch: signInSearchSchema,
      search: { middlewares: [omitDefaultReturnTo] },
      component: routeComponent(pages.signIn),
    }),
    page('forgot-password', 'forgotPassword'),
    page('reset-password', 'resetPassword'),
    page('accept-invitation', 'acceptInvitation'),
    createRoute({
      getParentRoute: () => rootRoute,
      path: 'change-password',
      validateSearch: gatePageSearchSchema,
      beforeLoad: guard('/change-password'),
      component: changePasswordComponent(pages),
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: 'mfa/enrol',
      validateSearch: gatePageSearchSchema,
      beforeLoad: guard('/mfa/enrol'),
      component: routeComponent(pages.mfaEnrol),
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: 'step-up/complete',
      validateSearch: stepUpCompleteSearchSchema,
      component: routeComponent(pages.stepUpComplete),
    }),
    shellRoute.addChildren([
      createRoute({
        getParentRoute: () => shellRoute,
        path: '/',
        beforeLoad: guard('/'),
        component: routeComponent(pages.home),
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: 'catalog/$blueprint',
        validateSearch: tableSearchSchema,
        beforeLoad: beforeTable,
        component: routeComponent(pages.catalogTable),
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: 'catalog/$blueprint/$entity',
        validateSearch: entitySearchSchema,
        search: { middlewares: [stripSearchParams(ENTITY_SEARCH_DEFAULTS)] },
        beforeLoad: guard('/catalog/$blueprint/$entity'),
        component: routeComponent(pages.entity),
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: 'search',
        validateSearch: searchPageSearchSchema,
        beforeLoad: guard('/search'),
        component: routeComponent(pages.search),
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: 'settings/appearance',
        beforeLoad: guard('/settings/appearance'),
        component: routeComponent(pages.settingsAppearance),
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: 'settings/teams',
        beforeLoad: guard('/settings/teams'),
        component: routeComponent(pages.settingsTeams),
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: 'settings/teams/$team',
        beforeLoad: guard('/settings/teams/$team'),
        component: routeComponent(pages.settingsTeam),
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: 'settings/blueprints',
        beforeLoad: guard('/settings/blueprints'),
        component: routeComponent(pages.settingsBlueprints),
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: 'settings/blueprints/$blueprint',
        beforeLoad: guard('/settings/blueprints/$blueprint'),
        component: routeComponent(pages.settingsBlueprint),
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: 'new-blueprint',
        beforeLoad: guard('/new-blueprint'),
        component: routeComponent(pages.newBlueprint),
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: 'settings/integrations',
        beforeLoad: guard('/settings/integrations'),
        component: routeComponent(pages.settingsIntegrations),
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: 'settings/integrations/$integration',
        beforeLoad: guard('/settings/integrations/$integration'),
        component: routeComponent(pages.settingsIntegration),
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: 'settings/integrations/github/connected',
        validateSearch: connectionReturnSearchSchema,
        beforeLoad: guard('/settings/integrations/github/connected'),
        component: routeComponent(pages.settingsIntegrationConnected),
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: 'workflows',
        validateSearch: runsSearchSchema,
        beforeLoad: guard('/workflows'),
        component: routeComponent(pages.workflows),
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: 'workflows/$workflow',
        validateSearch: workflowSearchSchema,
        beforeLoad: guard('/workflows/$workflow'),
        component: routeComponent(pages.workflow),
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: 'workflow-runs/$run',
        beforeLoad: guard('/workflow-runs/$run'),
        component: routeComponent(pages.workflowRun),
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: 'new-workflow',
        beforeLoad: guard('/new-workflow'),
        component: routeComponent(pages.newWorkflow),
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: 'settings/workflow-secrets',
        beforeLoad: guard('/settings/workflow-secrets'),
        component: routeComponent(pages.settingsWorkflowSecrets),
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: 'settings/audit-log',
        validateSearch: auditLogSearchSchema,
        beforeLoad: guard('/settings/audit-log'),
        component: routeComponent(pages.settingsAuditLog),
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: 'scorecards',
        validateSearch: scorecardsSearchSchema,
        search: { middlewares: [stripSearchParams(SCORECARDS_SEARCH_DEFAULTS)] },
        beforeLoad: guard('/scorecards'),
        component: routeComponent(pages.scorecards),
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: 'scorecards/$blueprint/$scorecard',
        beforeLoad: guard('/scorecards/$blueprint/$scorecard'),
        component: routeComponent(pages.scorecard),
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: 'new-scorecard',
        validateSearch: newScorecardSearchSchema,
        beforeLoad: guard('/new-scorecard'),
        component: routeComponent(pages.newScorecard),
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: 'scorecard-groups/$group',
        beforeLoad: guard('/scorecard-groups/$group'),
        component: routeComponent(pages.scorecardGroup),
      }),
      createRoute({
        getParentRoute: () => shellRoute,
        path: 'new-scorecard-group',
        beforeLoad: guard('/new-scorecard-group'),
        component: routeComponent(pages.newScorecardGroup),
      }),
    ]),
  ]);
}

function buildRouter(
  history: RouterHistory,
  pages: AppPageOptions,
  session: SessionSource | undefined,
  shell: ShellSources | undefined,
) {
  return createRouter({
    routeTree: buildRouteTree(history, pages, session, shell),
    history,
    pathParamsAllowedCharacters: ['@', ':', '='],
    parseSearch,
    stringifySearch,
  });
}

export type AppRouter = ReturnType<typeof buildRouter>;

/** Every key of `AppPageOptions`: the slots and the expired-password page. */
const PAGE_OPTION_NAMES = [...PAGE_NAMES, 'passwordExpired'] as const;

/**
 * The app router over `history`, each slot rendering `pages[name]` or its default. With
 * `session`, the protected routes run the session gate; without it, none reads a session.
 * With `session` and `shell`, the signed-in routes render inside the app shell, which
 * uses `session.queryClient`.
 */
export function createAppRouter(options: {
  history: RouterHistory;
  pages?: Partial<AppPageOptions>;
  session?: SessionSource;
  shell?: ShellSources;
}): AppRouter {
  const pages = { ...DEFAULT_PAGES };
  for (const name of PAGE_OPTION_NAMES) {
    const given = options.pages?.[name];
    if (given !== undefined) pages[name] = given;
  }
  return buildRouter(options.history, pages, options.session, options.shell);
}

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter;
  }
}
