/** What one try of a step said (007 design D4, D9). It is asked for when the person opens it. */
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import { currentLocale } from '../i18n/i18n.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import { useRunLogs, type NodeRun, type RunLogLine } from './workflow-queries.js';

function LogLines({ lines }: { readonly lines: readonly RunLogLine[] }): React.JSX.Element {
  const { t, i18n } = useTranslation('workflows');
  const timeFormat = new Intl.DateTimeFormat(currentLocale(i18n), { timeStyle: 'medium' });
  return (
    <ol
      aria-label={t('logs.title')}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a list that scrolls
      tabIndex={0}
      className="flex max-h-96 flex-col gap-1 overflow-y-auto rounded-lg border bg-muted/50 p-3 font-mono text-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {lines.map(({ at, level, source, message }, index) => (
        // They never move and never change.
        <li key={index} className="flex flex-wrap gap-x-2">
          <time dateTime={at} className="text-muted-foreground">
            {timeFormat.format(new Date(at))}
          </time>
          <span className={level === 'ERROR' ? 'text-destructive' : undefined}>
            {t(`logs.level.${level}`)}
          </span>
          {source === 'tayzu' && <span className="font-semibold">Tayzu</span>}
          <span className="min-w-0 basis-full wrap-anywhere whitespace-pre-wrap sm:basis-0 sm:grow">
            {message}
          </span>
        </li>
      ))}
    </ol>
  );
}

function OpenLogs(props: {
  readonly run: string;
  readonly isActive: boolean;
  readonly step: NodeRun;
}): React.JSX.Element {
  const { run, isActive, step } = props;
  const { t } = useTranslation('workflows');
  const searchId = useId();
  const [text, setText] = useState('');
  const { data, error, isPending } = useRunLogs(run, isActive);
  const said = (data?.lines ?? []).filter(
    ({ node, attempt }) => node === step.node && attempt === step.attempt,
  );
  const wanted = text.trim().toLowerCase();
  const found = said.filter(({ message }) => message.toLowerCase().includes(wanted));
  return (
    <div className="mt-2 flex flex-col gap-3">
      {error !== null && (
        <FailureAlert
          texts="workflows"
          messageKey={failureKey(error, { server: 'error.loadLogs' })}
        />
      )}
      {isPending && (
        <p role="status" aria-busy="true">
          {t('loading')}
        </p>
      )}
      {data !== undefined && said.length === 0 && (
        <p className="text-muted-foreground">{t('logs.empty')}</p>
      )}
      {said.length > 0 && (
        <>
          <div className="flex max-w-sm flex-col gap-1.5">
            <Label htmlFor={searchId}>{t('logs.search')}</Label>
            <Input
              id={searchId}
              type="search"
              value={text}
              onChange={(event) => {
                setText(event.target.value);
              }}
            />
          </div>
          {/* It stays on the page, so a screen reader says how many there are. */}
          <p role="status" className="text-muted-foreground">
            {t('logs.found', { count: found.length })}
          </p>
          {found.length > 0 && <LogLines lines={found} />}
        </>
      )}
    </div>
  );
}

export function StepLogs(props: {
  readonly run: string;
  /** The run goes on, so there can be more. */
  readonly isActive: boolean;
  readonly step: NodeRun;
}): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const [isOpen, setIsOpen] = useState(false);
  return (
    <details
      onToggle={(event) => {
        setIsOpen(event.currentTarget.open);
      }}
    >
      <summary className="cursor-pointer rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
        {t('logs.title')}
      </summary>
      {isOpen && <OpenLogs {...props} />}
    </details>
  );
}
