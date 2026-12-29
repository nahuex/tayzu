import { useTranslation } from 'react-i18next';

/** What a rule accepts, for who writes it. The same in every language. */
const EXAMPLE = '"deadline": { "days": 30, "remindDays": [7, 1] }';

/** How to give a rule a deadline (057 design D6). */
export function DeadlineHint(): React.JSX.Element {
  const { t } = useTranslation('scorecards');
  return (
    <p className="text-sm text-muted-foreground wrap-anywhere">
      {t('definition.deadline', { example: EXAMPLE })}
    </p>
  );
}
