/** The JSON of a group, of one that exists or of a new one (013 design D9). */
import { useTranslation } from 'react-i18next';

import { exceededLimit, refusedBlueprint, takenScorecard } from '../api/errors.js';
import { TextEditor, type SavedText } from '../settings/text-editor.js';

import { DeadlineHint } from './deadline-hint.js';
import { readGroup } from './group-json.js';

/** Which of the scorecards the refusal is about, when the API says it. */
function namesIn(error: unknown): Readonly<Record<string, string>> {
  const scorecard = takenScorecard(error);
  const blueprint = refusedBlueprint(error);
  return {
    ...(scorecard !== undefined && { scorecard }),
    ...(blueprint !== undefined && { blueprint }),
  };
}

function limitKey(error: unknown): string {
  return exceededLimit(error) === 'scorecard.maxPerBlueprint'
    ? 'group.error.full'
    : 'group.error.limit';
}

export function GroupEditor(props: {
  readonly start: SavedText;
  /** The text of the button. */
  readonly action: string;
  /** Sends the definition, and gives its new version. */
  readonly save: (definition: Record<string, unknown>, version: number) => Promise<number>;
  readonly onSaved: () => void;
  /** Reads the group again. `undefined` when it failed. */
  readonly loadSaved?: () => Promise<SavedText | undefined>;
}): React.JSX.Element {
  const { save, loadSaved } = props;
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
          fault: (fault, error) => {
            const names = namesIn(error);
            const isOfOne = fault.kind === 'refused' && names['blueprint'] !== undefined;
            return t(isOfOne ? 'group.fault.refusedBy' : `definition.fault.${fault.kind}`, {
              ...fault,
              ...names,
            });
          },
        }}
        failure={{
          texts: 'scorecards',
          keys: (error) => ({
            server: 'definition.error.save',
            conflict: 'group.error.conflict',
            limit: limitKey(error),
            codes: {
              CATALOG_ALREADY_EXISTS:
                takenScorecard(error) === undefined
                  ? 'group.error.taken'
                  : 'group.error.takenScorecard',
            },
          }),
          values: namesIn,
        }}
        save={async (text, version) => save(readGroup(text), version)}
        onSaved={props.onSaved}
        {...(loadSaved !== undefined && {
          loadSaved: { text: t('definition.loadSaved'), read: loadSaved },
        })}
      />
    </>
  );
}
