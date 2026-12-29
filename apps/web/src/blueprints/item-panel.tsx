/** The fields of the item that is open: its title, its identifier, and those of its kind. */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Input } from '@/components/ui/input';

import { FormField } from '../settings/form-field.js';
import { asText } from '../workflow-graph/json.js';
import { Flag } from '../workflow-graph/step-field.js';

import { AggregationFields } from './aggregation-fields.js';
import { CalculationFields, MirrorFields } from './computed-fields.js';
import { isGoodName, isRequired, setRequired, takenNames, type Definition } from './definition.js';
import { type Editing, isRefusedAt } from './editing.js';
import { TitleControls } from './fields.js';
import { IconPicker } from './icon-picker.js';
import { PropertyFields } from './property-fields.js';
import { RelationFields } from './relation-fields.js';

const FIELDS = {
  properties: PropertyFields,
  status: PropertyFields,
  relations: RelationFields,
  mirrors: MirrorFields,
  calculations: CalculationFields,
  aggregations: AggregationFields,
};

/** An identifier while it is written. Only a good one reaches the definition. */
export function IdentifierControl(props: {
  readonly value: string;
  readonly hint: string;
  readonly taken: ReadonlySet<string>;
  readonly error?: string | undefined;
  readonly onChange: (value: string) => void;
}): React.JSX.Element {
  const { value, taken } = props;
  const { t } = useTranslation('blueprints');
  const [typed, setTyped] = useState<{ readonly text: string; readonly value: string }>();
  const text = typed?.value === value ? typed.text : value;
  const faultOf = (name: string): string | undefined => {
    if (!isGoodName(name)) return t('identifier.wrong');
    return name !== value && taken.has(name) ? t('identifier.taken') : undefined;
  };
  const fault = faultOf(text);
  return (
    <FormField
      label={t('identifier.label')}
      hint={props.hint}
      error={fault ?? props.error}
      announceError
    >
      {(control) => (
        <Input
          {...control}
          data-fault={fault !== undefined || undefined}
          className="font-mono text-xs md:text-xs"
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={(event) => {
            const next = event.target.value;
            const isGood = faultOf(next) === undefined;
            setTyped({ text: next, value: isGood ? next : value });
            if (isGood) props.onChange(next);
          }}
        />
      )}
    </FormField>
  );
}

export function ItemPanel(props: {
  readonly editing: Editing;
  /** It is not in the version that is saved. */
  readonly isNew: boolean;
  readonly onRename: (name: string) => void;
  readonly onChange: (definition: Definition) => void;
}): React.JSX.Element {
  const { editing, isNew } = props;
  const { kind, name, definition } = editing;
  const { t } = useTranslation('blueprints');
  const Own = FIELDS[kind];
  const canBeRequired =
    kind === 'properties' ||
    kind === 'status' ||
    (kind === 'relations' && editing.item['many'] !== true);
  // About the item, and not about one of its fields.
  const isWhole = editing.refused?.length === 0;
  return (
    <>
      {isWhole && (
        <p role="alert" className="text-sm text-destructive">
          {t('fault.field')}
        </p>
      )}
      <TitleControls editing={editing} />
      {isNew ? (
        <IdentifierControl
          value={name}
          hint={t('identifier.hint')}
          taken={takenNames(definition)}
          onChange={props.onRename}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          {t('identifier.label')}: <span className="font-mono text-xs">{name}</span>.{' '}
          {t('identifier.fixed')}
        </p>
      )}
      {canBeRequired && (
        <Flag
          label={t('required')}
          isChecked={isRequired(definition, kind, name)}
          error={isRefusedAt(editing, ['required']) ? t('fault.field') : undefined}
          isReadOnly={false}
          onChange={(isWanted) => {
            props.onChange(setRequired(definition, kind, name, isWanted));
          }}
        />
      )}
      <Own editing={editing} />
      {kind !== 'relations' && (
        <IconPicker
          value={asText(editing.item['icon'])}
          error={isRefusedAt(editing, ['icon']) ? t('fault.field') : undefined}
          onChange={(icon) => {
            editing.set(['icon'], icon);
          }}
        />
      )}
    </>
  );
}
