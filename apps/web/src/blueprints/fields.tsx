/** The controls of the form of a blueprint, over one value of its JSON (061 design D3). */
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

import { FormField } from '../settings/form-field.js';
import { asText } from '../workflow-graph/json.js';
import { Flag, SELECT } from '../workflow-graph/step-field.js';

import type { Option } from './catalog.js';
import { type Path, titleIsEmpty, valueAt } from './definition.js';
import { type Editing, isRefusedAt } from './editing.js';

export function Fields(props: {
  readonly title: string;
  readonly hint?: string | undefined;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <fieldset className="flex min-w-0 flex-col gap-3 rounded-lg border p-3">
      <legend className="px-1 text-sm font-medium">{props.title}</legend>
      {props.hint !== undefined && <p className="text-sm text-muted-foreground">{props.hint}</p>}
      {props.children}
    </fieldset>
  );
}

interface ControlOf {
  readonly editing: Editing;
  readonly path: Path;
  readonly label: string;
  readonly hint?: string;
}

/** The title of an item, or of the blueprint, in both languages. */
export function TitleControls({ editing }: { readonly editing: Editing }): React.JSX.Element {
  const { t } = useTranslation('blueprints');
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <TextControl
        editing={editing}
        path={['title', 'en']}
        label={t('titleEn')}
        // The only thing that the form itself refuses in it.
        {...(titleIsEmpty(editing.item) && { error: t('fault.empty') })}
        isKept
      />
      <TextControl
        editing={editing}
        path={['title', 'es']}
        label={t('titleEs')}
        hint={t('optional')}
      />
    </div>
  );
}

const hintOf = (hint: string | undefined) => (hint === undefined ? {} : { hint });

export function TextControl(
  props: ControlOf & {
    /** It is there even with nothing in it. */
    readonly isKept?: boolean;
    /** A text of several lines, such as an expression. */
    readonly isCode?: boolean;
    readonly error?: string;
  },
): React.JSX.Element {
  const { editing, path } = props;
  const { t } = useTranslation('blueprints');
  const own = {
    value: asText(valueAt(editing.item, path)) ?? '',
    onChange: (event: { readonly target: { readonly value: string } }) => {
      const { value } = event.target;
      editing.set(path, value === '' && props.isKept !== true ? undefined : value, 'text');
    },
  };
  return (
    <FormField
      label={props.label}
      {...hintOf(props.hint)}
      error={isRefusedAt(editing, path) ? (props.error ?? t('fault.field')) : undefined}
    >
      {(control) =>
        props.isCode === true ? (
          <Textarea {...control} {...own} spellCheck={false} className="font-mono text-xs" />
        ) : (
          <Input {...control} {...own} autoComplete="off" />
        )
      }
    </FormField>
  );
}

/** What was typed, which can be no number yet. */
export function NumberControl(
  props: ControlOf & { readonly isWhole?: boolean },
): React.JSX.Element {
  const { editing, path, isWhole = false } = props;
  const { t } = useTranslation('blueprints');
  const value = valueAt(editing.item, path);
  const [typed, setTyped] = useState<{ readonly text: string; readonly value: unknown }>();
  // With another value in the definition, what was typed is old.
  const current = typed !== undefined && typed.value === value ? typed : undefined;
  const text = current?.text ?? (typeof value === 'number' ? String(value) : '');
  const isWrong = readNumber(text, isWhole) === undefined;
  const refusal = isRefusedAt(editing, path) ? t('fault.field') : undefined;
  return (
    <FormField
      label={props.label}
      {...hintOf(props.hint)}
      error={isWrong ? t(isWhole ? 'property.notWhole' : 'property.notNumber') : refusal}
    >
      {(control) => (
        <Input
          {...control}
          data-fault={isWrong || undefined}
          autoComplete="off"
          inputMode={isWhole ? 'numeric' : 'decimal'}
          value={text}
          onChange={(event) => {
            const next = event.target.value;
            const read = readNumber(next, isWhole);
            setTyped({ text: next, value: read === undefined ? value : read.number });
            if (read !== undefined) editing.set(path, read.number, 'text');
          }}
        />
      )}
    </FormField>
  );
}

/** `undefined` for a text that is no number. With no text, there is no number. */
export function readNumber(
  text: string,
  isWhole: boolean,
): { readonly number: number | undefined } | undefined {
  const written = text.trim();
  if (written === '') return { number: undefined };
  const pattern = isWhole ? /^-?\d{1,15}$/ : /^-?\d{1,15}(\.\d{1,15})?$/;
  return pattern.test(written) ? { number: Number(written) } : undefined;
}

export interface OptionGroup {
  readonly label: string;
  readonly options: readonly Option[];
}

/** One of a list. A value that is not in it stays, and is named. */
export function Choice(props: {
  readonly label: string;
  readonly hint?: string;
  readonly value: string;
  readonly options?: readonly Option[];
  readonly groups?: readonly OptionGroup[];
  /** The text of no value, when it is one more option. */
  readonly none?: string;
  readonly error: string | undefined;
  /** How a value that is not in the list is named. */
  readonly nameOf?: (value: string) => string;
  readonly onChange: (value: string) => void;
}): React.JSX.Element {
  const { value, options = [], groups = [], none } = props;
  const { t } = useTranslation('blueprints');
  const isKnown =
    value === '' ||
    [...options, ...groups.flatMap((group) => group.options)].some((one) => one.value === value);
  const itemFor = (one: Option) => (
    <option key={one.value} value={one.value}>
      {one.text}
    </option>
  );
  return (
    <FormField label={props.label} {...hintOf(props.hint)} error={props.error}>
      {(control) => (
        <select
          {...control}
          className={SELECT}
          value={value}
          onChange={(event) => {
            props.onChange(event.target.value);
          }}
        >
          <option value="" disabled={none === undefined}>
            {none ?? t('choose')}
          </option>
          {!isKnown && <option value={value}>{props.nameOf?.(value) ?? value}</option>}
          {options.map(itemFor)}
          {groups.map(
            (group) =>
              group.options.length > 0 && (
                <optgroup key={group.label} label={group.label}>
                  {group.options.map(itemFor)}
                </optgroup>
              ),
          )}
        </select>
      )}
    </FormField>
  );
}

export function CheckControl(props: Omit<ControlOf, 'hint'>): React.JSX.Element {
  const { editing, path } = props;
  const { t } = useTranslation('blueprints');
  return (
    <Flag
      label={props.label}
      isChecked={valueAt(editing.item, path) === true}
      error={isRefusedAt(editing, path) ? t('fault.field') : undefined}
      isReadOnly={false}
      onChange={(value) => {
        editing.set(path, value ? true : undefined);
      }}
    />
  );
}
