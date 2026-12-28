/** What a step asks to people, who can answer it, and who did (055 design D8). */
import { useTranslation } from 'react-i18next';

import { Field } from '../catalog/field.js';

import { JsonDetails } from './json-details.js';
import { useDateText, usePersonName } from './workflow-labels.js';
import type { NodeRun } from './workflow-queries.js';

type Asks = NonNullable<NodeRun['asks']>;
type Response = NodeRun['responses'][number];

function Responders({ asks }: { readonly asks: Asks }): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const { roles, teams, users } = asks.responders;
  const texts = [
    ...roles.map((role) => t('step.responders.role', { role })),
    ...teams.map((team) => t('step.responders.team', { team })),
    ...users,
    ...(asks.allowLauncher ? [t('step.responders.launcher')] : []),
  ];
  return (
    <dl>
      <Field label={t('step.responders.title')}>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 wrap-anywhere">
          {texts.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ul>
      </Field>
    </dl>
  );
}

function Answer(props: { readonly response: Response; readonly asks: Asks }): React.JSX.Element {
  const { button, inputs, responder, respondedAt } = props.response;
  const { t } = useTranslation('workflows');
  const dateText = useDateText();
  const name = usePersonName()(responder);
  const label = props.asks.buttons.find(({ identifier }) => identifier === button)?.label;
  const hasInputs = typeof inputs === 'object' && inputs !== null && Object.keys(inputs).length > 0;
  return (
    <li className="flex flex-col gap-1">
      <p className="wrap-anywhere">
        {t('step.answer', { name, button: label ?? button })}{' '}
        <time dateTime={respondedAt} className="text-muted-foreground">
          {dateText(respondedAt)}
        </time>
      </p>
      {hasInputs && <JsonDetails summary={t('run.values')} value={inputs} />}
    </li>
  );
}

export function StepAnswers(props: {
  readonly asks: Asks;
  readonly responses: readonly Response[];
}): React.JSX.Element {
  const { asks, responses } = props;
  const { t } = useTranslation('workflows');
  return (
    <>
      <p className="wrap-anywhere whitespace-pre-wrap">{asks.description}</p>
      <Responders asks={asks} />
      {responses.length > 0 && (
        <ul aria-label={t('step.answers')} className="flex flex-col gap-2">
          {responses.map((response) => (
            <Answer
              key={`${response.responder.type} ${response.responder.id}`}
              response={response}
              asks={asks}
            />
          ))}
        </ul>
      )}
    </>
  );
}
