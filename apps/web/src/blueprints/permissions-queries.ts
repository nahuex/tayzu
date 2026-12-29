/** The reads of the tab of the permissions (014 design D6). */
import { queryOptions } from '@tanstack/react-query';

import type { ApiClient } from '../api/client.js';
import { useEntityPage } from '../catalog/table-entities.js';
import { namedFilter } from '../settings/team-queries.js';
import type { WorkflowSummary } from '../workflows/workflow-queries.js';

export type SavedPermissions = Awaited<ReturnType<ApiClient['blueprintPermissions']['get']>>;
export type Explained = Awaited<ReturnType<ApiClient['blueprintPermissions']['explain']>>;

export function permissionsQuery(
  apiClient: Pick<ApiClient, 'blueprintPermissions'>,
  blueprint: string,
) {
  return queryOptions({
    queryKey: ['blueprint-permissions', { blueprint }],
    queryFn: () => apiClient.blueprintPermissions.get({ blueprint }),
  });
}

/** An organization can have 100 workflows. */
const MAX_PAGES = 10;

/** The workflows that write entities of `blueprint`. */
export function writersQuery(apiClient: Pick<ApiClient, 'workflows'>, blueprint: string) {
  return queryOptions({
    queryKey: ['workflows', 'writers', { blueprint }],
    queryFn: async () => {
      const writers: Pick<WorkflowSummary, 'identifier' | 'title'>[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const read = await apiClient.workflows.list(cursor === undefined ? {} : { cursor });
        writers.push(
          ...read.items.filter(({ management }) => management?.writesTo.includes(blueprint)),
        );
        ({ cursor } = read);
        if (cursor === undefined) break;
      }
      return writers;
    },
  });
}

/** The most that are offered at once. */
const OFFERED = 20;

/** A list has people who can still sign in; a service account cannot be named in one. */
const PEOPLE_TO_LIST = [
  { property: 'status', operator: '!=', value: 'Disabled' },
  { property: 'accountKind', operator: '!=', value: 'service' },
];

/** Those of `blueprint` whose title or identifier has `text`. */
export function useEntitiesToChoose(input: {
  readonly blueprint: string;
  readonly text: string;
  readonly enabled: boolean;
  readonly onlyForLists: boolean;
}) {
  const named = namedFilter(input.text);
  const rules = [
    ...(named === undefined ? [] : [named]),
    ...(input.onlyForLists ? PEOPLE_TO_LIST : []),
  ];
  return useEntityPage({
    blueprint: input.blueprint,
    paging: {
      sort: 'title',
      order: 'asc',
      pageSize: OFFERED,
      ...(rules.length > 0 && {
        filter: { state: 'filter', filter: { combinator: 'and', rules } },
      }),
    },
    cursor: undefined,
    enabled: input.enabled,
  });
}
