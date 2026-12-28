/**
 * One node of a run: what it is, how it went, what it sent and gave, what it said and, closed, its
 * earlier tries.
 */
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

import { EntityLink } from '../catalog/entity-link.js';

import { JsonDetails } from './json-details.js';
import { StepAnswers } from './step-answers.js';
import { StateBadge } from './state-badge.js';
import { StepLogs } from './step-logs.js';
import { useDateText, useReasonText, useStepState, useStepType } from './workflow-labels.js';
import type { NodeRun } from './workflow-queries.js';

/** The contract does not say what a request has. */
function readRequest(request: unknown) {
  if (typeof request !== 'object' || request === null) return undefined;
  const { method, host, status } = request as Readonly<Record<string, unknown>>;
  if (typeof method !== 'string' || typeof host !== 'string') return undefined;
  return { method, host, status: typeof status === 'number' ? status : undefined };
}

/** Whole, and not a text that somebody chose, so nobody dresses it as another one. */
function StepLinks({ links }: { readonly links: readonly string[] }): React.JSX.Element | null {
  const { t } = useTranslation('workflows');
  const safe = links.filter((link) => URL.canParse(link) && new URL(link).protocol === 'https:');
  if (safe.length === 0) return null;
  return (
    <ul aria-label={t('step.links')} className="flex flex-col gap-1">
      {safe.map((link) => (
        <li key={link}>
          <a
            href={link}
            target="_blank"
            rel="noopener noreferrer"
            className="wrap-anywhere underline underline-offset-4"
          >
            {link}
          </a>
        </li>
      ))}
    </ul>
  );
}

interface TryProps {
  readonly step: NodeRun;
  /** The id of the run. */
  readonly run: string;
  readonly isActive: boolean;
}

/** All that there is of one try but its name. */
function StepTry({ step, run, isActive }: TryProps): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const dateText = useDateText();
  const reasonText = useReasonText();
  const request = readRequest(step.request);
  return (
    <>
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
      {step.entity !== null && (
        <p className="wrap-anywhere">
          {t('step.entity')}{' '}
          <EntityLink blueprint={step.entity.blueprint} identifier={step.entity.identifier} />
        </p>
      )}
      <StepLinks links={step.links} />
      {step.outlet !== null && (
        <p className="wrap-anywhere">{t('step.outlet', { outlet: step.outlet })}</p>
      )}
      {step.output !== null && step.output !== undefined && (
        <JsonDetails summary={t('run.output')} value={step.output} />
      )}
      {step.type === 'WEBHOOK' && <StepLogs run={run} step={step} isActive={isActive} />}
    </>
  );
}

export function RunStep(
  props: TryProps & {
    /** The oldest first. */
    readonly earlier: readonly NodeRun[];
  },
): React.JSX.Element {
  const { step, earlier, ...rest } = props;
  const { t } = useTranslation('workflows');
  const typeText = useStepType()(step.type);
  const stateText = useStepState();
  return (
    <li className="flex flex-col gap-2 p-4 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-col">
          <span className="font-medium wrap-anywhere">{step.title ?? step.node}</span>
          {typeText !== undefined && <span className="text-muted-foreground">{typeText}</span>}
        </div>
        <StateBadge hasFailed={step.state === 'failed'}>{stateText(step)}</StateBadge>
      </div>
      <StepTry step={step} {...rest} />
      {earlier.length > 0 && (
        <details>
          <summary className="cursor-pointer rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
            {t('step.earlier', { count: earlier.length })}
          </summary>
          <ol className="mt-2 flex flex-col divide-y rounded-lg border">
            {earlier.map((one) => (
              <li key={one.attempt} className="flex flex-col gap-2 p-3">
                <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                  <span className="font-medium">{t('step.attempt', { attempt: one.attempt })}</span>
                  <StateBadge hasFailed={one.state === 'failed'}>{stateText(one)}</StateBadge>
                </div>
                <StepTry step={one} {...rest} />
              </li>
            ))}
          </ol>
        </details>
      )}
    </li>
  );
}
