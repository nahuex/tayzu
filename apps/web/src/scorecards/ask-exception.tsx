/** To ask for more time for a rule of an entity (057 design D4, D6). */
import { useMutation } from '@tanstack/react-query';
import { useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

import { useApiClient } from '../api/api-client-context.js';
import { toApiError } from '../api/errors.js';
import { WriteDialog } from '../catalog/write-dialog.js';
import { currentLocale } from '../i18n/i18n.js';
import { formatDate } from '../lib/format.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';
import { FormField } from '../settings/form-field.js';

import { useRefreshDeadlines } from './deadline-queries.js';

type Field = 'reason' | 'until';

/** The fields that the server refused. */
function refusedFields(error: unknown): readonly Field[] {
  const failure = toApiError(error);
  if (failure.kind !== 'validation') return [];
  return (['reason', 'until'] as const).filter((field) =>
    failure.issues.some(({ path }) => path === `/${field}`),
  );
}

export interface RuleToAsk {
  readonly blueprint: string;
  readonly entity: string;
  readonly scorecard: string;
  readonly rule: string;
  readonly title: string;
  readonly dueAt: string;
}

export function AskException(props: {
  readonly rule: RuleToAsk;
  readonly fallbackFocus: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
}): React.JSX.Element {
  const { title, dueAt, ...rule } = props.rule;
  const { t, i18n } = useTranslation('scorecards');
  const apiClient = useApiClient();
  const refresh = useRefreshDeadlines();
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const untilRef = useRef<HTMLInputElement>(null);
  const [reason, setReason] = useState('');
  const [until, setUntil] = useState('');
  const [faults, setFaults] = useState<readonly Field[]>([]);

  const show = (fields: readonly Field[]): void => {
    setFaults(fields);
    (fields[0] === 'reason'
      ? reasonRef
      : fields[0] === 'until'
        ? untilRef
        : undefined
    )?.current?.focus();
  };

  const ask = useMutation({
    mutationFn: (request: { readonly reason: string; readonly until: string }) =>
      apiClient.ruleExceptions.ask({ ...rule, ...request }),
    onSuccess: async () => {
      await refresh();
      props.onClose();
    },
    onError: (error) => {
      show(refusedFields(error));
    },
  });

  function send(): void {
    const end = new Date(until);
    const isDate = !Number.isNaN(end.getTime());
    const missing: Field[] = [];
    if (reason.trim() === '') missing.push('reason');
    if (!isDate || end <= new Date(dueAt)) missing.push('until');
    show(missing);
    if (missing.length === 0) ask.mutate({ reason, until: end.toISOString() });
  }

  const errorOf = (field: Field): string | undefined =>
    faults.includes(field) ? t(`exception.ask.invalid.${field}`) : undefined;

  return (
    <WriteDialog
      title={t('exception.ask.title', { title })}
      description={t('exception.ask.description')}
      pending={ask.isPending}
      onClose={props.onClose}
      fallbackFocus={props.fallbackFocus}
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        <FormField label={t('exception.ask.reason')} error={errorOf('reason')}>
          {(control) => (
            <Textarea
              {...control}
              ref={reasonRef}
              required
              maxLength={1000}
              value={reason}
              onChange={(event) => {
                setReason(event.target.value);
              }}
            />
          )}
        </FormField>
        <FormField
          label={t('exception.ask.until')}
          hint={t('exception.ask.untilHint', { date: formatDate(dueAt, currentLocale(i18n)) })}
          error={errorOf('until')}
        >
          {(control) => (
            <Input
              {...control}
              ref={untilRef}
              required
              type="datetime-local"
              value={until}
              onChange={(event) => {
                setUntil(event.target.value);
              }}
            />
          )}
        </FormField>
        {ask.isError && refusedFields(ask.error).length === 0 && (
          <FailureAlert
            texts="scorecards"
            messageKey={failureKey(ask.error, {
              server: 'exception.error.server',
              validation: 'exception.ask.error.passed',
              notFound: 'exception.ask.error.passed',
              limit: 'exception.ask.error.limit',
              codes: { CATALOG_ALREADY_EXISTS: 'exception.ask.error.taken' },
            })}
          />
        )}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={ask.isPending} onClick={props.onClose}>
            {t('cancel')}
          </Button>
          <Button type="submit" disabled={ask.isPending}>
            {t('exception.ask.send')}
          </Button>
        </DialogFooter>
      </form>
    </WriteDialog>
  );
}
