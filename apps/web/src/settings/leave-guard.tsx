/**
 * Asks before the person leaves changes that are not saved (004 design D12): here for a page of
 * the app, and the browser itself for anything else. Ending the session is never asked about.
 */
import { useBlocker } from '@tanstack/react-router';
import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmDialog } from './confirm-dialog.js';

export function LeaveGuard(props: {
  readonly hasChanges: boolean;
  /** What is lost. */
  readonly description: string;
  readonly fallbackFocus: RefObject<HTMLElement | null>;
}): React.JSX.Element | null {
  const { t } = useTranslation('common');
  const blocker = useBlocker({
    shouldBlockFn: ({ next }) => props.hasChanges && next.pathname !== '/sign-in',
    enableBeforeUnload: props.hasChanges,
    withResolver: true,
  });
  if (blocker.status !== 'blocked') return null;
  return (
    <ConfirmDialog
      title={t('integrations.leave.title')}
      description={props.description}
      confirm={t('integrations.leave.confirm')}
      cancel={t('integrations.leave.stay')}
      onConfirm={blocker.proceed}
      onClose={blocker.reset}
      fallbackFocus={props.fallbackFocus}
    />
  );
}
