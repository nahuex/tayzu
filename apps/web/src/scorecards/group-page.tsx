/** `/scorecard-groups/$group` (013 design D9): its numbers, and its JSON for who may change it. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useRouter } from '@tanstack/react-router';
import { useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { useApiClient } from '../api/api-client-context.js';
import { toApiError } from '../api/errors.js';
import { NotFoundPage } from '../app/not-found-page.js';
import { BackLink } from '../settings/back-link.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import { DeleteButton } from './delete-button.js';
import { GroupEditor } from './group-editor.js';
import { savedTextOfGroup } from './group-json.js';
import { GroupNumbers } from './group-numbers.js';
import { groupQuery, type GroupDetail } from './group-queries.js';
import { ALL_SCORECARDS, useRefreshScorecards } from './scorecard-queries.js';

function Header({ group }: { readonly group: GroupDetail }): React.JSX.Element {
  const { identifier, title, members } = group;
  const { t } = useTranslation('scorecards');
  const apiClient = useApiClient();
  const router = useRouter();
  const queryClient = useQueryClient();
  const refresh = useRefreshScorecards();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const mutation = useMutation({
    mutationFn: () => apiClient.scorecardGroups.delete({ group: identifier }),
  });

  const leaveDeleted = async (): Promise<void> => {
    // Its definition is gone, so there is nothing to ask about.
    await router.navigate({
      to: '/scorecards',
      search: { tab: 'groups' },
      ignoreBlocker: true,
    });
    queryClient.removeQueries({ queryKey: ALL_SCORECARDS, type: 'inactive' });
    await refresh();
  };

  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <h1
        ref={headingRef}
        tabIndex={-1}
        className="min-w-0 text-2xl font-semibold wrap-anywhere outline-none"
      >
        {title}
      </h1>
      {group.canUpdate && (
        <DeleteButton
          title={title}
          description={t('group.delete', { count: members.length })}
          mutation={mutation}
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
  readonly group: GroupDetail;
  readonly loadSaved: () => Promise<GroupDetail | undefined>;
}): React.JSX.Element {
  const { group, loadSaved } = props;
  const { t } = useTranslation('scorecards');
  const apiClient = useApiClient();
  const refresh = useRefreshScorecards();
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <h2 id={headingId} className="text-lg font-semibold">
        {t('definition.title')}
      </h2>
      <GroupEditor
        start={savedTextOfGroup(group)}
        action={t('definition.save')}
        save={async (definition, expectedVersion) => {
          const saved = await apiClient.scorecardGroups.update({
            ...definition,
            group: group.identifier,
            expectedVersion,
          });
          return saved.version;
        }}
        onSaved={() => {
          void refresh();
        }}
        loadSaved={async () => {
          const saved = await loadSaved();
          return saved && savedTextOfGroup(saved);
        }}
      />
    </section>
  );
}

function GroupContent({ identifier }: { readonly identifier: string }): React.JSX.Element {
  const { t } = useTranslation('scorecards');
  const query = useQuery(groupQuery(useApiClient(), identifier));
  const { data: group, error } = query;

  if (error !== null && toApiError(error).kind === 'not_found') return <NotFoundPage />;

  const loadSaved = async () => {
    const { isSuccess, data } = await query.refetch();
    return isSuccess ? data : undefined;
  };

  return (
    <div className="flex w-full max-w-4xl flex-col gap-8 p-6">
      <div className="flex flex-col gap-3">
        <BackLink to="/scorecards" search={{ tab: 'groups' }}>
          {t('group.title')}
        </BackLink>
        {group !== undefined && <Header group={group} />}
      </div>
      {query.isError && (
        <FailureAlert
          texts="scorecards"
          messageKey={failureKey(error, { server: 'group.error.loadOne' })}
        />
      )}
      {query.isPending && (
        <p role="status" aria-busy="true">
          {t('loading')}
        </p>
      )}
      {group !== undefined && !query.isError && <GroupNumbers group={group} />}
      {/* The text starts from a fresh read. */}
      {group?.canUpdate === true && query.isFetchedAfterMount && (
        <Definition group={group} loadSaved={loadSaved} />
      )}
    </div>
  );
}

export function GroupPage(): React.JSX.Element {
  // `unknown`: the hook is typed `any` inside the tree that the router type comes from.
  const params: unknown = useParams({ strict: false });
  const { group } = params as { group: string };
  // Another group starts with nothing of this one.
  return <GroupContent key={group} identifier={group} />;
}
