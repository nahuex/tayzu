/**
 * A text that is saved with a version, such as the mapping of an integration (004 design D12) or
 * the definition of a workflow (006 design D14). It is based on the version it started from, so it
 * cannot overwrite one that the person has not seen: a conflict keeps what was typed and offers to
 * load the saved one.
 */
import { useMutation } from '@tanstack/react-query';
import { useRef, useState, type SubmitEvent } from 'react';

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

export function TextEditor(props: {
  /** Where the text starts. A later one is not read. */
  readonly start: SavedText;
  readonly texts: {
    readonly label: string;
    readonly hint?: string;
    readonly save: string;
    readonly saved: string;
    /** What is lost by leaving. */
    readonly leave: string;
    /** `error` can say more than where it is. */
    readonly fault: (fault: TextFault, error: unknown) => string;
  };
  readonly failure: {
    readonly texts: FailureTexts;
    readonly keys: FailureKeys | ((error: unknown) => FailureKeys);
    /** What the text of a failure names. */
    readonly values?: (error: unknown) => Readonly<Record<string, string>>;
  };
  /** Where the API has the text, such as `/mapping`. */
  readonly root: string;
  /** Sends the text, and gives its new version. */
  readonly save: (text: string, version: number) => Promise<number>;
  readonly onSaved: () => void;
  readonly loadSaved?: {
    readonly text: string;
    /** `undefined` when it failed. */
    readonly read: () => Promise<SavedText | undefined>;
  };
}): React.JSX.Element {
  const { texts, failure, loadSaved } = props;
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const [base, setBase] = useState(props.start);
  const [text, setText] = useState(base.text);

  const mutation = useMutation({
    mutationFn: (sent: string) => props.save(sent, base.version),
    onSuccess: (version, sent) => {
      setBase({ text: sent, version });
      props.onSaved();
    },
  });

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    if (!mutation.isPending) mutation.mutate(text);
  }

  const load = async (): Promise<void> => {
    const saved = await loadSaved?.read();
    if (saved === undefined) return;
    setBase(saved);
    setText(saved.text);
    mutation.reset();
    areaRef.current?.focus();
  };

  const fault = mutation.isError
    ? textRefusal(mutation.error, mutation.variables, props.root)
    : undefined;
  return (
    <form noValidate className="flex flex-col gap-4" onSubmit={submit}>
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
      {mutation.isError && fault === undefined && (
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
                  void load();
                }}
              >
                {loadSaved.text}
              </Button>
            )}
        </FailureAlert>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={mutation.isPending}>
          {texts.save}
        </Button>
        <p role="status" className="text-sm text-muted-foreground">
          {mutation.isSuccess && texts.saved}
        </p>
      </div>
      <LeaveGuard
        hasChanges={text !== base.text}
        description={texts.leave}
        fallbackFocus={areaRef}
      />
    </form>
  );
}
