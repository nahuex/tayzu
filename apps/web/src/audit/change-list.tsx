/** Changes, the newest first, page under page: the audit log and the history of an entity (015 D6). */
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { SteadyButton } from '../catalog/steady-button.js';
import { currentLocale, localizedText } from '../i18n/i18n.js';
import { formatDate } from '../lib/format.js';
import { FailureAlert } from '../settings/failure-alert.js';
import { failureKey } from '../settings/failure-key.js';

import type { AuditAuthor, AuditQuery, AuditRecord } from './audit-queries.js';
import { personOf, useAuthorName } from './author-text.js';
import { Comparison } from './comparison.js';

type OnPerson = (person: AuditAuthor) => void;

function Change(props: {
  readonly record: AuditRecord;
  readonly onPerson: OnPerson | undefined;
}): React.JSX.Element {
  const { record, onPerson } = props;
  const { t, i18n } = useTranslation('catalog');
  const locale = currentLocale(i18n);
  const nameOf = useAuthorName();
  const [isOpen, setOpen] = useState(false);
  const id = useId();
  const { actor, onBehalfOf, resource } = record;
  const person = personOf(record);
  const author = nameOf(actor);
  const name =
    resource.name === null || typeof resource.name === 'string'
      ? resource.name
      : localizedText(resource.name as { en: string; es?: string }, locale);
  return (
    <li className="flex flex-col gap-2 p-4 text-sm">
      <div id={`${id}-what`} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-muted-foreground">
          {t(`history.kind.${record.kind}`)} · {t(`history.action.${record.action}`)}
        </span>{' '}
        {name !== null && <span className="font-medium wrap-anywhere">{name}</span>}{' '}
        <span className="font-mono text-xs wrap-anywhere">{resource.id}</span>
      </div>
      <p className="wrap-anywhere text-muted-foreground">
        {onBehalfOf === undefined
          ? author
          : t('history.author.onBehalfOf', { author, person: nameOf(onBehalfOf) })}
        {' · '}
        <time dateTime={record.occurredAt}>{formatDate(record.occurredAt, locale)}</time>
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-expanded={isOpen}
          // Each one says of which change it is.
          aria-describedby={`${id}-what`}
          onClick={() => {
            setOpen(!isOpen);
          }}
        >
          {t('history.compare.show')}
        </Button>
        {onPerson !== undefined && person !== undefined && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-auto min-h-8 max-w-full shrink text-left wrap-anywhere whitespace-normal"
            onClick={() => {
              onPerson(person);
            }}
          >
            {t('history.author.only', { name: nameOf(person) })}
          </Button>
        )}
      </div>
      {isOpen && <Comparison record={record} />}
    </li>
  );
}

export function ChangeList(props: {
  readonly query: AuditQuery;
  readonly isFiltered?: boolean;
  /** To see only what a person did. */
  readonly onPerson?: OnPerson;
}): React.JSX.Element {
  const { query, isFiltered = false } = props;
  const { t, i18n } = useTranslation('catalog');
  const pages = query.data?.pages;
  const records = pages?.flatMap(({ items }) => items) ?? [];
  const searchedUntil = query.hasNextPage ? pages?.at(-1)?.searchedUntil : undefined;
  const isEmpty = pages !== undefined && records.length === 0 && !query.hasNextPage;
  return (
    <div className="flex flex-col gap-4">
      {/* It stays on the page, so a screen reader says it when a filter leaves none. */}
      <p role="status" aria-busy={query.isPending} className="text-sm empty:hidden">
        {query.isPending && t('history.loading')}
        {isEmpty && t(isFiltered ? 'history.noMatch' : 'history.empty')}
        {searchedUntil !== undefined &&
          t('history.searchedUntil', { date: formatDate(searchedUntil, currentLocale(i18n)) })}
      </p>
      {records.length > 0 && (
        <ul aria-label={t('history.list')} className="flex flex-col divide-y rounded-lg border">
          {records.map((record) => (
            <Change key={record.id} record={record} onPerson={props.onPerson} />
          ))}
        </ul>
      )}
      {query.isError && (
        <FailureAlert
          texts="history"
          messageKey={failureKey(query.error, {
            server: 'error.server',
            limit: 'error.limit',
            validation: 'error.validation',
          })}
        />
      )}
      {query.hasNextPage && (
        <SteadyButton
          variant="outline"
          className="self-start"
          inactive={query.isFetchingNextPage}
          onClick={() => {
            void query.fetchNextPage();
          }}
        >
          {t(searchedUntil === undefined ? 'history.more' : 'history.older')}
        </SteadyButton>
      )}
    </div>
  );
}
