/** `/new-workflow` (006 design D14): the editor of a definition, with an example to start from. */
import { useRouter } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

import { useApiClient } from '../api/api-client-context.js';
import { BackLink } from '../settings/back-link.js';

import { DefinitionEditor } from './definition-editor.js';
import { definitionToText } from './definition-json.js';
import { useRefreshWorkflows } from './workflow-queries.js';

/** The smallest one that does something: a form with a text, and an entity with it. */
const EXAMPLE = {
  identifier: 'record-service',
  title: 'Record a service',
  nodes: [
    {
      identifier: 'form',
      config: {
        type: 'SELF_SERVE_TRIGGER',
        published: true,
        userInputs: {
          properties: { name: { type: 'string', title: 'Name' } },
          required: ['name'],
        },
      },
    },
    {
      identifier: 'record',
      title: 'Record',
      config: {
        type: 'UPSERT_ENTITY',
        blueprintIdentifier: 'service',
        mapping: { identifier: '{{ .workflowRun.id }}', title: '{{ .outputs.trigger.name }}' },
      },
    },
  ],
  connections: [{ sourceIdentifier: 'form', targetIdentifier: 'record' }],
};

export function NewWorkflowPage(): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const apiClient = useApiClient();
  const router = useRouter();
  const refresh = useRefreshWorkflows();
  return (
    <div className="flex w-full max-w-4xl flex-col gap-6 p-6">
      <BackLink to="/workflows">{t('title')}</BackLink>
      <h1 className="text-2xl font-semibold">{t('list.new')}</h1>
      <DefinitionEditor
        start={{ text: definitionToText(EXAMPLE), version: 0 }}
        action={t('definition.create')}
        save={async (definition) => {
          const { identifier, version } = await apiClient.workflows.create({ definition });
          // The text is saved, so there is nothing to ask about.
          void router.navigate({
            to: '/workflows/$workflow',
            params: { workflow: identifier },
            ignoreBlocker: true,
          });
          return version;
        }}
        onSaved={() => {
          void refresh();
        }}
      />
    </div>
  );
}
