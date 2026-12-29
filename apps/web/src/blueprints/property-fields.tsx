/** The fields of a property and of a status, by its type (061 design D3). */
import { useTranslation } from 'react-i18next';

import { asList, asObject } from '../workflow-graph/json.js';

import { type Path, setAt, valueAt } from './definition.js';
import { type Editing, isRefusedAt } from './editing.js';
import { CheckControl, Choice, Fields, NumberControl, TextControl } from './fields.js';
import {
  ITEM_TYPES,
  PROPERTY_TYPES,
  type PropertyType,
  setType,
  STATUS_TYPES,
  typeOf,
  TYPES_ALONE,
} from './property-types.js';
import { textOf, Values } from './values.js';

/** The type of the item, or of what its list has. */
export function TypeControl(props: {
  readonly editing: Editing;
  readonly path: Path;
  readonly label: string;
  readonly types: readonly PropertyType[];
}): React.JSX.Element {
  const { editing, path } = props;
  const { t } = useTranslation('blueprints');
  const schema = path.length === 0 ? editing.item : (asObject(valueAt(editing.item, path)) ?? {});
  const type = typeOf(schema);
  const isRefused = ['type', 'format', 'spec'].some((name) =>
    isRefusedAt(editing, [...path, name]),
  );
  return (
    <Choice
      label={props.label}
      // One that the form does not know is not lost by looking at it.
      value={type !== undefined && props.types.includes(type) ? type : 'other'}
      options={props.types.map((value) => ({ value, text: t(`type.${value}`) }))}
      nameOf={() => t('type.other')}
      error={isRefused ? t('fault.field') : undefined}
      onChange={(value) => {
        const next = props.types.find((each) => each === value);
        if (next === undefined) return;
        const changed = setType(schema, next);
        editing.replace(path.length === 0 ? changed : setAt(editing.item, path, changed));
      }}
    />
  );
}

function DefaultControl(props: {
  readonly editing: Editing;
  readonly path: Path;
}): React.JSX.Element {
  const { editing } = props;
  const { t } = useTranslation('blueprints');
  const path = [...props.path, 'default'];
  const label = t('property.default');
  const type = valueAt(editing.item, [...props.path, 'type']);
  const values =
    type === 'boolean'
      ? [true, false]
      : (asList(valueAt(editing.item, [...props.path, 'enum'])) ?? []);
  if (values.length > 0) {
    const value = valueAt(editing.item, path);
    return (
      <Choice
        label={label}
        value={value === undefined ? '' : JSON.stringify(value)}
        none={t('property.none')}
        options={values.map((each) => ({
          value: JSON.stringify(each),
          text: typeof each === 'boolean' ? t(each ? 'property.yes' : 'property.no') : textOf(each),
        }))}
        error={isRefusedAt(editing, path) ? t('fault.field') : undefined}
        onChange={(next) => {
          editing.set(
            path,
            values.find((each) => JSON.stringify(each) === next),
          );
        }}
      />
    );
  }
  return type === 'string' ? (
    <TextControl editing={editing} path={path} label={label} />
  ) : (
    <NumberControl editing={editing} path={path} label={label} isWhole={type === 'integer'} />
  );
}

/** What limits a value of `type`. */
function Limits(props: {
  readonly editing: Editing;
  readonly path: Path;
}): React.JSX.Element | null {
  const { editing, path } = props;
  const { t } = useTranslation('blueprints');
  const type = valueAt(editing.item, [...path, 'type']);
  if (type === 'boolean') return null;
  const isText = type === 'string';
  const [first, last] = isText
    ? (['minLength', 'maxLength'] as const)
    : (['minimum', 'maximum'] as const);
  return (
    <>
      <Values editing={editing} path={path} />
      <div className="grid gap-4 sm:grid-cols-2">
        {[first, last].map((name) => (
          <NumberControl
            key={name}
            editing={editing}
            path={[...path, name]}
            label={t(`property.${name}`)}
            isWhole={isText || type === 'integer'}
          />
        ))}
      </div>
      {isText && (
        <TextControl
          editing={editing}
          path={[...path, 'pattern']}
          label={t('property.pattern')}
          hint={t('property.patternHint')}
        />
      )}
    </>
  );
}

export function PropertyFields({ editing }: { readonly editing: Editing }): React.JSX.Element {
  const { t } = useTranslation('blueprints');
  const type = typeOf(editing.item);
  const isPlain = type !== undefined && !TYPES_ALONE.includes(type);
  return (
    <>
      <TypeControl
        editing={editing}
        path={[]}
        label={t('type.label')}
        types={editing.kind === 'status' ? STATUS_TYPES : PROPERTY_TYPES}
      />
      {isPlain && (
        <>
          <DefaultControl editing={editing} path={[]} />
          <Limits editing={editing} path={[]} />
        </>
      )}
      {type === 'list' && (
        <>
          <Fields title={t('item.title')}>
            <TypeControl
              editing={editing}
              path={['items']}
              label={t('item.type')}
              types={ITEM_TYPES}
            />
            <Limits editing={editing} path={['items']} />
          </Fields>
          <div className="grid gap-4 sm:grid-cols-2">
            <NumberControl editing={editing} path={['minItems']} label={t('item.min')} isWhole />
            <NumberControl editing={editing} path={['maxItems']} label={t('item.max')} isWhole />
          </div>
          <CheckControl editing={editing} path={['uniqueItems']} label={t('item.unique')} />
        </>
      )}
    </>
  );
}
