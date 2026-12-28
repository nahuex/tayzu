/**
 * What can be done with a run (007 design D9): cancel it, try it again, or run its workflow again with
 * its values. Each one is there only when it can be done.
 */
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { useApiClient } from '../api/api-client-context.js';
import type { ApiClient } from '../api/client.js';
import { ConfirmDialog } from '../settings/confirm-dialog.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import { launchFailureKey } from './launch-failure.js';
import {
  hasEnded,
  useRefreshWorkflows,
  workflowQuery,
  type RunDetail,
} from './workflow-queries.js';

type Retry = NonNullable<RunDetail['retry']>;

/**
 * A button that asks first. What it did is in the page when the question closes. It stays in the
 * question when it was refused, also when the page says now that it cannot be done.
 */
function AskedAction(props: {
  readonly isPossible: boolean;
  readonly label: string;
  readonly title: string;
  readonly description: string;
  readonly isHarmless?: boolean;
  readonly act: (workflows: ApiClient['workflows']) => Promise<unknown>;
  readonly failure: (error: unknown) => ReturnType<typeof launchFailureKey>;
  readonly fallbackFocus: RefObject<HTMLElement | null>;
  readonly children?: ReactNode;
}): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const apiClient = useApiClient();
  const refresh = useRefreshWorkflows();
  const [isOpen, setIsOpen] = useState(false);
  const isDone = useRef(false);
  const { isPossible, fallbackFocus } = props;
  // The question gave the focus back to the button, and now the button is gone.
  useEffect(() => {
    if (isPossible || !isDone.current) return;
    isDone.current = false;
    if (document.activeElement === document.body) fallbackFocus.current?.focus();
  }, [isPossible, fallbackFocus]);
  const mutation = useMutation({
    mutationFn: () => props.act(apiClient.workflows),
    // Also when it was refused: the run is not as the page says.
    onError: refresh,
    onSuccess: async () => {
      isDone.current = true;
      // First the page, so that nobody can press the button again.
      await refresh();
      setIsOpen(false);
    },
  });
  return (
    <>
      {isPossible && (
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            mutation.reset();
            setIsOpen(true);
          }}
        >
          {props.label}
        </Button>
      )}
      {isOpen && (
        <ConfirmDialog
          title={props.title}
          description={props.description}
          confirm={props.label}
          cancel={t('close')}
          isHarmless={props.isHarmless === true}
          pending={mutation.isPending}
          onConfirm={() => {
            mutation.mutate();
          }}
          onClose={() => {
            setIsOpen(false);
          }}
          fallbackFocus={fallbackFocus}
        >
          {props.children}
          {mutation.isError && (
            <FailureAlert texts="workflows" messageKey={props.failure(mutation.error)} />
          )}
        </ConfirmDialog>
      )}
    </>
  );
}

function RepeatedSteps(props: {
  readonly run: RunDetail;
  readonly steps: Retry['steps'];
}): React.JSX.Element {
  const { run, steps } = props;
  const { t } = useTranslation('workflows');
  const titleOf = (node: string): string =>
    run.nodes.findLast((step) => step.node === node)?.title ?? node;
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p>{t('retry.repeats')}</p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        {steps.map(({ node, mayRepeatRequest }) => (
          <li key={node} className="wrap-anywhere">
            <span className="font-medium">{titleOf(node)}</span>
            {mayRepeatRequest && <p>{t('retry.twice')}</p>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Only for who can launch it now, and only the ones of a form: the others have no values to choose. */
function RunAgain({ run }: { readonly run: RunDetail }): React.JSX.Element | null {
  const { t } = useTranslation('workflows');
  const { data: workflow } = useQuery(workflowQuery(useApiClient(), run.workflow));
  if (workflow?.triggers.some(({ identifier }) => identifier === run.trigger) !== true) return null;
  return (
    <Button asChild variant="outline">
      <Link
        to="/workflows/$workflow"
        params={{ workflow: run.workflow }}
        search={{ again: run.id }}
      >
        {t('again.open')}
      </Link>
    </Button>
  );
}

export function RunActions(props: {
  readonly run: RunDetail;
  /** For when the button that was pressed is gone. */
  readonly fallbackFocus: RefObject<HTMLElement | null>;
}): React.JSX.Element {
  const { run, fallbackFocus } = props;
  const { t } = useTranslation('workflows');
  const { id, retry, workflowTitle: title } = run;
  const refusal = retry?.refusal ?? null;
  return (
    <div className="flex flex-col gap-2 empty:hidden">
      <div className="flex flex-wrap gap-2 empty:hidden">
        <AskedAction
          isPossible={run.canCancel}
          label={t('cancelRun.open')}
          title={t('cancelRun.title', { title })}
          description={t('cancelRun.description')}
          act={(workflows) => workflows.cancelRun({ run: id })}
          failure={(error) =>
            failureKey(error, {
              server: 'cancelRun.error.server',
              codes: { WORKFLOW_RUN_ENDED: 'cancelRun.error.ended' },
            })
          }
          fallbackFocus={fallbackFocus}
        />
        <AskedAction
          isPossible={retry?.refusal === null}
          label={t('retry.open')}
          title={t('retry.title', { title })}
          description={t('retry.description')}
          isHarmless
          act={(workflows) => workflows.retryRun({ run: id })}
          failure={launchFailureKey}
          fallbackFocus={fallbackFocus}
        >
          {retry !== null && retry.steps.length > 0 && (
            <RepeatedSteps run={run} steps={retry.steps} />
          )}
        </AskedAction>
        {run.triggerType === 'manual' && hasEnded(run) && <RunAgain run={run} />}
      </div>
      {/* A key that ends in `_many` is a plural for i18next. */}
      {refusal !== null && refusal !== 'not_failed' && (
        <p className="text-sm text-muted-foreground">
          {t(`retry.refusal.${refusal === 'too_many' ? 'limit' : refusal}`)}
        </p>
      )}
    </div>
  );
}
