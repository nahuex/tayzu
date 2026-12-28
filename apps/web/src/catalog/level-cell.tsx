/**
 * The level of an entity, in the column of a scorecard (012 design D8). The levels arrive after the
 * rows, and only these cells say that they are late or that they failed.
 */
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { useApiClient } from '../api/api-client-context.js';
import { LevelBadge } from '../scorecards/level-badge.js';
import { levelsQuery, type ScorecardItem } from '../scorecards/scorecard-queries.js';

export interface TableLevels {
  /** `undefined` for an entity with no answer, `null` for no level. */
  readonly of: (entity: string, scorecard: string) => string | null | undefined;
  readonly isPending: boolean;
}

/** The levels of the entities of a page, once they are known. */
export function useTableLevels(input: {
  readonly blueprint: string;
  readonly entities: readonly string[] | undefined;
  /** Whether a column needs them. */
  readonly enabled: boolean;
}): TableLevels {
  const { blueprint, entities = [], enabled } = input;
  const query = useQuery({
    ...levelsQuery(useApiClient(), blueprint, entities),
    enabled: enabled && entities.length > 0,
  });
  const items = query.isError ? undefined : query.data?.items;
  return {
    of: (entity, scorecard) =>
      items
        ?.find((item) => item.entity === entity)
        ?.levels.find((item) => item.scorecard === scorecard)?.level,
    isPending: query.isPending,
  };
}

export function LevelCell(props: {
  readonly entity: string;
  readonly scorecard: ScorecardItem | undefined;
  readonly levels: TableLevels;
}): React.JSX.Element {
  const { entity, scorecard, levels } = props;
  const { t } = useTranslation('catalog');
  if (levels.isPending) {
    return (
      <>
        <span aria-hidden="true">…</span>
        <span className="sr-only">{t('table.level.loading')}</span>
      </>
    );
  }
  const title = scorecard && levels.of(entity, scorecard.identifier);
  if (title === null) return <span className="text-muted-foreground">{t('table.level.none')}</span>;
  const level = scorecard?.levels.find((item) => item.title === title);
  return level === undefined ? (
    <span className="text-muted-foreground">{t('table.level.unavailable')}</span>
  ) : (
    <LevelBadge level={level} />
  );
}
