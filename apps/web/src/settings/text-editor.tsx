/**
 * A text that is saved with a version, such as the mapping of an integration (004 design D12) or
 * the definition of a workflow (006 design D14). It is based on the version it started from, so it
 * cannot overwrite one that the person has not seen: a conflict keeps what was typed and offers to
 * load the saved one.
 */
import { useMutation, type UseMutationResult } from '@tanstack/react-query';
import { useRef, useState, type RefObject, type SubmitEvent } from 'react';

import { Button } from '@/components/ui/button';

import { distinctErrorCode } from '../api/errors.js';

import { FailureAlert, type FailureTexts } from './failure-alert.js';
import { failureKey, type FailureKeys } from './failure-key.js';
import { FormField } from './form-field.js';
import { LeaveGuard } from './leave-guard.js';
import type { TextFault } from './text-fault.js';
import { textRefusal } from './text-refusal.js';
import { YamlArea } from './yaml-area.js';

export interface SavedText {
  readonly text: string;
  readonly version: number;
}

export interface SavedTextTexts {
  readonly save: string;
  readonly saved: string;
  /** What is lost by leaving. */
  readonly leave: string;
}

export interface SavedTextFailure {
  readonly texts: FailureTexts;
  readonly keys: FailureKeys | ((error: unknown) => FailureKeys);
  /** What the text of a failure names. */
  readonly values?: (error: unknown) => Readonly<Record<string, string>>;
}

export interface LoadSaved {
  readonly text: string;
  /** `undefined` when it failed. */
  readonly read: () => Promise<SavedText | undefined>;
}

export interface SavedTextState {
  readonly mutation: UseMutationResult<number, Error, string>;
  readonly submit: () => void;
  readonly load: () => Promise<void>;
  readonly hasChanges: boolean;
}

/** Saves `text`, which its editor has, over the version that it started from. */
export function useSavedText(props: {
  /** Where the text starts. A later one is not read. */
  readonly start: SavedText;
  readonly text: string;
  /** Sends the text, and gives its new version. */
  readonly save: (text: string, version: number) => Promise<number>;
  readonly onSaved: () => void;
  readonly onRefused?: (error: Error, text: string) => void;
  readonly loadSaved: LoadSaved | undefined;
  readonly onLoaded: (text: string) => void;
}): SavedTextState {
  const { text, loadSaved } = props;
  const [base, setBase] = useState(props.start);
  const mutation = useMutation({
    mutationFn: (sent: string) => props.save(sent, base.version),
    onSuccess: (version, sent) => {
      setBase({ text: sent, version });
      props.onSaved();
    },
    onError: (error, sent) => props.onRefused?.(error, sent),
  });
  return {
    mutation,
    hasChanges: text !== base.text,
    submit: () => {
      if (!mutation.isPending) mutation.mutate(text);
    },
    load: async () => {
      const saved = await loadSaved?.read();
      if (saved === undefined) return;
      setBase(saved);
      mutation.reset();
      props.onLoaded(saved.text);
    },
  };
}

/** What is below a text: why it was not saved, the button that saves it, and what leaving loses. */
export function SavedTextFooter(props: {
  readonly state: SavedTextState;
  readonly texts: SavedTextTexts;
  readonly failure: SavedTextFailure;
  /** What is wrong is said beside the text. */
  readonly isFaultShown: boolean;
  readonly loadSaved: LoadSaved | undefined;
  /** Without it, the button submits its form. */
  readonly onSave?: () => void;
  readonly fallbackFocus: RefObject<HTMLElement | null>;
}): React.JSX.Element {
  const { state, texts, failure, loadSaved, onSave } = props;
  const { mutation } = state;
  return (
    <>
      {mutation.isError && !props.isFaultShown && (
        <FailureAlert
          texts={failure.texts}
          messageKey={failureKey(
            mutation.error,
            typeof failure.keys === 'function' ? failure.keys(mutation.error) : failure.keys,
          )}
          {...(failure.values !== undefined && { values: failure.values(mutation.error) })}
        >
          {loadSaved !== undefined &&
            distinctErrorCode(mutation.error) === 'CATALOG_VERSION_CONFLICT' && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  void state.load();
                }}
              >
                {loadSaved.text}
              </Button>
            )}
        </FailureAlert>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type={onSave === undefined ? 'submit' : 'button'}
          disabled={mutation.isPending}
          onClick={onSave}
        >
          {texts.save}
        </Button>
        <p role="status" className="text-sm text-muted-foreground">
          {mutation.isSuccess && texts.saved}
        </p>
      </div>
      <LeaveGuard
        hasChanges={state.hasChanges}
        description={texts.leave}
        fallbackFocus={props.fallbackFocus}
      />
    </>
  );
}

export function TextEditor(props: {
  /** Where the text starts. A later one is not read. */
  readonly start: SavedText;
  readonly texts: SavedTextTexts & {
    readonly label: string;
    readonly hint?: string;
    /** `error` can say more than where it is. */
    readonly fault: (fault: TextFault, error: unknown) => string;
  };
  readonly failure: SavedTextFailure;
  /** Where the API has the text, such as `/mapping`. */
  readonly root: string;
  readonly save: (text: string, version: number) => Promise<number>;
  readonly onSaved: () => void;
  readonly loadSaved?: LoadSaved;
}): React.JSX.Element {
  const { texts, loadSaved } = props;
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(props.start.text);
  const state = useSavedText({
    start: props.start,
    text,
    save: props.save,
    onSaved: props.onSaved,
    loadSaved,
    onLoaded: (saved) => {
      setText(saved);
      areaRef.current?.focus();
    },
  });
  const { mutation } = state;
  const fault = mutation.isError
    ? textRefusal(mutation.error, mutation.variables, props.root)
    : undefined;
  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event: SubmitEvent) => {
        event.preventDefault();
        state.submit();
      }}
    >
      <FormField
        label={texts.label}
        {...(texts.hint !== undefined && { hint: texts.hint })}
        error={fault && texts.fault(fault, mutation.error)}
        announceError
      >
        {(control) => (
          <YamlArea
            {...control}
            ref={areaRef}
            value={text}
            errorLine={fault === undefined || fault.kind === 'whole' ? undefined : fault.line}
            // The answer is about the text that was sent.
            readOnly={mutation.isPending}
            onChange={(event) => {
              setText(event.target.value);
              if (!mutation.isIdle) mutation.reset();
            }}
          />
        )}
      </FormField>
      <SavedTextFooter
        state={state}
        texts={texts}
        failure={props.failure}
        isFaultShown={fault !== undefined}
        loadSaved={loadSaved}
        fallbackFocus={areaRef}
      />
    </form>
  );
}
