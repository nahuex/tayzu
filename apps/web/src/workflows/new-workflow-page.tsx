/** `/new-workflow` (006 design D14): the editor of a definition, with a form to start from. */
import { useRouter } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

import { useApiClient } from '../api/api-client-context.js';
import { BackLink } from '../settings/back-link.js';

import { DefinitionEditor } from './definition-editor.js';
import { definitionToText } from './definition-json.js';
import { useRefreshWorkflows } from './workflow-queries.js';

/** A form and nothing else, which is a workflow that can be saved and launched (008 task 4.6). */
const newDefinition = (title: string, form: string) => ({
  identifier: 'new-workflow',
  title,
  nodes: [
    { identifier: 'form', title: form, config: { type: 'SELF_SERVE_TRIGGER', published: true } },
  ],
  connections: [],
});

export function NewWorkflowPage(): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const apiClient = useApiClient();
  const router = useRouter();
  const refresh = useRefreshWorkflows();
  return (
    <div className="flex w-full max-w-6xl flex-col gap-6 p-6">
      <BackLink to="/workflows">{t('title')}</BackLink>
      <h1 className="text-2xl font-semibold">{t('list.new')}</h1>
      <DefinitionEditor
        start={{
          text: definitionToText(
            newDefinition(t('graph.new.title'), t('graph.type.SELF_SERVE_TRIGGER')),
          ),
          version: 0,
        }}
        isNew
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
