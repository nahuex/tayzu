/** The reads of the groups of scorecards (013 design D9). A write of a group refreshes them all. */
import { queryOptions, useQueries } from '@tanstack/react-query';
import { useState } from 'react';

import { useApiClient } from '../api/api-client-context.js';
import type { ApiClient } from '../api/client.js';
import { inTurns } from '../lib/in-turns.js';

import { ALL_SCORECARDS, summaryQuery } from './scorecard-queries.js';

type Groups = Pick<ApiClient, 'scorecardGroups'>;

export type GroupDetail = Awaited<ReturnType<ApiClient['scorecardGroups']['get']>>;

export function groupsQuery(apiClient: Groups) {
  return queryOptions({
    queryKey: [...ALL_SCORECARDS, 'groups'],
    queryFn: () => apiClient.scorecardGroups.list({}),
  });
}

export function groupQuery(apiClient: Groups, group: string) {
  return queryOptions({
    queryKey: [...ALL_SCORECARDS, 'group', { group }],
    queryFn: () => apiClient.scorecardGroups.get({ group }),
  });
}

/** The API has places for few searches at once, and other people need them too. */
const AT_ONCE = 2;

/** The numbers of each scorecard of a group, in the order of `members`. */
export function useGroupSummaries(members: GroupDetail['members']) {
  const apiClient = useApiClient();
  const [take] = useState(() => inTurns(AT_ONCE));
  return useQueries({
    queries: members.map(({ blueprint, scorecard }) => ({
      ...summaryQuery(apiClient, blueprint, scorecard),
      queryFn: () => take(() => apiClient.scorecards.summary({ blueprint, scorecard })),
    })),
  });
}
