/**
 * `/workflow-runs/$run` (006 design D14): how a run goes, step by step. It asks again until the run
 * ends. One that the person may not see is the not-found page.
 */
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';

import { useApiClient } from '../api/api-client-context.js';
import { toApiError } from '../api/errors.js';
import { NotFoundPage } from '../app/not-found-page.js';
import { Field } from '../catalog/field.js';
import { BackLink } from '../settings/back-link.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';
import type { CanvasConnection, CanvasStep } from '../workflow-graph/canvas.js';
import { LazyCanvas } from '../workflow-graph/lazy-canvas.js';
import { type RunGraph, runGraphOf, type StepState } from '../workflow-graph/run-graph.js';
import { useStepWords } from '../workflow-graph/step-words.js';

import { JsonDetails } from './json-details.js';
import { RunActions } from './run-actions.js';
import { RunStep, RunStepNotStarted } from './run-step.js';
import { StateBadge } from './state-badge.js';
import {
  useDateText,
  usePersonName,
  useReasonText,
  useStarterText,
  useStepState,
} from './workflow-labels.js';
import { hasEnded, runQuery, type NodeRun, type RunDetail } from './workflow-queries.js';

function RunFailure({ run }: { readonly run: RunDetail }): React.JSX.Element | null {
  const { t } = useTranslation('workflows');
  const reason = useReasonText()(run.reason);
  if (run.state !== 'failed') return null;
  const failed = run.nodes.findLast(({ node }) => node === run.failedNode);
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
  const nameOf = usePersonName();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const isCancelling = run.cancelRequestedAt !== null && !hasEnded(run);
  const dates = [
    ['run.created', run.createdAt],
    ['run.started', run.startedAt],
    ['run.ended', run.finishedAt],
  ] as const;
  return (
    <div className="flex flex-col gap-3">
      <h1
        ref={headingRef}
        tabIndex={-1}
        className="text-2xl font-semibold wrap-anywhere outline-none"
      >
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
          <StateBadge hasFailed={run.state === 'failed'}>
            {t(isCancelling ? 'run.cancelling' : `run.state.${run.state}`)}
          </StateBadge>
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
        {run.cancelledBy !== null && (
          <p className="min-w-0 wrap-anywhere">
            {t('run.cancelledBy', { name: nameOf(run.cancelledBy) })}
          </p>
        )}
        {run.retries > 0 && <p>{t('run.retries', { count: run.retries })}</p>}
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
      <RunActions run={run} fallbackFocus={headingRef} />
    </div>
  );
}

/** The one that counts of each step, in the order of the run. */
const lastTries = (nodes: readonly NodeRun[]): readonly NodeRun[] =>
  nodes.filter(({ node, attempt }) =>
    nodes.every((other) => other.node !== node || other.attempt <= attempt),
  );

/** How it went, as the canvas draws it. */
function RunDrawing(props: {
  readonly run: RunDetail;
  readonly graph: RunGraph;
  readonly onOpen: (step: string) => void;
}): React.JSX.Element {
  const { run, graph } = props;
  const { t } = useTranslation('workflows');
  const stateText = useStepState();
  const { fallbackText } = useStepWords();
  const tries = lastTries(run.nodes);
  const steps = graph.steps.map(({ identifier, title, state }): CanvasStep => {
    const last = tries.find(({ node }) => node === identifier);
    const own = graph.connections.filter(({ source }) => source === identifier);
    return {
      identifier,
      title,
      detail: last === undefined ? t(`step.state.${state}`) : stateText(last),
      ways: own.map(wayOfRun),
      isStart: identifier === run.trigger,
      look: LOOKS[state],
    };
  });
  const connections = graph.connections.map((connection): CanvasConnection => {
    const source = graph.steps.find(({ identifier }) => identifier === connection.source);
    return {
      ...connection,
      by: wayOfRun(connection),
      label: connection.fallback ? fallbackText(source?.type) : connection.label,
      isFaded: !connection.isFollowed,
    };
  });
  return <LazyCanvas steps={steps} connections={connections} onOpen={props.onOpen} />;
}

const LOOKS: Readonly<Partial<Record<StepState, CanvasStep['look']>>> = {
  failed: 'error',
  notDone: 'faded',
  notStarted: 'faded',
  started: 'active',
  waiting: 'active',
};

/** Each connection has its own place to go out, also two of the same way. */
const wayOfRun = ({ index }: { readonly index: number }) => ({ outlet: String(index) });

function RunSteps({ run }: { readonly run: RunDetail }): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const headingId = useId();
  const items = useRef(new Map<string, HTMLLIElement>());
  const graph = runGraphOf(run);
  const notStarted =
    graph?.steps.filter(({ state }) => state === 'notDone' || state === 'notStarted') ?? [];
  const keep = (step: string) => (item: HTMLLIElement | null) => {
    if (item === null) items.current.delete(step);
    else items.current.set(step, item);
  };
  return (
    <section className="flex flex-col gap-4">
      <h2 id={headingId} className="text-lg font-semibold">
        {t('run.steps')}
      </h2>
      {graph === undefined ? (
        <p className="text-sm text-muted-foreground">{t('graph.cannotShow')}</p>
      ) : (
        <RunDrawing
          run={run}
          graph={graph}
          onOpen={(step) => {
            items.current.get(step)?.focus();
          }}
        />
      )}
      {run.nodes.length + notStarted.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('run.noSteps')}</p>
      ) : (
        <ol aria-labelledby={headingId} className="flex flex-col divide-y rounded-lg border">
          {lastTries(run.nodes).map((step) => (
            <RunStep
              key={step.node}
              ref={keep(step.node)}
              step={step}
              earlier={run.nodes.filter((one) => one.node === step.node && one !== step)}
              run={run.id}
              isActive={!hasEnded(run)}
            />
          ))}
          {notStarted.map((step) => (
            <RunStepNotStarted key={step.identifier} ref={keep(step.identifier)} step={step} />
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
