/**
 * The definition of a workflow, of one that exists or of a new one (006 design D12 and D14), as
 * steps or as JSON: two views of the same text (008 design D1).
 */
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

import { toApiError } from '../api/errors.js';
import { FormField } from '../settings/form-field.js';
import {
  type SavedText,
  SavedTextFooter,
  type SavedTextFailure,
  useSavedText,
} from '../settings/text-editor.js';
import { textRefusal } from '../settings/text-refusal.js';
import { YamlArea } from '../settings/yaml-area.js';
import { withStepUp } from '../state/step-up.js';
import { type Refusal, refusalAt } from '../workflow-graph/refusal.js';
import { StepsView } from '../workflow-graph/steps-view.js';
import { useSteps } from '../workflow-graph/use-steps.js';

import { definitionToText, readDefinition } from './definition-json.js';
import { FormPreview } from './form-preview.js';
import type { WorkflowDetail } from './workflow-queries.js';

const FAILURE: SavedTextFailure = {
  texts: 'workflows',
  keys: {
    server: 'definition.error.save',
    conflict: 'definition.error.conflict',
    limit: 'definition.error.limit',
    codes: { CATALOG_ALREADY_EXISTS: 'definition.error.taken' },
  },
};

const savedTextOf = ({ definition, version }: WorkflowDetail): SavedText => ({
  text: definitionToText(definition),
  version,
});

/** The step that `error` is about, in the text that was sent. */
function refusedStep(error: unknown, text: string): Refusal | undefined {
  const failure = toApiError(error);
  const path = failure.kind === 'validation' ? failure.issues[0]?.path : undefined;
  if (path === undefined) return undefined;
  return refusalAt(readDefinition(text) as Readonly<Record<string, unknown>>, path);
}

export function DefinitionEditor(props: {
  readonly start: SavedText;
  /** The text of the button. */
  readonly action: string;
  readonly isNew?: boolean;
  /** Sends the definition, and gives its new version. */
  readonly save: (definition: unknown, version: number) => Promise<number>;
  readonly onSaved: () => void;
  /** What is saved, for its forms. */
  readonly saved?: WorkflowDetail;
  /** Reads the workflow again. `undefined` when it failed. */
  readonly loadSaved?: () => Promise<WorkflowDetail | undefined>;
}): React.JSX.Element {
  const { save, loadSaved, saved } = props;
  const { t } = useTranslation('workflows');
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const steps = useSteps(props.start.text);
  const [view, setView] = useState(steps.graph === undefined ? 'json' : 'steps');

  const loading = loadSaved && {
    text: t('definition.loadSaved'),
    read: async () => {
      const read = await loadSaved();
      return read && savedTextOf(read);
    },
  };
  const state = useSavedText({
    start: props.start,
    text: steps.text,
    save: (text, version) => {
      const definition = readDefinition(text);
      return withStepUp(() => save(definition, version));
    },
    onSaved: props.onSaved,
    onRefused: (error, text) => {
      const refused = view === 'steps' ? refusedStep(error, text) : undefined;
      if (refused !== undefined) steps.show(refused.step, { on: 'error' });
    },
    loadSaved: loading,
    onLoaded: (text) => {
      steps.start(text);
      areaRef.current?.focus();
    },
  });
  const { mutation } = state;
  const fault = mutation.isError
    ? textRefusal(mutation.error, mutation.variables, '/definition')
    : undefined;
  const refusal = fault && refusedStep(mutation.error, mutation.variables ?? '');

  // The answer is about the text that was sent.
  const forgetAnswer = (): void => {
    if (!mutation.isIdle) mutation.reset();
  };
  function submit(): void {
    const step = steps.stepToFix();
    if (step === undefined) {
      state.submit();
      return;
    }
    setView('steps');
    steps.show(step, { on: 'error' });
  }

  return (
    <div className="flex flex-col gap-4">
      <Tabs ref={tabsRef} tabIndex={-1} value={view} onValueChange={setView} className="gap-4">
        <TabsList aria-label={t('graph.views')}>
          <TabsTrigger value="steps">{t('graph.steps')}</TabsTrigger>
          <TabsTrigger value="json">{t('graph.json')}</TabsTrigger>
        </TabsList>
        <TabsContent value="steps">
          {steps.graph === undefined || steps.definition === undefined ? (
            <div className="flex flex-col items-start gap-3">
              <p>{t('graph.cannotDraw')}</p>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setView('json');
                }}
              >
                {t('graph.goToJson')}
              </Button>
            </div>
          ) : (
            <StepsView
              steps={{
                ...steps,
                change: (definition, group) => {
                  forgetAnswer();
                  steps.change(definition, group);
                },
                type: (...typed) => {
                  forgetAnswer();
                  steps.type(...typed);
                },
                undo: () => {
                  forgetAnswer();
                  steps.undo();
                },
                redo: () => {
                  forgetAnswer();
                  steps.redo();
                },
              }}
              graph={steps.graph}
              definition={steps.definition}
              refusal={refusal}
              isRefused={fault !== undefined && refusal === undefined}
              isNew={props.isNew === true}
              isReadOnly={mutation.isPending}
              previewOf={(trigger) => (
                <FormPreview
                  saved={saved}
                  trigger={trigger}
                  isChanged={saved !== undefined && steps.text !== savedTextOf(saved).text}
                />
              )}
            />
          )}
        </TabsContent>
        <TabsContent value="json">
          <FormField
            label={t('definition.label')}
            error={fault && t(`definition.fault.${fault.kind}`, { ...fault })}
            announceError
          >
            {(control) => (
              <YamlArea
                {...control}
                ref={areaRef}
                value={steps.text}
                errorLine={fault === undefined || fault.kind === 'whole' ? undefined : fault.line}
                readOnly={mutation.isPending}
                onChange={(event) => {
                  forgetAnswer();
                  steps.write(event.target.value);
                }}
              />
            )}
          </FormField>
        </TabsContent>
      </Tabs>
      <SavedTextFooter
        state={state}
        texts={{
          save: props.action,
          saved: t('definition.saved'),
          leave: t('definition.leave'),
        }}
        failure={FAILURE}
        isFaultShown={fault !== undefined}
        loadSaved={loading}
        onSave={submit}
        fallbackFocus={tabsRef}
      />
    </div>
  );
}
