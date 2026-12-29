/**
 * The scorecards of an entity (012 design D8): its level in each one, and the result of each rule.
 * What is missing for the next level comes first.
 */
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Suspense, useId } from 'react';
import { useTranslation } from 'react-i18next';

import { useApiClient } from '../api/api-client-context.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import { entityDeadlinesQuery, type EntityDeadline } from './deadline-queries.js';
import { LevelBadge } from './level-badge.js';
import { RuleDeadline } from './rule-deadline.js';
import { RuleResult } from './rule-result.js';
import { entityScorecardsQuery, type EntityScorecard } from './scorecard-queries.js';

type Rule = EntityScorecard['rules'][number];

/** The dates of the rules of one scorecard, for one entity. */
interface Deadlines {
  readonly blueprint: string;
  readonly entity: string;
  readonly scorecard: string;
  readonly items: readonly EntityDeadline[];
  readonly canAsk: boolean;
}

function RuleGroup(props: {
  readonly title: string;
  readonly rules: readonly Rule[];
  readonly deadlines: Deadlines;
}): React.JSX.Element | null {
  const { items, canAsk, ...where } = props.deadlines;
  const { t } = useTranslation('scorecards');
  const headingId = useId();
  if (props.rules.length === 0) return null;
  return (
    <div role="group" aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="text-sm font-medium">
        {props.title}
      </h3>
      <ul className="flex flex-col divide-y rounded-lg border">
        {props.rules.map(({ identifier, title, description, result }) => {
          const deadline = items.find(({ rule }) => rule === identifier);
          return (
            <li key={identifier} className="flex flex-wrap items-start justify-between gap-2 p-3">
              <div className="flex min-w-0 flex-col gap-1 wrap-anywhere">
                <span>{title}</span>
                {description !== undefined && (
                  <span className="text-sm text-muted-foreground">{description}</span>
                )}
                {result === 'cannotBeChecked' && (
                  <span className="text-sm text-muted-foreground">{t('result.why')}</span>
                )}
              </div>
              <RuleResult result={result} />
              {deadline !== undefined && (
                <RuleDeadline
                  deadline={deadline}
                  rule={{ ...where, rule: identifier, title }}
                  canAsk={canAsk}
                />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Rules({
  scorecard,
  deadlines,
}: {
  readonly scorecard: EntityScorecard;
  readonly deadlines: Deadlines;
}): React.JSX.Element {
  const { t } = useTranslation('scorecards');
  const { levels, rules } = scorecard;
  const isMissing = (rule: Rule): boolean => rule.result !== 'passed';
  const next = levels.find(({ title }) =>
    rules.some((rule) => rule.level === title && isMissing(rule)),
  );
  const isFirst = (rule: Rule): boolean => rule.level === next?.title && isMissing(rule);
  return (
    <>
      {next !== undefined && (
        <RuleGroup
          title={t('entity.missing', { level: next.title })}
          rules={rules.filter(isFirst)}
          deadlines={deadlines}
        />
      )}
      {levels.map(({ title }) => (
        <RuleGroup
          key={title}
          title={title}
          rules={rules.filter((rule) => rule.level === title && !isFirst(rule))}
          deadlines={deadlines}
        />
      ))}
    </>
  );
}

function Scorecard(props: {
  readonly scorecard: EntityScorecard;
  readonly deadlines: Deadlines;
}): React.JSX.Element {
  const { scorecard, deadlines } = props;
  const { blueprint } = deadlines;
  const { t } = useTranslation('scorecards');
  const headingId = useId();
  const level = scorecard.levels.find(({ title }) => title === scorecard.level);
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={headingId} className="font-semibold wrap-anywhere">
          <Link
            to="/scorecards/$blueprint/$scorecard"
            params={{ blueprint, scorecard: scorecard.scorecard }}
            className="underline-offset-4 hover:underline"
          >
            {scorecard.title}
          </Link>
        </h2>
        {level === undefined ? (
          <span className="text-sm text-muted-foreground">{t('noLevel')}</span>
        ) : (
          <LevelBadge level={level} />
        )}
      </div>
      {level === undefined ? (
        <p className="text-sm">
          {t(scorecard.filterCanBeChecked ? 'entity.leftOut' : 'filterCannotBeChecked')}
        </p>
      ) : (
        <Rules scorecard={scorecard} deadlines={deadlines} />
      )}
    </section>
  );
}

function Content(props: {
  readonly blueprint: string;
  readonly entity: string;
}): React.JSX.Element {
  const { blueprint, entity } = props;
  const { t } = useTranslation('scorecards');
  const apiClient = useApiClient();
  const query = useQuery(entityScorecardsQuery(apiClient, blueprint, entity));
  const dates = useQuery(entityDeadlinesQuery(apiClient, blueprint, entity));
  if (query.data === undefined) {
    return query.isError ? (
      <FailureAlert
        texts="scorecards"
        messageKey={failureKey(query.error, { server: 'error.load', notFound: 'error.load' })}
      />
    ) : (
      <p role="status" aria-busy="true">
        {t('loading')}
      </p>
    );
  }
  const { items } = query.data;
  if (items.length === 0) return <p>{t('entity.empty')}</p>;
  return (
    <>
      {dates.isError && (
        <FailureAlert
          texts="scorecards"
          messageKey={failureKey(dates.error, {
            server: 'deadline.error',
            notFound: 'deadline.error',
          })}
        />
      )}
      {items.map((item) => (
        <Scorecard
          key={item.scorecard}
          scorecard={item}
          deadlines={{
            blueprint,
            entity,
            scorecard: item.scorecard,
            items: dates.data?.items.filter(({ scorecard }) => scorecard === item.scorecard) ?? [],
            canAsk: dates.data?.canAsk ?? false,
          }}
        />
      ))}
    </>
  );
}

/** The panel of the tab. Its texts load on demand, inside its own boundary. */
export function EntityScorecards(props: {
  readonly blueprint: string;
  readonly entity: string;
}): React.JSX.Element {
  return (
    <div className="flex max-w-4xl flex-col gap-8 pt-4">
      <Suspense fallback={null}>
        <Content {...props} />
      </Suspense>
    </div>
  );
}
