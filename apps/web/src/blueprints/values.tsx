/** The values that a property allows, with their colors (061 design D3). */
import { XIcon } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

import { ENUM_COLORS, EnumLabel } from '../catalog/enum-label.js';
import { FormField } from '../settings/form-field.js';
import { asList, asObject, asText } from '../workflow-graph/json.js';
import { SELECT } from '../workflow-graph/step-field.js';

import { type Path, valueAt, without } from './definition.js';
import { type Editing, isRefusedAt } from './editing.js';
import { Fields, readNumber } from './fields.js';

/** A JSON can have anything in it. */
export const textOf = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);

/** `path`: where the schema with the values is, in the item. */
export function Values(props: {
  readonly editing: Editing;
  readonly path: Path;
}): React.JSX.Element {
  const { editing, path } = props;
  const { t } = useTranslation('blueprints');
  const newRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [fault, setFault] = useState<string>();
  const type = valueAt(editing.item, [...path, 'type']);
  const values = asList(valueAt(editing.item, [...path, 'enum'])) ?? [];
  const colors = asObject(valueAt(editing.item, [...path, 'enumColors'])) ?? {};
  const isRefused =
    isRefusedAt(editing, [...path, 'enum']) || isRefusedAt(editing, [...path, 'enumColors']);

  function write(nextValues: readonly unknown[], nextColors: Readonly<Record<string, unknown>>) {
    // In one change, because a color is only for a value that is there.
    const schema = asObject(valueAt(editing.item, path)) ?? {};
    const next = {
      ...without(schema, 'enum', 'enumColors'),
      ...(nextValues.length > 0 && { enum: nextValues }),
      ...(Object.keys(nextColors).length > 0 && { enumColors: nextColors }),
    };
    if (path.length === 0) editing.replace(next);
    else editing.set(path, next);
  }

  function add(): void {
    const isText = type === 'string';
    const value = isText ? text : readNumber(text, type === 'integer')?.number;
    if (text === '') return;
    if (value === undefined) {
      setFault(t(type === 'integer' ? 'property.notWhole' : 'property.notNumber'));
      return;
    }
    if (values.includes(value)) {
      setFault(t('values.taken'));
      return;
    }
    write([...values, value], colors);
    setText('');
    setFault(undefined);
  }

  return (
    <Fields title={t('values.title')}>
      {values.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('values.any')}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {values.map((value, index) => {
            const name = textOf(value);
            const color = Object.hasOwn(colors, name) ? asText(colors[name]) : undefined;
            const others = Object.fromEntries(
              Object.entries(colors).filter(([each]) => each !== name),
            );
            return (
              <li key={index} className="flex flex-wrap items-center gap-2">
                <span className="min-w-24 flex-1 wrap-anywhere">
                  <EnumLabel value={name} color={color} />
                </span>
                <select
                  aria-label={t('values.color', { value: name })}
                  className={`${SELECT} max-w-40`}
                  value={color ?? ''}
                  onChange={(event) => {
                    const next = event.target.value;
                    write(values, next === '' ? others : { ...colors, [name]: next });
                  }}
                >
                  <option value="">{t('values.noColor')}</option>
                  {ENUM_COLORS.map((each) => (
                    <option key={each} value={each}>
                      {t(`color.${each}`)}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t('values.remove', { value: name })}
                  onClick={() => {
                    write(values.toSpliced(index, 1), others);
                    newRef.current?.focus();
                  }}
                >
                  <XIcon aria-hidden="true" />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <FormField
        label={t('values.new')}
        error={fault ?? (isRefused ? t('fault.field') : undefined)}
        announceError
      >
        {(control) => (
          <div className="flex gap-2">
            <Input
              {...control}
              ref={newRef}
              autoComplete="off"
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                setFault(undefined);
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                add();
              }}
            />
            <Button type="button" variant="outline" onClick={add}>
              {t('values.add')}
            </Button>
          </div>
        )}
      </FormField>
    </Fields>
  );
}
