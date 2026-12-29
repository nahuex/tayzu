/**
 * A workflow as steps (008 design D1, D4): the list, which does everything with no mouse, the
 * canvas, which is the same as a drawing, and the panel of the step that is open.
 */
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

import { FormField } from '../settings/form-field.js';

import {
  ACTIONS,
  addStep,
  connect,
  connectRefusal,
  type Definition,
  deleteStep,
  isTriggerType,
  MAX_STEPS,
  setText,
  stepsThatName,
  type StepType,
  TRIGGERS,
} from './changes.js';
import type { CanvasConnection, CanvasStep } from './canvas.js';
import { type Graph, inOrder } from './graph.js';
import { asText } from './json.js';
import { LazyCanvas } from './lazy-canvas.js';
import type { Refusal } from './refusal.js';
import { StepPanel } from './step-panel.js';
import { byOf, useStepWords, waysOf } from './step-words.js';
import type { Focus, Steps } from './use-steps.js';

const GROUPS = [
  ['triggers', TRIGGERS],
  ['actions', ACTIONS],
] as const;

/** Puts the focus where something was done, also when that is what was just drawn. */
function useFocus(focus: Focus | undefined) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focus === undefined) return;
    const find = (selector: string) => ref.current?.querySelector<HTMLElement>(selector);
    if (focus.on === 'step') {
      const buttons = ref.current?.querySelectorAll<HTMLElement>('[data-step]') ?? [];
      [...buttons].find(({ dataset }) => dataset['step'] === focus.step)?.focus();
    } else if (focus.on === 'error') {
      (find('[aria-invalid="true"]') ?? find('[data-focus="error"]'))?.focus();
    } else {
      find(`[data-focus="${focus.on}"]`)?.focus();
    }
  }, [focus]);
  return ref;
}

/** The keys of everything that is inside `ref`. */
function useKeys(ref: RefObject<HTMLElement | null>, onKey: (event: KeyboardEvent) => void): void {
  // With no list of what it reads: `onKey` is another one each time.
  useEffect(() => {
    const element = ref.current;
    const listen = (event: KeyboardEvent): void => {
      if (!event.defaultPrevented) onKey(event);
    };
    element?.addEventListener('keydown', listen);
    return () => {
      element?.removeEventListener('keydown', listen);
    };
  });
}

function AddStep(props: {
  readonly isDisabled: boolean;
  readonly onAdd: (type: StepType) => void;
}): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const { typeText } = useStepWords();
  const chosen = useRef<StepType>(undefined);
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-focus="add"
          disabled={props.isDisabled}
        >
          {t('graph.add')}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-auto"
        // The step is added once the menu is gone: while it leaves it takes the focus back when the
        // mouse moves, and the focus is for the new step. With none it goes back to the button.
        onCloseAutoFocus={(event) => {
          if (chosen.current === undefined) return;
          event.preventDefault();
          props.onAdd(chosen.current);
          chosen.current = undefined;
        }}
      >
        {GROUPS.map(([group, types]) => (
          <DropdownMenuGroup key={group} aria-label={t(`graph.${group}`)}>
            <DropdownMenuLabel>{t(`graph.${group}`)}</DropdownMenuLabel>
            {types.map((type) => (
              <DropdownMenuItem
                key={type}
                onSelect={() => {
                  chosen.current = type;
                }}
              >
                {typeText(type)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function WorkflowFields(props: {
  readonly definition: Definition;
  readonly steps: Steps;
  readonly isNew: boolean;
  readonly isReadOnly: boolean;
}): React.JSX.Element {
  const { definition, steps } = props;
  const { t } = useTranslation('workflows');
  const names = [
    'title',
    ...(props.isNew ? (['identifier'] as const) : []),
    'description',
  ] as const;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {names.map((name) => (
        <FormField key={name} label={t(`graph.workflow.${name}`)} error={undefined}>
          {(control) => (
            <Input
              {...control}
              autoComplete="off"
              value={asText(definition[name]) ?? ''}
              readOnly={props.isReadOnly}
              onChange={(event) => {
                steps.change(setText(definition, name, event.target.value), name);
              }}
            />
          )}
        </FormField>
      ))}
    </div>
  );
}

export function StepsView(props: {
  readonly steps: Steps;
  readonly graph: Graph;
  readonly definition: Definition;
  readonly refusal: Refusal | undefined;
  /** It was refused, and not for one of its steps. */
  readonly isRefused: boolean;
  readonly isNew: boolean;
  readonly isReadOnly: boolean;
  /** Of the form of a trigger. */
  readonly previewOf?: (trigger: string) => ReactNode;
}): React.JSX.Element {
  const { steps, graph, definition, refusal, isReadOnly } = props;
  const { t } = useTranslation('workflows');
  const { typeText, wayText, nextTexts } = useStepWords();
  const [deleted, setDeleted] = useState('');
  const ref = useFocus(steps.focus);
  const open = graph.steps.find(({ identifier }) => identifier === steps.open);

  function add(type: StepType): void {
    // A step with several ways does not say by which one.
    const canFollow = open !== undefined && waysOf(open).length === 0 && !isTriggerType(type);
    const added = addStep(definition, {
      type,
      title: typeText(type),
      names: {
        yes: t('graph.new.yes'),
        approve: t('graph.new.approve'),
        reject: t('graph.new.reject'),
      },
      ...(canFollow && { after: { step: open.identifier } }),
    });
    if (added === undefined) return;
    setDeleted('');
    steps.change(added.definition);
    steps.show(added.identifier, { on: 'title' });
  }

  function remove(identifier: string, title: string): void {
    const users = stepsThatName(definition, identifier).map(
      (user) => graph.steps.find((step) => step.identifier === user)?.title ?? user,
    );
    steps.change(deleteStep(definition, identifier));
    steps.show(undefined, { on: 'add' });
    setDeleted(
      users.length === 0
        ? t('graph.deleted', { step: title })
        : t('graph.deletedUsed', { step: title, steps: users.join(', ') }),
    );
  }

  useKeys(ref, (event) => {
    const target = event.target as HTMLElement;
    const panel = target.closest<HTMLElement>('[data-panel]')?.dataset['panel'];
    if (event.key === 'Escape' && panel !== undefined) {
      event.preventDefault();
      steps.show(undefined, { on: 'step', step: panel });
      return;
    }
    if (!(event.ctrlKey || event.metaKey) || event.altKey || isReadOnly) return;
    // A text has its own.
    if (target.closest('input:not([type="checkbox"]), textarea, select')) return;
    const key = event.key.toLowerCase();
    const isRedo = (key === 'z' && event.shiftKey) || (key === 'y' && !event.shiftKey);
    if (!isRedo && key !== 'z') return;
    event.preventDefault();
    if (isRedo) steps.redo();
    else steps.undo();
  });

  const drawnSteps = graph.steps.map((step): CanvasStep => {
    const ways = waysOf(step);
    return {
      identifier: step.identifier,
      title: step.title,
      detail: typeText(step.type),
      ways: ways.length === 0 ? [undefined] : ways,
      isStart: isTriggerType(step.type),
      look: refusal?.step === step.identifier ? 'error' : undefined,
      isOpen: step === open,
    };
  });
  const drawnConnections = graph.connections.map((connection): CanvasConnection => {
    const source = graph.steps.find(({ identifier }) => identifier === connection.source);
    const by = byOf(connection);
    return { ...connection, by, label: source === undefined ? null : wayText(source, by) };
  });

  return (
    <div ref={ref} className="flex flex-col gap-4">
      <WorkflowFields
        definition={definition}
        steps={steps}
        isNew={props.isNew}
        isReadOnly={isReadOnly}
      />
      <div className="flex flex-wrap items-center gap-2">
        <AddStep isDisabled={isReadOnly || graph.steps.length >= MAX_STEPS} onAdd={add} />
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-focus="undo"
          disabled={!steps.canUndo || isReadOnly}
          onClick={steps.undo}
        >
          {t('graph.undo')}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-focus="redo"
          disabled={!steps.canRedo || isReadOnly}
          onClick={steps.redo}
        >
          {t('graph.redo')}
        </Button>
        <p role="status" className="min-w-0 text-sm wrap-anywhere text-muted-foreground">
          {deleted}
        </p>
      </div>
      {props.isRefused && (
        <Alert variant="destructive">
          <AlertDescription>{t('definition.fault.whole')}</AlertDescription>
        </Alert>
      )}
      <LazyCanvas
        steps={drawnSteps}
        connections={drawnConnections}
        onOpen={(identifier) => {
          steps.show(identifier, { on: 'panel' });
        }}
        {...(!isReadOnly && {
          connecting: {
            isAllowed: (source, target, by) =>
              connectRefusal(definition, { source, target, by }) === undefined,
            connect: (source, target, by) => {
              steps.change(connect(definition, { source, target, by }));
            },
          },
        })}
      />
      <div className={cn('grid items-start gap-4', open && 'lg:grid-cols-2')}>
        {graph.steps.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('graph.empty')}</p>
        ) : (
          <ol
            aria-label={t('graph.list')}
            className="flex min-w-0 flex-col divide-y rounded-lg border text-sm"
          >
            {inOrder(graph).map((step) => {
              const next = nextTexts(graph, step);
              return (
                <li key={step.identifier} className="flex flex-col items-start gap-1 p-3">
                  <button
                    type="button"
                    data-step={step.identifier}
                    aria-expanded={step === open}
                    className="max-w-full rounded-md text-left font-medium wrap-anywhere underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                    onClick={() => {
                      if (step === open) steps.show(undefined);
                      else steps.show(step.identifier, { on: 'panel' });
                    }}
                  >
                    {step.title}
                  </button>
                  <span className="text-muted-foreground">{typeText(step.type)}</span>
                  {next.length > 0 && (
                    <span className="max-w-full wrap-anywhere text-muted-foreground">
                      {t('graph.then', { steps: next.join(', ') })}
                    </span>
                  )}
                  {refusal?.step === step.identifier && (
                    <span className="text-destructive">{t('graph.hasError')}</span>
                  )}
                </li>
              );
            })}
          </ol>
        )}
        {open !== undefined && (
          <StepPanel
            // Another step starts with nothing of this one.
            key={open.identifier}
            step={open}
            graph={graph}
            definition={definition}
            steps={steps}
            refusal={refusal?.step === open.identifier ? refusal : undefined}
            isReadOnly={isReadOnly}
            previewOf={props.previewOf}
            onDelete={() => {
              remove(open.identifier, open.title);
            }}
          />
        )}
      </div>
    </div>
  );
}
