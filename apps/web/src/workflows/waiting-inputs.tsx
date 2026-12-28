/**
 * "Waiting for you" (055 design D8): the steps that wait for an answer of the person, each one with
 * its text, its form and its buttons. There is nothing when nothing waits.
 */
import { useMutation, useQuery } from '@tanstack/react-query';
import { useId, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { useApiClient } from '../api/api-client-context.js';
import { distinctErrorCode, toApiError } from '../api/errors.js';
import { ConfirmDialog } from '../settings/confirm-dialog.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import { useInputsForm, type Inputs } from './use-inputs-form.js';
import { useDropWaiting, waitingQuery, type WaitingInput } from './waiting-queries.js';
import { useDateText, usePersonName } from './workflow-labels.js';
import { useRefreshWorkflows } from './workflow-queries.js';

type Outcome = 'decided' | 'counted' | 'closed';
type AnswerButton = WaitingInput['buttons'][number];

const BUTTON_VARIANTS = {
  primary: 'default',
  secondary: 'outline',
  danger: 'destructive',
} as const;

/** It ended, they answered it in another page, or it is not for them any more. */
function isClosed(error: unknown): boolean {
  return (
    distinctErrorCode(error) === 'WORKFLOW_INPUT_CLOSED' || toApiError(error).kind === 'not_found'
  );
}

function useAnswer(request: string, onEnd: (outcome: Outcome) => void) {
  const apiClient = useApiClient();
  const drop = useDropWaiting();
  const refresh = useRefreshWorkflows();
  const end = async (outcome: Outcome) => {
    await drop(request);
    void refresh();
    onEnd(outcome);
  };
  return useMutation({
    mutationFn: (answer: { readonly button: string; readonly inputs: Inputs }) =>
      apiClient.workflowInputs.respond({ request, ...answer }),
    onSuccess: ({ decided }) => end(decided ? 'decided' : 'counted'),
    onError: (error) => (isClosed(error) ? end('closed') : undefined),
  });
}

function AnswerFailure({ error }: { readonly error: unknown }): React.JSX.Element {
  const messageKey = failureKey(error, {
    server: 'waiting.error.server',
    validation: 'launch.error.invalid',
    limit: 'launch.error.tooLarge',
  });
  return <FailureAlert texts="workflows" messageKey={messageKey} />;
}

function Origin({ item }: { readonly item: WaitingInput }): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const nameOf = usePersonName();
  const dateText = useDateText();
  const { workflowTitle: workflow, launchedBy } = item;
  return (
    <div className="flex flex-col gap-1 text-sm text-muted-foreground">
      <p className="wrap-anywhere">
        {launchedBy === null
          ? t('waiting.byItself', { workflow })
          : t('waiting.startedBy', { workflow, name: nameOf(launchedBy) })}
      </p>
      {item.unknownCause && <p>{t('unknownCause')}</p>}
      <p>
        {t('waiting.until')} <time dateTime={item.deadline}>{dateText(item.deadline)}</time>
      </p>
    </div>
  );
}

function WaitingItem(props: {
  readonly item: WaitingInput;
  /** Where the focus goes when it is not on the page any more. */
  readonly fallbackFocus: RefObject<HTMLElement | null>;
  readonly onEnd: (outcome: Outcome) => void;
}): React.JSX.Element {
  const { item } = props;
  const { t } = useTranslation('workflows');
  const headingId = useId();
  const { formRef, fields, read, refuse, isSaid } = useInputsForm(item.inputs);
  const [asked, setAsked] = useState<{ button: AnswerButton; inputs: Inputs }>();
  const answer = useAnswer(item.id, props.onEnd);
  const title = item.title ?? item.workflowTitle;

  function send({ identifier }: AnswerButton, inputs: Inputs): void {
    answer.mutate(
      { button: identifier, inputs },
      {
        onError: (error) => {
          setAsked(undefined);
          refuse(error);
        },
      },
    );
  }

  function choose(button: AnswerButton): void {
    const inputs = read();
    if (inputs === undefined) return;
    if (button.variant === 'danger') setAsked({ button, inputs });
    else send(button, inputs);
  }

  return (
    <li className="rounded-lg border p-4">
      <form
        ref={formRef}
        noValidate
        aria-labelledby={headingId}
        className="flex max-w-xl flex-col gap-5"
        // Enter chooses no button: each one says something else.
        onSubmit={(event) => {
          event.preventDefault();
        }}
      >
        <div className="flex flex-col gap-2">
          <h3 id={headingId} className="font-medium wrap-anywhere">
            {title}
          </h3>
          <Origin item={item} />
        </div>
        <p className="text-sm wrap-anywhere whitespace-pre-wrap">{item.description}</p>
        {fields}
        {answer.isError && !isSaid(answer.error) && <AnswerFailure error={answer.error} />}
        <div className="flex flex-wrap gap-2">
          {item.buttons.map((button) => (
            <Button
              key={button.identifier}
              type="button"
              variant={BUTTON_VARIANTS[button.variant]}
              disabled={answer.isPending}
              className="h-auto min-h-8 max-w-full py-1 wrap-anywhere whitespace-normal"
              onClick={() => {
                choose(button);
              }}
            >
              {button.label}
            </Button>
          ))}
        </div>
      </form>
      {asked !== undefined && (
        <ConfirmDialog
          title={t('waiting.confirm.title', { button: asked.button.label, title })}
          description={t('waiting.confirm.description')}
          confirm={asked.button.label}
          cancel={t('cancel')}
          pending={answer.isPending}
          onConfirm={() => {
            send(asked.button, asked.inputs);
          }}
          onClose={() => {
            setAsked(undefined);
          }}
          fallbackFocus={props.fallbackFocus}
        />
      )}
    </li>
  );
}

export function WaitingInputs(): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const headingId = useId();
  const outcomeRef = useRef<HTMLParagraphElement>(null);
  const [outcome, setOutcome] = useState<Outcome>();
  const items = useQuery(waitingQuery(useApiClient())).data?.items ?? [];

  function end(result: Outcome): void {
    flushSync(() => {
      setOutcome(result);
    });
    outcomeRef.current?.focus();
  }

  return (
    <>
      {/* It stays on the page, so a screen reader says each new text. */}
      <p
        ref={outcomeRef}
        role="status"
        tabIndex={-1}
        className={outcome === undefined ? 'sr-only' : 'rounded-lg border p-4 text-sm outline-none'}
      >
        {outcome !== undefined && t(`waiting.outcome.${outcome}`)}
      </p>
      {items.length > 0 && (
        <section aria-labelledby={headingId} className="flex flex-col gap-4">
          <h2 id={headingId} className="text-lg font-semibold">
            {t('waiting.title')}
          </h2>
          <ul aria-labelledby={headingId} className="flex flex-col gap-3">
            {items.map((item) => (
              <WaitingItem key={item.id} item={item} fallbackFocus={outcomeRef} onEnd={end} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
