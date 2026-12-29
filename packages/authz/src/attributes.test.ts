import { describe, expect, it } from 'vitest';

import { CERBOS_RESOURCE_ATTRIBUTE_KEYS } from './attributes.js';

describe('CERBOS_RESOURCE_ATTRIBUTE_KEYS', () => {
  /** `055-workflow-approvals-and-composition` tasks 4.3 and 6.1 (design D2, D5). */
  it('is the closed set, with those of the answers and of the policy of a launch', () => {
    expect([...CERBOS_RESOURCE_ATTRIBUTE_KEYS].sort()).toEqual(
      [
        'tenantId',
        'blueprintId',
        'createdBy',
        'locked',
        'ownerTeam',
        'accountKind',
        'memberRole',
        'portRole',
        'moderatedBlueprints',
        'visibility',
        'viewOwnerId',
        'executeRoles',
        'executeTeams',
        'namedUser',
        'launchedByCaller',
        'policyMatched',
        'respondRoles',
        'respondTeams',
        'causedByCaller',
        'responderType',
        'isAsker',
        'deciderType',
        // 014 design D3.
        'isListed',
        'permittedRoles',
        'permittedTeams',
        'permitsOwner',
      ].sort(),
    );
  });
});
