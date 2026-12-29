/** One field of the panel of a step (008 design D3). */
import { useId } from 'react';
import { useTranslation } from 'react-i18next';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

import { FormField } from '../settings/form-field.js';
import { TextFaultError, type TextFault } from '../settings/text-fault.js';
import { YamlArea } from '../settings/yaml-area.js';
import { definitionToText, readDefinition } from '../workflows/definition-json.js';

import type { StepField } from './fields.js';
import { asObject, asText } from './json.js';

/** What a person typed in a field whose value is not a text. */
export interface Typed {
  readonly text: string;
  /** What the definition had after it: with another one, what was typed is old. */
  readonly value: unknown;
  /** Why it is not in the definition. */
  readonly fault?: TextFault | 'notWhole';
}

export interface StepFieldProps {
  readonly field: StepField;
  readonly value: unknown;
  readonly typed: Typed | undefined;
  /** The server did not accept it. */
  readonly isRefused: boolean;
  readonly isReadOnly: boolean;
  readonly onChange: (value: unknown, typed?: Typed) => void;
}

export const SELECT =
  'h-9 w-full rounded-md border bg-background px-2 text-sm aria-invalid:border-destructive';

function readNumber(text: string, value: unknown): Typed {
  if (text.trim() === '') return { text, value: undefined };
  return /^\d{1,9}$/.test(text.trim())
    ? { text, value: Number(text) }
    : { text, value, fault: 'notWhole' };
}

/** `{ "jqQuery": … }` or a boolean, as a person writes it. */
function textOfExpression(value: unknown): string | undefined {
  if (typeof value === 'boolean') return String(value);
  const query = asObject(value);
  return query !== undefined && Object.keys(query).length === 1
    ? asText(query['jqQuery'])
    : undefined;
}

function readExpression(text: string, name: StepField['name']): unknown {
  // One that is worked out stays so, with nothing or with a boolean.
  if (name === 'computedDefault') return { jqQuery: text };
  if (text === '') return undefined;
  if (text === 'true' || text === 'false') return text === 'true';
  return { jqQuery: text };
}

function readJson(text: string, value: unknown): Typed {
  if (text.trim() === '') return { text, value: undefined };
  try {
    return { text, value: readDefinition(text) };
  } catch (error: unknown) {
    return {
      text,
      value,
      fault: error instanceof TextFaultError ? error.fault : { kind: 'whole' },
    };
  }
}

/**
 * A field is for one kind of value. Another one that somebody wrote is shown as JSON, also while a
 * person changes it: the control stays the same one.
 */
function kindFor({ kind }: StepField, value: unknown, typed: unknown): StepField['kind'] {
  if (typed !== undefined && kind !== 'number') return 'json';
  if (value === undefined) return kind;
  if (kind === 'expression') return textOfExpression(value) === undefined ? 'json' : kind;
  const expected = kind === 'number' ? 'number' : kind === 'flag' ? 'boolean' : 'string';
  return typeof value === expected ? kind : 'json';
}

export function Flag(props: {
  readonly label: string;
  readonly isChecked: boolean;
  readonly error: string | undefined;
  readonly isReadOnly: boolean;
  readonly onChange: (value: boolean) => void;
}): React.JSX.Element {
  const id = useId();
  const { error } = props;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <input
          id={id}
          type="checkbox"
          className="size-4"
          checked={props.isChecked}
          disabled={props.isReadOnly}
          aria-invalid={error === undefined ? undefined : true}
          aria-describedby={error === undefined ? undefined : `${id}-error`}
          onChange={(event) => {
            props.onChange(event.target.checked);
          }}
        />
        <Label htmlFor={id}>{props.label}</Label>
      </div>
      {error !== undefined && (
        <p id={`${id}-error`} className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

export function StepFieldControl(props: StepFieldProps): React.JSX.Element {
  const { field, value, isReadOnly, onChange } = props;
  const { t } = useTranslation('workflows');
  const label = t(`graph.field.${field.name}`);
  const typed = props.typed !== undefined && props.typed.value === value ? props.typed : undefined;
  const fault = typed?.fault;
  const kind = kindFor(field, value, typed);

  function errorText(): string | undefined {
    if (fault === 'notWhole') return t('graph.notWhole');
    if (fault?.kind === 'syntax') return t('definition.fault.syntax', { line: fault.line });
    return fault !== undefined || props.isRefused ? t('graph.notAccepted') : undefined;
  }

  if (field.kind === 'flag' && kind === 'flag') {
    return (
      <Flag
        label={label}
        isChecked={typeof value === 'boolean' ? value : field.byDefault}
        error={errorText()}
        isReadOnly={isReadOnly}
        onChange={onChange}
      />
    );
  }

  const write = (next: Typed): void => {
    onChange(next.value, next);
  };
  const text =
    kind === 'expression'
      ? (textOfExpression(value) ?? '')
      : typeof value === 'string'
        ? value
        : '';
  return (
    <FormField label={label} error={errorText()}>
      {(control) => {
        if (field.kind === 'choice' && kind === 'choice') {
          const { options, byDefault } = field;
          const texts = new Map(Object.entries(field.texts ?? {}));
          const isKnown = text === '' || options.includes(text);
          return (
            <select
              {...control}
              className={SELECT}
              value={text === '' ? (byDefault ?? '') : text}
              disabled={isReadOnly}
              onChange={(event) => {
                onChange(event.target.value === '' ? undefined : event.target.value);
              }}
            >
              {byDefault === undefined && (
                <option value="">
                  {field.whenEmpty === undefined
                    ? t('graph.choose')
                    : t(`graph.option.${field.whenEmpty}`)}
                </option>
              )}
              {(isKnown ? options : [text, ...options]).map((option) => (
                <option key={option} value={option}>
                  {field.isLiteral === true || !options.includes(option)
                    ? (texts.get(option) ?? option)
                    : t(`graph.option.${option}`)}
                </option>
              ))}
            </select>
          );
        }
        if (kind === 'json') {
          const shown = typed?.text ?? (value === undefined ? '' : definitionToText(value));
          return (
            <YamlArea
              {...control}
              value={shown}
              errorLine={
                typeof fault === 'object' && fault.kind !== 'whole' ? fault.line : undefined
              }
              readOnly={isReadOnly}
              onChange={(event) => {
                write(readJson(event.target.value, value));
              }}
            />
          );
        }
        if (kind === 'number') {
          return (
            <Input
              {...control}
              inputMode="numeric"
              autoComplete="off"
              value={typed?.text ?? (typeof value === 'number' ? String(value) : '')}
              readOnly={isReadOnly}
              onChange={(event) => {
                write(readNumber(event.target.value, value));
              }}
            />
          );
        }
        const common = {
          ...control,
          value: text,
          readOnly: isReadOnly,
          autoComplete: 'off',
          onChange: (event: { readonly target: { readonly value: string } }) => {
            const next = event.target.value;
            if (field.kind === 'expression') onChange(readExpression(next, field.name));
            else onChange(next === '' ? undefined : next);
          },
        };
        return kind === 'long' ? <Textarea {...common} /> : <Input {...common} />;
      }}
    </FormField>
  );
}
