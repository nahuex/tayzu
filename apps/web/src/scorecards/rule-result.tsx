import { CircleCheckIcon, CircleHelpIcon, CircleXIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { EntityScorecard } from './scorecard-queries.js';

type Result = EntityScorecard['rules'][number]['result'];

const ICONS = {
  passed: CircleCheckIcon,
  notPassed: CircleXIcon,
  cannotBeChecked: CircleHelpIcon,
} as const satisfies Record<Result, unknown>;

/** The result of a rule. The icon only repeats what the text says. */
export function RuleResult({ result }: { readonly result: Result }): React.JSX.Element {
  const { t } = useTranslation('scorecards');
  const Icon = ICONS[result];
  return (
    <span className="flex shrink-0 items-center gap-1 text-sm">
      <Icon aria-hidden="true" className="size-4" />
      {t(`result.${result}`)}
    </span>
  );
}
