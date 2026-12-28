/** The tab "Groups" of `/scorecards` (013 design D9). */
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { useApiClient } from '../api/api-client-context.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import { groupsQuery } from './group-queries.js';
import { LevelBadge } from './level-badge.js';
import { useBlueprintTitle } from './use-blueprint-title.js';

export function GroupsList(): React.JSX.Element {
  const { t } = useTranslation('scorecards');
  const titleOf = useBlueprintTitle();
  const query = useQuery(groupsQuery(useApiClient()));
  const items = query.data?.items;
  return (
    <div className="flex flex-col gap-6 pt-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <p className="min-w-0 text-sm text-muted-foreground">{t('group.description')}</p>
        {query.data?.canCreate === true && (
          <Button asChild>
            <Link to="/new-scorecard-group">{t('group.new')}</Link>
          </Button>
        )}
      </div>
      {query.isError && (
        <FailureAlert
          texts="scorecards"
          messageKey={failureKey(query.error, { server: 'group.error.load' })}
        />
      )}
      {query.isPending && (
        <p role="status" aria-busy="true">
          {t('loading')}
        </p>
      )}
      {items?.length === 0 && <p>{t('group.empty')}</p>}
      {items !== undefined && items.length > 0 && (
        <ul className="flex flex-col gap-3">
          {items.map(({ identifier, title, levels, blueprints }) => (
            <li key={identifier} className="flex flex-col gap-2 rounded-lg border p-4">
              <Link
                to="/scorecard-groups/$group"
                params={{ group: identifier }}
                className="self-start font-medium wrap-anywhere underline-offset-4 hover:underline"
              >
                {title}
              </Link>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                {levels.map((level) => (
                  <LevelBadge key={level.title} level={level} />
                ))}
              </div>
              <p className="text-sm text-muted-foreground wrap-anywhere">
                {blueprints.length === 0
                  ? t('group.noBlueprints')
                  : blueprints.map(titleOf).join(', ')}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
