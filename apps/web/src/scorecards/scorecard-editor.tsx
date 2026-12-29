/** The JSON of a scorecard, of one that exists or of a new one (012 design D8). */
import { useTranslation } from 'react-i18next';

import { TextEditor, type SavedText } from '../settings/text-editor.js';

import { DeadlineHint } from './deadline-hint.js';
import { readScorecard, savedTextOf } from './scorecard-json.js';
import type { ScorecardDetail } from './scorecard-queries.js';

export function ScorecardEditor(props: {
  readonly blueprint: string;
  readonly start: SavedText;
  /** The text of the button. */
  readonly action: string;
  /** Sends the definition, and gives its new version. */
  readonly save: (definition: Record<string, unknown>, version: number) => Promise<number>;
  readonly onSaved: () => void;
  /** Reads the scorecard again. `undefined` when it failed. */
  readonly loadSaved?: () => Promise<ScorecardDetail | undefined>;
}): React.JSX.Element {
  const { blueprint, save, loadSaved } = props;
  const { t } = useTranslation('scorecards');
  return (
    <>
      <DeadlineHint />
      <TextEditor
        start={props.start}
        root=""
        texts={{
          label: t('definition.label'),
          save: props.action,
          saved: t('definition.saved'),
          leave: t('definition.leave'),
          fault: (fault) => t(`definition.fault.${fault.kind}`, { ...fault }),
        }}
        failure={{
          texts: 'scorecards',
          keys: {
            server: 'definition.error.save',
            conflict: 'definition.error.conflict',
            limit: 'definition.error.limit',
            codes: { CATALOG_ALREADY_EXISTS: 'definition.error.taken' },
          },
        }}
        save={async (text, version) => save(readScorecard(text, blueprint), version)}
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
    </>
  );
}
