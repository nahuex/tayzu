/**
 * "Filter" (005 design D7): the panel that edits the filter of the table. Like "Columns", it
 * is not modal.
 *
 * Nothing changes outside before "Apply", which only gives away a filter that the filter
 * language accepts, and that `refuse` lets pass. The draft lives in the panel, so closing it
 * forgets the draft.
 */
import type { Filter } from '@tayzu/catalog/filter';
import { ListFilterIcon, PlusIcon } from 'lucide-react';
import { useId, useLayoutEffect, useMemo, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

import { currentLocale } from '../i18n/i18n.js';
import type { ScorecardItem } from '../scorecards/scorecard-queries.js';

import { FilterCondition } from './filter-condition.js';
import {
  addRow,
  readDraft,
  rulesOf,
  writeDraft,
  type ConditionRow,
  type FilterMessage,
} from './filter-draft.js';
import { filterFieldsOf, type Blueprint } from './filter-fields.js';
import { controlId, FilterControl, FilterSelect } from './filter-value.js';

export function FilterMenu(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly blueprint: Blueprint;
  /** `undefined` when they could not be read. */
  readonly scorecards?: readonly ScorecardItem[] | undefined;
  /** Whether the scorecards are still being read. */
  readonly isLoading?: boolean;
  /** As written: it can be older than the blueprint, or not a filter at all. */
  readonly filter: unknown;
  /** Why a valid filter cannot be applied. The panel says it, and stays open. */
  readonly refuse?: (filter: Filter | undefined) => FilterMessage | undefined;
  /** Gets `undefined` for no filter. */
  readonly onApply: (filter: Filter | undefined) => void;
}): React.JSX.Element {
  const { open, onOpenChange, triggerRef, blueprint, scorecards, filter, refuse, onApply } = props;
  const { t } = useTranslation('catalog');
  const count = rulesOf(filter).length;

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button ref={triggerRef} type="button" variant="outline">
          <ListFilterIcon aria-hidden="true" />
          {count === 0 ? t('table.filter.open') : t('table.filter.openWithCount', { count })}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={t('table.filter.open')}
        collisionPadding={8}
        className="w-120 max-w-[calc(100vw-1rem)]"
      >
        {props.isLoading === true ? (
          <p role="status" aria-busy="true">
            {t('table.level.loading')}
          </p>
        ) : (
          <FilterPanel
            // A new copy of the same filter keeps the draft; another filter starts a new one.
            key={JSON.stringify(filter)}
            blueprint={blueprint}
            scorecards={scorecards}
            filter={filter}
            refuse={refuse}
            onApply={(next) => {
              onApply(next);
              onOpenChange(false);
            }}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

function FilterPanel(props: {
  readonly blueprint: Blueprint;
  readonly scorecards: readonly ScorecardItem[] | undefined;
  readonly filter: unknown;
  readonly refuse: ((filter: Filter | undefined) => FilterMessage | undefined) | undefined;
  readonly onApply: (filter: Filter | undefined) => void;
}): React.JSX.Element {
  const { blueprint, scorecards, filter, refuse, onApply } = props;
  const { t, i18n } = useTranslation('catalog');
  const locale = currentLocale(i18n);
  const baseId = useId();
  const groups = useMemo(
    () => filterFieldsOf(blueprint, locale, t, scorecards),
    [blueprint, locale, t, scorecards],
  );
  const [draft, setDraft] = useState(() => readDraft(filter, groups, blueprint, scorecards));
  /** In an object of its own, so that the same control can get the focus twice. */
  const [focus, setFocus] = useState<{ readonly id: string }>();

  const addId = `${baseId}-add`;
  const problemId = `${baseId}-problem`;
  const rowIdOf = ({ id }: { readonly id: number }): string => `${baseId}-${String(id)}`;

  // After the render, because the control may be new.
  useLayoutEffect(() => {
    const target = focus && document.getElementById(focus.id);
    // Several checkboxes are a group, which cannot have the focus itself.
    (target?.role === 'group' ? target.querySelector('input') : target)?.focus();
  }, [focus]);

  const add = (): void => {
    const { added, ...next } = addRow(draft);
    setDraft(next);
    setFocus({ id: controlId(rowIdOf({ id: added }), 'property') });
  };

  const change = (row: ConditionRow): void => {
    setDraft({
      combinator: draft.combinator,
      rows: draft.rows.map((other) => (other.id === row.id ? row : other)),
    });
  };

  const remove = (index: number): void => {
    const rows = draft.rows.toSpliced(index, 1);
    setDraft({ combinator: draft.combinator, rows });
    const next = rows[index] ?? rows.at(-1);
    setFocus({ id: next === undefined ? addId : controlId(rowIdOf(next), 'remove') });
  };

  const apply = (): void => {
    const result = writeDraft(draft, blueprint, scorecards);
    if ('filter' in result) {
      const problem = refuse?.(result.filter);
      if (problem === undefined) onApply(result.filter);
      else setDraft({ ...draft, problem });
      return;
    }
    setDraft(result.refused);
    for (const row of result.refused.rows) {
      if (row.kind === 'condition' && row.problem !== undefined) {
        setFocus({ id: controlId(rowIdOf(row), row.problem.control) });
        return;
      }
    }
  };

  return (
    <form
      // The messages are the panel's own, in the language of the app.
      noValidate
      className="flex min-h-0 flex-1 flex-col gap-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        apply();
      }}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-x-hidden overflow-y-auto p-1">
        <FilterControl
          id={`${baseId}-match`}
          label={t('table.filter.match.label')}
          problem={undefined}
        >
          {(attributes) => (
            <FilterSelect
              {...attributes}
              value={draft.combinator}
              onChange={(event) => {
                setDraft({
                  combinator: event.target.value === 'or' ? 'or' : 'and',
                  rows: draft.rows,
                });
              }}
            >
              <option value="and">{t('table.filter.match.and')}</option>
              <option value="or">{t('table.filter.match.or')}</option>
            </FilterSelect>
          )}
        </FilterControl>
        {draft.rows.map((row, index) => (
          <FilterCondition
            key={row.id}
            rowId={rowIdOf(row)}
            number={index + 1}
            row={row}
            groups={groups}
            onChange={change}
            onRemove={() => {
              remove(index);
            }}
          />
        ))}
        <Button
          id={addId}
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          onClick={add}
        >
          <PlusIcon aria-hidden="true" />
          {t('table.filter.add')}
        </Button>
      </div>
      {draft.problem !== undefined && (
        <p id={problemId} role="alert" className="text-sm text-destructive">
          {t(draft.problem.key, draft.problem.values)}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t pt-2.5">
        <Button
          type="submit"
          size="sm"
          aria-describedby={draft.problem === undefined ? undefined : problemId}
        >
          {t('table.filter.apply')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            onApply(undefined);
          }}
        >
          {t('table.filter.clear')}
        </Button>
      </div>
    </form>
  );
}
