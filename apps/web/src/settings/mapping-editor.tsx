/** The mapping of an integration, as YAML (004 design D3, D9 and D12). */
import { useTranslation } from 'react-i18next';

import { useApiClient } from '../api/api-client-context.js';
import { withStepUp } from '../state/step-up.js';

import { useRefreshIntegrations, type Integration } from './integration-queries.js';
import { mappingToText, readMapping } from './mapping-yaml.js';
import { TextEditor, type SavedText } from './text-editor.js';
import type { TextFault } from './text-fault.js';

const savedTextOf = ({ mapping, version }: Integration): SavedText => ({
  text: mappingToText(mapping),
  version,
});

const FAULT_KEYS = {
  syntax: 'integrations.mapping.error.yaml',
  refused: 'integrations.mapping.error.refused',
  whole: 'integrations.mapping.error.whole',
} as const satisfies Record<TextFault['kind'], string>;

export function MappingEditor(props: {
  readonly integration: Integration;
  /** Reads the integration again. `undefined` when it failed. */
  readonly loadSaved: () => Promise<Integration | undefined>;
}): React.JSX.Element {
  const { t } = useTranslation('common');
  const apiClient = useApiClient();
  const refresh = useRefreshIntegrations();
  return (
    <TextEditor
      start={savedTextOf(props.integration)}
      root="/mapping"
      texts={{
        label: t('integrations.mapping.label'),
        hint: t('integrations.mapping.hint'),
        save: t('integrations.mapping.save'),
        saved: t('integrations.mapping.saved'),
        leave: t('integrations.leave.description'),
        fault: (fault) => t(FAULT_KEYS[fault.kind], { ...fault }),
      }}
      failure={{
        texts: 'integrations',
        keys: { server: 'mapping.error.save', conflict: 'mapping.conflict' },
      }}
      save={async (text, expectedVersion) => {
        const mapping = readMapping(text);
        const { version } = await withStepUp(() =>
          apiClient.integrations.updateMapping({
            integration: props.integration.id,
            mapping,
            expectedVersion,
          }),
        );
        return version;
      }}
      onSaved={() => {
        void refresh();
      }}
      loadSaved={{
        text: t('integrations.mapping.loadSaved'),
        read: async () => {
          const saved = await props.loadSaved();
          return saved && savedTextOf(saved);
        },
      }}
    />
  );
}
