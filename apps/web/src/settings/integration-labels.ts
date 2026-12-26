/** The texts of the codes that the API sends. It can know a code that this page does not. */
import { useTranslation } from 'react-i18next';

type Labels = Readonly<Record<string, string>>;

/** The text of a code of `group`, or `undefined`. */
export function useLabelOf(group: 'kind' | 'reason'): (code: string) => string | undefined {
  const { t } = useTranslation('common');
  const labels = t(`integrations.${group}`, { returnObjects: true }) as unknown as Labels;
  // Not `t` with the code: `constructor` would find something that is not a text.
  return (code) => (Object.hasOwn(labels, code) ? labels[code] : undefined);
}

export function useReasonText(): (code: string) => string {
  const { t } = useTranslation('common');
  const labelOf = useLabelOf('reason');
  return (code) => labelOf(code) ?? t('integrations.unknownReason', { code });
}
