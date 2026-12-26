/**
 * Adds a secret, or replaces the value of one (006 design D11). The value stays in its control: it
 * is not state, nor a variable of the mutation, so nothing has it when the dialog closes.
 */
import { useMutation } from '@tanstack/react-query';
import { useRef, useState, type RefObject, type SubmitEvent } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

import { useApiClient } from '../api/api-client-context.js';
import { toApiError } from '../api/errors.js';
import { WriteDialog } from '../catalog/write-dialog.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';
import { FormField } from '../settings/form-field.js';
import { withStepUp } from '../state/step-up.js';

import { focusFirstInvalid } from './focus-first-invalid.js';
import { useRefreshSecrets } from './workflow-queries.js';

/** The names that the API takes. Another one may have no address. */
const NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

type SecretField = 'name' | 'value';

/** The control that the server refused. */
function refusedField(error: unknown): SecretField | undefined {
  const failure = toApiError(error);
  if (failure.kind !== 'validation') return undefined;
  const isRefused = (field: string): boolean =>
    failure.issues.some(({ path }) => path === `/${field}`);
  return (['name', 'value'] as const).find(isRefused);
}

export function SecretDialog(props: {
  /** The one whose value is replaced, or `undefined` for a new one. */
  readonly secret: string | undefined;
  readonly fallbackFocus: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
  readonly onSaved: (name: string) => void;
}): React.JSX.Element {
  const { secret } = props;
  const { t } = useTranslation('workflows');
  const apiClient = useApiClient();
  const refresh = useRefreshSecrets();
  const formRef = useRef<HTMLFormElement>(null);
  const valueRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(secret ?? '');
  const [problem, setProblem] = useState<SecretField>();
  const mutation = useMutation({
    mutationFn: () =>
      withStepUp(() =>
        apiClient.workflowSecrets.set({ name, value: valueRef.current?.value ?? '' }),
      ),
    onSuccess: refresh,
    gcTime: 0,
  });

  function show(field: SecretField | undefined): void {
    flushSync(() => {
      setProblem(field);
    });
    focusFirstInvalid(formRef.current);
  }

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    if (mutation.isPending) return;
    if (!NAME.test(name)) {
      show('name');
      return;
    }
    setProblem(undefined);
    mutation.mutate(undefined, {
      onSuccess: () => {
        props.onSaved(name);
      },
      onError: (error) => {
        show(refusedField(error));
      },
    });
  }

  const errorOf = (field: SecretField): string | undefined =>
    problem === field ? t(`secrets.error.${field}`) : undefined;
  return (
    <WriteDialog
      title={secret === undefined ? t('secrets.add') : t('secrets.replaceNamed', { name: secret })}
      pending={mutation.isPending}
      onClose={props.onClose}
      fallbackFocus={props.fallbackFocus}
    >
      <form ref={formRef} noValidate className="flex flex-col gap-4" onSubmit={submit}>
        {secret === undefined && (
          <FormField label={t('secrets.name')} error={errorOf('name')}>
            {(control) => (
              <Input
                {...control}
                value={name}
                readOnly={mutation.isPending}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                onChange={(event) => {
                  setName(event.target.value);
                  setProblem(undefined);
                }}
              />
            )}
          </FormField>
        )}
        <FormField label={t('secrets.value')} error={errorOf('value')}>
          {(control) => (
            <Input
              {...control}
              ref={valueRef}
              type="password"
              readOnly={mutation.isPending}
              autoComplete="off"
              onChange={() => {
                setProblem(undefined);
              }}
            />
          )}
        </FormField>
        {mutation.isError && refusedField(mutation.error) === undefined && (
          <FailureAlert
            texts="workflows"
            messageKey={failureKey(mutation.error, {
              server: 'secrets.error.save',
              limit: 'secrets.error.limit',
              codes: { WORKFLOW_NOT_AVAILABLE: 'secrets.notAvailable' },
            })}
          />
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={mutation.isPending}
            onClick={props.onClose}
          >
            {t('cancel')}
          </Button>
          <Button type="submit" disabled={mutation.isPending}>
            {t('secrets.save')}
          </Button>
        </DialogFooter>
      </form>
    </WriteDialog>
  );
}
