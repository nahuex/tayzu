/** `/settings/audit-log`: who changed what in the organization (015 design D6). Its filters are in the address. */
import { useQuery } from '@tanstack/react-query';
import { useRouter, useSearch } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

import { useApiClient } from '../api/api-client-context.js';
import { sidebarBlueprintsQuery, systemLast } from '../app/blueprint-sidebar.js';
import {
  AUDIT_ACTIONS,
  AUDIT_KINDS,
  auditLogSearchSchema,
  MAX_AUDIT_TEXT_LENGTH,
  type AuditLogSearch,
} from '../app/search-params.js';
import { useAuditLog, type AuditAuthor, type AuditFilters } from '../audit/audit-queries.js';
import { useAuthorName } from '../audit/author-text.js';
import { ChangeList } from '../audit/change-list.js';
import { currentLocale, localizedText } from '../i18n/i18n.js';
import { startOfDay } from '../lib/start-of-day.js';

import { FilterChoice, FilterDay, FilterField } from './filter-fields.js';

const NO_FILTER = {
  kind: undefined,
  action: undefined,
  blueprint: undefined,
  resource: undefined,
  from: undefined,
  to: undefined,
  author: undefined,
} as const satisfies AuditLogSearch;

/** `user:` and an id, as the address has it. */
function authorOf(text: string): Pick<AuditAuthor, 'type' | 'id'> {
  const end = text.indexOf(':');
  return { type: text.slice(0, end) as AuditAuthor['type'], id: text.slice(end + 1) };
}

function filtersOf(search: AuditLogSearch): AuditFilters {
  const { kind, action, blueprint, resource, from, to, author } = search;
  return {
    ...(kind !== undefined && { kinds: [kind] }),
    ...(action !== undefined && { actions: [action] }),
    ...(author !== undefined && { author: authorOf(author) }),
    ...(blueprint !== undefined && { blueprint }),
    ...(resource !== undefined && { resource }),
    ...(from !== undefined && { from: startOfDay(from, 0) }),
    ...(to !== undefined && { to: startOfDay(to, 1) }),
  };
}

/** It asks when the person leaves it or presses Enter: half of an identifier finds nothing. */
function IdentifierField(props: {
  readonly value: string | undefined;
  readonly onChange: (value: string | undefined) => void;
}): React.JSX.Element {
  const { value = '', onChange } = props;
  const { t } = useTranslation('catalog');
  const id = useId();
  const [draft, setDraft] = useState({ of: value, text: value });
  // The address changed, for example with "Clear filters".
  if (draft.of !== value) setDraft({ of: value, text: value });
  const save = (): void => {
    const text = draft.text.trim();
    if (text !== value) onChange(text === '' ? undefined : text);
  };
  return (
    <FilterField id={id} label={t('history.filter.identifier')}>
      <Input
        id={id}
        className="w-56 max-w-full"
        maxLength={MAX_AUDIT_TEXT_LENGTH}
        autoComplete="off"
        spellCheck={false}
        value={draft.text}
        onChange={(event) => {
          setDraft({ of: value, text: event.target.value });
        }}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === 'Enter') save();
        }}
      />
    </FilterField>
  );
}

function Filters(props: {
  readonly search: AuditLogSearch;
  readonly onChange: (changes: Partial<AuditLogSearch>) => void;
}): React.JSX.Element {
  const { search, onChange } = props;
  const { t, i18n } = useTranslation('catalog');
  const locale = currentLocale(i18n);
  const { data } = useQuery(sidebarBlueprintsQuery(useApiClient()));
  const blueprints = systemLast(data?.items ?? []).map(
    ({ identifier, title }) => [identifier, localizedText(title, locale)] as const,
  );
  const { blueprint } = search;
  // One that was deleted has changes too.
  const isListed = blueprint === undefined || blueprints.some(([one]) => one === blueprint);
  const any = t('history.filter.any');
  return (
    <div
      role="group"
      aria-label={t('history.filter.title')}
      className="flex flex-wrap items-end gap-4"
    >
      <FilterChoice
        label={t('history.filter.kind')}
        any={any}
        value={search.kind}
        options={AUDIT_KINDS.map((kind) => [kind, t(`history.kind.${kind}`)])}
        onChange={(kind) => {
          onChange({ kind });
        }}
      />
      <FilterChoice
        label={t('history.filter.action')}
        any={any}
        value={search.action}
        options={AUDIT_ACTIONS.map((action) => [action, t(`history.action.${action}`)])}
        onChange={(action) => {
          onChange({ action });
        }}
      />
      <FilterChoice
        label={t('history.filter.blueprint')}
        any={any}
        value={blueprint}
        options={isListed ? blueprints : [...blueprints, [blueprint, blueprint]]}
        onChange={(next) => {
          onChange({ blueprint: next });
        }}
      />
      <IdentifierField
        value={search.resource}
        onChange={(resource) => {
          onChange({ resource });
        }}
      />
      <FilterDay
        label={t('history.filter.from')}
        value={search.from}
        onChange={(from) => {
          onChange({ from });
        }}
      />
      <FilterDay
        label={t('history.filter.to')}
        value={search.to}
        onChange={(to) => {
          onChange({ to });
        }}
      />
      {Object.values(search).some((value) => value !== undefined) && (
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            onChange(NO_FILTER);
          }}
        >
          {t('history.filter.clear')}
        </Button>
      )}
    </div>
  );
}

export function AuditLogPage(): React.JSX.Element {
  const { t } = useTranslation('catalog');
  const router = useRouter();
  // `unknown`: the hook is typed `any` inside the tree that the router type comes from.
  const raw: unknown = useSearch({ strict: false });
  const search = auditLogSearchSchema.parse(raw);
  const query = useAuditLog(filtersOf(search));
  const nameOf = useAuthorName();

  const change = (changes: Partial<AuditLogSearch>): void => {
    void router.navigate({
      to: '.',
      // Over the last address: two changes can come before the page shows the first.
      search: (last: unknown) => ({ ...auditLogSearchSchema.parse(last), ...changes }),
      replace: true,
      resetScroll: false,
    });
  };

  const author = search.author === undefined ? undefined : authorOf(search.author);
  // The address has no name, and the changes do.
  const named = query.data?.pages
    .flatMap(({ items }) => items.flatMap(({ actor, onBehalfOf }) => [actor, onBehalfOf]))
    .find((one) => one !== undefined && one.type === author?.type && one.id === author.id);

  return (
    <div className="flex w-full max-w-5xl flex-col gap-6 p-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">{t('history.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('history.description')}</p>
      </div>
      <Filters search={search} onChange={change} />
      {author !== undefined && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <p className="wrap-anywhere">
            {t('history.author.doneBy', { name: nameOf(named ?? { ...author, name: null }) })}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              change({ author: undefined });
            }}
          >
            {t('history.author.everybody')}
          </Button>
        </div>
      )}
      <ChangeList
        query={query}
        isFiltered={Object.values(search).some((value) => value !== undefined)}
        onPerson={({ type, id }) => {
          change({ author: `${type}:${id}` });
        }}
      />
    </div>
  );
}
