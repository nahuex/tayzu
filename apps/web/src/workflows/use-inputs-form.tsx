/**
 * The inputs of a launch or of an answer (006 design D5, 055 design D8): what was written, what is
 * wrong with it, and what the server refused.
 */
import { useRef, useState, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';

import { toApiError } from '../api/errors.js';

import { focusFirstInvalid } from './focus-first-invalid.js';
import { InputField } from './input-field.js';
import { readInput, startFrom, type Draft, type InputProblem } from './input-values.js';
import type { LaunchInput } from './workflow-queries.js';

export type Inputs = Readonly<Record<string, unknown>>;
type Problems = ReadonlyMap<string, InputProblem>;

const NO_PROBLEMS: Problems = new Map();

function refusedInputs(error: unknown, inputs: readonly LaunchInput[]): Problems {
  const failure = toApiError(error);
  if (failure.kind !== 'validation') return NO_PROBLEMS;
  const isRefused = ({ identifier }: LaunchInput): boolean => {
    const at = `/inputs/${identifier}`;
    return failure.issues.some(({ path }) => path === at || path.startsWith(`${at}/`));
  };
  return new Map(inputs.filter(isRefused).map(({ identifier }) => [identifier, 'invalid']));
}

/** The inputs whose control has something that is not of its type, so it gives no value. */
function unreadableInputs(form: HTMLElement | null): ReadonlySet<string> {
  const controls = [...(form?.querySelectorAll('input') ?? [])];
  return new Set(controls.filter(({ validity }) => validity.badInput).map(({ name }) => name));
}

export interface InputsForm {
  readonly formRef: RefObject<HTMLFormElement | null>;
  readonly fields: ReactNode;
  /** The values, or `undefined` when something is wrong. Then it says it, and moves the focus. */
  readonly read: () => Inputs | undefined;
  /** Says it next to the inputs that the server refused. */
  readonly refuse: (error: unknown) => void;
  /** What is said next to an input is not said again. */
  readonly isSaid: (error: unknown) => boolean;
}

/** `values`, which are not trusted, are the ones that it starts with. */
export function useInputsForm(inputs: readonly LaunchInput[], values?: unknown): InputsForm {
  const formRef = useRef<HTMLFormElement>(null);
  const [drafts, setDrafts] = useState<ReadonlyMap<string, Draft>>(
    () => new Map(inputs.map((input) => [input.identifier, startFrom(input, values)])),
  );
  const [problems, setProblems] = useState(NO_PROBLEMS);

  const draftOf = (input: LaunchInput): Draft => drafts.get(input.identifier) ?? '';

  function show(found: Problems): void {
    flushSync(() => {
      setProblems(found);
    });
    focusFirstInvalid(formRef.current);
  }

  function read(): Inputs | undefined {
    const unreadable = unreadableInputs(formRef.current);
    const values: [string, unknown][] = [];
    const found = new Map<string, InputProblem>();
    for (const input of inputs) {
      const name = input.identifier;
      const result = readInput(input, draftOf(input));
      if (unreadable.has(name)) found.set(name, 'invalid');
      else if (result.state === 'problem') found.set(name, result.problem);
      else if (result.state === 'value') values.push([name, result.value]);
    }
    if (found.size > 0) {
      show(found);
      return undefined;
    }
    setProblems(NO_PROBLEMS);
    return Object.fromEntries(values);
  }

  function change(input: LaunchInput, draft: Draft): void {
    setDrafts(new Map(drafts).set(input.identifier, draft));
    setProblems(new Map([...problems].filter(([name]) => name !== input.identifier)));
  }

  return {
    formRef,
    fields: inputs.map((input) => (
      <InputField
        key={input.identifier}
        input={input}
        draft={draftOf(input)}
        problem={problems.get(input.identifier)}
        onChange={(draft) => {
          change(input, draft);
        }}
      />
    )),
    read,
    refuse: (error) => {
      show(refusedInputs(error, inputs));
    },
    isSaid: (error) => refusedInputs(error, inputs).size > 0,
  };
}
