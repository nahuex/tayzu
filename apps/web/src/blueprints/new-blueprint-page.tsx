/** `/new-blueprint` (061 design D1): the editor, with nothing in it. */
import { useRouter } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

import { useApiClient } from '../api/api-client-context.js';
import type { ApiClient } from '../api/client.js';
import { BackLink } from '../settings/back-link.js';

import { BlueprintEditor, type Saved } from './blueprint-editor.js';
import { useRefreshBlueprints } from './blueprint-queries.js';
import { definitionOf } from './definition.js';

const EMPTY: Saved = {
  definition: { title: { en: '' }, schema: { properties: {}, required: [] }, relations: {} },
  version: 0,
};

/** The server says what is wrong with it, and where. */
type CreateInput = Parameters<ApiClient['blueprints']['create']>[0];

const nobody = () => Promise.resolve([]);

export function NewBlueprintPage(): React.JSX.Element {
  const { t } = useTranslation('blueprints');
  const apiClient = useApiClient();
  const router = useRouter();
  const refresh = useRefreshBlueprints();
  return (
    <div className="flex w-full max-w-4xl flex-col gap-6 p-6">
      <BackLink to="/settings/blueprints">{t('title')}</BackLink>
      <h1 className="text-2xl font-semibold">{t('new')}</h1>
      <BlueprintEditor
        identifier={undefined}
        start={EMPTY}
        findScorecards={nobody}
        save={async ({ identifier, definition }) => {
          const saved = await apiClient.blueprints.create({
            ...definition,
            identifier,
          } as unknown as CreateInput);
          await refresh();
          // It is saved, so there is nothing to ask about.
          void router.navigate({
            to: '/settings/blueprints/$blueprint',
            params: { blueprint: saved.identifier },
            ignoreBlocker: true,
          });
          return { definition: definitionOf(saved), version: saved.version };
        }}
      />
    </div>
  );
}
