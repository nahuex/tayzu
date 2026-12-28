/**
 * One way to start a workflow by hand (006 design D5, D14): a form with its inputs, or a
 * confirmation when it has none. What was written stays when the launch is refused.
 */
import { useMutation } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useId, useRef, useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { useApiClient } from '../api/api-client-context.js';
import { exceededLimit } from '../api/errors.js';
import { ConfirmDialog } from '../settings/confirm-dialog.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import { useInputsForm, type Inputs } from './use-inputs-form.js';
import type { LaunchTrigger } from './workflow-queries.js';

/** Launches the workflow and goes to its run. */
function useLaunch(workflow: string, trigger: string) {
  const apiClient = useApiClient();
  const router = useRouter();
  return useMutation({
    mutationFn: (inputs: Inputs | undefined) =>
      apiClient.workflows.run({ workflow, trigger, ...(inputs !== undefined && { inputs }) }),
    onSuccess: async ({ id }) => {
      await router.navigate({ to: '/workflow-runs/$run', params: { run: id } });
    },
  });
}

function LaunchFailure({ error }: { readonly error: unknown }): React.JSX.Element {
  const isTooMany = exceededLimit(error) === 'workflows.launchesPerMinute';
  const messageKey = failureKey(error, {
    server: 'launch.error.server',
    validation: 'launch.error.invalid',
    limit: isTooMany ? 'launch.error.tooMany' : 'launch.error.tooLarge',
    notFound: 'launch.error.notAvailable',
    codes: {
      WORKFLOW_QUEUE_FULL: 'launch.error.queueFull',
      WORKFLOW_NOT_AVAILABLE: 'launch.error.notAvailable',
      WORKFLOW_NOT_ALLOWED: 'launch.error.notAllowed',
    },
  });
  return <FailureAlert texts="workflows" messageKey={messageKey} />;
}

function LaunchForm(props: {
  readonly workflow: string;
  readonly trigger: LaunchTrigger;
}): React.JSX.Element {
  const { identifier, inputs } = props.trigger;
  const { t } = useTranslation('workflows');
  const { formRef, fields, read, refuse, isSaid } = useInputsForm(inputs);
  const launch = useLaunch(props.workflow, identifier);

  function submit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (launch.isPending) return;
    const values = read();
    if (values !== undefined) launch.mutate(values, { onError: refuse });
  }

  return (
    <form ref={formRef} noValidate className="flex max-w-xl flex-col gap-5" onSubmit={submit}>
      {fields}
      {launch.isError && !isSaid(launch.error) && <LaunchFailure error={launch.error} />}
      <Button type="submit" className="self-start" disabled={launch.isPending}>
        {t('launch.submit')}
      </Button>
    </form>
  );
}

function LaunchConfirmation(props: {
  readonly workflow: string;
  readonly trigger: LaunchTrigger;
  /** What it runs. */
  readonly title: string;
}): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const openerRef = useRef<HTMLButtonElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const launch = useLaunch(props.workflow, props.trigger.identifier);
  return (
    <>
      <Button
        ref={openerRef}
        type="button"
        className="self-start"
        onClick={() => {
          setIsOpen(true);
        }}
      >
        {t('launch.submit')}
      </Button>
      {isOpen && (
        <ConfirmDialog
          title={t('launch.confirm.title', { title: props.title })}
          description={t('launch.confirm.description')}
          confirm={t('launch.submit')}
          cancel={t('cancel')}
          isHarmless
          pending={launch.isPending}
          onConfirm={() => {
            launch.mutate(undefined);
          }}
          onClose={() => {
            setIsOpen(false);
            launch.reset();
          }}
          fallbackFocus={openerRef}
        >
          {launch.isError && <LaunchFailure error={launch.error} />}
        </ConfirmDialog>
      )}
    </>
  );
}

export function LaunchSection(props: {
  readonly workflow: string;
  readonly workflowTitle: string;
  readonly trigger: LaunchTrigger;
}): React.JSX.Element {
  const { workflow, trigger } = props;
  const { t } = useTranslation('workflows');
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <h2 id={headingId} className="text-lg font-semibold wrap-anywhere">
        {trigger.title ?? t('launch.title')}
      </h2>
      {trigger.inputs.length === 0 ? (
        <LaunchConfirmation
          workflow={workflow}
          trigger={trigger}
          title={trigger.title ?? props.workflowTitle}
        />
      ) : (
        <LaunchForm workflow={workflow} trigger={trigger} />
      )}
    </section>
  );
}
