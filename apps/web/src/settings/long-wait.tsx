/** Says that the syncs may be stopped when one waits for more than 5 minutes (004 design D12). */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

const LONG_WAIT_MS = 5 * 60_000;

export function LongWait({ since }: { readonly since: string }): React.JSX.Element | null {
  const { t } = useTranslation('common');
  const end = Date.parse(since) + LONG_WAIT_MS;
  const [isLong, setIsLong] = useState(() => Date.now() > end);
  useEffect(() => {
    const timer = setTimeout(() => {
      setIsLong(true);
    }, end - Date.now());
    return () => {
      clearTimeout(timer);
    };
  }, [end]);
  return isLong ? <p>{t('integrations.waiting')}</p> : null;
}
