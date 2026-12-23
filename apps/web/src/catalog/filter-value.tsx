/** The controls for the value of a condition, by what the property and the operator take. */
import { FILTER_PRESETS, type PlainValue } from '@tayzu/catalog/filter';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

import { EnumLabel, enumColorOf } from './enum-label.js';
import { CUSTOM_PERIOD, type ConditionRow, type RowControl } from './filter-draft.js';
import { valueControlOf, type FilterField } from './filter-fields.js';

/** The id of a control of a row, by which the panel moves the focus. */
export function controlId(rowId: string, control: RowControl | 'remove'): string {
  return `${rowId}-${control}`;
}

export function FilterSelect({
  className,
  ...props
}: React.ComponentProps<'select'>): React.JSX.Element {
  return (
    <select
      className={cn(
        'h-8 w-full min-w-0 rounded-lg border border-input bg-background px-2 text-ellipsis aria-invalid:border-destructive',
        className,
      )}
      {...props}
    />
  );
}

/** A labelled control, with what is wrong in it. */
export function FilterControl(props: {
  readonly id: string;
  readonly label: string;
  readonly problem: string | undefined;
  readonly children: (control: {
    id: string;
    'aria-invalid': boolean;
    'aria-describedby': string | undefined;
  }) => ReactNode;
}): React.JSX.Element {
  const { id, label, problem, children } = props;
  const problemId = `${id}-problem`;
  return (
    <div className="flex min-w-0 flex-1 basis-40 flex-col gap-1">
      <label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </label>
      {children({
        id,
        'aria-invalid': problem !== undefined,
        'aria-describedby': problem === undefined ? undefined : problemId,
      })}
      <Problem id={problemId} text={problem} />
    </div>
  );
}

function Problem(props: {
  readonly id: string;
  readonly text: string | undefined;
}): React.JSX.Element | null {
  if (props.text === undefined) return null;
  return (
    <p id={props.id} className="text-sm text-destructive">
      {props.text}
    </p>
  );
}

interface ValueProps {
  readonly rowId: string;
  readonly row: ConditionRow;
  readonly field: FilterField;
  readonly onChange: (change: Partial<ConditionRow>) => void;
}

export function FilterValue(props: ValueProps): React.JSX.Element | null {
  const { rowId, row, field, onChange } = props;
  const { t } = useTranslation('catalog');
  if (valueControlOf(field, row.operator) === 'none') return null;
  return (
    <>
      {!row.isContext && <TypedValue {...props} />}
      {field.context !== undefined && (
        <CheckboxItem
          id={`${rowId}-context`}
          checked={row.isContext}
          onChange={(isContext) => {
            onChange({ isContext });
          }}
        >
          {t(field.context === 'user' ? 'table.filter.me' : 'table.filter.myTeams')}
        </CheckboxItem>
      )}
    </>
  );
}

function TypedValue(props: ValueProps): React.JSX.Element {
  const { rowId, row, field, onChange } = props;
  const { t } = useTranslation('catalog');
  const control = valueControlOf(field, row.operator);
  if (control === 'choices') return <Choices {...props} />;
  if (control === 'period') return <Period {...props} />;

  const change = (event: { target: { value: string } }): void => {
    onChange({ text: event.target.value });
  };
  return (
    <FilterControl
      id={controlId(rowId, 'value')}
      label={t(control === 'lines' ? 'table.filter.values' : 'table.filter.value')}
      problem={problemText(row, 'value', t)}
    >
      {(attributes) => {
        switch (control) {
          case 'choice':
            return <Choice {...props} attributes={attributes} />;
          case 'lines':
            return (
              <Textarea
                {...attributes}
                className="max-h-40"
                rows={3}
                value={row.text}
                onChange={change}
              />
            );
          case 'number':
            return (
              <Input {...attributes} type="number" step="any" value={row.text} onChange={change} />
            );
          case 'date':
            return (
              <Input {...attributes} type="datetime-local" value={row.text} onChange={change} />
            );
          default:
            return (
              <Input
                {...attributes}
                type="text"
                autoComplete="off"
                value={row.text}
                onChange={change}
              />
            );
        }
      }}
    </FilterControl>
  );
}

/** The text of what is wrong in `control`, if anything is. */
export function problemText(
  { problem }: ConditionRow,
  control: RowControl,
  t: (key: string, values?: Record<string, string | number>) => string,
): string | undefined {
  return problem?.control === control ? t(problem.key, problem.values) : undefined;
}

function useChoiceText(): (value: PlainValue) => string {
  const { t } = useTranslation('catalog');
  return (value) =>
    typeof value === 'boolean' ? t(value ? 'cells.yes' : 'cells.no') : String(value);
}

function Choice(
  props: ValueProps & { readonly attributes: React.ComponentProps<'select'> },
): React.JSX.Element {
  const { row, field, onChange, attributes } = props;
  const { t } = useTranslation('catalog');
  const textOf = useChoiceText();
  const choices = [...field.choices, ...row.lost];
  const [chosen] = row.chosen;
  return (
    <FilterSelect
      {...attributes}
      // By position, because an enum can have an empty text among its values.
      value={chosen === undefined ? '' : String(choices.indexOf(chosen))}
      onChange={(event) => {
        const choice = choices[Number(event.target.value)];
        onChange({ chosen: choice === undefined ? [] : [choice] });
      }}
    >
      <option value="" disabled hidden>
        {t('table.filter.choose')}
      </option>
      {choices.map((choice, index) => (
        <option key={String(choice)} value={index}>
          {textOf(choice)}
        </option>
      ))}
    </FilterSelect>
  );
}

function Choices({ rowId, row, field, onChange }: ValueProps): React.JSX.Element {
  const { t } = useTranslation('catalog');
  const textOf = useChoiceText();
  const id = controlId(rowId, 'value');
  const problem = problemText(row, 'value', t);
  return (
    <div
      id={id}
      role="group"
      aria-labelledby={`${id}-label`}
      aria-describedby={problem === undefined ? undefined : `${id}-problem`}
      className="flex min-w-0 basis-full flex-col gap-1"
    >
      <span id={`${id}-label`} className="text-xs text-muted-foreground">
        {t('table.filter.value')}
      </span>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {[...field.choices, ...row.lost].map((choice, index) => (
          <CheckboxItem
            key={String(choice)}
            id={`${id}-${String(index)}`}
            checked={row.chosen.includes(choice)}
            onChange={(checked) => {
              const others = row.chosen.filter((value) => value !== choice);
              onChange({ chosen: checked ? [...others, choice] : others });
            }}
          >
            <EnumLabel value={textOf(choice)} color={enumColorOf(field.schema, choice)} />
          </CheckboxItem>
        ))}
      </div>
      <Problem id={`${id}-problem`} text={problem} />
    </div>
  );
}

function CheckboxItem(props: {
  readonly id: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <input
        id={props.id}
        type="checkbox"
        className="size-4 shrink-0 accent-primary"
        checked={props.checked}
        onChange={(event) => {
          props.onChange(event.target.checked);
        }}
      />
      <label htmlFor={props.id} className="min-w-0 py-1 break-words">
        {props.children}
      </label>
    </div>
  );
}

function Period({ rowId, row, onChange }: ValueProps): React.JSX.Element {
  const { t } = useTranslation('catalog');
  return (
    <>
      <FilterControl id={`${rowId}-period`} label={t('table.filter.period')} problem={undefined}>
        {(attributes) => (
          <FilterSelect
            {...attributes}
            value={row.period}
            onChange={(event) => {
              onChange({ period: event.target.value });
            }}
          >
            {[...FILTER_PRESETS, CUSTOM_PERIOD].map((period) => (
              <option key={period} value={period}>
                {t(`table.filter.preset.${period}`)}
              </option>
            ))}
          </FilterSelect>
        )}
      </FilterControl>
      {row.period === CUSTOM_PERIOD &&
        (['from', 'to'] as const).map((end) => (
          <FilterControl
            key={end}
            id={controlId(rowId, end)}
            label={t(`table.filter.${end}`)}
            problem={problemText(row, end, t)}
          >
            {(attributes) => (
              <Input
                {...attributes}
                type="datetime-local"
                value={row[end]}
                onChange={(event) => {
                  onChange({ [end]: event.target.value });
                }}
              />
            )}
          </FilterControl>
        ))}
    </>
  );
}
