/** A dialog that asks before something that cannot be undone, or that matters. */
import type { ReactNode, RefObject } from 'react';

import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';

import { WriteDialog } from '../catalog/write-dialog.js';

export function ConfirmDialog(props: {
  readonly title: string;
  readonly description: string;
  readonly confirm: string;
  readonly cancel: string;
  readonly pending?: boolean;
  /** It destroys nothing. */
  readonly isHarmless?: boolean;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
  readonly fallbackFocus: RefObject<HTMLElement | null>;
  /** What is between the description and the buttons, such as a failure. */
  readonly children?: ReactNode;
}): React.JSX.Element {
  const { pending = false } = props;
  return (
    <WriteDialog
      title={props.title}
      description={props.description}
      pending={pending}
      onClose={props.onClose}
      fallbackFocus={props.fallbackFocus}
    >
      {props.children}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={pending} onClick={props.onClose}>
          {props.cancel}
        </Button>
        <Button
          type="button"
          variant={props.isHarmless === true ? 'default' : 'destructive'}
          disabled={pending}
          onClick={props.onConfirm}
        >
          {props.confirm}
        </Button>
      </DialogFooter>
    </WriteDialog>
  );
}
