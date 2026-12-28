/** The runs that changed an entity (007 design D6, D9). A run that the person may not see has no link. */
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

import { useApiClient } from '../api/api-client-context.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import { StateBadge } from './state-badge.js';
import { useDateText } from './workflow-labels.js';
import { entityRunsQuery, type EntityRun } from './workflow-queries.js';

function EntityRunRow({ item }: { readonly item: EntityRun }): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const { workflowTitle, changedAt, run } = item;
  const text = (
    <>
      <span className="font-medium">{workflowTitle}</span>{' '}
      <time dateTime={changedAt} className="text-muted-foreground">
        {useDateText()(changedAt)}
      </time>
    </>
  );
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 p-4 text-sm">
      {run === null ? (
        <p className="min-w-0 wrap-anywhere">{text}</p>
      ) : (
        <Link
          to="/workflow-runs/$run"
          params={{ run: run.id }}
          className="min-w-0 wrap-anywhere underline-offset-4 hover:underline"
        >
          {text}
        </Link>
      )}
      {run !== null && (
        <StateBadge hasFailed={run.state === 'failed'}>{t(`run.state.${run.state}`)}</StateBadge>
      )}
    </li>
  );
}

export function EntityRuns(): React.JSX.Element {
  const { t } = useTranslation('workflows');
  // `unknown`: the hook is typed `any` inside the tree that the router type comes from.
  const params: unknown = useParams({ strict: false });
  const query = useQuery(
    entityRunsQuery(useApiClient(), params as { blueprint: string; entity: string }),
  );
  return (
    <div className="flex flex-col gap-4 pt-4">
      {query.isError && (
        <FailureAlert
          texts="workflows"
          messageKey={failureKey(query.error, { server: 'error.loadRuns' })}
        />
      )}
      {query.isPending && (
        <p role="status" aria-busy="true">
          {t('loading')}
        </p>
      )}
      {query.data?.items.length === 0 && (
        <p className="text-sm text-muted-foreground">{t('entityRuns.empty')}</p>
      )}
      {query.data !== undefined && query.data.items.length > 0 && (
        <ul aria-label={t('entityRuns.title')} className="flex flex-col divide-y rounded-lg border">
          {query.data.items.map((item, index) => (
            <EntityRunRow key={item.run?.id ?? index} item={item} />
          ))}
        </ul>
      )}
    </div>
  );
}
