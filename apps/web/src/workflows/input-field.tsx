/** One input of a launch: its label, its hint, its error and the control of its type. */
import { useTranslation } from 'react-i18next';

import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

import { FilterSelect } from '../catalog/filter-value.js';
import { currentLocale, localizedText } from '../i18n/i18n.js';
import { FormField, type ControlProps } from '../settings/form-field.js';

import {
  isList,
  kindOf,
  optionsOf,
  type Draft,
  type InputKind,
  type InputProblem,
} from './input-values.js';
import { ReferenceControl } from './reference-field.js';
import type { LaunchInput } from './workflow-queries.js';

/** The `type` of each control that is an `input`. The others are text areas. */
const INPUT_TYPES: Readonly<Partial<Record<InputKind, string>>> = {
  text: 'text',
  email: 'email',
  url: 'url',
  number: 'number',
  'date-time': 'datetime-local',
};

function ChoiceControl(props: {
  readonly control: ControlProps;
  readonly input: LaunchInput;
  readonly value: string;
  readonly onChange: (value: string) => void;
}): React.JSX.Element {
  const { t } = useTranslation('workflows');
  return (
    <FilterSelect
      {...props.control}
      value={props.value}
      onChange={(event) => {
        props.onChange(event.target.value);
      }}
    >
      {/* Also in a required one until something is chosen, so that nothing is chosen in silence. */}
      {(!props.input.required || props.value === '') && (
        <option value="">{t('input.choose')}</option>
      )}
      {optionsOf(props.input)?.map((option) => (
        <option key={String(option)} value={String(option)}>
          {String(option)}
        </option>
      ))}
    </FilterSelect>
  );
}

function InputControl(props: {
  readonly control: ControlProps;
  readonly input: LaunchInput;
  readonly title: string;
  readonly draft: Draft;
  readonly onChange: (draft: Draft) => void;
}): React.JSX.Element {
  const { control, input, draft, onChange } = props;
  if (typeof draft === 'boolean') {
    return (
      <input
        {...control}
        type="checkbox"
        className="size-4 shrink-0 self-start accent-primary"
        checked={draft}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
      />
    );
  }
  if (typeof draft !== 'string') {
    // Only a reference has a list of choices.
    if (input.reference === null) return <></>;
    return (
      <ReferenceControl
        control={control}
        title={props.title}
        reference={input.reference}
        isList={isList(input)}
        isRequired={input.required}
        chosen={draft}
        onChange={onChange}
      />
    );
  }
  const kind = kindOf(input);
  if (kind === 'choice') {
    return <ChoiceControl control={control} input={input} value={draft} onChange={onChange} />;
  }
  const type = INPUT_TYPES[kind];
  if (type === undefined) {
    return (
      <Textarea
        {...control}
        value={draft}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
    );
  }
  return (
    <Input
      {...control}
      name={input.identifier}
      type={type}
      {...(kind === 'number' && { step: 'any' })}
      value={draft}
      onChange={(event) => {
        onChange(event.target.value);
      }}
    />
  );
}

/** The contract only says that a definition is an object. Its title is as in the catalog. */
function titleOf({ identifier, definition }: LaunchInput, locale: 'en' | 'es'): string {
  const title = definition['title'] as { en: string; es?: string } | undefined;
  return title === undefined ? identifier : localizedText(title, locale);
}

export function InputField(props: {
  readonly input: LaunchInput;
  readonly draft: Draft;
  readonly problem: InputProblem | undefined;
  readonly onChange: (draft: Draft) => void;
}): React.JSX.Element {
  const { input, problem } = props;
  const { t, i18n } = useTranslation('workflows');
  const title = titleOf(input, currentLocale(i18n));
  const kind = kindOf(input);
  const hint = [
    input.description,
    kind === 'list' || kind === 'object' ? t(`input.hint.${kind}`) : null,
  ]
    .filter((part) => part !== null)
    .join(' ');
  return (
    <FormField
      label={input.required ? t('input.required', { title }) : title}
      {...(hint !== '' && { hint })}
      error={problem && t(`input.error.${problem}`)}
    >
      {(control) => (
        <InputControl
          control={control}
          input={input}
          title={title}
          draft={props.draft}
          onChange={props.onChange}
        />
      )}
    </FormField>
  );
}
