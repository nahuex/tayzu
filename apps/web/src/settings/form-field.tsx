/** A labelled control of a settings form, with its hint and its error tied to it. */
import { useId, type ReactNode } from 'react';

import { Label } from '@/components/ui/label';

/** The attributes that tie a control to its label, its hint and its error. */
export interface ControlProps {
  readonly id: string;
  readonly 'aria-invalid': true | undefined;
  readonly 'aria-describedby': string | undefined;
}

/** The id of the label of a control, for one whose name has more than its label. */
export const labelIdOf = (controlId: string): string => `${controlId}-label`;

export function FormField(props: {
  readonly label: string;
  readonly hint?: string;
  readonly error: string | undefined;
  /** Screen readers say the error when it appears, for a form that does not move the focus to it. */
  readonly announceError?: boolean;
  readonly children: (control: ControlProps) => ReactNode;
}): React.JSX.Element {
  const id = useId();
  const hintId = props.hint === undefined ? undefined : `${id}-hint`;
  const errorId = props.error === undefined ? undefined : `${id}-error`;
  const describedBy = [errorId, hintId].filter((part) => part !== undefined).join(' ');
  return (
    <div className="flex flex-col gap-2">
      <Label id={labelIdOf(id)} htmlFor={id}>
        {props.label}
      </Label>
      {props.children({
        id,
        'aria-invalid': errorId === undefined ? undefined : true,
        'aria-describedby': describedBy === '' ? undefined : describedBy,
      })}
      {errorId !== undefined && (
        <p
          id={errorId}
          role={props.announceError === true ? 'alert' : undefined}
          className="text-sm text-destructive"
        >
          {props.error}
        </p>
      )}
      {hintId !== undefined && (
        <p id={hintId} className="text-sm text-muted-foreground">
          {props.hint}
        </p>
      )}
    </div>
  );
}
