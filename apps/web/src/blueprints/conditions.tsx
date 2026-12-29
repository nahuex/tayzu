/** The conditions of an aggregation on the entities that it uses (061 design D3), as those of a table. */
import { useId, useLayoutEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/components/ui/button';

import { FilterCondition } from '../catalog/filter-condition.js';
import { addRow, type FilterDraft, readDraft, writeDraft } from '../catalog/filter-draft.js';
import { type Blueprint, filterFieldsOf } from '../catalog/filter-fields.js';
import { controlId } from '../catalog/filter-value.js';
import { definitionToText } from '../workflows/definition-json.js';

import type { Catalog } from './catalog.js';
import { valueAt } from './definition.js';
import { type Editing, isRefusedAt } from './editing.js';
import { Choice, Fields } from './fields.js';
import { targetFor } from './target.js';

const PATH = ['query'];

export function Conditions(props: {
  readonly editing: Editing;
  readonly target: string;
}): React.JSX.Element | null {
  const { editing, target } = props;
  const blueprint = useMemo(() => targetFor(editing.catalog, target), [editing.catalog, target]);
  const query = editing.item['query'];
  /** What this editor wrote last: another query, as after "Undo", starts it again. */
  const [own, setOwn] = useState<{ readonly query: unknown; readonly round: number }>({
    query,
    round: 0,
  });
  const isOwn = own.query === query || definitionToText(own.query) === definitionToText(query);
  if (!isOwn) setOwn({ query, round: own.round + 1 });
  if (blueprint === undefined) return null;
  return (
    <ConditionsEditor
      key={`${target} ${String(own.round)}`}
      editing={editing}
      blueprint={blueprint}
      locale={editing.catalog.locale}
      onWrite={(next, typed) => {
        setOwn({ query: next, round: own.round });
        editing.set(PATH, next, typed);
      }}
    />
  );
}

function ConditionsEditor(props: {
  readonly editing: Editing;
  readonly blueprint: Blueprint;
  readonly locale: Catalog['locale'];
  readonly onWrite: (query: unknown, typed?: string) => void;
}): React.JSX.Element {
  const { editing, blueprint, locale, onWrite } = props;
  const { t } = useTranslation('blueprints');
  const { t: tCatalog } = useTranslation('catalog');
  const baseId = useId();
  const groups = useMemo(
    () =>
      filterFieldsOf(blueprint, locale, tCatalog).map((group) => ({
        ...group,
        // An aggregation is the same for everybody, so there is no "me" in it.
        fields: group.fields.map((field) => ({ ...field, context: undefined })),
      })),
    [blueprint, locale, tCatalog],
  );
  const [draft, setDraft] = useState<FilterDraft>(() =>
    readDraft(valueAt(editing.item, PATH), groups, blueprint),
  );
  const [focus, setFocus] = useState<{ readonly id: string }>();
  const addId = `${baseId}-add`;
  const rowIdOf = (id: number): string => `${baseId}-${String(id)}`;

  // After the render, because the control may be new.
  useLayoutEffect(() => {
    if (focus !== undefined) document.getElementById(focus.id)?.focus();
  }, [focus]);

  // What is wrong is only shown, and nothing is written until it is right.
  const result = writeDraft(draft, blueprint);
  const isWrong = 'refused' in result;
  const problem = isWrong ? result.refused.problem : undefined;
  const rows = isWrong ? result.refused.rows : draft.rows;

  function change(next: FilterDraft, typed?: string): void {
    setDraft(next);
    const written = writeDraft(next, blueprint);
    if ('filter' in written) onWrite(written.filter, typed);
  }

  return (
    <Fields title={t('aggregation.conditions')}>
      {draft.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('aggregation.everyOne')}</p>
      ) : (
        <Choice
          label={t('aggregation.matchLabel')}
          value={draft.combinator}
          options={[
            { value: 'and', text: t('aggregation.all') },
            { value: 'or', text: t('aggregation.any') },
          ]}
          error={undefined}
          onChange={(value) => {
            change({ ...draft, combinator: value === 'or' ? 'or' : 'and' });
          }}
        />
      )}
      <div data-fault={isWrong || undefined} className="flex flex-col gap-3">
        {rows.map((row, index) => (
          <FilterCondition
            key={row.id}
            rowId={rowIdOf(row.id)}
            number={index + 1}
            row={row}
            groups={groups}
            onChange={(next) => {
              // Typing a value is one change, and choosing something is another.
              const isValue =
                row.kind === 'condition' &&
                next.field === row.field &&
                next.operator === row.operator &&
                next.text !== row.text;
              const others = draft.rows.map((other) => (other.id === next.id ? next : other));
              change({ ...draft, rows: others }, isValue ? String(row.id) : undefined);
            }}
            onRemove={() => {
              change({ ...draft, rows: draft.rows.toSpliced(index, 1) });
              setFocus({ id: addId });
            }}
          />
        ))}
      </div>
      {(problem !== undefined || (isRefusedAt(editing, PATH) && !isWrong)) && (
        <p role="alert" className="text-sm text-destructive">
          {problem === undefined ? t('fault.field') : tCatalog(problem.key, problem.values)}
        </p>
      )}
      <Button
        id={addId}
        type="button"
        variant="outline"
        size="sm"
        className="self-start"
        onClick={() => {
          const { added, ...next } = addRow(draft);
          setDraft(next);
          setFocus({ id: controlId(rowIdOf(added), 'property') });
        }}
      >
        {t('aggregation.addCondition')}
      </Button>
    </Fields>
  );
}
