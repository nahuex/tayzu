/**
 * One way to start a workflow by hand (006 design D5, D14): a form with its inputs, or a
 * confirmation when it has none. A link can bring values, which wait until somebody uses them.
 */
import { useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { ConfirmDialog } from '../settings/confirm-dialog.js';

import { draftsFrom } from './input-values.js';
import { LaunchFailure, LaunchForm, useLaunch } from './launch-form.js';
import { LaunchLinkNotice } from './launch-link-notice.js';
import type { LaunchLink } from './launch-link.js';
import type { Drafts } from './use-inputs-form.js';
import { useDateText } from './workflow-labels.js';
import type { LaunchTrigger, RunDetail } from './workflow-queries.js';

function LaunchConfirmation(props: {
  readonly workflow: string;
  readonly trigger: LaunchTrigger;
  /** What it runs. */
  readonly title: string;
}): React.JSX.Element {
  const { trigger } = props;
  const { t } = useTranslation('workflows');
  const openerRef = useRef<HTMLButtonElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const launch = useLaunch(props.workflow, trigger.identifier);
  const isDangerous = trigger.variant === 'alert';
  const text = trigger.launchText ?? t('launch.submit');
  return (
    <>
      <Button
        ref={openerRef}
        type="button"
        variant={isDangerous ? 'destructive' : 'default'}
        className="self-start"
        onClick={() => {
          setIsOpen(true);
        }}
      >
        {text}
      </Button>
      {isOpen && (
        <ConfirmDialog
          title={t('launch.confirm.title', { title: props.title })}
          description={t(isDangerous ? 'launch.confirm.danger' : 'launch.confirm.description')}
          confirm={text}
          cancel={t('cancel')}
          isHarmless={!isDangerous}
          pending={launch.isPending}
          onConfirm={() => {
            launch.mutate(undefined);
          }}
          onClose={() => {
            setIsOpen(false);
            launch.reset();
          }}
          fallbackFocus={openerRef}
        >
          {launch.isError && <LaunchFailure error={launch.error} />}
        </ConfirmDialog>
      )}
    </>
  );
}

type ReadLink = Extract<LaunchLink, { state: 'read' }>;

export function LaunchSection(props: {
  readonly workflow: string;
  readonly workflowTitle: string;
  readonly trigger: LaunchTrigger;
  /** The form starts with its values. */
  readonly again: RunDetail | undefined;
  /** Of this form. */
  readonly link: ReadLink | undefined;
}): React.JSX.Element {
  const { workflow, trigger, again, link } = props;
  const { inputs } = trigger;
  const { t } = useTranslation('workflows');
  const dateText = useDateText();
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  /** Undefined until somebody decides, and null when they do not want them. */
  const [used, setUsed] = useState<Drafts | null>();
  const title = trigger.title ?? props.workflowTitle;
  const isAsking = link !== undefined && used === undefined;

  /** The form comes in the place of what was pressed. */
  function decide(drafts: Drafts | null): void {
    flushSync(() => {
      setUsed(drafts);
    });
    headingRef.current?.focus();
  }

  function content(): React.JSX.Element {
    if (isAsking) {
      return (
        <LaunchLinkNotice
          link={link}
          inputs={inputs}
          onUse={decide}
          onDiscard={() => {
            decide(null);
          }}
        />
      );
    }
    if (inputs.length === 0 && !trigger.isLive) {
      return <LaunchConfirmation workflow={workflow} trigger={trigger} title={title} />;
    }
    const start = used ?? (again && draftsFrom(inputs, again.triggerOutput));
    return (
      <>
        {again !== undefined && !used && (
          <p className="text-sm text-muted-foreground">
            {t('again.values', { date: dateText(again.createdAt) })}
          </p>
        )}
        <LaunchForm
          workflow={workflow}
          trigger={trigger}
          title={title}
          {...(start !== undefined && { start })}
          isFromLink={Boolean(used)}
        />
      </>
    );
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <h2
        id={headingId}
        ref={headingRef}
        tabIndex={-1}
        className="text-lg font-semibold wrap-anywhere outline-none"
      >
        {trigger.title ?? t('launch.title')}
      </h2>
      {content()}
    </section>
  );
}
