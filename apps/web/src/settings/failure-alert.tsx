import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';

/** One alert with the text of `messageKey`, below the texts of its page, or nothing without one. */
export function FailureAlert(props: {
  readonly messageKey: string | undefined;
  readonly texts?: 'teams' | 'integrations';
  /** The way out, when there is one. */
  readonly children?: ReactNode;
}): React.JSX.Element | null {
  const { messageKey, texts = 'teams' } = props;
  const { t } = useTranslation('common');
  if (messageKey === undefined) return null;
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-col items-start gap-2">
        <p>{t(`${texts}.${messageKey}`)}</p>
        {props.children}
      </AlertDescription>
    </Alert>
  );
}
