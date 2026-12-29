/** A timer: its date, and how much is left or when it ended (060 design D1). */
import { useTranslation } from 'react-i18next';

import type { Locale } from '../i18n/i18n.js';
import { formatDate, formatDistance } from '../lib/format.js';
import { useNow } from '../lib/use-now.js';

export function TimerValue(props: {
  readonly value: string;
  readonly locale: Locale;
}): React.JSX.Element {
  const { value, locale } = props;
  const { t } = useTranslation('catalog');
  const left = new Date(value).getTime() - useNow();
  const when = formatDistance(left, locale);
  const text =
    left > 0
      ? when === undefined
        ? t('cells.timer.soon')
        : t('cells.timer.left', { when })
      : when === undefined
        ? t('cells.timer.justEnded')
        : t('cells.timer.ended', { when });
  return (
    <>
      {formatDate(value, locale)} <span className="text-muted-foreground">· {text}</span>
    </>
  );
}
