/** `/scorecards` (012 design D8, 013 D9): the scorecards of each blueprint, and the groups. */
import { Link, useRouter, useSearch } from '@tanstack/react-router';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

import { scorecardsSearchSchema } from '../app/search-params.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import { useWaitingExceptions } from './deadline-queries.js';
import { GroupsList } from './groups-list.js';
import { LevelBadge } from './level-badge.js';
import { useAllScorecards, type ScorecardItem } from './scorecard-queries.js';
import { useBlueprintTitle } from './use-blueprint-title.js';

/** The items of each blueprint, in the order of the API. */
function byBlueprint(items: readonly ScorecardItem[]): ReadonlyMap<string, ScorecardItem[]> {
  const groups = new Map<string, ScorecardItem[]>();
  for (const item of items) {
    const group = groups.get(item.blueprint);
    if (group === undefined) groups.set(item.blueprint, [item]);
    else group.push(item);
  }
  return groups;
}

function Scorecard({
  item,
  waiting,
}: {
  readonly item: ScorecardItem;
  /** How many exceptions wait for the person. */
  readonly waiting: number;
}): React.JSX.Element {
  const { blueprint, identifier, title, levels, ruleCount } = item;
  const { t } = useTranslation('scorecards');
  return (
    <li className="flex flex-col gap-2 rounded-lg border p-4">
      <Link
        to="/scorecards/$blueprint/$scorecard"
        params={{ blueprint, scorecard: identifier }}
        className="self-start font-medium wrap-anywhere underline-offset-4 hover:underline"
      >
        {title}
      </Link>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {levels.map((level) => (
          <LevelBadge key={level.title} level={level} />
        ))}
        <span className="text-muted-foreground">{t('list.rules', { count: ruleCount })}</span>
        {waiting > 0 && (
          <span className="font-medium">{t('list.waiting', { count: waiting })}</span>
        )}
      </div>
    </li>
  );
}

function BlueprintGroup(props: {
  readonly title: string;
  readonly items: readonly ScorecardItem[];
}): React.JSX.Element {
  const headingId = useId();
  const waitingOf = useWaitingExceptions();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h2 id={headingId} className="text-lg font-semibold wrap-anywhere">
        {props.title}
      </h2>
      <ul className="flex flex-col gap-3">
        {props.items.map((item) => (
          <Scorecard
            key={item.identifier}
            item={item}
            waiting={waitingOf({ blueprint: item.blueprint, scorecard: item.identifier })}
          />
        ))}
      </ul>
    </section>
  );
}

function ScorecardsList(): React.JSX.Element {
  const { t } = useTranslation('scorecards');
  const query = useAllScorecards();
  const titleOf = useBlueprintTitle();
  const items = query.data?.pages.flatMap((page) => page.items);
  return (
    <div className="flex flex-col gap-8 pt-4">
      {query.data?.pages[0]?.canCreate === true && (
        <Button asChild className="self-start">
          <Link to="/new-scorecard">{t('list.new')}</Link>
        </Button>
      )}
      {query.isError && (
        <FailureAlert
          texts="scorecards"
          messageKey={failureKey(query.error, { server: 'error.load' })}
        />
      )}
      {query.isPending && (
        <p role="status" aria-busy="true">
          {t('loading')}
        </p>
      )}
      {items?.length === 0 && <p>{t('list.empty')}</p>}
      {[...byBlueprint(items ?? [])].map(([blueprint, group]) => (
        <BlueprintGroup key={blueprint} title={titleOf(blueprint)} items={group} />
      ))}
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
          {t('list.more')}
        </Button>
      )}
    </div>
  );
}

export function ScorecardsPage(): React.JSX.Element {
  const { t } = useTranslation('scorecards');
  const router = useRouter();
  // `unknown`: the hook is typed `any` inside the tree that the router type comes from.
  const rawSearch: unknown = useSearch({ strict: false });
  const { tab } = scorecardsSearchSchema.parse(rawSearch);
  return (
    <div className="flex w-full max-w-4xl flex-col gap-6 p-6">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-sm text-muted-foreground">{t('description')}</p>
      </div>
      <Tabs
        value={tab}
        onValueChange={(value) => {
          void router.navigate({
            to: '/scorecards',
            search: { tab: value === 'groups' ? 'groups' : 'scorecards' },
          });
        }}
      >
        <TabsList aria-label={t('title')}>
          <TabsTrigger value="scorecards">{t('title')}</TabsTrigger>
          <TabsTrigger value="groups">{t('group.title')}</TabsTrigger>
        </TabsList>
        <TabsContent value="scorecards">
          <ScorecardsList />
        </TabsContent>
        <TabsContent value="groups">
          <GroupsList />
        </TabsContent>
      </Tabs>
    </div>
  );
}
