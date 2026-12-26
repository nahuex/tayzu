/**
 * The key that signs the requests (006 design D10, D11). A new one is shown once: it is only state
 * of this section, and closing its dialog takes it out.
 */
import { useMutation } from '@tanstack/react-query';
import { useId, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';

import { useApiClient } from '../api/api-client-context.js';
import { WriteDialog } from '../catalog/write-dialog.js';
import { ConfirmDialog } from '../settings/confirm-dialog.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';
import { withStepUp } from '../state/step-up.js';

import { useDateText } from './workflow-labels.js';
import { useRefreshSecrets, type Secrets } from './workflow-queries.js';

function NewKeyDialog(props: {
  readonly value: string;
  readonly fallbackFocus: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const [copy, setCopy] = useState<'copied' | 'copyFailed'>();
  const copyKey = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(props.value);
      setCopy('copied');
    } catch {
      setCopy('copyFailed');
    }
  };
  return (
    <WriteDialog
      title={t('signature.once')}
      pending={false}
      onClose={props.onClose}
      fallbackFocus={props.fallbackFocus}
    >
      <code className="rounded-lg border bg-muted/50 p-3 font-mono text-sm break-all select-all">
        {props.value}
      </code>
      <p role="status" className="text-sm text-muted-foreground">
        {copy !== undefined && t(`signature.${copy}`)}
      </p>
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            void copyKey();
          }}
        >
          {t('signature.copy')}
        </Button>
        <Button type="button" onClick={props.onClose}>
          {t('signature.done')}
        </Button>
      </DialogFooter>
    </WriteDialog>
  );
}

export function SigningKeySection(props: {
  readonly signingKey: Secrets['signingKey'];
  /** This environment can keep one. */
  readonly isAvailable: boolean;
}): React.JSX.Element {
  const { signingKey } = props;
  const { t } = useTranslation('workflows');
  const apiClient = useApiClient();
  const refresh = useRefreshSecrets();
  const dateText = useDateText();
  const headingId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [isAsking, setIsAsking] = useState(false);
  const [newKey, setNewKey] = useState<string>();
  const rotation = useMutation({
    // It gives nothing, because the cache keeps what a mutation gives.
    mutationFn: async () => {
      const { key } = await withStepUp(() => apiClient.workflowSecrets.rotateSigningKey({}));
      setIsAsking(false);
      setNewKey(key);
    },
    onSuccess: () => {
      void refresh();
    },
    gcTime: 0,
  });
  const failure = rotation.isError && (
    <FailureAlert
      texts="workflows"
      messageKey={failureKey(rotation.error, {
        server: 'signature.error',
        codes: { WORKFLOW_NOT_AVAILABLE: 'secrets.notAvailable' },
      })}
    />
  );
  return (
    <section aria-labelledby={headingId} className="flex flex-col items-start gap-4">
      <div className="flex flex-col gap-1">
        <h2 id={headingId} className="text-lg font-semibold">
          {t('signature.title')}
        </h2>
        <p className="text-sm text-muted-foreground">{t('signature.description')}</p>
      </div>
      <p className="text-sm">
        {signingKey === null
          ? t('signature.none')
          : t('signature.date', { date: dateText(signingKey.updatedAt) })}
      </p>
      {!isAsking && failure}
      {props.isAvailable && (
        <Button
          ref={buttonRef}
          type="button"
          variant="outline"
          disabled={rotation.isPending}
          onClick={() => {
            if (signingKey === null) rotation.mutate();
            else setIsAsking(true);
          }}
        >
          {t(signingKey === null ? 'signature.create' : 'signature.replace')}
        </Button>
      )}
      {isAsking && (
        <ConfirmDialog
          title={t('signature.replaceTitle')}
          description={t('signature.replaceDescription')}
          confirm={t('signature.replace')}
          cancel={t('cancel')}
          pending={rotation.isPending}
          onConfirm={() => {
            rotation.mutate();
          }}
          onClose={() => {
            setIsAsking(false);
            rotation.reset();
          }}
          fallbackFocus={buttonRef}
        >
          {failure}
        </ConfirmDialog>
      )}
      {newKey !== undefined && (
        <NewKeyDialog
          value={newKey}
          fallbackFocus={buttonRef}
          onClose={() => {
            setNewKey(undefined);
          }}
        />
      )}
    </section>
  );
}
