/**
 * The numbers of a scorecard (012 design D8): how many entities have each level and pass each rule,
 * of the ones that the person can see. Each number opens the table with those entities.
 */
import type { FilterRule } from '@tayzu/catalog/filter';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { useApiClient } from '../api/api-client-context.js';
import { exceededLimit } from '../api/errors.js';
import { filterHash } from '../app/filter-hash.js';
import { currentLocale, type Locale } from '../i18n/i18n.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import { LevelBadge } from './level-badge.js';
import { RuleResult } from './rule-result.js';
import { summaryQuery, type ScorecardSummary } from './scorecard-queries.js';

function percent(part: number, total: number, locale: Locale): string {
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(
    total === 0 ? 0 : part / total,
  );
}

/** Beside a text that says the same. */
function Bar({ part, total }: { readonly part: number; readonly total: number }) {
  const width = total === 0 ? 0 : (100 * part) / total;
  return (
    <svg aria-hidden="true" className="h-2 w-full overflow-hidden rounded-full">
      <rect width="100%" height="100%" className="fill-muted" />
      <rect width={`${String(width)}%`} height="100%" className="fill-primary" />
    </svg>
  );
}

/** Opens the table of the blueprint with the entities that match `rule`. */
function EntitiesLink(props: {
  readonly blueprint: string;
  readonly rule: FilterRule;
  /** Its name, when the text alone does not say which rule it is about. */
  readonly label?: string;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <Link
      to="/catalog/$blueprint"
      params={{ blueprint: props.blueprint }}
      hash={filterHash({ combinator: 'and', rules: [props.rule] })}
      aria-label={props.label}
      className="underline underline-offset-4"
    >
      {props.children}
    </Link>
  );
}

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

function Levels({ summary }: { readonly summary: ScorecardSummary }): React.JSX.Element {
  const { blueprint, identifier, total, levels } = summary;
  const { t, i18n } = useTranslation('scorecards');
  const locale = currentLocale(i18n);
  if (!summary.filterCanBeChecked) return <p>{t('filterCannotBeChecked')}</p>;
  if (total === 0) return <p>{t('summary.empty')}</p>;
  return (
    <>
      <p className="text-sm text-muted-foreground">{t('summary.total', { count: total })}</p>
      <ul className="flex flex-col gap-3">
        {levels.map(({ count, ...level }) => (
          <li key={level.title} className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <EntitiesLink
                blueprint={blueprint}
                rule={{ scorecard: identifier, operator: '=', value: level.title }}
              >
                <LevelBadge level={level} />
              </EntitiesLink>
              <span>{`${String(count)} (${percent(count, total, locale)})`}</span>
            </div>
            <Bar part={count} total={total} />
          </li>
        ))}
      </ul>
    </>
  );
}

function Rule(props: {
  readonly summary: ScorecardSummary;
  readonly rule: ScorecardSummary['rules'][number];
}): React.JSX.Element {
  const { blueprint, identifier: scorecard, total } = props.summary;
  const { identifier, title, passed, canBeChecked } = props.rule;
  const { t } = useTranslation('scorecards');
  const failed = total - passed;
  const notPassed = t('summary.notPassed', { count: failed });
  return (
    <li className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="wrap-anywhere">{title}</span>
        {!canBeChecked && <RuleResult result="cannotBeChecked" />}
      </div>
      {!canBeChecked && <p className="text-sm text-muted-foreground">{t('result.why')}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span>{t('summary.passed', { passed, total })}</span>
        {failed > 0 && (
          <EntitiesLink
            blueprint={blueprint}
            rule={{ scorecard, scorecardRule: identifier, operator: '=', value: false }}
            label={`${notPassed}: ${title}`}
          >
            {notPassed}
          </EntitiesLink>
        )}
      </div>
      <Bar part={passed} total={total} />
    </li>
  );
}

function RulesOfLevel(props: {
  readonly summary: ScorecardSummary;
  readonly level: string;
}): React.JSX.Element | null {
  const { summary, level } = props;
  const headingId = useId();
  const rules = summary.rules.filter((rule) => rule.level === level);
  if (rules.length === 0) return null;
  return (
    <div role="group" aria-labelledby={headingId} className="flex flex-col gap-3">
      <h3 id={headingId} className="font-medium wrap-anywhere">
        {level}
      </h3>
      <ul className="flex flex-col gap-4">
        {rules.map((rule) => (
          <Rule key={rule.identifier} summary={summary} rule={rule} />
        ))}
      </ul>
    </div>
  );
}

function failureOf(error: unknown): string | undefined {
  switch (exceededLimit(error)) {
    case 'filter.duration':
      return 'summary.error.slow';
    case 'filter.concurrency':
      return 'summary.error.busy';
    default:
      return failureKey(error, { server: 'summary.error.server' });
  }
}

export function SummarySection(props: {
  readonly blueprint: string;
  readonly scorecard: string;
}): React.JSX.Element {
  const { t } = useTranslation('scorecards');
  const query = useQuery(summaryQuery(useApiClient(), props.blueprint, props.scorecard));
  const summary = query.data;
  // Numbers that could not be read again are of another definition.
  if (query.isError && !query.isFetching) {
    return (
      <FailureAlert texts="scorecards" messageKey={failureOf(query.error)}>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            void query.refetch();
          }}
        >
          {t('summary.retry')}
        </Button>
      </FailureAlert>
    );
  }
  if (summary === undefined) {
    return (
      <p role="status" aria-busy="true">
        {t('summary.counting')}
      </p>
    );
  }
  return (
    <>
      <Section title={t('summary.levels')}>
        <Levels summary={summary} />
      </Section>
      <Section title={t('summary.rules')}>
        {summary.levels.map(({ title }) => (
          <RulesOfLevel key={title} summary={summary} level={title} />
        ))}
      </Section>
    </>
  );
}
