/** Until when a rule has to be passed (057 design D6). */
import { ClockAlertIcon, ClockIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { currentLocale } from '../i18n/i18n.js';
import { formatDate, formatDistance } from '../lib/format.js';
import { useNow } from '../lib/use-now.js';

/** A moment, in the language and the time zone of the person. */
export function Moment({ value }: { readonly value: string }): React.JSX.Element {
  const { i18n } = useTranslation('scorecards');
  return <time dateTime={value}>{formatDate(value, currentLocale(i18n))}</time>;
}

/** How much is left, or since when it is late. The icon only repeats what the text says. */
export function DeadlineText({ dueAt }: { readonly dueAt: string }): React.JSX.Element {
  const { t, i18n } = useTranslation('scorecards');
  const left = new Date(dueAt).getTime() - useNow();
  const isLate = left <= 0;
  const when = formatDistance(left, currentLocale(i18n));
  const Icon = isLate ? ClockAlertIcon : ClockIcon;
  const key = isLate ? 'late' : 'left';
  return (
    <span className="flex items-start gap-1 text-sm">
      <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span>
        <span className={isLate ? 'font-medium text-destructive' : undefined}>
          {when === undefined ? t(`deadline.${key}Now`) : t(`deadline.${key}`, { when })}
        </span>{' '}
        <span className="text-muted-foreground">
          · <Moment value={dueAt} />
        </span>
      </span>
    </span>
  );
}
