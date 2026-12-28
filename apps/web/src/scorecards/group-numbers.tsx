/**
 * The numbers of a group (013 design D9): the ones of its scorecards, added here. One that cannot be
 * counted leaves the others, and the total says that it is missing.
 */
import { Link } from '@tanstack/react-router';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

import { useGroupSummaries, type GroupDetail } from './group-queries.js';
import { LevelBadge } from './level-badge.js';
import { LevelCount } from './level-count.js';
import { summaryFailure } from './summary-failure.js';
import { useBlueprintTitle } from './use-blueprint-title.js';

type Summaries = ReturnType<typeof useGroupSummaries>;

/** `undefined` while it is not read, or when its last read failed: then its numbers are old. */
const readOf = (query: Summaries[number] | undefined) =>
  query === undefined || (query.isError && !query.isFetching) ? undefined : query.data;

function Total(props: {
  readonly group: GroupDetail;
  readonly summaries: Summaries;
  readonly titleOf: (blueprint: string) => string;
}): React.JSX.Element {
  const { group, summaries, titleOf } = props;
  const { t } = useTranslation('scorecards');
  const read = summaries.map(readOf);
  const known = read.filter((summary) => summary !== undefined);
  const total = known.reduce((sum, summary) => sum + summary.total, 0);
  const isCounting = summaries.some(
    (query, index) => read[index] === undefined && query.isFetching,
  );
  const missing = group.members.filter(
    (_, index) => read[index] === undefined && summaries[index]?.isFetching === false,
  );
  return (
    <>
      {isCounting && (
        <p role="status" aria-busy="true">
          {t('summary.counting')}
        </p>
      )}
      {missing.length > 0 && (
        <p>
          {t('group.missing', {
            blueprints: missing.map(({ blueprint }) => titleOf(blueprint)).join(', '),
          })}
        </p>
      )}
      {known.length > 0 && total === 0 && !isCounting && missing.length === 0 && (
        <p>{t('group.noEntities')}</p>
      )}
      {total > 0 && (
        <>
          <p className="text-sm text-muted-foreground">{t('summary.total', { count: total })}</p>
          <ul className="flex flex-col gap-3">
            {group.levels.map((level) => (
              <LevelCount
                key={level.title}
                count={known
                  .flatMap(({ levels }) => levels)
                  .filter(({ title }) => title === level.title)
                  .reduce((sum, { count }) => sum + count, 0)}
                total={total}
              >
                <LevelBadge level={level} />
              </LevelCount>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function BlueprintRow(props: {
  readonly member: GroupDetail['members'][number];
  readonly title: string;
  readonly levels: GroupDetail['levels'];
  readonly query: Summaries[number] | undefined;
}): React.JSX.Element {
  const { member, query } = props;
  const { t } = useTranslation('scorecards');
  const summary = readOf(query);
  const failure =
    summary === undefined && query?.isFetching === false ? summaryFailure(query.error) : undefined;
  return (
    <TableRow>
      <TableHead scope="row">
        <Link
          to="/scorecards/$blueprint/$scorecard"
          params={member}
          className="underline underline-offset-4"
        >
          {props.title}
        </Link>
      </TableHead>
      {summary === undefined ? (
        <TableCell colSpan={props.levels.length + 1} className="whitespace-normal">
          {failure === undefined ? (
            t('summary.counting')
          ) : (
            <span className="flex flex-wrap items-center gap-2">
              {t(failure)}
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={`${t('summary.retry')}: ${props.title}`}
                onClick={() => {
                  void query?.refetch();
                }}
              >
                {t('summary.retry')}
              </Button>
            </span>
          )}
        </TableCell>
      ) : (
        <>
          <TableCell className="text-right">{summary.total}</TableCell>
          {props.levels.map(({ title }) => (
            <TableCell key={title} className="text-right">
              {summary.levels.find((level) => level.title === title)?.count ?? 0}
            </TableCell>
          ))}
        </>
      )}
    </TableRow>
  );
}

export function GroupNumbers({ group }: { readonly group: GroupDetail }): React.JSX.Element {
  const { t } = useTranslation('scorecards');
  const titleOf = useBlueprintTitle();
  const levelsId = useId();
  const blueprintsId = useId();
  const summaries = useGroupSummaries(group.members);
  if (group.members.length === 0) return <p>{t('group.noBlueprints')}</p>;
  return (
    <>
      <section aria-labelledby={levelsId} className="flex flex-col gap-3">
        <h2 id={levelsId} className="text-lg font-semibold">
          {t('summary.levels')}
        </h2>
        <Total group={group} summaries={summaries} titleOf={titleOf} />
      </section>
      <section aria-labelledby={blueprintsId} className="flex flex-col gap-3">
        <h2 id={blueprintsId} className="text-lg font-semibold">
          {t('group.blueprints')}
        </h2>
        <Table aria-labelledby={blueprintsId}>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t('definition.blueprint')}</TableHead>
              <TableHead scope="col" className="text-right">
                {t('group.entities')}
              </TableHead>
              {group.levels.map(({ title }) => (
                <TableHead key={title} scope="col" className="text-right">
                  {title}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {group.members.map((member, index) => (
              <BlueprintRow
                key={member.blueprint}
                member={member}
                title={titleOf(member.blueprint)}
                levels={group.levels}
                query={summaries[index]}
              />
            ))}
          </TableBody>
        </Table>
      </section>
    </>
  );
}
