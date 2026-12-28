/** `/new-scorecard-group` (013 design D9): the editor of a definition, with an example. */
import { useQuery } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

import { useApiClient } from '../api/api-client-context.js';
import { sidebarBlueprintsQuery } from '../app/blueprint-sidebar.js';
import { NotFoundPage } from '../app/not-found-page.js';
import { BackLink } from '../settings/back-link.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';
import { definitionToText } from '../workflows/definition-json.js';

import { exampleGroupFor } from './example-scorecard.js';
import { GroupEditor } from './group-editor.js';
import { groupsQuery } from './group-queries.js';
import { useRefreshScorecards } from './scorecard-queries.js';

export function NewGroupPage(): React.JSX.Element {
  const { t } = useTranslation('scorecards');
  const apiClient = useApiClient();
  const router = useRouter();
  const refresh = useRefreshScorecards();
  const groups = useQuery(groupsQuery(apiClient));
  const blueprints = useQuery(sidebarBlueprintsQuery(apiClient));
  const { error } = blueprints;
  // When nobody knows, the server decides.
  if (groups.data?.canCreate === false) return <NotFoundPage />;
  const isReady = blueprints.data !== undefined && !groups.isPending;
  return (
    <div className="flex w-full max-w-4xl flex-col gap-6 p-6">
      <BackLink to="/scorecards" search={{ tab: 'groups' }}>
        {t('group.title')}
      </BackLink>
      <h1 className="text-2xl font-semibold">{t('group.new')}</h1>
      <p className="text-sm text-muted-foreground">{t('group.hint')}</p>
      {!isReady && error === null && (
        <p role="status" aria-busy="true">
          {t('loading')}
        </p>
      )}
      {blueprints.data === undefined && error !== null && (
        <FailureAlert
          texts="scorecards"
          messageKey={failureKey(error, { server: 'group.error.loadBlueprints' })}
        />
      )}
      {isReady && (
        <GroupEditor
          start={{ text: definitionToText(exampleGroupFor(blueprints.data.items)), version: 0 }}
          action={t('definition.create')}
          save={async (definition) => {
            const { identifier, version } = await apiClient.scorecardGroups.create(definition);
            // The text is saved, so there is nothing to ask about.
            void router.navigate({
              to: '/scorecard-groups/$group',
              params: { group: identifier },
              ignoreBlocker: true,
            });
            return version;
          }}
          onSaved={() => {
            void refresh();
          }}
        />
      )}
    </div>
  );
}
