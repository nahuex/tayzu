/** Why a layout or a view was not saved, and the way out of a version conflict. */
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';

import { distinctErrorCode } from '../api/errors.js';

import { SteadyButton } from './steady-button.js';

export function SaveFailure(props: {
  readonly error: unknown;
  /** The `catalog` key of the failure's text. */
  readonly errorKey: (error: unknown) => string | undefined;
  readonly isLoading: boolean;
  readonly onLoadNewVersion: () => void;
}): React.JSX.Element | null {
  const { t } = useTranslation('catalog');
  const key = props.errorKey(props.error);
  if (key === undefined) return null;
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-wrap items-center gap-2">
        <span>{t(key)}</span>
        {distinctErrorCode(props.error) === 'CATALOG_VERSION_CONFLICT' && (
          <SteadyButton
            variant="outline"
            size="sm"
            className="text-foreground"
            inactive={props.isLoading}
            onClick={props.onLoadNewVersion}
          >
            {t('table.layout.loadNewVersion')}
          </SteadyButton>
        )}
      </AlertDescription>
    </Alert>
  );
}
