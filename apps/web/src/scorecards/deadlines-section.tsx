/** What is not passed in a scorecard, the first to end at the top, and its exceptions (057 design D6). */
import type { UseInfiniteQueryResult } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import {
  type DeadlineItem,
  type OfScorecard,
  useDeadlines,
  useExceptions,
} from './deadline-queries.js';
import { DeadlineText, Moment } from './deadline-text.js';
import { ExceptionCard } from './rule-exception.js';
import type { ScorecardDetail } from './scorecard-queries.js';

type Rules = ScorecardDetail['rules'];

const titleOf = (rules: Rules, rule: string): string =>
  rules.find(({ identifier }) => identifier === rule)?.title ?? rule;

function Section(props: { readonly title: string; readonly children: ReactNode }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h2 id={headingId} className="text-lg font-semibold">
        {props.title}
      </h2>
      {props.children}
    </section>
  );
}

/** The state of a list, and its next page. */
function Rest(props: {
  readonly query: Pick<
    UseInfiniteQueryResult,
    'isError' | 'error' | 'isPending' | 'hasNextPage' | 'isFetchingNextPage' | 'fetchNextPage'
  >;
  readonly server: string;
}): React.JSX.Element {
  const { query } = props;
  const { t } = useTranslation('scorecards');
  return (
    <>
      {query.isError && (
        <FailureAlert
          texts="scorecards"
          messageKey={failureKey(query.error, { server: props.server })}
        />
      )}
      {query.isPending && (
        <p role="status" aria-busy="true">
          {t('loading')}
        </p>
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
          {t('list.more')}
        </Button>
      )}
    </>
  );
}

function EntityLink(props: {
  readonly blueprint: string;
  readonly entity: DeadlineItem['entity'];
}): React.JSX.Element {
  const { identifier, title } = props.entity;
  return (
    <Link
      to="/catalog/$blueprint/$entity"
      params={{ blueprint: props.blueprint, entity: identifier }}
      search={{ tab: 'scorecards' }}
      className="font-medium wrap-anywhere underline-offset-4 hover:underline"
    >
      {title}
    </Link>
  );
}

function Deadlines(props: OfScorecard & { readonly rules: Rules }): React.JSX.Element {
  const { blueprint, scorecard, rules } = props;
  const { t } = useTranslation('scorecards');
  const [only, setOnly] = useState({ late: false, mine: false });
  const query = useDeadlines({ blueprint, scorecard }, only);
  const items = query.data?.pages.flatMap((page) => page.items);
  return (
    <>
      <Section title={t('deadline.title')}>
        <div role="group" aria-label={t('deadline.show')} className="flex flex-wrap gap-4 text-sm">
          {(['late', 'mine'] as const).map((filter) => (
            <label key={filter} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={only[filter]}
                onChange={(event) => {
                  setOnly({ ...only, [filter]: event.target.checked });
                }}
              />
              {t(`deadline.only.${filter}`)}
            </label>
          ))}
        </div>
        {items?.length === 0 && !query.hasNextPage && (
          <p>{t(only.late || only.mine ? 'deadline.noneFound' : 'deadline.none')}</p>
        )}
        {items !== undefined && items.length > 0 && (
          <ul aria-label={t('deadline.title')} className="flex flex-col divide-y rounded-lg border">
            {items.map(({ entity, rule, dueAt, exception }) => (
              <li
                key={JSON.stringify([entity.identifier, rule])}
                className="flex flex-col items-start gap-1 p-3"
              >
                <EntityLink blueprint={blueprint} entity={entity} />
                <span className="text-sm wrap-anywhere">{titleOf(rules, rule)}</span>
                <DeadlineText dueAt={dueAt} />
                {exception !== undefined && (
                  <span className="text-sm">
                    {t(`exception.state.${exception.state}`)} <Moment value={exception.until} />
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        <Rest query={query} server="deadline.error" />
      </Section>
      {query.data?.pages[0]?.canListExceptions === true && <Exceptions {...props} />}
    </>
  );
}

function Exceptions({
  blueprint,
  scorecard,
  rules,
}: OfScorecard & { readonly rules: Rules }): React.JSX.Element {
  const { t } = useTranslation('scorecards');
  const query = useExceptions({ blueprint, scorecard });
  const items = query.data?.pages.flatMap((page) => page.items);
  return (
    <Section title={t('exception.title')}>
      <p className="text-sm text-muted-foreground">{t('exception.description')}</p>
      {items?.length === 0 && <p>{t('exception.none')}</p>}
      {items !== undefined && items.length > 0 && (
        <ul aria-label={t('exception.title')} className="flex flex-col divide-y rounded-lg border">
          {items.map(({ entity, ...exception }) => (
            <li key={exception.id} className="flex flex-col items-start gap-1 p-3">
              <EntityLink blueprint={blueprint} entity={entity} />
              <span className="text-sm wrap-anywhere">{titleOf(rules, exception.rule)}</span>
              <div className="w-full pt-1">
                <ExceptionCard exception={exception} />
              </div>
            </li>
          ))}
        </ul>
      )}
      <Rest query={query} server="exception.error.load" />
    </Section>
  );
}

/** Nothing for a scorecard with no deadline. */
export function DeadlinesSection({
  scorecard,
}: {
  readonly scorecard: ScorecardDetail;
}): React.JSX.Element | null {
  const { blueprint, identifier, rules } = scorecard;
  if (!rules.some(({ deadline }) => deadline !== undefined)) return null;
  return <Deadlines blueprint={blueprint} scorecard={identifier} rules={rules} />;
}
