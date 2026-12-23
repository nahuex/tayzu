/**
 * A small dialog that confirms or completes one write: a title, optional fields, "Cancel"
 * and the action. It is mounted only while open.
 *
 * It stays open while the write is pending and when it is refused, with one alert and what
 * was typed. When it closes, the focus goes back to the button that opened it, or to
 * `fallbackFocus` when that button is gone.
 */
import { useMutation } from '@tanstack/react-query';
import { useState, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

export function ActionDialog<Result>(props: {
  readonly title: string;
  readonly description?: string;
  readonly confirm: string;
  readonly destructive?: boolean;
  readonly children?: ReactNode;
  readonly action: () => Promise<Result>;
  /** Called after the action, only if the dialog is still there. */
  readonly onDone: (result: Result) => void;
  /** The `catalog` key of a failure's text. */
  readonly errorKey: (error: unknown) => string | undefined;
  readonly onClose: () => void;
  readonly fallbackFocus: RefObject<HTMLElement | null>;
}): React.JSX.Element {
  const { title, description, confirm, destructive = false, children, action, errorKey } = props;
  const { t } = useTranslation('catalog');
  const [opener] = useState(() => document.activeElement);
  const mutation = useMutation({ mutationFn: action });
  const pending = mutation.isPending;
  const failure = mutation.error === null ? undefined : errorKey(mutation.error);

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
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            if (!pending) mutation.mutate(undefined, { onSuccess: props.onDone });
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description !== undefined && <DialogDescription>{description}</DialogDescription>}
          </DialogHeader>
          {failure !== undefined && (
            <Alert variant="destructive">
              <AlertDescription>{t(failure)}</AlertDescription>
            </Alert>
          )}
          {children}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={props.onClose}>
              {t('table.cancel')}
            </Button>
            <Button
              type="submit"
              variant={destructive ? 'destructive' : 'default'}
              disabled={pending}
            >
              {confirm}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
