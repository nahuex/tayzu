/** The state of an integration, in a frame that stands out when a person must do something. */
import { useTranslation } from 'react-i18next';

import { cn } from '@/lib/utils';

import type { IntegrationSummary } from './integration-queries.js';

export function IntegrationState(props: {
  readonly state: IntegrationSummary['state'];
}): React.JSX.Element {
  const { t } = useTranslation('common');
  return (
    <span
      className={cn(
        'rounded-md border px-2 py-0.5 text-xs font-medium',
        props.state !== 'active' && 'border-destructive text-destructive',
      )}
    >
      {t(`integrations.state.${props.state}`)}
    </span>
  );
}
