/** "Connect GitHub" (004 design D2 and D12): after the step-up, the browser leaves for GitHub. */
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { useApiClient } from '../api/api-client-context.js';
import { isGithubUrl } from '../lib/external-url.js';
import { navigateToExternal } from '../lib/navigate-away.js';
import { withStepUp } from '../state/step-up.js';

import { FailureAlert } from './failure-alert.js';
import { failureKey } from './failure-key.js';

export function ConnectGithub(): React.JSX.Element {
  const { t } = useTranslation('common');
  const apiClient = useApiClient();
  const mutation = useMutation({
    mutationFn: async () => {
      const { url } = await withStepUp(() => apiClient.integrations.startConnection({}));
      if (!isGithubUrl(url)) throw new Error('The address is not one of GitHub');
      navigateToExternal(url);
    },
  });
  return (
    <div className="flex flex-col items-start gap-4">
      {mutation.isError && (
        <FailureAlert
          texts="integrations"
          messageKey={failureKey(mutation.error, { server: 'connect.error.server' })}
        />
      )}
      <Button
        type="button"
        disabled={mutation.isPending}
        onClick={() => {
          mutation.mutate();
        }}
      >
        {t('integrations.connect.open')}
      </Button>
    </div>
  );
}
