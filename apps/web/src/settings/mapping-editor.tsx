/**
 * The mapping of an integration, as YAML (004 design D3, D9 and D12). It is based on the version
 * it started from, so it cannot overwrite one that the person has not seen: a conflict keeps what
 * was typed and offers to load the saved mapping.
 */
import { useMutation } from '@tanstack/react-query';
import { useRef, useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { useApiClient } from '../api/api-client-context.js';
import { distinctErrorCode } from '../api/errors.js';
import { withStepUp } from '../state/step-up.js';

import { FailureAlert } from './failure-alert.js';
import { failureKey } from './failure-key.js';
import { FormField } from './form-field.js';
import { useRefreshIntegrations, type Integration } from './integration-queries.js';
import { LeaveGuard } from './leave-guard.js';
import { mappingRefusal } from './mapping-refusal.js';
import { mappingToText, readMapping } from './mapping-yaml.js';
import { YamlArea } from './yaml-area.js';

/** What the text started from. */
interface Base {
  readonly text: string;
  readonly version: number;
}

const baseOf = ({ mapping, version }: Integration): Base => ({
  text: mappingToText(mapping),
  version,
});

export function MappingEditor(props: {
  readonly integration: Integration;
  /** Reads the integration again. `undefined` when it failed. */
  readonly loadSaved: () => Promise<Integration | undefined>;
}): React.JSX.Element {
  const { t } = useTranslation('common');
  const apiClient = useApiClient();
  const refresh = useRefreshIntegrations();
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const [base, setBase] = useState(() => baseOf(props.integration));
  const [text, setText] = useState(base.text);

  const mutation = useMutation({
    mutationFn: async (sent: string) => {
      const mapping = readMapping(sent);
      return withStepUp(() =>
        apiClient.integrations.updateMapping({
          integration: props.integration.id,
          mapping,
          expectedVersion: base.version,
        }),
      );
    },
    onSuccess: ({ version }, sent) => {
      setBase({ text: sent, version });
      void refresh();
    },
  });

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    if (!mutation.isPending) mutation.mutate(text);
  }

  const loadSaved = async (): Promise<void> => {
    const saved = await props.loadSaved();
    if (saved === undefined) return;
    const next = baseOf(saved);
    setBase(next);
    setText(next.text);
    mutation.reset();
    areaRef.current?.focus();
  };

  const refusal = mutation.isError ? mappingRefusal(mutation.error, mutation.variables) : undefined;
  const line = refusal === undefined || refusal.kind === 'whole' ? undefined : refusal.line;
  return (
    <form noValidate className="flex flex-col gap-4" onSubmit={submit}>
      <FormField
        label={t('integrations.mapping.label')}
        hint={t('integrations.mapping.hint')}
        error={refusal && t(`integrations.mapping.error.${refusal.kind}`, { line })}
        announceError
      >
        {(control) => (
          <YamlArea
            {...control}
            ref={areaRef}
            value={text}
            errorLine={line}
            // The answer is about the text that was sent.
            readOnly={mutation.isPending}
            onChange={(event) => {
              setText(event.target.value);
              if (!mutation.isIdle) mutation.reset();
            }}
          />
        )}
      </FormField>
      {mutation.isError && refusal === undefined && (
        <FailureAlert
          texts="integrations"
          messageKey={failureKey(mutation.error, {
            server: 'mapping.error.save',
            conflict: 'mapping.conflict',
          })}
        >
          {distinctErrorCode(mutation.error) === 'CATALOG_VERSION_CONFLICT' && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void loadSaved();
              }}
            >
              {t('integrations.mapping.loadSaved')}
            </Button>
          )}
        </FailureAlert>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={mutation.isPending}>
          {t('integrations.mapping.save')}
        </Button>
        <p role="status" className="text-sm text-muted-foreground">
          {mutation.isSuccess && t('integrations.mapping.saved')}
        </p>
      </div>
      <LeaveGuard hasChanges={text !== base.text} fallbackFocus={areaRef} />
    </form>
  );
}
