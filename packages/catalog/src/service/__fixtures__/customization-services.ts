/**
 * The services of 047-catalog-ui-customization and of 053-teams-and-membership, as
 * `createCatalogRouter` takes them next to `blueprints` and `entities`.
 */
import type { CerbosClient } from '@tayzu/authz';
import type { Pool } from 'pg';

import { createAppearanceService } from '../appearance.js';
import { createLayoutService } from '../layouts.js';
import { createSavedViewService } from '../saved-views.js';
import { createTeamService } from '../teams.js';

export function customizationServices(options: {
  readonly pool: Pool;
  readonly authz: CerbosClient;
}) {
  return {
    layouts: createLayoutService(options),
    views: createSavedViewService(options),
    appearance: createAppearanceService(options),
    teams: createTeamService(options),
  };
}
