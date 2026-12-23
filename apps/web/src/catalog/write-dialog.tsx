/**
 * The frame of a dialog that makes one write. It is mounted only while open, and it cannot be
 * closed while the write is pending. When it closes, the focus goes back to the button that
 * opened it, or to `fallbackFocus` when that button is gone.
 */
import { useState, type ReactNode, type RefObject } from 'react';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

export function WriteDialog(props: {
  readonly title: string;
  readonly description?: string;
  readonly pending: boolean;
  readonly onClose: () => void;
  readonly fallbackFocus: RefObject<HTMLElement | null>;
  readonly children: ReactNode;
}): React.JSX.Element {
  const { title, description, pending } = props;
  const [opener] = useState(() => document.activeElement);
  return (
    <Dialog
      open
      onOpenChange={() => {
        if (!pending) props.onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        // Radix warns about a dialog with no description, unless it is told so.
        {...(description === undefined ? { 'aria-describedby': undefined } : {})}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target =
            opener instanceof HTMLElement && opener.isConnected
              ? opener
              : props.fallbackFocus.current;
          target?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description !== undefined && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {props.children}
      </DialogContent>
    </Dialog>
  );
}
