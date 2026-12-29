/** What administrators see of a workflow: its version, what went wrong with it, and its JSON. */
import { useId } from 'react';
import { useTranslation } from 'react-i18next';

import { useApiClient } from '../api/api-client-context.js';

import { DefinitionEditor } from './definition-editor.js';
import { definitionToText } from './definition-json.js';
import { useDateText, useReasonText } from './workflow-labels.js';
import { useRefreshWorkflows, type WorkflowDetail } from './workflow-queries.js';

/** The contract does not say what a problem has. */
function readProblem(problem: unknown) {
  if (typeof problem !== 'object' || problem === null) return undefined;
  const { trigger, reason, at } = problem as Readonly<Record<string, unknown>>;
  if (typeof trigger !== 'string' || typeof reason !== 'string' || typeof at !== 'string') {
    return undefined;
  }
  return Number.isNaN(Date.parse(at)) ? undefined : { trigger, reason, at };
}

export function DefinitionSection(props: {
  readonly workflow: WorkflowDetail;
  readonly loadSaved: () => Promise<WorkflowDetail | undefined>;
}): React.JSX.Element {
  const { identifier, definition, version, lastProblem, skippedEvents } = props.workflow;
  const { t } = useTranslation('workflows');
  const apiClient = useApiClient();
  const refresh = useRefreshWorkflows();
  const dateText = useDateText();
  const reasonText = useReasonText();
  const headingId = useId();
  const problem = readProblem(lastProblem);
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <h2 id={headingId} className="text-lg font-semibold">
        {t('definition.title')}
      </h2>
      <div className="flex flex-col gap-1 text-sm">
        <p className="text-muted-foreground">{t('definition.version', { version })}</p>
        {problem !== undefined && (
          <p className="wrap-anywhere">
            {t('definition.lastProblem', {
              trigger: problem.trigger,
              date: dateText(problem.at),
              reason: reasonText(problem.reason),
            })}
          </p>
        )}
        {skippedEvents > 0 && <p>{t('definition.skipped', { count: skippedEvents })}</p>}
      </div>
      <DefinitionEditor
        saved={props.workflow}
        start={{ text: definitionToText(definition), version }}
        action={t('definition.save')}
        save={async (sent, expectedVersion) => {
          const saved = await apiClient.workflows.update({
            workflow: identifier,
            definition: sent,
            expectedVersion,
          });
          return saved.version;
        }}
        onSaved={() => {
          void refresh();
        }}
        loadSaved={props.loadSaved}
      />
    </section>
  );
}
