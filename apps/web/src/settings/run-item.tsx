/** One sync: its state, why it ended so, what it did, and its problems (004 design D12). */
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { currentLocale } from '../i18n/i18n.js';
import { formatDate, formatNumber } from '../lib/format.js';

import { useReasonText } from './integration-labels.js';
import type { Run } from './integration-queries.js';
import { LongWait } from './long-wait.js';
import { RunCounts } from './run-counts.js';
import { RunProblems } from './run-problems.js';

function RunReason({ run }: { readonly run: Run }): React.JSX.Element | null {
  const { t, i18n } = useTranslation('common');
  const reasonText = useReasonText();
  if (run.reason === null) return null;
  if (run.reason !== 'too_many_deletions') return <p>{reasonText(run.reason)}</p>;
  const held = Object.values(run.counts).reduce((sum, counts) => sum + (counts['held'] ?? 0), 0);
  const count = formatNumber(held, currentLocale(i18n));
  return <p>{t('integrations.tooManyDeletions.text', { count })}</p>;
}

export function RunItem(props: {
  readonly run: Run;
  /** Its details show without a click. */
  readonly isNewest: boolean;
  /** What the person can do about it. */
  readonly children?: ReactNode;
}): React.JSX.Element {
  const { run, isNewest } = props;
  const { t, i18n } = useTranslation('common');
  const title = (
    <>
      <span className="font-medium">{t(`integrations.run.state.${run.state}`)}</span>{' '}
      <time dateTime={run.createdAt} className="text-muted-foreground">
        {formatDate(run.createdAt, currentLocale(i18n))}
      </time>
    </>
  );
  // First what the person can act on: the problems can be many.
  const outcome = (
    <>
      <RunReason run={run} />
      {run.state === 'queued' && <LongWait since={run.createdAt} />}
      {props.children}
    </>
  );
  const hasCounts = Object.keys(run.counts).length > 0;
  const hasProblems = run.problems.length > 0;
  if (!hasCounts && !hasProblems) {
    return (
      <li className="flex flex-col gap-3 p-4 text-sm">
        <p>{title}</p>
        {outcome}
      </li>
    );
  }
  return (
    <li className="p-4 text-sm">
      <details open={isNewest}>
        <summary className="cursor-pointer rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
          {title}
        </summary>
        <div className="flex flex-col gap-3 pt-3">
          {outcome}
          {hasCounts && <RunCounts counts={run.counts} />}
          {hasProblems && <RunProblems problems={run.problems} />}
        </div>
      </details>
    </li>
  );
}
