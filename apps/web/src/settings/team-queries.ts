/**
 * The reads of the teams pages, and what a write does to the cache (053 design D2 and D7).
 * Teams and people are entities, so there is no read of their own: the list of `_team`, and
 * the search of `_user`, whose filter goes in the body, because it can hold an email.
 */
import { queryOptions, useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';

import type { ApiClient } from '../api/client.js';
import { toApiError } from '../api/errors.js';
import { isCursorRefusal } from '../catalog/paging.js';
import { useEntityPage, type Entity } from '../catalog/table-entities.js';

const TEAM_BLUEPRINT = '_team';
const USER_BLUEPRINT = '_user';

const PAGE_SIZE = 50;

/** The most people that "Add person" offers at once. */
const OFFERED_PEOPLE = 20;

type Rule = Readonly<Record<string, unknown>>;

const all = (rules: readonly Rule[]) => ({ combinator: 'and', rules });

/** The entities whose title or identifier has `text`. `undefined` without a text. */
export function namedFilter(text: string): Rule | undefined {
  const value = text.trim();
  if (value === '') return undefined;
  const rules = ['$title', '$identifier'].map((property) => ({
    property,
    operator: 'contains',
    value,
  }));
  return { combinator: 'or', rules };
}

export function teamQuery(apiClient: Pick<ApiClient, 'entities'>, team: string) {
  return queryOptions({
    queryKey: ['entities', 'get', { blueprint: TEAM_BLUEPRINT, entity: team }],
    queryFn: () => apiClient.entities.get({ blueprint: TEAM_BLUEPRINT, entity: team }),
  });
}

export interface PagedEntities {
  readonly items: readonly Entity[] | undefined;
  /** `null` when the page was read. */
  readonly error: unknown;
  /** Absent on the first page. */
  readonly goBack: (() => void) | undefined;
  /** Absent on the last page. */
  readonly goNext: (() => void) | undefined;
}

/** One page of entities by title. The cursors that were followed are kept in memory. */
function usePagedEntities(blueprint: string, filter?: object): PagedEntities {
  const [cursors, setCursors] = useState<readonly string[]>([]);
  const cursor = cursors.at(-1);
  const { data, error } = useEntityPage({
    blueprint,
    paging: {
      sort: 'title',
      order: 'asc',
      pageSize: PAGE_SIZE,
      ...(filter !== undefined && { filter: { state: 'filter', filter } }),
    },
    cursor,
    enabled: true,
  });
  const goBack = (): void => {
    setCursors(cursors.slice(0, -1));
  };

  // State set while rendering, as React allows: this page is rendered again at once.
  if (cursor !== undefined) {
    if (error !== null && isCursorRefusal(toApiError(error))) setCursors([]);
    // The last one of the page was removed.
    else if (data?.items.length === 0) goBack();
  }

  const next = data?.cursor;
  return {
    items: data?.items,
    error,
    goBack: cursor === undefined ? undefined : goBack,
    goNext:
      next === undefined
        ? undefined
        : () => {
            setCursors([...cursors, next]);
          },
  };
}

export function useTeams(): PagedEntities {
  return usePagedEntities(TEAM_BLUEPRINT);
}

export function useMembers(team: string): PagedEntities {
  return usePagedEntities(USER_BLUEPRINT, all([{ relation: 'teams', operator: '=', value: team }]));
}

/**
 * The people whose name or email has `text` and who can be added to `team`. The filter leaves
 * out the others, so that nobody is lost between pages.
 */
export function usePeopleToAdd(team: string, text: string, enabled: boolean) {
  const named = namedFilter(text);
  const filter = all([
    ...(named === undefined ? [] : [named]),
    { relation: 'teams', operator: '!=', value: team },
    { property: 'status', operator: '!=', value: 'Disabled' },
    { property: 'accountKind', operator: '!=', value: 'service' },
  ]);
  return useEntityPage({
    blueprint: USER_BLUEPRINT,
    paging: {
      sort: 'title',
      order: 'asc',
      pageSize: OFFERED_PEOPLE,
      filter: { state: 'filter', filter },
    },
    cursor: undefined,
    enabled,
  });
}

/**
 * Drops what the cache has of entities and searches, and reads again the lists on the page.
 * Teams decide what a person can see, so after a change of the caller's own teams nothing
 * that was read before may show, not even while it is read again. It does so after every
 * change of members and every deletion, without guessing whether the caller is concerned.
 */
export function useDropEntityReads(): () => Promise<void> {
  const queryClient = useQueryClient();
  return useCallback(async () => {
    for (const queryKey of [['entities'], ['search']]) {
      queryClient.removeQueries({ queryKey, type: 'inactive' });
    }
    await queryClient.invalidateQueries({ queryKey: ['entities', 'list'] });
  }, [queryClient]);
}
