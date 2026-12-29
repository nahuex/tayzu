/** What a link brings, before anything of it is used (010 design D7). */
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { fittingDraft, type Draft } from './input-values.js';
import { launchHash, type LaunchLink } from './launch-link.js';
import type { Drafts, Inputs } from './use-inputs-form.js';
import { ValuesList } from './values-list.js';
import type { LaunchInput } from './workflow-queries.js';

type ReadLink = Extract<LaunchLink, { state: 'read' }>;

export function LaunchLinkNotice(props: {
  readonly link: ReadLink;
  readonly inputs: readonly LaunchInput[];
  readonly onUse: (drafts: Drafts) => void;
  readonly onDiscard: () => void;
}): React.JSX.Element {
  const { inputs, link } = props;
  const { t } = useTranslation('workflows');
  const headingId = useId();
  const drafts = new Map<string, Draft>();
  for (const input of inputs) {
    if (!Object.hasOwn(link.inputs, input.identifier)) continue;
    const draft = fittingDraft(input, link.inputs[input.identifier]);
    if (draft !== undefined) drafts.set(input.identifier, draft);
  }
  const ignored = Object.keys(link.inputs).filter((name) => !drafts.has(name));
  return (
    <section
      aria-labelledby={headingId}
      className="flex max-w-xl flex-col gap-4 rounded-lg border p-4"
    >
      <div className="flex flex-col gap-1">
        <h3 id={headingId} className="font-medium">
          {t('link.title')}
        </h3>
        <p className="text-sm text-muted-foreground">{t('link.description')}</p>
      </div>
      <ValuesList
        inputs={inputs.filter(({ identifier }) => drafts.has(identifier))}
        values={link.inputs}
      />
      {ignored.length > 0 && (
        <p className="text-sm wrap-anywhere">{t('link.ignored', { names: ignored.join(', ') })}</p>
      )}
      <div className="flex flex-wrap gap-2">
        {drafts.size > 0 && (
          <Button
            type="button"
            onClick={() => {
              props.onUse(drafts);
            }}
          >
            {t('link.use')}
          </Button>
        )}
        <Button type="button" variant="outline" onClick={props.onDiscard}>
          {t('link.discard')}
        </Button>
      </div>
    </section>
  );
}

type Copied = 'copied' | 'copyFailed' | 'copyTooLong';

export function CopyLaunchLink(props: {
  readonly workflow: string;
  readonly trigger: string;
  readonly values: Inputs;
}): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const warningId = useId();
  const [copied, setCopied] = useState<Copied>();

  async function copy(): Promise<void> {
    const hash = launchHash(props.trigger, props.values);
    if (hash === undefined) {
      setCopied('copyTooLong');
      return;
    }
    const url = new URL(`/workflows/${encodeURIComponent(props.workflow)}`, location.origin);
    url.hash = hash;
    try {
      await navigator.clipboard.writeText(url.href);
      setCopied('copied');
    } catch {
      setCopied('copyFailed');
    }
  }

  return (
    <div className="flex flex-col items-start gap-1 text-sm text-muted-foreground">
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-describedby={warningId}
        onClick={() => {
          void copy();
        }}
      >
        {t('link.copy')}
      </Button>
      <p id={warningId}>{t('link.warning')}</p>
      <p role="status">{copied !== undefined && t(`link.${copied}`)}</p>
    </div>
  );
}
