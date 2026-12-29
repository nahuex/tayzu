/**
 * The inputs of a launch or of an answer (006 design D5, 055 design D8): what was written, what is
 * wrong with it, and what the server refused. In a form that follows what is written (010 design
 * D4), the server says how each field is.
 */
import { useRef, useState, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';

import { toApiError } from '../api/errors.js';

import { focusFirstInvalid } from './focus-first-invalid.js';
import { InputField } from './input-field.js';
import { draftOf, readInput, startOf, type Draft, type InputProblem } from './input-values.js';
import type { FieldAnswer, FormAnswer } from './live-form.js';
import type { LaunchInput } from './workflow-queries.js';

export type Inputs = Readonly<Record<string, unknown>>;
export type Drafts = ReadonlyMap<string, Draft>;
type Problems = ReadonlyMap<string, InputProblem>;

const NO_PROBLEMS: Problems = new Map();
const NO_DRAFTS: Drafts = new Map();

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

const answersOf = (answer: FormAnswer | undefined): ReadonlyMap<string, FieldAnswer> =>
  new Map(answer?.fields.map((field) => [field.identifier, field]));

/** What was written that can be read, for the server to say how the form is with it. */
export function writtenValues(inputs: readonly LaunchInput[], written: Drafts): Inputs {
  return Object.fromEntries(
    inputs.flatMap((input) => {
      const draft = written.get(input.identifier);
      const result = draft === undefined ? undefined : readInput(input, draft);
      return result?.state === 'value' ? [[input.identifier, result.value]] : [];
    }),
  );
}

export interface InputsFormOptions {
  /** What it starts with. A field that is not there starts with its default. */
  readonly start?: Drafts;
  /** Those of now. All of them when it is absent. */
  readonly shown?: readonly string[] | undefined;
  /** The ones that a link filled in. */
  readonly fromLink?: ReadonlySet<string>;
  /** Shows the page of a field, when it is on another one. */
  readonly reveal?: (name: string) => void;
}

export interface InputsForm {
  readonly formRef: RefObject<HTMLFormElement | null>;
  /** What somebody wrote, and nothing of the defaults. */
  readonly written: Drafts;
  readonly fieldsWith: (answer: FormAnswer | undefined) => ReactNode;
  /** `fieldsWith` nothing of the server. */
  readonly fields: ReactNode;
  /**
   * The values, or `undefined` when something is wrong. Then it says it, and moves the focus. With
   * `names`, only of those.
   */
  readonly read: (answer?: FormAnswer, names?: readonly string[]) => Inputs | undefined;
  /** Says it next to the inputs that the server refused. */
  readonly refuse: (error: unknown) => void;
  /** What is said next to an input is not said again. */
  readonly isSaid: (error: unknown) => boolean;
}

export function useInputsForm(
  inputs: readonly LaunchInput[],
  { start = NO_DRAFTS, shown, fromLink, reveal }: InputsFormOptions = {},
): InputsForm {
  const formRef = useRef<HTMLFormElement>(null);
  const [written, setWritten] = useState(start);
  const [problems, setProblems] = useState(NO_PROBLEMS);

  function draftFor(input: LaunchInput, field: FieldAnswer | undefined): Draft {
    const byDefault = field === undefined ? startOf(input) : draftOf(input, field.default);
    return written.get(input.identifier) ?? byDefault;
  }

  function show(found: Problems): void {
    const first = inputs.find(({ identifier }) => found.has(identifier));
    flushSync(() => {
      setProblems(found);
      if (first !== undefined) reveal?.(first.identifier);
    });
    focusFirstInvalid(formRef.current);
  }

  function read(answer?: FormAnswer, names?: readonly string[]): Inputs | undefined {
    const answers = answersOf(answer);
    const unreadable = unreadableInputs(formRef.current);
    const values: [string, unknown][] = [];
    const found = new Map<string, InputProblem>();
    for (const input of inputs) {
      const name = input.identifier;
      const field = answers.get(name);
      const isWritten = field === undefined || (field.visible && !field.disabled);
      if (names?.includes(name) === false) continue;
      if (field?.failed === true) found.set(name, 'failed');
      if (!isWritten || found.has(name)) continue;
      const isFixed = field?.readOnly === true;
      const draft = isFixed ? draftOf(input, field.default) : draftFor(input, field);
      const result = readInput(input, draft);
      if (unreadable.has(name)) found.set(name, 'invalid');
      else if (result.state === 'problem') found.set(name, result.problem);
      // The server knows the value of one that nobody can change.
      else if (result.state === 'value' && !isFixed) values.push([name, result.value]);
    }
    if (found.size > 0) {
      show(found);
      return undefined;
    }
    setProblems(NO_PROBLEMS);
    return Object.fromEntries(values);
  }

  function change(input: LaunchInput, draft: Draft): void {
    setWritten(new Map(written).set(input.identifier, draft));
    setProblems(new Map([...problems].filter(([name]) => name !== input.identifier)));
  }

  function fieldsWith(answer: FormAnswer | undefined): ReactNode {
    const answers = answersOf(answer);
    return inputs
      .filter(({ identifier }) => {
        const isOfPage = shown?.includes(identifier) ?? true;
        return isOfPage && answers.get(identifier)?.visible !== false;
      })
      .map((input) => {
        const field = answers.get(input.identifier);
        return (
          <InputField
            key={input.identifier}
            input={input}
            draft={draftFor(input, field)}
            problem={problems.get(input.identifier) ?? (field?.failed ? 'failed' : undefined)}
            answer={field}
            isFromLink={fromLink?.has(input.identifier) ?? false}
            onChange={(draft) => {
              change(input, draft);
            }}
          />
        );
      });
  }

  return {
    formRef,
    written,
    fieldsWith,
    fields: fieldsWith(undefined),
    read,
    refuse: (error) => {
      show(refusedInputs(error, inputs));
    },
    isSaid: (error) => refusedInputs(error, inputs).size > 0,
  };
}
