/** The fields of a filter that is in the address. */
import { useId, type ReactNode } from 'react';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export function FilterField(props: {
  readonly id: string;
  readonly label: string;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={props.id}>{props.label}</Label>
      {props.children}
    </div>
  );
}

export function FilterChoice<Value extends string>(props: {
  readonly label: string;
  /** The choice that filters nothing. */
  readonly any: string;
  readonly value: Value | undefined;
  readonly options: readonly (readonly [Value, string])[];
  readonly onChange: (value: Value | undefined) => void;
}): React.JSX.Element {
  const id = useId();
  return (
    <FilterField id={id} label={props.label}>
      <select
        id={id}
        className="h-9 max-w-full rounded-md border bg-background px-2 text-sm"
        value={props.value ?? ''}
        onChange={(event) => {
          props.onChange(props.options.find(([value]) => value === event.target.value)?.[0]);
        }}
      >
        <option value="">{props.any}</option>
        {props.options.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </FilterField>
  );
}

export function FilterDay(props: {
  readonly label: string;
  readonly value: string | undefined;
  readonly onChange: (day: string | undefined) => void;
}): React.JSX.Element {
  const id = useId();
  return (
    <FilterField id={id} label={props.label}>
      <Input
        id={id}
        type="date"
        className="w-auto"
        value={props.value ?? ''}
        onChange={(event) => {
          props.onChange(event.target.value === '' ? undefined : event.target.value);
        }}
      />
    </FilterField>
  );
}
