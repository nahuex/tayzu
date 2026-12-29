/** What a step is, what it needs and what follows it (008 design D3). */
import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

import { FormField } from '../settings/form-field.js';

import { type Definition, renameStep } from './changes.js';
import { fieldsOf, keyOf, valueAt } from './fields.js';
import { FormEditor } from './form-editor.js';
import { formIn } from './form-fields.js';
import type { Graph, GraphStep } from './graph.js';
import { asText } from './json.js';
import { NextSteps } from './next-steps.js';
import type { Refusal } from './refusal.js';
import { StepFieldControl } from './step-field.js';
import { useStepWords } from './step-words.js';
import { nodeIn, type Steps } from './use-steps.js';

export function StepPanel(props: {
  readonly step: GraphStep;
  readonly graph: Graph;
  readonly definition: Definition;
  readonly steps: Steps;
  /** Of this step. */
  readonly refusal: Refusal | undefined;
  readonly isReadOnly: boolean;
  readonly onDelete: () => void;
  /** Of the form of a trigger. */
  readonly previewOf?: ((trigger: string) => ReactNode) | undefined;
}): React.JSX.Element {
  const { step, graph, definition, steps, refusal, isReadOnly } = props;
  const { identifier } = step;
  const { t } = useTranslation('workflows');
  const { typeText } = useStepWords();
  const headingId = useId();
  const node = nodeIn(definition, identifier);
  const fields = fieldsOf(node);
  const form = formIn(node);
  const isOfPerson = step.type === 'SELF_SERVE_TRIGGER';
  const isRefused = (path: readonly string[]): boolean =>
    refusal?.field !== undefined && keyOf('', refusal.field) === keyOf('', path);
  const close = (): void => {
    steps.show(undefined, { on: 'step', step: identifier });
  };
  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-4 rounded-lg border p-4 text-sm"
      data-panel={identifier}
    >
      <div>
        <h3
          id={headingId}
          tabIndex={-1}
          data-focus="panel"
          className="text-base font-semibold wrap-anywhere outline-none"
        >
          {step.title}
        </h3>
        <p className="text-muted-foreground">{typeText(step.type)}</p>
      </div>
      {refusal !== undefined && refusal.field === undefined && (
        <Alert variant="destructive" tabIndex={-1} data-focus="error">
          <AlertDescription>
            {t(refusal.isConnection ? 'graph.connectionNotAccepted' : 'graph.stepNotAccepted')}
          </AlertDescription>
        </Alert>
      )}
      <FormField
        label={t('graph.title')}
        error={isRefused(['title']) ? t('graph.notAccepted') : undefined}
      >
        {(control) => (
          <Input
            {...control}
            data-focus="title"
            autoComplete="off"
            value={asText(valueAt(node, ['title'])) ?? ''}
            readOnly={isReadOnly}
            onChange={(event) => {
              const next = renameStep(definition, identifier, event.target.value);
              steps.change(next, keyOf(identifier, ['title']));
            }}
          />
        )}
      </FormField>
      <p className="wrap-anywhere text-muted-foreground">{t('graph.identifier', { identifier })}</p>
      {fields === undefined && <p>{t('graph.unknownType')}</p>}
      {form !== undefined && (
        <FormEditor
          step={identifier}
          form={form}
          definition={definition}
          steps={steps}
          refused={refusal?.field}
          isReadOnly={isReadOnly}
        />
      )}
      {isOfPerson && props.previewOf?.(identifier)}
      {fields?.map((field) => (
        <StepFieldControl
          key={keyOf('', field.path)}
          field={field}
          value={valueAt(node, field.path)}
          typed={steps.typedIn(identifier, field.path)}
          isRefused={isRefused(field.path)}
          isReadOnly={isReadOnly}
          onChange={(value, typed) => {
            steps.type(identifier, field.path, value, typed);
          }}
        />
      ))}
      <NextSteps
        step={step}
        graph={graph}
        definition={definition}
        steps={steps}
        isReadOnly={isReadOnly}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={isReadOnly} onClick={props.onDelete}>
          {t('graph.delete')}
        </Button>
        <Button type="button" variant="outline" onClick={close}>
          {t('close')}
        </Button>
      </div>
    </section>
  );
}
