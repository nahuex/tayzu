/**
 * `/workflow-runs/$run` (006 design D14): how a run goes, step by step. It asks again until the run
 * ends. One that the person may not see is the not-found page.
 */
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';

import { useApiClient } from '../api/api-client-context.js';
import { toApiError } from '../api/errors.js';
import { NotFoundPage } from '../app/not-found-page.js';
import { Field } from '../catalog/field.js';
import { BackLink } from '../settings/back-link.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import { JsonDetails } from './json-details.js';
import { RunStep } from './run-step.js';
import { StateBadge } from './state-badge.js';
import { useDateText, useReasonText, useStarterText } from './workflow-labels.js';
import { runQuery, type RunDetail } from './workflow-queries.js';

function RunFailure({ run }: { readonly run: RunDetail }): React.JSX.Element | null {
  const { t } = useTranslation('workflows');
  const reason = useReasonText()(run.reason);
  if (run.state !== 'failed') return null;
  const failed = run.nodes.find(({ node }) => node === run.failedNode);
  const node = failed?.title ?? run.failedNode;
  return (
    <Alert variant="destructive">
      <AlertDescription className="wrap-anywhere">
        {node === null ? t('run.failed', { reason }) : t('run.failedAt', { node, reason })}
      </AlertDescription>
    </Alert>
  );
}

function RunHeader({ run }: { readonly run: RunDetail }): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const dateText = useDateText();
  const starterText = useStarterText();
  const dates = [
    ['run.created', run.createdAt],
    ['run.started', run.startedAt],
    ['run.ended', run.finishedAt],
  ] as const;
  return (
    <div className="flex flex-col gap-3">
      <h1 className="text-2xl font-semibold wrap-anywhere">
        <Link
          to="/workflows/$workflow"
          params={{ workflow: run.workflow }}
          className="underline-offset-4 hover:underline"
        >
          {run.workflowTitle}
        </Link>
      </h1>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
        {/* It stays on the page, so a screen reader says each new state. */}
        <p role="status">
          <StateBadge hasFailed={run.state === 'failed'}>{t(`run.state.${run.state}`)}</StateBadge>
        </p>
        <p>{t('definition.version', { version: run.version })}</p>
        <p className="min-w-0 wrap-anywhere">{starterText(run)}</p>
        {run.calledBy !== null && (
          <Link
            to="/workflow-runs/$run"
            params={{ run: run.calledBy }}
            className="underline underline-offset-4"
          >
            {t('run.calledBy')}
          </Link>
        )}
      </div>
      {run.unknownCause && <p className="text-sm text-muted-foreground">{t('unknownCause')}</p>}
      <dl className="flex flex-wrap gap-x-8 gap-y-3 text-sm">
        {dates.map(
          ([label, moment]) =>
            moment !== null && (
              <Field key={label} label={t(label)}>
                <time dateTime={moment}>{dateText(moment)}</time>
              </Field>
            ),
        )}
      </dl>
    </div>
  );
}

function RunSteps({ run }: { readonly run: RunDetail }): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const headingId = useId();
  return (
    <section className="flex flex-col gap-4">
      <h2 id={headingId} className="text-lg font-semibold">
        {t('run.steps')}
      </h2>
      {run.nodes.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('run.noSteps')}</p>
      ) : (
        <ol aria-labelledby={headingId} className="flex flex-col divide-y rounded-lg border">
          {run.nodes.map((step) => (
            <RunStep key={step.node} step={step} />
          ))}
        </ol>
      )}
    </section>
  );
}

function RunContent({ id }: { readonly id: string }): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const query = useQuery(runQuery(useApiClient(), id));
  const run = query.data;
  if (run === undefined && query.isError && toApiError(query.error).kind === 'not_found') {
    return <NotFoundPage />;
  }
  return (
    <div className="flex w-full max-w-4xl flex-col gap-8 p-6">
      <div className="flex flex-col gap-3">
        <BackLink to="/workflows">{t('title')}</BackLink>
        {run !== undefined && <RunHeader run={run} />}
      </div>
      {query.isError && (
        <FailureAlert
          texts="workflows"
          messageKey={failureKey(query.error, { server: 'error.loadRun' })}
        />
      )}
      {query.isPending && (
        <p role="status" aria-busy="true">
          {t('loading')}
        </p>
      )}
      {run !== undefined && (
        <>
          <RunFailure run={run} />
          <RunSteps run={run} />
          <section className="flex flex-col gap-4 text-sm">
            <h2 className="text-lg font-semibold">{t('run.inputs')}</h2>
            <JsonDetails summary={t('run.values')} value={run.triggerOutput} />
          </section>
        </>
      )}
    </div>
  );
}

export function WorkflowRunPage(): React.JSX.Element {
  // `unknown`: the hook is typed `any` inside the tree that the router type comes from.
  const params: unknown = useParams({ strict: false });
  const { run } = params as { run: string };
  return <RunContent key={run} id={run} />;
}
