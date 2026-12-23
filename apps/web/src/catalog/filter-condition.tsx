/** One condition of the filter editor. One it cannot draw is named, and can only be removed. */
import { XIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { withField, withOperator, type ConditionRow, type DraftRow } from './filter-draft.js';
import { operatorKey, type FilterFieldGroup } from './filter-fields.js';
import {
  controlId,
  FilterControl,
  FilterSelect,
  FilterValue,
  problemText,
} from './filter-value.js';

export function FilterCondition(props: {
  readonly rowId: string;
  /** Its place in the list, from 1. */
  readonly number: number;
  readonly row: DraftRow;
  readonly groups: readonly FilterFieldGroup[];
  readonly onChange: (row: ConditionRow) => void;
  readonly onRemove: () => void;
}): React.JSX.Element {
  const { rowId, number, row, groups, onChange, onRemove } = props;
  const { t } = useTranslation('catalog');
  return (
    <div
      role="group"
      aria-labelledby={`${rowId}-title`}
      className="flex flex-col gap-2 rounded-lg border p-2"
    >
      <div className="flex items-center justify-between gap-2">
        <span id={`${rowId}-title`} className="font-medium">
          {t('table.filter.condition', { number })}
        </span>
        <Button
          id={controlId(rowId, 'remove')}
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t('table.filter.remove', { number })}
          onClick={onRemove}
        >
          <XIcon aria-hidden="true" />
        </Button>
      </div>
      {row.kind === 'kept' ? (
        <p className="break-words">{t(row.reason.key, row.reason.values)}</p>
      ) : (
        <Controls rowId={rowId} row={row} groups={groups} onChange={onChange} />
      )}
    </div>
  );
}

function Controls(props: {
  readonly rowId: string;
  readonly row: ConditionRow;
  readonly groups: readonly FilterFieldGroup[];
  readonly onChange: (row: ConditionRow) => void;
}): React.JSX.Element {
  const { rowId, row, groups } = props;
  const { field, operator } = row;
  const { t } = useTranslation('catalog');
  const change = (next: ConditionRow): void => {
    props.onChange({ ...next, rule: undefined, problem: undefined });
  };
  return (
    <div className="flex flex-wrap items-start gap-2">
      <FilterControl
        id={controlId(rowId, 'property')}
        label={t('table.filter.property')}
        problem={problemText(row, 'property', t)}
      >
        {(attributes) => (
          <FilterSelect
            {...attributes}
            value={field?.id ?? ''}
            onChange={(event) => {
              const chosen = groups
                .flatMap((group) => group.fields)
                .find(({ id }) => id === event.target.value);
              if (chosen !== undefined) change(withField(row, chosen));
            }}
          >
            <option value="" disabled hidden>
              {t('table.filter.choose')}
            </option>
            {groups.map(
              ({ name, fields }) =>
                fields.length > 0 && (
                  <optgroup key={name} label={t(`table.filter.group.${name}`)}>
                    {fields.map(({ id, label }) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </optgroup>
                ),
            )}
          </FilterSelect>
        )}
      </FilterControl>
      {field !== undefined && (
        <>
          <FilterControl
            id={`${rowId}-operator`}
            label={t('table.filter.operator.label')}
            problem={undefined}
          >
            {(attributes) => (
              <FilterSelect
                {...attributes}
                value={operator}
                onChange={(event) => {
                  const chosen = field.operators.find((item) => item === event.target.value);
                  if (chosen !== undefined) change(withOperator(row, chosen));
                }}
              >
                {field.operators.map((item) => (
                  <option key={item} value={item}>
                    {t(operatorKey(field, item))}
                  </option>
                ))}
              </FilterSelect>
            )}
          </FilterControl>
          <div className="flex min-w-0 basis-full flex-wrap items-start gap-2">
            <FilterValue
              rowId={rowId}
              row={row}
              field={field}
              onChange={(values) => {
                change({ ...row, ...values });
              }}
            />
          </div>
        </>
      )}
    </div>
  );
}
