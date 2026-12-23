import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';

/** One alert with the text of `messageKey`, below `teams`, or nothing without one. */
export function FailureAlert(props: {
  readonly messageKey: string | undefined;
  /** The way out, when there is one. */
  readonly children?: ReactNode;
}): React.JSX.Element | null {
  const { t } = useTranslation('common');
  if (props.messageKey === undefined) return null;
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-col items-start gap-2">
        <p>{t(`teams.${props.messageKey}`)}</p>
        {props.children}
      </AlertDescription>
    </Alert>
  );
}
