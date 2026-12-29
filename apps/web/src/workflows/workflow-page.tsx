/**
 * `/workflows/$workflow` (006 design D14): the forms to launch it and its runs, and for
 * administrators its definition. One that the person cannot launch is the not-found page.
 */
import { useQuery } from '@tanstack/react-query';
import { useParams, useRouter, useSearch } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useApiClient } from '../api/api-client-context.js';
import { NotFoundPage } from '../app/not-found-page.js';
import { workflowSearchSchema } from '../app/search-params.js';
import { isAdministrator } from '../app/session-gate.js';
import { useMe } from '../app/use-me.js';
import { BackLink } from '../settings/back-link.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import { DefinitionSection } from './definition-section.js';
import { DeleteWorkflow } from './delete-workflow.js';
import { readLaunchLink, type LaunchLink } from './launch-link.js';
import { LaunchSection } from './launch-section.js';
import { RunsSection } from './runs-section.js';
import { isUnpublished } from './workflow-labels.js';
import {
  definitionQuery,
  runQuery,
  useDropWorkflowReads,
  workflowQuery,
  type WorkflowSummary,
} from './workflow-queries.js';

function WorkflowHeader(props: {
  readonly workflow: WorkflowSummary;
  readonly canWrite: boolean;
}): React.JSX.Element {
  const { identifier, title, description } = props.workflow;
  const router = useRouter();
  const dropReads = useDropWorkflowReads();
  const headingRef = useRef<HTMLHeadingElement>(null);

  const leaveDeleted = async (): Promise<void> => {
    dropReads();
    // Its definition is gone, so there is nothing to ask about.
    await router.navigate({ to: '/workflows', ignoreBlocker: true });
    dropReads();
  };

  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="text-2xl font-semibold wrap-anywhere outline-none"
        >
          {title}
        </h1>
        {description !== null && (
          <p className="text-sm wrap-anywhere text-muted-foreground">{description}</p>
        )}
      </div>
      {props.canWrite && (
        <DeleteWorkflow
          workflow={identifier}
          title={title}
          fallbackFocus={headingRef}
          onDeleted={() => {
            void leaveDeleted();
          }}
        />
      )}
    </div>
  );
}

/** The run whose values the form starts with. The address only has its id. */
function useRunAgain() {
  // `unknown`: the hook is typed `any` inside the tree that the router type comes from.
  const search: unknown = useSearch({ strict: false });
  const { again } = workflowSearchSchema.parse(search);
  const query = runQuery(useApiClient(), again ?? '');
  // One that goes on is not asked for again: its values are the same.
  const options = { enabled: again !== undefined, refetchInterval: false } as const;
  const { data, error } = useQuery({ ...query, ...options });
  return { run: data, error };
}

/**
 * The values that a link brings (010 design D7). They leave the address at once, so that they do not
 * stay in the history or go with a copy of it.
 */
function useLaunchLink(): LaunchLink | undefined {
  const router = useRouter();
  const [link] = useState(() => readLaunchLink(router.history.location.hash));
  useEffect(() => {
    if (link === undefined) return;
    const { pathname, search } = router.history.location;
    router.history.replace(pathname + search);
  }, [link, router]);
  return link;
}

function LinkProblem(props: {
  readonly link: LaunchLink | undefined;
  readonly triggers: WorkflowSummary['triggers'];
}): React.JSX.Element | null {
  const { link, triggers } = props;
  if (link === undefined) return null;
  if (link.state !== 'read') {
    return <FailureAlert texts="workflows" messageKey={`link.${link.state}`} />;
  }
  const isHere = triggers.some(({ identifier }) => identifier === link.trigger);
  return isHere ? null : <FailureAlert texts="workflows" messageKey="link.otherForm" />;
}

function WorkflowContent({ identifier }: { readonly identifier: string }): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const me = useMe();
  const canWrite = me !== undefined && isAdministrator(me);
  const apiClient = useApiClient();
  const query = useQuery(workflowQuery(apiClient, identifier));
  const definition = useQuery({ ...definitionQuery(apiClient, identifier), enabled: canWrite });
  const again = useRunAgain();
  const link = useLaunchLink();
  const workflow = query.data;
  // The text starts from a fresh read.
  const detail = definition.isFetchedAfterMount ? definition.data : undefined;

  if (workflow === null) return <NotFoundPage />;

  const loadSaved = async () => {
    const { isSuccess, data } = await definition.refetch();
    return isSuccess ? data : undefined;
  };

  return (
    <div className="flex w-full max-w-6xl flex-col gap-8 p-6">
      <div className="flex flex-col gap-3">
        <BackLink to="/workflows">{t('title')}</BackLink>
        {workflow !== undefined && <WorkflowHeader workflow={workflow} canWrite={canWrite} />}
      </div>
      {query.isError && (
        <FailureAlert
          texts="workflows"
          messageKey={failureKey(query.error, { server: 'error.loadOne' })}
        />
      )}
      {query.isPending && (
        <p role="status" aria-busy="true">
          {t('loading')}
        </p>
      )}
      {workflow !== undefined && (
        <>
          {again.error !== null && <FailureAlert texts="workflows" messageKey="error.loadRun" />}
          <LinkProblem link={link} triggers={workflow.triggers} />
          {workflow.triggers.map((trigger) => (
            // A form with other inputs starts again.
            <LaunchSection
              key={JSON.stringify([trigger, again.run?.id])}
              workflow={identifier}
              workflowTitle={workflow.title}
              trigger={trigger}
              again={again.run?.trigger === trigger.identifier ? again.run : undefined}
              link={
                link?.state === 'read' && link.trigger === trigger.identifier ? link : undefined
              }
            />
          ))}
          {workflow.triggers.length === 0 && (
            <p>{t(isUnpublished(workflow) ? 'list.notPublished' : 'launch.byItself')}</p>
          )}
          <RunsSection title={t('runs.title')} workflow={identifier} />
          {definition.isError && (
            <FailureAlert
              texts="workflows"
              messageKey={failureKey(definition.error, { server: 'error.loadDefinition' })}
            />
          )}
          {detail !== undefined && <DefinitionSection workflow={detail} loadSaved={loadSaved} />}
        </>
      )}
    </div>
  );
}

export function WorkflowPage(): React.JSX.Element {
  // `unknown`: the hook is typed `any` inside the tree that the router type comes from.
  const params: unknown = useParams({ strict: false });
  const { workflow } = params as { workflow: string };
  // Another workflow starts with nothing of this one.
  return <WorkflowContent key={workflow} identifier={workflow} />;
}
