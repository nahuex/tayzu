/** One node of a run: what it is, how it went, and what it sent and gave. */
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

import { JsonDetails } from './json-details.js';
import { StepAnswers } from './step-answers.js';
import { StateBadge } from './state-badge.js';
import { useDateText, useReasonText, useStepState, useStepType } from './workflow-labels.js';
import type { NodeRun } from './workflow-queries.js';

/** The contract does not say what a request has. */
function readRequest(request: unknown) {
  if (typeof request !== 'object' || request === null) return undefined;
  const { method, host, status } = request as Readonly<Record<string, unknown>>;
  if (typeof method !== 'string' || typeof host !== 'string') return undefined;
  return { method, host, status: typeof status === 'number' ? status : undefined };
}

export function RunStep({ step }: { readonly step: NodeRun }): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const dateText = useDateText();
  const reasonText = useReasonText();
  const typeText = useStepType()(step.type);
  const stateText = useStepState()(step);
  const request = readRequest(step.request);
  return (
    <li className="flex flex-col gap-2 p-4 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-col">
          <span className="font-medium wrap-anywhere">{step.title ?? step.node}</span>
          {typeText !== undefined && <span className="text-muted-foreground">{typeText}</span>}
        </div>
        <StateBadge hasFailed={step.state === 'failed'}>{stateText}</StateBadge>
      </div>
      <p className="text-muted-foreground">
        {t('run.started')} <time dateTime={step.startedAt}>{dateText(step.startedAt)}</time>
        {step.finishedAt !== null && (
          <>
            {'. '}
            {t('run.ended')} <time dateTime={step.finishedAt}>{dateText(step.finishedAt)}</time>
          </>
        )}
      </p>
      {step.state === 'failed' && <p>{reasonText(step.reason)}</p>}
      {request !== undefined && (
        <p className="wrap-anywhere">
          {request.status === undefined ? t('step.request', request) : t('step.answered', request)}
        </p>
      )}
      {step.asks !== null && <StepAnswers asks={step.asks} responses={step.responses} />}
      {step.calledRun !== null && (
        <Link
          to="/workflow-runs/$run"
          params={{ run: step.calledRun }}
          className="self-start underline underline-offset-4"
        >
          {t('step.calledRun')}
        </Link>
      )}
      {step.outlet !== null && (
        <p className="wrap-anywhere">{t('step.outlet', { outlet: step.outlet })}</p>
      )}
      {step.output !== null && step.output !== undefined && (
        <JsonDetails summary={t('run.output')} value={step.output} />
      )}
    </li>
  );
}
