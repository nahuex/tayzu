/** The problems of a sync: where each one is, by its names in the catalog, and its reason. */
import { useId } from 'react';
import { useTranslation } from 'react-i18next';

import { useLabelOf, useReasonText } from './integration-labels.js';
import type { Run } from './integration-queries.js';

type Problem = Run['problems'][number];

function RunProblem({ problem }: { readonly problem: Problem }): React.JSX.Element {
  const kindOf = useLabelOf('kind');
  const reasonText = useReasonText();
  const names = [problem.blueprint, problem.object, problem.field].filter(
    (name) => name !== undefined,
  );
  return (
    <li className="flex flex-col gap-0.5">
      <p>
        <span className="font-medium">{kindOf(problem.kind) ?? problem.kind}</span>{' '}
        {reasonText(problem.reason)}
      </p>
      {names.length > 0 && (
        <p className="font-mono text-xs wrap-anywhere text-muted-foreground">{names.join(' · ')}</p>
      )}
    </li>
  );
}

export function RunProblems({
  problems,
}: {
  readonly problems: readonly Problem[];
}): React.JSX.Element {
  const { t } = useTranslation('common');
  const headingId = useId();
  return (
    <div className="flex flex-col gap-2">
      <h3 id={headingId} className="font-medium">
        {t('integrations.runs.problems')}
      </h3>
      <ul aria-labelledby={headingId} className="flex flex-col gap-3">
        {problems.map((problem, index) => (
          <RunProblem key={index} problem={problem} />
        ))}
      </ul>
    </div>
  );
}
