/** `/workflows` (006 design D14): what the person can launch, and the runs that they can see. */
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { isAdministrator } from '../app/session-gate.js';
import { useMe } from '../app/use-me.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import { RunsSection } from './runs-section.js';
import { WaitingInputs } from './waiting-inputs.js';
import { isUnpublished } from './workflow-labels.js';
import { useWorkflows, type WorkflowSummary } from './workflow-queries.js';

/** What only administrators know of a workflow. */
function Management({
  workflow,
}: {
  readonly workflow: WorkflowSummary;
}): React.JSX.Element | null {
  const { t } = useTranslation('workflows');
  const { management } = workflow;
  if (management === null) return null;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
      {management.triggerTypes.map((type) => (
        <li key={type}>{t(`list.startsBy.${type}`)}</li>
      ))}
      {isUnpublished(workflow) && <li>{t('list.notPublished')}</li>}
      {management.lastProblem !== null && (
        <li className="text-destructive">{t('list.lastProblem')}</li>
      )}
    </ul>
  );
}

function WorkflowCard({ workflow }: { readonly workflow: WorkflowSummary }): React.JSX.Element {
  const { identifier, title, description } = workflow;
  return (
    <li className="flex flex-col gap-2 rounded-lg border p-4">
      <Link
        to="/workflows/$workflow"
        params={{ workflow: identifier }}
        className="self-start font-medium wrap-anywhere underline-offset-4 hover:underline"
      >
        {title}
      </Link>
      {description !== null && <p className="text-sm wrap-anywhere">{description}</p>}
      <Management workflow={workflow} />
    </li>
  );
}

export function WorkflowsPage(): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const me = useMe();
  const canWrite = me !== undefined && isAdministrator(me);
  const query = useWorkflows();
  const workflows = query.data?.pages
    .flatMap(({ items }) => items)
    // Some are only offered in other places. Who administers them sees them all.
    .filter(
      ({ management, triggers }) =>
        management !== null || triggers.some(({ isListed }) => isListed),
    );
  return (
    <div className="flex w-full max-w-4xl flex-col gap-8 p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-2xl font-semibold">{t('title')}</h1>
          <p className="text-sm text-muted-foreground">{t('description')}</p>
        </div>
        {canWrite && (
          <Button asChild>
            <Link to="/new-workflow">{t('list.new')}</Link>
          </Button>
        )}
      </div>
      <WaitingInputs />
      <div className="flex flex-col gap-6">
        {query.isError && (
          <FailureAlert
            texts="workflows"
            messageKey={failureKey(query.error, { server: 'error.load' })}
          />
        )}
        {query.isPending && (
          <p role="status" aria-busy="true">
            {t('loading')}
          </p>
        )}
        {workflows?.length === 0 && (
          <p>{t(canWrite ? 'list.empty.administrator' : 'list.empty.member')}</p>
        )}
        {workflows !== undefined && workflows.length > 0 && (
          <ul className="flex flex-col gap-3">
            {workflows.map((workflow) => (
              <WorkflowCard key={workflow.identifier} workflow={workflow} />
            ))}
          </ul>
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
      </div>
      <RunsSection title={t('runs.recent')} />
    </div>
  );
}
