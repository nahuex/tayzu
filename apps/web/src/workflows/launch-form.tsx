/**
 * The form of a launch (006 design D14, 010 design D1 to D4). It can have pages, and it can follow
 * what is written. What was written stays when the launch is refused.
 */
import { useMutation } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useRef, useState, type SubmitEvent } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

import { useApiClient } from '../api/api-client-context.js';
import { ConfirmDialog } from '../settings/confirm-dialog.js';
import { FailureAlert } from '../settings/failure-alert.js';

import { FormNews } from './form-news.js';
import { formFailureKey, launchFailureKey } from './launch-failure.js';
import { CopyLaunchLink } from './launch-link-notice.js';
import { useLiveForm, type FormAnswer } from './live-form.js';
import { useInputsForm, writtenValues, type Drafts, type Inputs } from './use-inputs-form.js';
import { ValuesList } from './values-list.js';
import type { LaunchTrigger } from './workflow-queries.js';

/** Launches the workflow and goes to its run. */
export function useLaunch(workflow: string, trigger: string) {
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

export function LaunchFailure({ error }: { readonly error: unknown }): React.JSX.Element {
  return <FailureAlert texts="workflows" messageKey={launchFailureKey(error)} />;
}

type Rule = FormAnswer['rules'][number];

function BrokenRules({ rules }: { readonly rules: readonly Rule[] }): React.JSX.Element | null {
  const { t } = useTranslation('workflows');
  if (rules.length === 0) return null;
  const texts = rules.map(({ state, message }) =>
    state === 'failed' ? t('form.ruleFailed') : message,
  );
  return (
    <Alert variant="destructive">
      <AlertDescription>
        {[...new Set(texts)].map((text) => (
          <p key={text} className="wrap-anywhere">
            {text}
          </p>
        ))}
      </AlertDescription>
    </Alert>
  );
}

export interface LaunchFormProps {
  readonly workflow: string;
  readonly trigger: LaunchTrigger;
  /** What it runs. */
  readonly title: string;
  /** What is in some of the fields already. */
  readonly start?: Drafts;
  /** Whether a link brought it. */
  readonly isFromLink?: boolean;
  readonly onCancel?: () => void;
  /** It says how it would go, and never launches. */
  readonly isPreview?: boolean;
}

export function LaunchForm(props: LaunchFormProps): React.JSX.Element {
  const { workflow, trigger, start, isFromLink = false, onCancel, isPreview = false } = props;
  const { identifier, inputs, steps, isLive } = trigger;
  const { t } = useTranslation('workflows');
  const launch = useLaunch(workflow, identifier);
  const pageRef = useRef<HTMLHeadingElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const [page, setPage] = useState(0);
  /** Somebody tried to go on, so the rules that are not met are said. */
  const [isTried, setIsTried] = useState(false);
  const [isChecking, setIsChecking] = useState(false);
  const [checkError, setCheckError] = useState<unknown>(null);
  /** Of a preview: it would start. */
  const [isRight, setIsRight] = useState(false);
  /** What waits for a confirmation. */
  const [asked, setAsked] = useState<Inputs>();
  const [fromLink] = useState<ReadonlySet<string>>(() => new Set(isFromLink ? start?.keys() : []));

  const step = steps?.[page];
  const isLast = steps === null || page === steps.length - 1;
  const pageOf = (name: string): number =>
    steps?.findIndex(({ order }) => order.includes(name)) ?? 0;
  const { formRef, written, fieldsWith, read, refuse, isSaid } = useInputsForm(inputs, {
    ...(start !== undefined && { start }),
    shown: step?.order,
    fromLink,
    reveal: (name) => {
      setPage(pageOf(name));
    },
  });
  const values = writtenValues(inputs, written);
  const live = useLiveForm({ workflow, trigger: identifier }, values, isLive);
  const fields = fieldsWith(live.answer);
  const formError = checkError ?? live.error;

  const brokenOf = (answer: FormAnswer | undefined): readonly Rule[] =>
    answer?.rules.filter((rule) => rule.state !== 'met' && (isLast || rule.page === page)) ?? [];

  function goTo(next: number): void {
    flushSync(() => {
      setIsTried(false);
      setPage(next);
    });
    pageRef.current?.focus();
  }

  function send(checked: Inputs): void {
    launch.mutate(checked, {
      onError: (error) => {
        setAsked(undefined);
        // It is not how the page thought.
        live.forget();
        setIsTried(true);
        refuse(error);
      },
    });
  }

  /** The form with what is written now, also when the page did not ask for it yet. */
  async function check(): Promise<FormAnswer | undefined> {
    setIsChecking(true);
    try {
      return await live.latest();
    } catch (error: unknown) {
      setCheckError(error);
      return undefined;
    } finally {
      setIsChecking(false);
    }
  }

  async function goOn(): Promise<void> {
    setCheckError(null);
    setIsRight(false);
    const answer = isLive ? await check() : undefined;
    if (isLive && answer === undefined) return;
    const inputsToSend = read(answer, isLast ? undefined : step?.order);
    if (inputsToSend === undefined) return;
    const [broken] = brokenOf(answer);
    if (broken !== undefined) {
      setPage(broken.page ?? page);
      setIsTried(true);
    } else if (!isLast) goTo(page + 1);
    else if (isPreview) setIsRight(true);
    else if (trigger.variant === 'alert') setAsked(inputsToSend);
    else send(inputsToSend);
  }

  function submit(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!launch.isPending && !isChecking) void goOn();
  }

  if (isLive && live.answer === undefined && formError === null) {
    return (
      <p role="status" aria-busy="true">
        {t('form.loading')}
      </p>
    );
  }
  const launchText = isPreview
    ? t('graph.form.previewCheck')
    : (trigger.launchText ?? t('launch.submit'));
  return (
    <form
      ref={formRef}
      noValidate
      className="flex min-w-0 max-w-xl flex-col gap-5"
      onSubmit={submit}
    >
      {steps !== null && step !== undefined && (
        <h3 ref={pageRef} tabIndex={-1} className="font-medium wrap-anywhere outline-none">
          {t('form.page', { number: page + 1, count: steps.length, title: step.title })}
        </h3>
      )}
      {live.answer !== undefined && <FormNews inputs={inputs} answer={live.answer} />}
      {(!isLive || live.answer !== undefined) && fields}
      {steps !== null && live.answer?.fields.some(isShownOn(step?.order)) === false && (
        <p className="text-sm text-muted-foreground">{t('form.emptyPage')}</p>
      )}
      {steps !== null && isLast && fromLink.size > 0 && (
        <section aria-label={t('link.review')} className="flex flex-col gap-2">
          <h4 className="text-sm font-medium">{t('link.review')}</h4>
          <ValuesList
            inputs={inputs.filter((input) => fromLink.has(input.identifier))}
            values={values}
          />
        </section>
      )}
      {formError !== null && (
        <FailureAlert texts="workflows" messageKey={formFailureKey(formError)}>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setCheckError(null);
              live.retry();
            }}
          >
            {t('form.tryAgain')}
          </Button>
        </FailureAlert>
      )}
      {isTried && <BrokenRules rules={brokenOf(live.answer)} />}
      {launch.isError && !isSaid(launch.error) && <LaunchFailure error={launch.error} />}
      {(!isLive || live.answer !== undefined) && (
        <div className="flex flex-wrap gap-2">
          {page > 0 && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                goTo(page - 1);
              }}
            >
              {t('form.back')}
            </Button>
          )}
          <Button
            ref={submitRef}
            type="submit"
            variant={
              isLast && !isPreview && trigger.variant === 'alert' ? 'destructive' : 'default'
            }
            disabled={launch.isPending}
            // It keeps the focus while the form is checked.
            aria-disabled={isChecking}
          >
            {isLast ? launchText : t('form.next')}
          </Button>
          {onCancel !== undefined && (
            <Button type="button" variant="outline" disabled={launch.isPending} onClick={onCancel}>
              {t(isPreview ? 'close' : 'cancel')}
            </Button>
          )}
        </div>
      )}
      {isPreview && <p role="status">{isRight && t('graph.form.previewDone')}</p>}
      {onCancel === undefined && inputs.length > 0 && (
        <CopyLaunchLink workflow={workflow} trigger={identifier} values={values} />
      )}
      {asked !== undefined && (
        <ConfirmDialog
          title={t('launch.confirm.title', { title: props.title })}
          description={t('launch.confirm.danger')}
          confirm={launchText}
          cancel={t('cancel')}
          pending={launch.isPending}
          onConfirm={() => {
            send(asked);
          }}
          onClose={() => {
            setAsked(undefined);
          }}
          fallbackFocus={submitRef}
        />
      )}
    </form>
  );
}

const isShownOn =
  (order: readonly string[] | undefined) =>
  ({ identifier, visible }: FormAnswer['fields'][number]): boolean =>
    visible && order?.includes(identifier) === true;
