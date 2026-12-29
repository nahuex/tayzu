/** The definition while it is written (061 design D2): its JSON, its text, and what was done to it. */
import { useState } from 'react';

import { TextFaultError, type TextFault } from '../settings/text-fault.js';
import { begin, change, type History, undo } from '../workflow-graph/history.js';
import { asObject } from '../workflow-graph/json.js';
import { definitionToText, readDefinition } from '../workflows/definition-json.js';

import { type Definition, isReadable } from './definition.js';

interface Written {
  readonly text: string;
  /** Undefined when the form cannot show it. */
  readonly definition: Definition | undefined;
  readonly fault?: TextFault;
}

export interface Draft extends Written {
  readonly canUndo: boolean;
  /** `group`: what it is about, such as a field, so that typing is one change. */
  readonly change: (definition: Definition, group?: string) => void;
  readonly write: (text: string) => void;
  readonly undo: () => void;
  readonly start: (definition: Definition) => void;
}

export const writtenAs = (definition: Definition): Written => ({
  text: definitionToText(definition),
  definition,
});

function readText(text: string): Written {
  try {
    const definition = asObject(readDefinition(text));
    if (definition !== undefined && isReadable(definition)) return { text, definition };
    return { text, definition: undefined, fault: { kind: 'whole' } };
  } catch (error: unknown) {
    const fault: TextFault = error instanceof TextFaultError ? error.fault : { kind: 'whole' };
    return { text, definition: undefined, fault };
  }
}

/** `text`: what somebody had written over `start`, when there is something. */
export function useDraft(start: Definition, text?: string): Draft {
  const [history, setHistory] = useState<History<Written>>(() => {
    const first = begin(writtenAs(start));
    return text === undefined ? first : change(first, readText(text));
  });
  return {
    ...history.now,
    canUndo: history.past.length > 0,
    change: (next, group) => {
      if (next !== history.now.definition) setHistory(change(history, writtenAs(next), group));
    },
    write: (next) => {
      setHistory(change(history, readText(next), 'text'));
    },
    undo: () => {
      setHistory(undo(history));
    },
    start: (next) => {
      setHistory(begin(writtenAs(next)));
    },
  };
}
