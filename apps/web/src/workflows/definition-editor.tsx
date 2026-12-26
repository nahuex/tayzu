/** The JSON of a workflow, of one that exists or of a new one (006 design D12 and D14). */
import { useTranslation } from 'react-i18next';

import { withStepUp } from '../state/step-up.js';
import { TextEditor, type SavedText } from '../settings/text-editor.js';

import { definitionToText, readDefinition } from './definition-json.js';
import type { WorkflowDetail } from './workflow-queries.js';

const savedTextOf = ({ definition, version }: WorkflowDetail): SavedText => ({
  text: definitionToText(definition),
  version,
});

export function DefinitionEditor(props: {
  readonly start: SavedText;
  /** The text of the button. */
  readonly action: string;
  /** Sends the definition, and gives its new version. */
  readonly save: (definition: unknown, version: number) => Promise<number>;
  readonly onSaved: () => void;
  /** Reads the workflow again. `undefined` when it failed. */
  readonly loadSaved?: () => Promise<WorkflowDetail | undefined>;
}): React.JSX.Element {
  const { save, loadSaved } = props;
  const { t } = useTranslation('workflows');
  return (
    <TextEditor
      start={props.start}
      root="/definition"
      texts={{
        label: t('definition.label'),
        save: props.action,
        saved: t('definition.saved'),
        leave: t('definition.leave'),
        fault: (fault) => t(`definition.fault.${fault.kind}`, { ...fault }),
      }}
      failure={{
        texts: 'workflows',
        keys: {
          server: 'definition.error.save',
          conflict: 'definition.error.conflict',
          limit: 'definition.error.limit',
          codes: { CATALOG_ALREADY_EXISTS: 'definition.error.taken' },
        },
      }}
      save={(text, version) => {
        const definition = readDefinition(text);
        return withStepUp(() => save(definition, version));
      }}
      onSaved={props.onSaved}
      {...(loadSaved !== undefined && {
        loadSaved: {
          text: t('definition.loadSaved'),
          read: async () => {
            const saved = await loadSaved();
            return saved && savedTextOf(saved);
          },
        },
      })}
    />
  );
}
