/**
 * The services of 047-catalog-ui-customization, of 053-teams-and-membership, of 012-scorecards-core
 * and of 013 (its groups), as `createCatalogRouter` takes them next to `blueprints` and `entities`.
 */
import type { CerbosClient } from '@tayzu/authz';
import type { Pool } from 'pg';

import { createAppearanceService } from '../appearance.js';
import { createBlueprintPermissionsService } from '../blueprint-permissions.js';
import type { ReadCaller } from '../blueprint-permissions-explain.js';
import { createLayoutService } from '../layouts.js';
import { createRuleDeadlineService } from '../rule-deadline-reads.js';
import { createRuleExceptionService } from '../rule-exceptions.js';
import { createSavedViewService } from '../saved-views.js';
import { createScorecardGroupService } from '../scorecard-groups.js';
import { createScorecardService } from '../scorecards.js';
import { createTeamService } from '../teams.js';

export function customizationServices(options: {
  readonly pool: Pool;
  readonly authz: CerbosClient;
  /** Without it, nobody is of the organization. */
  readonly readCaller?: ReadCaller;
}) {
  return {
    blueprintPermissions: createBlueprintPermissionsService({
      readCaller: () => Promise.resolve(undefined),
      ...options,
    }),
    layouts: createLayoutService(options),
    views: createSavedViewService(options),
    appearance: createAppearanceService(options),
    teams: createTeamService(options),
    scorecards: createScorecardService(options),
    ruleDeadlines: createRuleDeadlineService(options),
    ruleExceptions: createRuleExceptionService(options),
    scorecardGroups: createScorecardGroupService(options),
  };
}
