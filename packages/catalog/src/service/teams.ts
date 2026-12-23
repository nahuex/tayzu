/**
 * Teams and their members (053 design D2 to D5). A team is an entity of `_team`, and a
 * membership is the relation `teams` of the person's `_user` entity.
 *
 * Each operation is authorized on the kind `team` with the caller's own principal. Then
 * it writes through the entity service as the `system` actor, the only one that may write
 * those blueprints, on behalf of the caller. It holds no connection in between.
 */
import { RESOURCE_KINDS, type CerbosClient } from '@tayzu/authz';
import { withTenantTransaction } from '@tayzu/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import type { CatalogContext } from '../domain/context.js';
import { limitExceeded } from '../domain/customization-document.js';
import { CatalogError, isCatalogError } from '../domain/errors.js';
import { TEAM_BLUEPRINT_IDENTIFIER } from '../domain/identifiers.js';
import { defaultCatalogLimits, type CatalogLimits } from '../domain/limits.js';
import {
  parseCreateTeamInput,
  parseDeleteTeamInput,
  parseTeamMemberInput,
  parseUpdateTeamInput,
  type CreateTeamInput,
  type DeleteTeamInput,
  type TeamMemberInput,
  type UpdateTeamInput,
} from '../domain/team.js';
import { DEADLOCK_DETECTED_SQLSTATE, pgErrorInfo } from '../persistence/db-errors.js';
import { countEntityRows } from '../persistence/entities-repository.js';
import { createInternalEntityService, type EntityOutput } from './entities.js';
import { defineCatalogOperation, inputString } from './pipeline.js';

export interface CreateTeamServiceOptions {
  readonly pool: Pool;
  readonly authz: CerbosClient;
  readonly limits?: CatalogLimits;
}

export interface TeamMembershipOutput {
  /** `false` when the person was already in the team, or already out of it. */
  readonly changed: boolean;
}

export interface DeleteTeamOutput {
  /** How many people were in the team. */
  readonly membersRemoved: number;
}

export interface TeamService {
  readonly create: (rawContext: unknown, input: CreateTeamInput) => Promise<EntityOutput>;
  readonly update: (rawContext: unknown, input: UpdateTeamInput) => Promise<EntityOutput>;
  readonly addMember: (
    rawContext: unknown,
    input: TeamMemberInput,
  ) => Promise<TeamMembershipOutput>;
  readonly removeMember: (
    rawContext: unknown,
    input: TeamMemberInput,
  ) => Promise<TeamMembershipOutput>;
  readonly delete: (rawContext: unknown, input: DeleteTeamInput) => Promise<DeleteTeamOutput>;
}

const USER_BLUEPRINT_IDENTIFIER = '_user';

/** The relation that is a membership: the only one a deletion detaches (D5). */
const MEMBERSHIP = { blueprint: USER_BLUEPRINT_IDENTIFIER, relation: 'teams' } as const;

const SYSTEM_TEAMS_ACTOR = { type: 'system', id: 'teams' } as const;

/** D4, D5: how many times a change of one person's teams, or a deletion, is tried. */
const MAX_ATTEMPTS = 3;

/** The context of a write the caller was authorized to ask for. */
function systemContext({ tenantId, actor }: CatalogContext): CatalogContext {
  return {
    tenantId,
    actor: { ...SYSTEM_TEAMS_ACTOR, onBehalfOf: { type: actor.type, id: actor.id } },
    principal: { roles: ['admin'] },
  };
}

function teamsOf(person: EntityOutput): readonly string[] {
  const teams = person.spec.relations[MEMBERSHIP.relation] ?? [];
  return typeof teams === 'string' ? [teams] : teams;
}

/** D3: refused even if they are in the team, so that a success is a membership that works. */
function assertCanBeMember({ spec: { properties } }: EntityOutput): void {
  if (properties['accountKind'] === 'service' || properties['status'] === 'Disabled') {
    const message = 'A service account or a disabled person cannot be in a team';
    throw new CatalogError('CATALOG_VALIDATION_FAILED', message, {
      issues: [{ path: '/user', message }],
    });
  }
}

/** The teams a person should have. It returns the list it got when there is nothing to change. */
type NextTeams = (
  teams: readonly string[],
  team: string,
  person: EntityOutput,
) => readonly string[];

function isDeadlock(error: unknown): boolean {
  return pgErrorInfo(error).code === DEADLOCK_DETECTED_SQLSTATE;
}

/**
 * Whether the write was based on something that changed since it was read. A reference
 * violation is one: a team of the list existed then, and was deleted. The next try
 * reads again, and answers `CATALOG_NOT_FOUND` if it is the team of the input.
 */
function isStaleWrite(error: unknown): boolean {
  return isCatalogError(error)
    ? error.code === 'CATALOG_VERSION_CONFLICT' || error.code === 'CATALOG_REFERENCE_VIOLATION'
    : isDeadlock(error);
}

/**
 * Runs `attempt` again while it fails with what `isRetried` accepts, `MAX_ATTEMPTS` times
 * in total. Then the last error is the answer, and a deadlock is a version conflict.
 */
async function withRetries<Result>(
  isRetried: (error: unknown) => boolean,
  attempt: () => Promise<Result>,
): Promise<Result> {
  for (let tries = 1; ; tries += 1) {
    try {
      return await attempt();
    } catch (error) {
      if (!isRetried(error)) throw error;
      if (tries < MAX_ATTEMPTS) continue;
      if (!isDeadlock(error)) throw error;
      throw new CatalogError('CATALOG_VERSION_CONFLICT', 'Entity was updated by someone else');
    }
  }
}

export function createTeamService({
  pool,
  authz,
  limits = defaultCatalogLimits,
}: CreateTeamServiceOptions): TeamService {
  const entities = createInternalEntityService({ pool, authz, limits }, { upsertMustExist: true });

  const create = defineCatalogOperation<CreateTeamInput, EntityOutput>({
    name: 'team.create',
    pool,
    authz,
    validateInput: (input) => {
      parseCreateTeamInput(input, limits);
    },
    authorization: ({ input }) => ({
      kind: RESOURCE_KINDS.team,
      action: 'create',
      resourceId: inputString(input, 'identifier'),
    }),
    compose: async ({ ctx, input }) => {
      const { identifier, title, description } = parseCreateTeamInput(input, limits);
      const count = await withTenantTransaction(pool, ctx, (client) =>
        countEntityRows(drizzle(client), ctx.tenantId, TEAM_BLUEPRINT_IDENTIFIER),
      );
      if (count >= limits.team.teamsPerTenant) {
        limitExceeded('team.teamsPerTenant', 'The organization has too many teams');
      }
      return entities.create(systemContext(ctx), {
        blueprint: TEAM_BLUEPRINT_IDENTIFIER,
        identifier,
        title,
        spec: { properties: { ...(description !== undefined && { description }) } },
      });
    },
  });

  const update = defineCatalogOperation<UpdateTeamInput, EntityOutput>({
    name: 'team.update',
    pool,
    authz,
    validateInput: (input) => {
      parseUpdateTeamInput(input, limits);
    },
    authorization: ({ input }) => ({
      kind: RESOURCE_KINDS.team,
      action: 'update',
      resourceId: inputString(input, 'team'),
    }),
    compose: ({ ctx, input }) => {
      const { team, title, description, expectedVersion } = parseUpdateTeamInput(input, limits);
      return entities.upsert(systemContext(ctx), {
        blueprint: TEAM_BLUEPRINT_IDENTIFIER,
        identifier: team,
        title,
        mode: 'merge',
        // `null` removes the stored one.
        spec: { properties: { description: description ?? null } },
        expectedVersion,
      });
    },
  });

  async function tryChangeTeams(
    system: CatalogContext,
    { team, user }: TeamMemberInput,
    nextTeams: NextTeams,
  ): Promise<TeamMembershipOutput> {
    await entities.get(system, { blueprint: TEAM_BLUEPRINT_IDENTIFIER, identifier: team });
    const person = await entities.get(system, {
      blueprint: USER_BLUEPRINT_IDENTIFIER,
      identifier: user,
    });
    const current = teamsOf(person);
    const teams = nextTeams(current, team, person);
    if (teams === current) return { changed: false };
    await entities.upsert(system, {
      blueprint: USER_BLUEPRINT_IDENTIFIER,
      identifier: user,
      title: person.title,
      icon: person.icon,
      mode: 'merge',
      spec: { relations: { teams } },
      expectedVersion: person.version,
    });
    return { changed: true };
  }

  function defineMembershipChange(name: string, nextTeams: NextTeams) {
    return defineCatalogOperation<TeamMemberInput, TeamMembershipOutput>({
      name,
      pool,
      authz,
      validateInput: (input) => {
        parseTeamMemberInput(input, limits);
      },
      authorization: ({ input }) => ({
        kind: RESOURCE_KINDS.team,
        action: 'updateMembers',
        resourceId: inputString(input, 'team'),
      }),
      compose: ({ ctx, input }) => {
        const member = parseTeamMemberInput(input, limits);
        const system = systemContext(ctx);
        return withRetries(isStaleWrite, () => tryChangeTeams(system, member, nextTeams));
      },
    });
  }

  const addMember = defineMembershipChange('team.member.add', (teams, team, person) => {
    assertCanBeMember(person);
    if (teams.includes(team)) return teams;
    if (teams.length >= limits.team.teamsPerUser) {
      limitExceeded('team.teamsPerUser', 'The person is in too many teams');
    }
    return [...teams, team];
  });

  const removeMember = defineMembershipChange('team.member.remove', (teams, team) =>
    teams.includes(team) ? teams.filter((name) => name !== team) : teams,
  );

  const deleteTeam = defineCatalogOperation<DeleteTeamInput, DeleteTeamOutput>({
    name: 'team.delete',
    pool,
    authz,
    validateInput: (input) => {
      parseDeleteTeamInput(input, limits);
    },
    authorization: ({ input }) => ({
      kind: RESOURCE_KINDS.team,
      action: 'delete',
      resourceId: inputString(input, 'team'),
    }),
    compose: async ({ ctx, input }) => {
      const { team } = parseDeleteTeamInput(input, limits);
      // One for each call, because a refusal depends on who asks.
      const deleting = createInternalEntityService(
        { pool, authz, limits },
        { deletion: { detaches: MEMBERSHIP, refusalReader: ctx } },
      );
      // Only a deadlock: here a reference violation is the refusal of D5.
      const { detached } = await withRetries(isDeadlock, () =>
        deleting.delete(systemContext(ctx), {
          blueprint: TEAM_BLUEPRINT_IDENTIFIER,
          identifier: team,
        }),
      );
      return { membersRemoved: detached };
    },
  });

  return { create, update, addMember, removeMember, delete: deleteTeam };
}
