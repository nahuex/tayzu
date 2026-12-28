/** `/scorecards/$blueprint/$scorecard` (012 design D8): its numbers, and its JSON for who may change it. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useRouter } from '@tanstack/react-router';
import { useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { useApiClient } from '../api/api-client-context.js';
import { toApiError } from '../api/errors.js';
import { sidebarBlueprintsQuery } from '../app/blueprint-sidebar.js';
import { NotFoundPage } from '../app/not-found-page.js';
import { currentLocale, localizedText } from '../i18n/i18n.js';
import { BackLink } from '../settings/back-link.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import { DeleteScorecard } from './delete-scorecard.js';
import { ScorecardEditor } from './scorecard-editor.js';
import { savedTextOf } from './scorecard-json.js';
import { scorecardQuery, useRefreshScorecards, type ScorecardDetail } from './scorecard-queries.js';
import { SummarySection } from './summary-section.js';

function Header({ scorecard }: { readonly scorecard: ScorecardDetail }): React.JSX.Element {
  const { blueprint, identifier, title, canUpdate } = scorecard;
  const { i18n } = useTranslation('scorecards');
  const router = useRouter();
  const queryClient = useQueryClient();
  const refresh = useRefreshScorecards();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const found = useQuery(sidebarBlueprintsQuery(useApiClient())).data?.items.find(
    (item) => item.identifier === blueprint,
  );

  const leaveDeleted = async (): Promise<void> => {
    // Its definition is gone, so there is nothing to ask about.
    await router.navigate({ to: '/scorecards', ignoreBlocker: true });
    queryClient.removeQueries({ queryKey: ['scorecards'], type: 'inactive' });
    await refresh();
  };

  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="text-2xl font-semibold wrap-anywhere outline-none"
        >
          {title}
        </h1>
        <Link
          to="/catalog/$blueprint"
          params={{ blueprint }}
          className="self-start text-sm underline underline-offset-4"
        >
          {found === undefined ? blueprint : localizedText(found.title, currentLocale(i18n))}
        </Link>
      </div>
      {canUpdate && (
        <DeleteScorecard
          blueprint={blueprint}
          scorecard={identifier}
          title={title}
          fallbackFocus={headingRef}
          onDeleted={() => {
            void leaveDeleted();
          }}
        />
      )}
    </div>
  );
}

function Definition(props: {
  readonly scorecard: ScorecardDetail;
  readonly loadSaved: () => Promise<ScorecardDetail | undefined>;
}): React.JSX.Element {
  const { scorecard } = props;
  const { blueprint, identifier } = scorecard;
  const { t } = useTranslation('scorecards');
  const apiClient = useApiClient();
  const refresh = useRefreshScorecards();
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <h2 id={headingId} className="text-lg font-semibold">
        {t('definition.title')}
      </h2>
      <ScorecardEditor
        blueprint={blueprint}
        start={savedTextOf(scorecard)}
        action={t('definition.save')}
        save={async (definition, expectedVersion) => {
          const saved = await apiClient.scorecards.update({
            ...definition,
            blueprint,
            scorecard: identifier,
            expectedVersion,
          });
          return saved.version;
        }}
        onSaved={() => {
          void refresh();
        }}
        loadSaved={props.loadSaved}
      />
    </section>
  );
}

function ScorecardContent(props: {
  readonly blueprint: string;
  readonly scorecard: string;
}): React.JSX.Element {
  const { t } = useTranslation('scorecards');
  const query = useQuery(scorecardQuery(useApiClient(), props.blueprint, props.scorecard));
  const { data: scorecard, error } = query;

  if (error !== null && toApiError(error).kind === 'not_found') return <NotFoundPage />;

  const loadSaved = async () => {
    const { isSuccess, data } = await query.refetch();
    return isSuccess ? data : undefined;
  };

  return (
    <div className="flex w-full max-w-4xl flex-col gap-8 p-6">
      <div className="flex flex-col gap-3">
        <BackLink to="/scorecards">{t('title')}</BackLink>
        {scorecard !== undefined && <Header scorecard={scorecard} />}
      </div>
      {query.isError && (
        <FailureAlert
          texts="scorecards"
          messageKey={failureKey(error, { server: 'error.loadOne' })}
        />
      )}
      {query.isPending && (
        <p role="status" aria-busy="true">
          {t('loading')}
        </p>
      )}
      {/* Asked for at the same time as the scorecard. */}
      {!query.isError && <SummarySection blueprint={props.blueprint} scorecard={props.scorecard} />}
      {/* The text starts from a fresh read. */}
      {scorecard?.canUpdate === true && query.isFetchedAfterMount && (
        <Definition scorecard={scorecard} loadSaved={loadSaved} />
      )}
    </div>
  );
}

export function ScorecardPage(): React.JSX.Element {
  // `unknown`: the hook is typed `any` inside the tree that the router type comes from.
  const params: unknown = useParams({ strict: false });
  const { blueprint, scorecard } = params as { blueprint: string; scorecard: string };
  // Another scorecard starts with nothing of this one.
  return (
    <ScorecardContent
      key={JSON.stringify([blueprint, scorecard])}
      blueprint={blueprint}
      scorecard={scorecard}
    />
  );
}
