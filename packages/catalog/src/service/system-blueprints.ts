/**
 * The `_user` and `_team` system blueprints (task 12.1; spec "User and Team
 * system blueprints"; design D9). They are created per tenant at bootstrap
 * through the regular blueprint service, as the `system` actor, which is the
 * only actor the reserved `_` prefix rule lets write them
 * (`domain/reserved.ts`). `identifier` and `title` are entity-level fields, so
 * they are not schema properties.
 */
import type { CerbosClient } from '@tayzu/authz';
import type { Pool } from 'pg';

import { isCatalogError } from '../domain/errors.js';
import { TEAM_BLUEPRINT_IDENTIFIER } from '../domain/identifiers.js';
import { TEAM_DESCRIPTION_MAX_LENGTH } from '../domain/team.js';
import { createBlueprintService, type CreateBlueprintInput } from './blueprints.js';

export interface BootstrapSystemBlueprintsOptions {
  readonly pool: Pool;
  readonly authz: CerbosClient;
}

const SYSTEM_BOOTSTRAP_ACTOR = { type: 'system', id: 'tenant-bootstrap' } as const;

/**
 * The `_user` blueprint: account kind and four-state status (043 design D1), and
 * the teams of the person (053 design D1).
 */
export const USER_BLUEPRINT: CreateBlueprintInput = {
  identifier: '_user',
  title: { en: 'User' },
  schema: {
    properties: {
      accountKind: {
        type: 'string',
        title: { en: 'Account kind' },
        enum: ['standard', 'service'],
        default: 'standard',
      },
      status: {
        type: 'string',
        title: { en: 'Status' },
        enum: ['Staged', 'Invited', 'Active', 'Disabled'],
        default: 'Staged',
      },
      portRole: { type: 'string', title: { en: 'Port role' }, enum: ['admin', 'member'] },
      contactEmail: { type: 'string', title: { en: 'Contact email' } },
      moderatedBlueprints: {
        type: 'array',
        title: { en: 'Moderated blueprints' },
        items: { type: 'string' },
        uniqueItems: true,
      },
    },
  },
  relations: {
    teams: {
      title: { en: 'Teams' },
      target: TEAM_BLUEPRINT_IDENTIFIER,
      many: true,
      required: false,
    },
  },
};

/** A fresh, deep copy of the full `_user` input, as `blueprints.update` takes it. */
export function buildUserBlueprintInput(): CreateBlueprintInput {
  return structuredClone(USER_BLUEPRINT);
}

const TEAM_BLUEPRINT: CreateBlueprintInput = {
  identifier: TEAM_BLUEPRINT_IDENTIFIER,
  title: { en: 'Team' },
  schema: {
    properties: {
      description: {
        type: 'string',
        title: { en: 'Description' },
        maxLength: TEAM_DESCRIPTION_MAX_LENGTH,
      },
    },
  },
};

/** A fresh, deep copy of the full `_team` input, as `blueprints.update` takes it. */
export function buildTeamBlueprintInput(): CreateBlueprintInput {
  return structuredClone(TEAM_BLUEPRINT);
}

/**
 * Creates `_team` and `_user` in `tenantId` as the `system` actor, in that order
 * because `_user` has a relation to `_team`. Idempotent: a blueprint that already
 * exists is left untouched.
 */
export async function bootstrapSystemBlueprints(
  { pool, authz }: BootstrapSystemBlueprintsOptions,
  tenantId: string,
): Promise<void> {
  const blueprints = createBlueprintService({ pool, authz });
  const context = {
    tenantId,
    actor: SYSTEM_BOOTSTRAP_ACTOR,
    principal: { roles: ['admin'] },
  };

  for (const definition of [TEAM_BLUEPRINT, USER_BLUEPRINT]) {
    try {
      await blueprints.create(context, definition);
    } catch (error) {
      if (!isCatalogError(error) || error.code !== 'CATALOG_ALREADY_EXISTS') throw error;
    }
  }
}
