/** Runs, the newest first, and "Show older runs". */
import { Link } from '@tanstack/react-router';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import { StateBadge } from './state-badge.js';
import { useDateText, useStarterText } from './workflow-labels.js';
import type { RunSummary, useRuns } from './workflow-queries.js';

function RunRow({ run }: { readonly run: RunSummary }): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const dateText = useDateText();
  const starterText = useStarterText();
  return (
    <li className="flex flex-col gap-1 p-4 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        {/* The date too, so that each link has a name of its own. */}
        <Link
          to="/workflow-runs/$run"
          params={{ run: run.id }}
          className="min-w-0 wrap-anywhere underline-offset-4 hover:underline"
        >
          <span className="font-medium">{run.workflowTitle}</span>{' '}
          <time dateTime={run.createdAt} className="text-muted-foreground">
            {dateText(run.createdAt)}
          </time>
        </Link>
        <StateBadge hasFailed={run.state === 'failed'}>{t(`run.state.${run.state}`)}</StateBadge>
      </div>
      <p className="wrap-anywhere text-muted-foreground">{starterText(run)}</p>
    </li>
  );
}

export function RunsSection(props: {
  readonly title: string;
  readonly query: ReturnType<typeof useRuns>;
}): React.JSX.Element {
  const { title, query } = props;
  const { t } = useTranslation('workflows');
  const headingId = useId();
  const runs = query.data?.pages.flatMap(({ items }) => items);
  return (
    <section className="flex flex-col gap-4">
      <h2 id={headingId} className="text-lg font-semibold">
        {title}
      </h2>
      {query.isError && (
        <FailureAlert
          texts="workflows"
          messageKey={failureKey(query.error, { server: 'error.loadRuns' })}
        />
      )}
      {runs?.length === 0 && <p className="text-sm text-muted-foreground">{t('runs.empty')}</p>}
      {runs !== undefined && runs.length > 0 && (
        <ul aria-labelledby={headingId} className="flex flex-col divide-y rounded-lg border">
          {runs.map((run) => (
            <RunRow key={run.id} run={run} />
          ))}
        </ul>
      )}
      {query.hasNextPage && (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          disabled={query.isFetchingNextPage}
          onClick={() => {
            void query.fetchNextPage();
          }}
        >
          {t('runs.more')}
        </Button>
      )}
    </section>
  );
}
