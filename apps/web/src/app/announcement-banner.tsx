/**
 * The organization's announcement (047 design D6), below the header: plain text with the
 * name of its level, never a link or markup. It starts with who it is from, so it never
 * reads as a message from Tayzu.
 *
 * `info` and `warning` can be dismissed for the session, by version; `critical` stays. A
 * banner past its end time is not shown, also when the end passes while the page is open.
 *
 * The live region is always there, empty without a banner, so that a banner which arrives
 * later is announced. It has no `status` role, which the pages use for their own messages.
 */
import { CircleAlertIcon, InfoIcon, TriangleAlertIcon, XIcon } from 'lucide-react';
import { useCallback, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

import { currentLocale, localizedText } from '../i18n/i18n.js';
import {
  readDismissedAnnouncement,
  storeDismissedAnnouncement,
} from '../state/dismissed-announcement.js';

import type { Appearance } from './appearance.js';

type Level = NonNullable<Appearance['banner']>['level'];

const LEVELS = {
  info: { Icon: InfoIcon, className: 'bg-announcement-info-bg text-announcement-info-fg' },
  warning: {
    Icon: TriangleAlertIcon,
    className: 'bg-announcement-warning-bg text-announcement-warning-fg',
  },
  critical: {
    Icon: CircleAlertIcon,
    className: 'bg-announcement-critical-bg text-announcement-critical-fg',
  },
} as const satisfies Record<Level, unknown>;

/** The longest delay of a browser timer, about 24.8 days; a longer one fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** True once `instant` is in the past; it renders again when that moment comes. */
function useHasPassed(instant: string | undefined): boolean {
  const end = instant === undefined ? Infinity : Date.parse(instant);
  const subscribe = useCallback(
    (onPassed: () => void) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const wait = (): void => {
        const remaining = end - Date.now();
        if (remaining <= 0) onPassed();
        else timer = setTimeout(wait, Math.min(remaining, MAX_TIMER_MS));
      };
      if (Number.isFinite(end)) wait();
      return () => {
        clearTimeout(timer);
      };
    },
    [end],
  );
  return useSyncExternalStore(subscribe, () => Date.now() >= end);
}

export function AnnouncementBanner({
  appearance,
  onDismissed,
}: {
  readonly appearance: Appearance | undefined;
  /** The focused button is gone: the caller moves the focus. */
  readonly onDismissed: () => void;
}): React.JSX.Element {
  const { t, i18n } = useTranslation('common');
  const [dismissed, setDismissed] = useState(readDismissedAnnouncement);
  const banner = appearance?.banner;
  const version = String(appearance?.version);
  const ended = useHasPassed(banner?.endsAt);
  const dismissible = banner !== undefined && banner.level !== 'critical';
  const shown = ended || (dismissible && dismissed === version) ? undefined : banner;
  const { Icon, className } = LEVELS[shown?.level ?? 'info'];

  return (
    <div className={cn(shown && ['flex items-start gap-2 px-4 py-2 text-sm', className])}>
      <div aria-live="polite" aria-atomic="true" className="min-w-0 flex-1">
        {shown && (
          <p className="flex items-start gap-2">
            <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            {/* Inline, so on a narrow screen the parts wrap as one text. */}
            <span className="min-w-0 wrap-anywhere">
              <span className="mr-1">{t('announcement.source')}</span>{' '}
              <span className="mr-1 font-semibold">{t(`announcement.level.${shown.level}`)}</span>{' '}
              <span>{localizedText(shown.text, currentLocale(i18n))}</span>
            </span>
          </p>
        )}
      </div>
      {shown && dismissible && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t('announcement.dismiss')}
          className="-my-0.5 hover:bg-current/10 hover:text-current focus-visible:border-current focus-visible:ring-current/50 dark:hover:bg-current/10"
          onClick={() => {
            storeDismissedAnnouncement(version);
            setDismissed(version);
            onDismissed();
          }}
        >
          <XIcon aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}
