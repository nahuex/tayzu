/**
 * The state of the editor of a workflow (008 design D1): one definition with its text, what was
 * done to it, the step that is open and what was typed in its fields.
 */
import { useState } from 'react';

import { definitionToText, readDefinition } from '../workflows/definition-json.js';

import { type Definition, setField } from './changes.js';
import { allFieldsOf, keyOf, valueAt } from './fields.js';
import { type Graph, readGraph } from './graph.js';
import { begin, change, type History, redo, undo } from './history.js';
import { asList, asObject } from './json.js';
import type { Typed } from './step-field.js';

interface Written {
  readonly text: string;
  /** Undefined when the text cannot be read. */
  readonly definition: Definition | undefined;
}

/** Where the focus goes after something was done. */
export type Focus =
  | { readonly on: 'title' | 'panel' | 'error' | 'add' | 'next' | 'undo' | 'redo' }
  | { readonly on: 'step'; readonly step: string };

export interface Steps {
  readonly text: string;
  readonly definition: Definition | undefined;
  /** Undefined when it cannot be drawn. */
  readonly graph: Graph | undefined;
  readonly open: string | undefined;
  readonly focus: Focus | undefined;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** `group`: what it is about, such as a field, so that typing is one change. */
  readonly change: (definition: Definition, group?: string) => void;
  readonly write: (text: string) => void;
  readonly undo: () => void;
  readonly redo: () => void;
  readonly show: (step: string | undefined, focus?: Focus) => void;
  readonly typedIn: (step: string, path: readonly string[]) => Typed | undefined;
  readonly type: (step: string, path: readonly string[], value: unknown, typed?: Typed) => void;
  /** The step with something typed that is not in the definition. */
  readonly stepToFix: () => string | undefined;
  readonly start: (text: string) => void;
}

function readText(text: string): Written {
  try {
    return { text, definition: asObject(readDefinition(text)) };
  } catch {
    return { text, definition: undefined };
  }
}

const nodeOf = (definition: Definition | undefined, step: string): unknown =>
  asList(definition?.['nodes'])?.find((node) => asObject(node)?.['identifier'] === step);

export function useSteps(start: string): Steps {
  const [history, setHistory] = useState<History<Written>>(() => begin(readText(start)));
  const [open, setOpen] = useState<string>();
  const [focus, setFocus] = useState<Focus>();
  const [typed, setTyped] = useState<ReadonlyMap<string, Typed>>(new Map());
  const { text, definition } = history.now;

  function apply(next: Definition, group?: string): void {
    if (next === definition) return;
    setHistory(change(history, { text: definitionToText(next), definition: next }, group));
  }

  return {
    text,
    definition,
    graph: readGraph(definition),
    open,
    focus,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    change: apply,
    write: (next) => {
      setHistory(change(history, readText(next), 'text'));
      setTyped(new Map());
    },
    // A button with nothing left to do cannot have the focus, and then the other one can.
    undo: () => {
      const next = undo(history);
      setHistory(next);
      setFocus({ on: next.past.length > 0 ? 'undo' : 'redo' });
    },
    redo: () => {
      const next = redo(history);
      setHistory(next);
      setFocus({ on: next.future.length > 0 ? 'redo' : 'undo' });
    },
    show: (step, next) => {
      setOpen(step);
      // A new object, so the same place gets the focus again.
      setFocus(next && { ...next });
    },
    typedIn: (step, path) => typed.get(keyOf(step, path)),
    type: (step, path, value, what) => {
      const key = keyOf(step, path);
      if (definition !== undefined) apply(setField(definition, step, path, value), key);
      if (what !== undefined) setTyped(new Map(typed).set(key, what));
    },
    stepToFix: () =>
      readGraph(definition)?.steps.find(({ identifier }) => {
        const node = nodeOf(definition, identifier);
        return allFieldsOf(node).some(({ path }) => {
          const one = typed.get(keyOf(identifier, path));
          return one?.fault !== undefined && one.value === valueAt(node, path);
        });
      })?.identifier,
    start: (next) => {
      setHistory(begin(readText(next)));
      setTyped(new Map());
      setOpen(undefined);
    },
  };
}

/** The node of `step`, to read its fields. */
export const nodeIn = nodeOf;
