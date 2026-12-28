/**
 * Why the table shows no entities: a failure of the page, or a filter that cannot be used
 * (005 design D7). The texts depend on the kind of the error, the name of the limit and the
 * path of the issue only, never on the server's message.
 */
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';

import { exceededLimit, toApiError, type ApiError } from '../api/errors.js';
import { currentLocale } from '../i18n/i18n.js';
import type { ScorecardItem } from '../scorecards/scorecard-queries.js';

import { limitMessage, problemOfRule, type FilterMessage } from './filter-draft.js';
import { filterFieldsOf, type Blueprint } from './filter-fields.js';
import type { ShownFilter } from './resolve-columns.js';
import { SteadyButton } from './steady-button.js';

type ErrorMessageKey = 'table.error.forbidden' | 'table.error.server' | 'table.error.rateLimited';

/** The localized text of a failure, by kind only; every other kind is the generic one. */
function errorMessageKey(error: ApiError): ErrorMessageKey {
  switch (error.kind) {
    case 'forbidden':
      return 'table.error.forbidden';
    case 'rate_limited':
      return 'table.error.rateLimited';
    default:
      return 'table.error.server';
  }
}

export function TableFailure({ error }: { readonly error: ApiError }): React.JSX.Element {
  const { t } = useTranslation('catalog');
  return (
    <div className="flex flex-col gap-4 p-4">
      <Alert variant="destructive">
        <AlertDescription>{t(errorMessageKey(error))}</AlertDescription>
      </Alert>
    </div>
  );
}

export interface FilterRefusal {
  readonly message: FilterMessage;
  /** The conditions that the server refused, by their position in the filter. */
  readonly rules: readonly number[];
  /** The same search can work later. */
  readonly canRetry: boolean;
}

const INVALID: FilterRefusal = {
  message: { key: 'table.filter.refused.invalid' },
  rules: [],
  canRetry: false,
};

/** Why `filter` gives no entities, or `undefined` when a failure is not about it. */
export function filterRefusalOf(
  filter: ShownFilter | undefined,
  error: unknown,
): FilterRefusal | undefined {
  if (filter === undefined) return undefined;
  if (filter.state === 'invalid') return INVALID;

  const limit = exceededLimit(error);
  switch (limit) {
    case undefined:
      break;
    case 'filter.duration':
      return { ...INVALID, message: { key: 'table.filter.refused.slow' } };
    case 'filter.concurrency':
      return { ...INVALID, message: { key: 'table.filter.refused.busy' }, canRetry: true };
    default:
      return { ...INVALID, message: limitMessage(limit) };
  }

  const failure = toApiError(error);
  const paths = failure.kind === 'validation' ? failure.issues.map(({ path }) => path) : [];
  if (!paths.some((path) => /^\/query(\/|$)/.test(path))) return undefined;
  const rules = paths.flatMap((path) => {
    const index = /^\/query\/rules\/(\d+)(\/|$)/.exec(path)?.[1];
    return index === undefined ? [] : [Number(index)];
  });
  return { ...INVALID, rules: [...new Set(rules)] };
}

export function FilterRefused(props: {
  readonly refusal: FilterRefusal;
  readonly filter: ShownFilter | undefined;
  readonly blueprint: Blueprint;
  readonly scorecards: readonly ScorecardItem[] | undefined;
  readonly isRetrying: boolean;
  readonly onRetry: () => void;
  readonly onEdit: () => void;
  readonly onDrop: () => void;
}): React.JSX.Element {
  const { refusal, filter, blueprint, scorecards } = props;
  const { t, i18n } = useTranslation('catalog');
  const groups = filterFieldsOf(blueprint, currentLocale(i18n), t, scorecards);
  const written = filter?.state === 'filter' ? filter.filter : undefined;
  const problems = refusal.rules.flatMap((index) => {
    const problem = problemOfRule(written, index, groups, blueprint, scorecards);
    return problem === undefined ? [] : [{ index, problem }];
  });
  const button = { variant: 'outline', size: 'sm', className: 'text-foreground' } as const;

  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-col gap-2">
        <p>{t(refusal.message.key, refusal.message.values)}</p>
        {problems.map(({ index, problem }) => (
          <p key={index}>{t(problem.key, problem.values)}</p>
        ))}
        <div className="flex flex-wrap gap-2">
          {refusal.canRetry && (
            <SteadyButton {...button} inactive={props.isRetrying} onClick={props.onRetry}>
              {t('table.filter.retry')}
            </SteadyButton>
          )}
          <SteadyButton {...button} inactive={false} onClick={props.onEdit}>
            {t('table.filter.edit')}
          </SteadyButton>
          <SteadyButton {...button} inactive={false} onClick={props.onDrop}>
            {t('table.filter.drop')}
          </SteadyButton>
        </div>
      </AlertDescription>
    </Alert>
  );
}
