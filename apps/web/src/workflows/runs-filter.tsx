/** Which runs are listed (007 design D5, D9). It is all in the address. */
import { useSearch, useRouter } from '@tanstack/react-router';
import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

import {
  RUN_STATES,
  runsSearchSchema,
  TRIGGER_TYPES,
  type RunsSearch,
} from '../app/search-params.js';
import { isAdministrator } from '../app/session-gate.js';
import { useMe } from '../app/use-me.js';

import type { RunsFilter } from './workflow-queries.js';

const NO_FILTER = {
  state: undefined,
  trigger: undefined,
  mine: undefined,
  from: undefined,
  to: undefined,
} as const satisfies RunsSearch;

/** The start of a day in the time zone of the browser, which is the one of every date of the page. */
function startOfDay(day: string, daysLater: number): string {
  const date = new Date(`${day}T00:00`);
  date.setDate(date.getDate() + daysLater);
  return date.toISOString();
}

export interface RunsFilterState {
  readonly search: RunsSearch;
  readonly isActive: boolean;
  readonly change: (changes: Partial<RunsSearch>) => void;
  /** As the API takes it. */
  readonly filter: RunsFilter;
}

export function useRunsFilter(): RunsFilterState {
  const router = useRouter();
  // `unknown`: the hook is typed `any` inside the tree that the router type comes from.
  const raw: unknown = useSearch({ strict: false });
  const search = runsSearchSchema.parse(raw);
  const { state, trigger, mine, from, to } = search;
  return {
    search,
    isActive: Object.values(search).some((value) => value !== undefined),
    change: (changes) => {
      const next = { ...(raw as RunsSearch), ...changes };
      // The rest of the address stays, and so does the place in the page.
      void router.navigate({ to: '.', search: next, replace: true, resetScroll: false });
    },
    filter: {
      ...(state !== undefined && { state }),
      ...(trigger !== undefined && { triggerType: trigger }),
      ...(mine !== undefined && { mine }),
      ...(from !== undefined && { from: startOfDay(from, 0) }),
      ...(to !== undefined && { to: startOfDay(to, 1) }),
    },
  };
}

function Choice<Value extends string>(props: {
  readonly label: string;
  readonly value: Value | undefined;
  readonly options: readonly (readonly [Value, string])[];
  readonly onChange: (value: Value | undefined) => void;
}): React.JSX.Element {
  const { t } = useTranslation('workflows');
  const id = useId();
  return (
    <FilterField id={id} label={props.label}>
      <select
        id={id}
        className="h-9 rounded-md border bg-background px-2 text-sm"
        value={props.value ?? ''}
        onChange={(event) => {
          props.onChange(props.options.find(([value]) => value === event.target.value)?.[0]);
        }}
      >
        <option value="">{t('filter.any')}</option>
        {props.options.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </FilterField>
  );
}

function FilterField(props: {
  readonly id: string;
  readonly label: string;
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={props.id}>{props.label}</Label>
      {props.children}
    </div>
  );
}

function Day(props: {
  readonly label: string;
  readonly value: string | undefined;
  readonly onChange: (day: string | undefined) => void;
}): React.JSX.Element {
  const id = useId();
  return (
    <FilterField id={id} label={props.label}>
      <Input
        id={id}
        type="date"
        className="w-auto"
        value={props.value ?? ''}
        onChange={(event) => {
          props.onChange(event.target.value === '' ? undefined : event.target.value);
        }}
      />
    </FilterField>
  );
}

export function RunsFilterFields({
  filter,
}: {
  readonly filter: RunsFilterState;
}): React.JSX.Element {
  const { search, change } = filter;
  const { t } = useTranslation('workflows');
  const me = useMe();
  const mineId = useId();
  return (
    <div role="group" aria-label={t('filter.title')} className="flex flex-wrap items-end gap-4">
      <Choice
        label={t('filter.state')}
        value={search.state}
        options={RUN_STATES.map((state) => [state, t(`run.state.${state}`)])}
        onChange={(state) => {
          change({ state });
        }}
      />
      <Choice
        label={t('filter.trigger')}
        value={search.trigger}
        options={TRIGGER_TYPES.map((type) => [type, t(`filter.startedBy.${type}`)])}
        onChange={(trigger) => {
          change({ trigger });
        }}
      />
      <Day
        label={t('filter.from')}
        value={search.from}
        onChange={(from) => {
          change({ from });
        }}
      />
      <Day
        label={t('filter.to')}
        value={search.to}
        onChange={(to) => {
          change({ to });
        }}
      />
      {/* The others only see their own. */}
      {me !== undefined && isAdministrator(me) && (
        <div className="flex h-9 items-center gap-2">
          <input
            id={mineId}
            type="checkbox"
            className="size-4"
            checked={search.mine === true}
            onChange={(event) => {
              change({ mine: event.target.checked ? true : undefined });
            }}
          />
          <Label htmlFor={mineId}>{t('filter.mine')}</Label>
        </div>
      )}
      {filter.isActive && (
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            change(NO_FILTER);
          }}
        >
          {t('filter.clear')}
        </Button>
      )}
    </div>
  );
}
