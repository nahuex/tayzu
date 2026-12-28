/** Runs, the newest first, and "Show older runs". */
import { Link } from '@tanstack/react-router';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import { RunsFilterFields, useRunsFilter } from './runs-filter.js';
import { StateBadge } from './state-badge.js';
import { useDateText, useStarterText } from './workflow-labels.js';
import { useRuns, type RunSummary } from './workflow-queries.js';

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
  /** Of one workflow, or all. */
  readonly workflow?: string;
}): React.JSX.Element {
  const { title, workflow } = props;
  const { t } = useTranslation('workflows');
  const filter = useRunsFilter();
  const query = useRuns(filter.filter, workflow);
  const headingId = useId();
  const runs = query.data?.pages.flatMap(({ items }) => items);
  return (
    <section className="flex flex-col gap-4">
      <h2 id={headingId} className="text-lg font-semibold">
        {title}
      </h2>
      <RunsFilterFields filter={filter} />
      {query.isError && (
        <FailureAlert
          texts="workflows"
          messageKey={failureKey(query.error, { server: 'error.loadRuns' })}
        />
      )}
      {/* It stays on the page, so a screen reader says it when a filter leaves none. */}
      <p role="status" className="text-sm text-muted-foreground empty:hidden">
        {runs?.length === 0 && t(filter.isActive ? 'runs.noMatch' : 'runs.empty')}
      </p>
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
