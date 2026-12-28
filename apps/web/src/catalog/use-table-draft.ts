/**
 * The unsaved changes of the table (047 design D8): the columns changed in the panel, kept
 * in memory, and the sort, page size and filter of the URL that differ from what is stored.
 *
 * The first change keeps the layout and the view it started from. Until the changes are
 * saved, discarded or undone, a newer version that a background read brings is not shown,
 * and a save sends the version that was kept, so the server can refuse it.
 */
import { useState } from 'react';

import {
  isSameFilter,
  resolveColumns,
  type LayoutAnswer,
  type ResolvedColumn,
  type ResolvedTable,
  type SavedView,
} from './resolve-columns.js';

type ColumnSource = Parameters<typeof resolveColumns>[0];

/** The stored documents that the table shows. */
export interface TableBase {
  readonly layout: LayoutAnswer | undefined;
  /** The active view. */
  readonly view: SavedView | undefined;
}

interface Draft {
  /** The `view` of the URL that was open. Another one forgets the changes. */
  readonly viewParam: string | undefined;
  readonly base: TableBase;
  /** Absent when only what is in the URL changed. */
  readonly columns: readonly ResolvedColumn[] | undefined;
}

export interface TableDraft {
  readonly base: TableBase;
  /** What the table shows, or `undefined` until the blueprint is known. */
  readonly table: ResolvedTable | undefined;
  readonly hasChanges: boolean;
  readonly setColumns: (columns: readonly ResolvedColumn[]) => void;
  readonly discard: () => void;
  /**
   * For a write that starts now: call the result with the new stored documents. The
   * changes that were sent are over, and the ones made meanwhile go on from the new version.
   */
  readonly startSave: () => (stored: Partial<TableBase>) => void;
  /** Another part of the view was saved (its name): the changes go on from its version. */
  readonly rebase: (stored: Partial<TableBase>) => void;
}

function isSameTable(a: ResolvedTable, b: ResolvedTable, isView: boolean): boolean {
  return (
    a.sort === b.sort &&
    a.order === b.order &&
    (!isView || (a.pageSize === b.pageSize && isSameFilter(a.filter, b.filter))) &&
    a.columns.length === b.columns.length &&
    a.columns.every(({ id, hidden }, index) => {
      const other = b.columns[index];
      return id === other?.id && hidden === other.hidden;
    })
  );
}

function rebased(draft: Draft, stored: Partial<TableBase>): Draft {
  return { ...draft, base: { ...draft.base, ...stored } };
}

export function useTableDraft(input: {
  readonly blueprint: ColumnSource['blueprint'] | undefined;
  readonly scorecards: ColumnSource['scorecards'];
  readonly stored: TableBase;
  /** Whether `stored` is being read again, so what it holds may be old. */
  readonly isReading: boolean;
  readonly viewParam: string | undefined;
  readonly search: ColumnSource['search'];
}): TableDraft {
  const { blueprint, scorecards, stored, isReading, viewParam, search } = input;
  const [kept, setDraft] = useState<Draft>();
  const draft = kept?.viewParam === viewParam ? kept : undefined;
  const base = draft?.base ?? stored;

  let table: ResolvedTable | undefined;
  let hasChanges = false;
  if (blueprint !== undefined) {
    table = resolveColumns({ blueprint, scorecards, ...base, search, unsaved: draft?.columns });
    // A layout has no page size and no filter, so those of the URL are changes of a view only.
    hasChanges = !isSameTable(
      table,
      resolveColumns({ blueprint, scorecards, ...base, search: {} }),
      base.view !== undefined,
    );
  }

  // State set while rendering, as React allows, so that no stale draft is ever shown.
  if (kept !== undefined && (draft === undefined || (table !== undefined && !hasChanges))) {
    setDraft(undefined);
  } else if (kept === undefined && hasChanges && !isReading) {
    setDraft({ viewParam, base, columns: undefined });
  }

  return {
    base,
    table,
    hasChanges,
    setColumns: (columns) => {
      setDraft({ viewParam, base, columns });
    },
    discard: () => {
      setDraft(undefined);
    },
    startSave: () => (next) => {
      setDraft((current) => {
        if (current === draft) return undefined;
        // Changed while the save was under way, unless another view was opened meanwhile.
        return current !== undefined && current.viewParam === viewParam
          ? rebased(current, next)
          : current;
      });
    },
    rebase: (next) => {
      setDraft((current) => current && rebased(current, next));
    },
  };
}
