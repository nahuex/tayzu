import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';

/** Whose texts: a page of `common`, or a namespace of its own. */
export type FailureTexts = 'teams' | 'integrations' | 'workflows' | 'scorecards' | 'blueprints';

/** One alert with the text of `messageKey`, below the texts of its page, or nothing without one. */
export function FailureAlert(props: {
  readonly messageKey: string | undefined;
  readonly texts?: FailureTexts;
  /** What the text names. */
  readonly values?: Readonly<Record<string, string>>;
  /** The way out, when there is one. */
  readonly children?: ReactNode;
}): React.JSX.Element | null {
  const { messageKey, texts = 'teams' } = props;
  const isOwnNamespace = ['workflows', 'scorecards', 'blueprints'].includes(texts);
  const { t } = useTranslation(isOwnNamespace ? texts : 'common');
  if (messageKey === undefined) return null;
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-col items-start gap-2">
        <p>{t(isOwnNamespace ? messageKey : `${texts}.${messageKey}`, { ...props.values })}</p>
        {props.children}
      </AlertDescription>
    </Alert>
  );
}
