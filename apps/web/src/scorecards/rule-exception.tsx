/** An exception of a rule, with who asked for it and what the person can do (057 design D5, D6). */
import { useMutation } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { useApiClient } from '../api/api-client-context.js';
import { distinctErrorCode, toApiError } from '../api/errors.js';
import { useMe } from '../app/use-me.js';
import { ConfirmDialog } from '../settings/confirm-dialog.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import { type RuleException, useRefreshDeadlines } from './deadline-queries.js';
import { Moment } from './deadline-text.js';

type Decision = 'approve' | 'reject' | 'revoke' | 'withdraw';
type Actor = RuleException['askedBy'];

/** Somebody decided it first, it ended, or it is not for them any more. */
const isClosed = (error: unknown): boolean =>
  distinctErrorCode(error) === 'RULE_EXCEPTION_CLOSED' || toApiError(error).kind === 'not_found';

function useActorName(): (actor: Actor) => string {
  const { t } = useTranslation('scorecards');
  const me = useMe();
  return ({ type, id, name }) => {
    if (me !== undefined && type === 'user' && id === me.user.id) return me.user.name;
    return name ?? t(type === 'user' ? 'exception.gone' : 'exception.program');
  };
}

function Origin({ exception }: { readonly exception: RuleException }): React.JSX.Element {
  const { askedBy, askedFor, askedAt, decidedBy, decidedAt, isPersonKnown } = exception;
  const { t } = useTranslation('scorecards');
  const nameOf = useActorName();
  const name = nameOf(askedBy);
  return (
    <div className="flex flex-col gap-1 text-sm text-muted-foreground">
      <p className="wrap-anywhere">
        {askedFor === undefined
          ? t('exception.askedBy', { name })
          : t('exception.askedFor', { name, person: nameOf(askedFor) })}{' '}
        · <Moment value={askedAt} />
      </p>
      {!isPersonKnown && <p>{t('exception.unknownPerson')}</p>}
      {decidedBy !== undefined && decidedAt !== undefined && (
        <p className="wrap-anywhere">
          {t('exception.decidedBy', { name: nameOf(decidedBy) })} · <Moment value={decidedAt} />
        </p>
      )}
    </div>
  );
}

export function ExceptionCard({
  exception,
}: {
  readonly exception: RuleException;
}): React.JSX.Element {
  const { id, state, reason, until, canDecide, canWithdraw } = exception;
  const { t } = useTranslation('scorecards');
  const apiClient = useApiClient();
  const refresh = useRefreshDeadlines();
  const stateRef = useRef<HTMLParagraphElement>(null);
  const [isAsked, setIsAsked] = useState(false);
  const decision = useMutation({
    mutationFn: (action: Decision) => apiClient.ruleExceptions[action]({ exception: id }),
    // The buttons go, so the focus goes to what it is now.
    onSuccess: async () => {
      await refresh();
      setIsAsked(false);
      stateRef.current?.focus();
    },
    onError: async (error) => {
      setIsAsked(false);
      if (isClosed(error)) await refresh();
    },
  });
  const button = (action: Decision, variant: 'default' | 'outline'): React.JSX.Element => (
    <Button
      type="button"
      size="sm"
      variant={variant}
      disabled={decision.isPending}
      onClick={() => {
        if (action === 'revoke') setIsAsked(true);
        else decision.mutate(action);
      }}
    >
      {t(`exception.${action}`)}
    </Button>
  );

  return (
    <div className="flex flex-col gap-2 rounded-md bg-muted/50 p-3">
      <p ref={stateRef} tabIndex={-1} className="text-sm font-medium outline-none">
        {t(`exception.state.${state}`)} <Moment value={until} />
      </p>
      <p className="text-sm wrap-anywhere whitespace-pre-wrap">{reason}</p>
      <Origin exception={exception} />
      {decision.isError && (
        <FailureAlert
          texts="scorecards"
          messageKey={failureKey(decision.error, {
            server: 'exception.error.server',
            notFound: 'exception.error.closed',
            codes: { RULE_EXCEPTION_CLOSED: 'exception.error.closed' },
          })}
        />
      )}
      {(canDecide || canWithdraw) && (
        <div className="flex flex-wrap gap-2">
          {canDecide && state === 'waiting' && button('approve', 'default')}
          {canDecide && state === 'waiting' && button('reject', 'outline')}
          {canDecide && state === 'approved' && button('revoke', 'outline')}
          {canWithdraw && button('withdraw', 'outline')}
        </div>
      )}
      {isAsked && (
        <ConfirmDialog
          title={t('exception.confirm.title')}
          description={t('exception.confirm.description')}
          confirm={t('exception.revoke')}
          cancel={t('cancel')}
          pending={decision.isPending}
          onConfirm={() => {
            decision.mutate('revoke');
          }}
          onClose={() => {
            setIsAsked(false);
          }}
          fallbackFocus={stateRef}
        />
      )}
    </div>
  );
}
