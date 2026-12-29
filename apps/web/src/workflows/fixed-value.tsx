/** A field that nobody can write in: its value as text, or nothing when it does not apply. */
import { useTranslation } from 'react-i18next';

import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

import type { ControlProps } from '../settings/form-field.js';

/** `value` as somebody reads it. It is never HTML. */
export function useValueText(): (value: unknown) => string {
  const { t } = useTranslation('workflows');
  const textOf = (value: unknown): string => {
    if (value === undefined || value === null) return '';
    if (typeof value === 'boolean') return t(value ? 'input.yes' : 'input.no');
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) return value.map(textOf).join(', ');
    return JSON.stringify(value);
  };
  return textOf;
}

export function FixedValue(props: {
  readonly control: ControlProps;
  /** Of one that is only read. */
  readonly value: unknown;
  readonly isDisabled: boolean;
}): React.JSX.Element {
  const { control, isDisabled } = props;
  const text = useValueText()(isDisabled ? undefined : props.value);
  const shared = { ...control, value: text, readOnly: true, disabled: isDisabled };
  return text.includes('\n') ? <Textarea {...shared} /> : <Input {...shared} type="text" />;
}
