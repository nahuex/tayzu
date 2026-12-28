/** What the operations ask Cerbos about a scorecard (012 design D6). */
import { RESOURCE_KINDS } from '@tayzu/authz';

import type { AuthorizationDeclaration } from './pipeline.js';

/** The resource id of a check that is about no stored scorecard. */
const NO_SCORECARD_ID = '_';

export function scorecardCheck(
  action: 'list' | 'view' | 'create' | 'update' | 'delete',
  blueprintId?: string,
  identifier: string = NO_SCORECARD_ID,
): AuthorizationDeclaration {
  return {
    kind: RESOURCE_KINDS.scorecard,
    action,
    resourceId: identifier,
    attributes: blueprintId === undefined ? {} : { blueprintId },
  };
}
