/** The syncs of an integration, the newest first, and "Show older syncs" (004 design D12). */
import { useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { AcceptDeletions } from './accept-deletions.js';
import { FailureAlert } from './failure-alert.js';
import { failureKey } from './failure-key.js';
import type { useRuns } from './integration-queries.js';
import { RunItem } from './run-item.js';

export function IntegrationRuns({
  integration,
  query,
}: {
  readonly integration: string;
  readonly query: ReturnType<typeof useRuns>;
}): React.JSX.Element {
  const { t } = useTranslation('common');
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const runs = query.data?.pages.flatMap(({ items }) => items);
  return (
    <section className="flex flex-col gap-4">
      <h2
        ref={headingRef}
        id={headingId}
        tabIndex={-1}
        className="text-lg font-semibold outline-none"
      >
        {t('integrations.runs.title')}
      </h2>
      {query.isError && (
        <FailureAlert
          texts="integrations"
          messageKey={failureKey(query.error, { server: 'error.loadRuns' })}
        />
      )}
      {runs?.length === 0 && (
        <p className="text-sm text-muted-foreground">{t('integrations.runs.empty')}</p>
      )}
      {runs !== undefined && runs.length > 0 && (
        <ul aria-labelledby={headingId} className="flex flex-col divide-y rounded-lg border">
          {runs.map((run, index) => (
            <RunItem key={run.id} run={run} isNewest={index === 0}>
              {/* Only for the newest one: a later sync may have deleted them. */}
              {index === 0 && run.reason === 'too_many_deletions' && (
                <AcceptDeletions integration={integration} fallbackFocus={headingRef} />
              )}
            </RunItem>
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
          {t('integrations.runs.more')}
        </Button>
      )}
    </section>
  );
}
