/**
 * `/new-scorecard` (012 design D8): the editor of a definition, with an example of the blueprint. The
 * blueprint is in the URL, so choosing another one asks first when there is a text that is not saved.
 */
import { useQuery } from '@tanstack/react-query';
import { useRouter, useSearch } from '@tanstack/react-router';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';

import { useApiClient } from '../api/api-client-context.js';
import { sidebarBlueprintsQuery, systemLast } from '../app/blueprint-sidebar.js';
import { NotFoundPage } from '../app/not-found-page.js';
import { newScorecardSearchSchema } from '../app/search-params.js';
import { currentLocale, localizedText } from '../i18n/i18n.js';
import { BackLink } from '../settings/back-link.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';
import { definitionToText } from '../workflows/definition-json.js';

import { exampleFor } from './example-scorecard.js';
import { ScorecardEditor } from './scorecard-editor.js';
import {
  blueprintScorecardsQuery,
  useAllScorecards,
  useRefreshScorecards,
} from './scorecard-queries.js';

function NewDefinition({ blueprint }: { readonly blueprint: string }): React.JSX.Element {
  const { t } = useTranslation('scorecards');
  const apiClient = useApiClient();
  const router = useRouter();
  const refresh = useRefreshScorecards();
  const query = useQuery({
    queryKey: ['blueprints', 'get', { blueprint }],
    queryFn: () => apiClient.blueprints.get({ blueprint }),
  });
  const own = useQuery(blueprintScorecardsQuery(apiClient, blueprint));
  // A moderator may create one only in their blueprints. When nobody knows, the server decides.
  if (own.data?.canCreate === false) {
    return <FailureAlert texts="scorecards" messageKey="error.forbidden" />;
  }
  if (query.data === undefined || own.isPending) {
    return query.isError ? (
      <FailureAlert
        texts="scorecards"
        messageKey={failureKey(query.error, {
          server: 'error.loadBlueprint',
          notFound: 'error.loadBlueprint',
        })}
      />
    ) : (
      <p role="status" aria-busy="true">
        {t('loading')}
      </p>
    );
  }
  return (
    <ScorecardEditor
      blueprint={blueprint}
      start={{ text: definitionToText(exampleFor(query.data)), version: 0 }}
      action={t('definition.create')}
      save={async (definition) => {
        const { identifier, version } = await apiClient.scorecards.create({
          ...definition,
          blueprint,
        });
        // The text is saved, so there is nothing to ask about.
        void router.navigate({
          to: '/scorecards/$blueprint/$scorecard',
          params: { blueprint, scorecard: identifier },
          ignoreBlocker: true,
        });
        return version;
      }}
      onSaved={() => {
        void refresh();
      }}
    />
  );
}

export function NewScorecardPage(): React.JSX.Element {
  const { t, i18n } = useTranslation('scorecards');
  const locale = currentLocale(i18n);
  const router = useRouter();
  const selectId = useId();
  // `unknown`: the hook is typed `any` inside the tree that the router type comes from.
  const rawSearch: unknown = useSearch({ strict: false });
  const { blueprint } = newScorecardSearchSchema.parse(rawSearch);
  const blueprints = useQuery(sidebarBlueprintsQuery(useApiClient())).data?.items ?? [];
  const canCreate = useAllScorecards().data?.pages[0]?.canCreate;
  if (canCreate === false) return <NotFoundPage />;
  const isListed = blueprints.some(({ identifier }) => identifier === blueprint);
  return (
    <div className="flex w-full max-w-4xl flex-col gap-6 p-6">
      <BackLink to="/scorecards">{t('title')}</BackLink>
      <h1 className="text-2xl font-semibold">{t('list.new')}</h1>
      <div className="flex max-w-sm flex-col gap-1 text-sm">
        <label htmlFor={selectId}>{t('definition.blueprint')}</label>
        <select
          id={selectId}
          value={blueprint ?? ''}
          onChange={(event) => {
            void router.navigate({
              to: '/new-scorecard',
              search: { blueprint: event.target.value },
              replace: true,
            });
          }}
          className="h-9 rounded-lg border border-input bg-background px-2"
        >
          <option value="" disabled>
            {t('definition.choose')}
          </option>
          {blueprint !== undefined && !isListed && <option value={blueprint}>{blueprint}</option>}
          {systemLast(blueprints).map(({ identifier, title }) => (
            <option key={identifier} value={identifier}>
              {localizedText(title, locale)}
            </option>
          ))}
        </select>
      </div>
      {blueprint !== undefined && <NewDefinition key={blueprint} blueprint={blueprint} />}
    </div>
  );
}
