/** The filter panel of the table, and what applying or removing a filter does to the link. */
import type { Filter } from '@tayzu/catalog/filter';
import { useRef, useState, type RefObject } from 'react';

import { filterHash } from '../app/filter-hash.js';

import type { FilterMessage } from './filter-draft.js';
import { isSameFilter, type ShownFilter } from './resolve-columns.js';
import type { TableUrl } from './table-url.js';

export interface TableFilter {
  readonly isOpen: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  /** Why the link cannot take `filter`. */
  readonly refuse: (filter: Filter | undefined) => FilterMessage | undefined;
  readonly apply: (filter: Filter | undefined) => void;
  readonly drop: () => void;
}

export function useTableFilter(
  /** The filter of the active view. */
  stored: ShownFilter | undefined,
  go: TableUrl['go'],
): TableFilter {
  const [isOpen, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  /** Nothing for the view's own filter, which can be longer than a link takes. */
  const hashOf = (filter: Filter | undefined): string | undefined =>
    isSameFilter(filter && { state: 'filter', filter }, stored) ? '' : filterHash(filter);

  const apply = (filter: Filter | undefined): void => {
    const hash = hashOf(filter);
    if (hash !== undefined) void go({}, { hash });
  };

  return {
    isOpen,
    setOpen,
    triggerRef,
    refuse: (filter) =>
      hashOf(filter) === undefined ? { key: 'table.filter.refused.tooLong' } : undefined,
    apply,
    drop: () => {
      apply(undefined);
      // The pressed button goes away with the alert.
      triggerRef.current?.focus();
    },
  };
}
