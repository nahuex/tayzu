/** `/settings/blueprints/$blueprint` (061 design D1): the editor of one that is saved. */
import { useQuery } from '@tanstack/react-query';
import { Link, useParams, useRouter } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useApiClient } from '../api/api-client-context.js';
import type { Me } from '../api/auth-client.js';
import { toApiError } from '../api/errors.js';
import { NotFoundPage } from '../app/not-found-page.js';
import { useMe } from '../app/use-me.js';
import type { Blueprint } from '../catalog/filter-fields.js';
import { currentLocale, localizedText } from '../i18n/i18n.js';
import { BackLink } from '../settings/back-link.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';
import {
  clearBlueprintDraft,
  keepBlueprintDraft,
  readBlueprintDraft,
} from '../state/blueprint-draft.js';
import { withStepUp } from '../state/step-up.js';

import { BlueprintEditor, type Saved } from './blueprint-editor.js';
import { blueprintQuery, useFindScorecards, useRefreshBlueprints } from './blueprint-queries.js';
import { isSystem } from './catalog.js';
import { definitionOf } from './definition.js';
import { DeleteBlueprint } from './delete-blueprint.js';
import { PermissionsTab } from './permissions-tab.js';

const savedOf = (blueprint: Blueprint): Saved => ({
  definition: definitionOf(blueprint),
  version: blueprint.version,
});

function Editor(props: {
  readonly blueprint: Blueprint;
  readonly me: Me;
  readonly loadSaved: () => Promise<Blueprint | undefined>;
}): React.JSX.Element {
  const { blueprint, me } = props;
  const { identifier } = blueprint;
  const apiClient = useApiClient();
  const refresh = useRefreshBlueprints();
  const findScorecards = useFindScorecards(identifier);
  const owner = { organization: me.organization.id, person: me.user.id, blueprint: identifier };
  const [kept] = useState(() => readBlueprintDraft(owner));
  const permissionsOwner = { ...owner, blueprint: `${identifier}/permissions` };
  const [keptPermissions] = useState(() => readBlueprintDraft(permissionsOwner));
  // Only when it is on the page, because React can start a first render again. Whatever it was, it
  // is of no use later: a reload starts with what is saved.
  useEffect(clearBlueprintDraft, []);
  const [start] = useState(() => savedOf(blueprint));
  const failed = Object.fromEntries(
    Object.entries(blueprint.computed ?? {}).flatMap(([name, { failed: count }]) =>
      count === undefined ? [] : [[name, count]],
    ),
  );
  return (
    <BlueprintEditor
      identifier={identifier}
      start={start}
      kept={kept}
      failed={failed}
      findScorecards={findScorecards}
      save={async ({ definition, version }, beforeLeaving) => {
        const saved = await withStepUp(
          () =>
            apiClient.blueprints.update({
              ...definition,
              blueprint: identifier,
              expectedVersion: version,
            }),
          beforeLeaving,
        );
        void refresh();
        return savedOf(saved);
      }}
      keep={(text, version) => keepBlueprintDraft({ ...owner, version, text })}
      loadSaved={async () => {
        const saved = await props.loadSaved();
        return saved && savedOf(saved);
      }}
      permissions={{
        startsOpen: keptPermissions !== undefined,
        content: (saved) => (
          <PermissionsTab
            blueprint={identifier}
            definition={saved}
            kept={keptPermissions}
            keep={(draft) => keepBlueprintDraft({ ...permissionsOwner, ...draft })}
          />
        ),
      }}
    />
  );
}

function BlueprintContent({ blueprint }: { readonly blueprint: string }): React.JSX.Element {
  const { t, i18n } = useTranslation('blueprints');
  const router = useRouter();
  const refresh = useRefreshBlueprints();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const me = useMe();
  const query = useQuery(blueprintQuery(useApiClient(), blueprint));
  const { data, error } = query;

  if (error !== null && toApiError(error).kind === 'not_found') return <NotFoundPage />;

  const leaveDeleted = async (): Promise<void> => {
    // Its definition is gone, so there is nothing to ask about.
    await router.navigate({ to: '/settings/blueprints', ignoreBlocker: true });
    await refresh();
  };
  const canChange = data !== undefined && !isSystem(blueprint);
  return (
    <div className="flex w-full max-w-4xl flex-col gap-6 p-6">
      <BackLink to="/settings/blueprints">{t('title')}</BackLink>
      {data !== undefined && (
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-1">
            <h1
              ref={headingRef}
              tabIndex={-1}
              className="text-2xl font-semibold wrap-anywhere outline-none"
            >
              {localizedText(data.title, currentLocale(i18n))}
            </h1>
            <p className="font-mono text-xs text-muted-foreground wrap-anywhere">{blueprint}</p>
            <Link
              to="/catalog/$blueprint"
              params={{ blueprint }}
              className="self-start text-sm underline underline-offset-4"
            >
              {t('table')}
            </Link>
          </div>
          {canChange && (
            <DeleteBlueprint
              blueprint={data}
              fallbackFocus={headingRef}
              onDeleted={() => {
                void leaveDeleted();
              }}
            />
          )}
        </div>
      )}
      {query.isError && (
        <FailureAlert texts="blueprints" messageKey={failureKey(error, { server: 'loadError' })} />
      )}
      {query.isPending && (
        <p role="status" aria-busy="true">
          {t('loading')}
        </p>
      )}
      {isSystem(blueprint) && data !== undefined && <p>{t('system')}</p>}
      {/* It starts from a fresh read. */}
      {canChange && me !== undefined && query.isFetchedAfterMount && (
        <Editor
          blueprint={data}
          me={me}
          loadSaved={async () => {
            const saved = await query.refetch();
            return saved.isSuccess ? saved.data : undefined;
          }}
        />
      )}
    </div>
  );
}

export function BlueprintPage(): React.JSX.Element {
  // `unknown`: the hook is typed `any` inside the tree that the router type comes from.
  const params: unknown = useParams({ strict: false });
  const { blueprint } = params as { blueprint: string };
  // Another blueprint starts with nothing of this one.
  return <BlueprintContent key={blueprint} blueprint={blueprint} />;
}
