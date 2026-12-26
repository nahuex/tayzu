/**
 * `/settings/workflow-secrets` (006 design D11, D12 and D14): the names of the secrets, never their
 * values, and the key that signs the requests.
 */
import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { useApiClient } from '../api/api-client-context.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import { DeleteSecretDialog } from './delete-secret-dialog.js';
import { SecretDialog } from './secret-dialog.js';
import { SigningKeySection } from './signing-key-section.js';
import { useDateText, usePersonName } from './workflow-labels.js';
import { secretsQuery, type Secrets } from './workflow-queries.js';

/** The dialog that is open. */
type Open =
  { readonly dialog: 'add' } | { readonly dialog: 'replace' | 'delete'; readonly name: string };

function SecretItem(props: {
  readonly secret: Secrets['items'][number];
  readonly canReplace: boolean;
  readonly onOpen: (open: Open) => void;
}): React.JSX.Element {
  const { name, updatedAt, updatedBy } = props.secret;
  const { t } = useTranslation('workflows');
  const dateText = useDateText();
  const nameOf = usePersonName();
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-4 text-sm">
      <div className="flex min-w-0 flex-col gap-1">
        <span className="font-mono font-medium wrap-anywhere">{name}</span>
        <span className="wrap-anywhere text-muted-foreground">
          {t('secrets.updatedBy', { name: nameOf(updatedBy), date: dateText(updatedAt) })}
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        {props.canReplace && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={t('secrets.replaceNamed', { name })}
            onClick={() => {
              props.onOpen({ dialog: 'replace', name });
            }}
          >
            {t('secrets.replace')}
          </Button>
        )}
        <Button
          type="button"
          variant="destructive"
          size="sm"
          aria-label={t('secrets.deleteNamed', { name })}
          onClick={() => {
            props.onOpen({ dialog: 'delete', name });
          }}
        >
          {t('secrets.delete')}
        </Button>
      </div>
    </li>
  );
}

export function WorkflowSecretsPage(): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const { data, error } = useQuery(secretsQuery(useApiClient()));
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [open, setOpen] = useState<Open>();
  const [notice, setNotice] = useState('');

  const show = (next: Open): void => {
    setNotice('');
    setOpen(next);
  };
  const close = (): void => {
    setOpen(undefined);
  };
  const closeWith = (text: string): void => {
    close();
    setNotice(text);
  };

  return (
    <div className="flex w-full max-w-4xl flex-col gap-8 p-6">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-semibold outline-none">
            {t('secrets.title')}
          </h1>
          <p className="text-sm text-muted-foreground">{t('secrets.description')}</p>
        </div>
        {error !== null && (
          <FailureAlert
            texts="workflows"
            messageKey={failureKey(error, { server: 'error.loadSecrets' })}
          />
        )}
        {data === undefined && error === null && (
          <p role="status" aria-busy="true">
            {t('loading')}
          </p>
        )}
        {data?.available === false && <p>{t('secrets.notAvailable')}</p>}
        {data?.available === true && data.items.length === 0 && (
          <p className="text-sm text-muted-foreground">{t('secrets.empty')}</p>
        )}
        {data !== undefined && data.items.length > 0 && (
          <ul className="flex flex-col divide-y rounded-lg border">
            {data.items.map((secret) => (
              <SecretItem
                key={secret.name}
                secret={secret}
                canReplace={data.available}
                onOpen={show}
              />
            ))}
          </ul>
        )}
        {/* It stays on the page, so that a screen reader says what is written in it. */}
        <p role="status" className="text-sm wrap-anywhere empty:-mt-4">
          {notice}
        </p>
        {data?.available === true && (
          <Button
            type="button"
            className="self-start"
            onClick={() => {
              show({ dialog: 'add' });
            }}
          >
            {t('secrets.add')}
          </Button>
        )}
      </div>
      {data !== undefined && (
        <SigningKeySection signingKey={data.signingKey} isAvailable={data.available} />
      )}
      {(open?.dialog === 'add' || open?.dialog === 'replace') && (
        <SecretDialog
          secret={open.dialog === 'replace' ? open.name : undefined}
          fallbackFocus={headingRef}
          onClose={close}
          onSaved={(name) => {
            closeWith(t('secrets.saved', { name }));
          }}
        />
      )}
      {open?.dialog === 'delete' && (
        <DeleteSecretDialog
          name={open.name}
          fallbackFocus={headingRef}
          onClose={close}
          onDeleted={() => {
            closeWith(t('secrets.deleted', { name: open.name }));
          }}
        />
      )}
    </div>
  );
}
