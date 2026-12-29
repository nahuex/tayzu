/** The values of some fields, only as text (010 design D7). */
import { useTranslation } from 'react-i18next';

import { currentLocale } from '../i18n/i18n.js';

import { useValueText } from './fixed-value.js';
import { titleOf } from './input-field.js';
import type { Inputs } from './use-inputs-form.js';
import type { LaunchInput } from './workflow-queries.js';

export function ValuesList(props: {
  readonly inputs: readonly LaunchInput[];
  readonly values: Inputs;
}): React.JSX.Element {
  const { t, i18n } = useTranslation('workflows');
  const textOf = useValueText();
  return (
    <dl className="flex flex-col gap-2 text-sm">
      {props.inputs.map((input) => {
        const text = textOf(props.values[input.identifier]);
        return (
          <div key={input.identifier}>
            <dt className="font-medium wrap-anywhere">{titleOf(input, currentLocale(i18n))}</dt>
            <dd className="wrap-anywhere whitespace-pre-wrap text-muted-foreground">
              {text === '' ? t('link.empty') : text}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
