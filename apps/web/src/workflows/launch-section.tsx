/**
 * One way to start a workflow by hand (006 design D5, D14): a form with its inputs, or a
 * confirmation when it has none. What was written stays when the launch is refused.
 */
import { useMutation } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useId, useRef, useState, type SubmitEvent } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { useApiClient } from '../api/api-client-context.js';
import { exceededLimit, toApiError } from '../api/errors.js';
import { ConfirmDialog } from '../settings/confirm-dialog.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import { focusFirstInvalid } from './focus-first-invalid.js';
import { InputField } from './input-field.js';
import { readInput, startOf, type Draft, type InputProblem } from './input-values.js';
import type { LaunchInput, LaunchTrigger } from './workflow-queries.js';

type Inputs = Readonly<Record<string, unknown>>;
type Problems = ReadonlyMap<string, InputProblem>;

const NO_PROBLEMS: Problems = new Map();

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

/** The inputs that the server refused. */
function refusedInputs(error: unknown, inputs: readonly LaunchInput[]): Problems {
  const failure = toApiError(error);
  if (failure.kind !== 'validation') return NO_PROBLEMS;
  const isRefused = ({ identifier }: LaunchInput): boolean => {
    const at = `/inputs/${identifier}`;
    return failure.issues.some(({ path }) => path === at || path.startsWith(`${at}/`));
  };
  return new Map(inputs.filter(isRefused).map(({ identifier }) => [identifier, 'invalid']));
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
    },
  });
  return <FailureAlert texts="workflows" messageKey={messageKey} />;
}

/** The inputs whose control has something that is not of its type, so it gives no value. */
function unreadableInputs(form: HTMLElement): ReadonlySet<string> {
  const controls = [...form.querySelectorAll('input')];
  return new Set(controls.filter(({ validity }) => validity.badInput).map(({ name }) => name));
}

function LaunchForm(props: {
  readonly workflow: string;
  readonly trigger: LaunchTrigger;
}): React.JSX.Element {
  const { identifier, inputs } = props.trigger;
  const { t } = useTranslation('workflows');
  const formRef = useRef<HTMLFormElement>(null);
  const [drafts, setDrafts] = useState<ReadonlyMap<string, Draft>>(
    () => new Map(inputs.map((input) => [input.identifier, startOf(input)])),
  );
  const [problems, setProblems] = useState(NO_PROBLEMS);
  const launch = useLaunch(props.workflow, identifier);

  const draftOf = (input: LaunchInput): Draft => drafts.get(input.identifier) ?? '';

  function show(found: Problems): void {
    flushSync(() => {
      setProblems(found);
    });
    focusFirstInvalid(formRef.current);
  }

  function submit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (launch.isPending) return;
    const unreadable = unreadableInputs(event.currentTarget);
    const values: [string, unknown][] = [];
    const found = new Map<string, InputProblem>();
    for (const input of inputs) {
      const name = input.identifier;
      const read = readInput(input, draftOf(input));
      if (unreadable.has(name)) found.set(name, 'invalid');
      else if (read.state === 'problem') found.set(name, read.problem);
      else if (read.state === 'value') values.push([name, read.value]);
    }
    if (found.size > 0) {
      show(found);
      return;
    }
    setProblems(NO_PROBLEMS);
    launch.mutate(Object.fromEntries(values), {
      onError: (error) => {
        show(refusedInputs(error, inputs));
      },
    });
  }

  function change(input: LaunchInput, draft: Draft): void {
    setDrafts(new Map(drafts).set(input.identifier, draft));
    setProblems(new Map([...problems].filter(([name]) => name !== input.identifier)));
  }

  // What is said next to an input is not said again.
  const isSaid = launch.isError && refusedInputs(launch.error, inputs).size > 0;
  return (
    <form ref={formRef} noValidate className="flex max-w-xl flex-col gap-5" onSubmit={submit}>
      {inputs.map((input) => (
        <InputField
          key={input.identifier}
          input={input}
          draft={draftOf(input)}
          problem={problems.get(input.identifier)}
          onChange={(draft) => {
            change(input, draft);
          }}
        />
      ))}
      {launch.isError && !isSaid && <LaunchFailure error={launch.error} />}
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
