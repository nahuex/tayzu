/**
 * Teams and their members (053 design D2 to D5). A team is an entity of `_team`, and a
 * membership is the relation `teams` of the person's `_user` entity.
 *
 * Each operation is authorized on the kind `team` with the caller's own principal. Then
 * it writes through the entity service as the `system` actor, the only one that may write
 * those blueprints, on behalf of the caller. It holds no connection in between.
 */
import { trace } from '@opentelemetry/api';
import { SeverityNumber, type LogAttributes } from '@opentelemetry/api-logs';
import { RESOURCE_KINDS, type CerbosClient } from '@tayzu/authz';
import { withTenantTransaction } from '@tayzu/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import type { CatalogContext } from '../domain/context.js';
import { limitExceeded } from '../domain/customization-document.js';
import { CatalogError, isCatalogError } from '../domain/errors.js';
import {
  ENTITY_IDENTIFIER_PATTERN,
  TEAM_BLUEPRINT_IDENTIFIER,
  guardIdentifier,
} from '../domain/identifiers.js';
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
import { countEntityRows } from '../persistence/entities-repository.js';
import { logger } from '../telemetry/instruments.js';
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

const TEAM_IDENTIFIER_ATTRIBUTE = 'tayzu.catalog.team.identifier';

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

function isVersionConflict(error: unknown): boolean {
  return isCatalogError(error) && error.code === 'CATALOG_VERSION_CONFLICT';
}

/**
 * Whether the write was based on something that changed since it was read. A reference
 * violation is one: a team of the list existed then, and was deleted. The next try
 * reads again, and answers `CATALOG_NOT_FOUND` if it is the team of the input.
 */
function isStaleWrite(error: unknown): boolean {
  return (
    isVersionConflict(error) ||
    (isCatalogError(error) && error.code === 'CATALOG_REFERENCE_VIOLATION')
  );
}

/**
 * Runs `attempt` again while it fails with what `isRetried` accepts, `MAX_ATTEMPTS` times
 * in total. Then the last error is the answer. A deadlock arrives as a version conflict
 * (`deadlockIsConflict`), so one that is tried again is not logged as an internal error.
 */
async function withRetries<Result>(
  isRetried: (error: unknown) => boolean,
  attempt: () => Promise<Result>,
): Promise<Result> {
  for (let tries = 1; ; tries += 1) {
    try {
      return await attempt();
    } catch (error) {
      if (tries >= MAX_ATTEMPTS || !isRetried(error)) throw error;
    }
  }
}

/**
 * A change of who has access (Observability contract). The actor is the person who asked,
 * not the system. Call it only after the commit of a write that changed something.
 */
function emitAccessEvent(
  eventName: 'catalog.security.team_membership_changed' | 'catalog.security.team_deleted',
  { tenantId, actor }: CatalogContext,
  team: string,
  attributes: LogAttributes,
): void {
  logger.emit({
    eventName,
    severityNumber: SeverityNumber.WARN,
    attributes: {
      'tayzu.tenant.id': tenantId,
      'tayzu.actor.type': actor.type,
      'tayzu.actor.id': actor.id,
      [TEAM_IDENTIFIER_ATTRIBUTE]: team,
      ...attributes,
    },
  });
}

export function createTeamService({
  pool,
  authz,
  limits = defaultCatalogLimits,
}: CreateTeamServiceOptions): TeamService {
  const entities = createInternalEntityService({ pool, authz, limits }, { upsertMustExist: true });
  /** For the writes that are tried again. */
  const retriedEntities = createInternalEntityService(
    { pool, authz, limits },
    { upsertMustExist: true, deadlockIsConflict: true },
  );

  /** One operation on the team that the field `teamField` of the input names. */
  function defineTeamOperation<Input, Output>({
    name,
    action,
    teamField = 'team',
    parse,
    run,
  }: {
    readonly name: string;
    readonly action: 'create' | 'update' | 'delete' | 'updateMembers';
    readonly teamField?: 'team' | 'identifier';
    readonly parse: (input: unknown, limits: CatalogLimits) => Input;
    readonly run: (ctx: CatalogContext, input: Input) => Promise<Output>;
  }) {
    return defineCatalogOperation<Input, Output>({
      name,
      pool,
      authz,
      validateInput: (input) => {
        // Before the parser, so that the span of a refused input has it too.
        const team = guardIdentifier(inputString(input, teamField), ENTITY_IDENTIFIER_PATTERN);
        trace.getActiveSpan()?.setAttribute(TEAM_IDENTIFIER_ATTRIBUTE, team);
        parse(input, limits);
      },
      authorization: ({ input }) => ({
        kind: RESOURCE_KINDS.team,
        action,
        resourceId: inputString(input, teamField),
      }),
      // Already checked by `validateInput`; parsed again for its values.
      compose: ({ ctx, input }) => run(ctx, parse(input, limits)),
    });
  }

  const create = defineTeamOperation<CreateTeamInput, EntityOutput>({
    name: 'team.create',
    action: 'create',
    teamField: 'identifier',
    parse: parseCreateTeamInput,
    run: async (ctx, { identifier, title, description }) => {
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

  const update = defineTeamOperation<UpdateTeamInput, EntityOutput>({
    name: 'team.update',
    action: 'update',
    parse: parseUpdateTeamInput,
    run: async (ctx, { team, title, description, expectedVersion }) => {
      const { entity } = await entities.upsert(systemContext(ctx), {
        blueprint: TEAM_BLUEPRINT_IDENTIFIER,
        identifier: team,
        title,
        mode: 'merge',
        // `null` removes the stored one.
        spec: { properties: { description: description ?? null } },
        expectedVersion,
      });
      return entity;
    },
  });

  /** The internal id of the person whose teams it changed, or `undefined` for no change. */
  async function tryChangeTeams(
    system: CatalogContext,
    { team, user }: TeamMemberInput,
    nextTeams: NextTeams,
  ): Promise<string | undefined> {
    await retriedEntities.get(system, { blueprint: TEAM_BLUEPRINT_IDENTIFIER, identifier: team });
    const person = await retriedEntities.get(system, {
      blueprint: USER_BLUEPRINT_IDENTIFIER,
      identifier: user,
    });
    const current = teamsOf(person);
    const teams = nextTeams(current, team, person);
    if (teams === current) return undefined;
    const { entityId } = await retriedEntities.upsert(system, {
      blueprint: USER_BLUEPRINT_IDENTIFIER,
      identifier: user,
      title: person.title,
      icon: person.icon,
      mode: 'merge',
      spec: { relations: { teams } },
      expectedVersion: person.version,
    });
    return entityId;
  }

  function defineMembershipChange(name: string, change: 'added' | 'removed', nextTeams: NextTeams) {
    return defineTeamOperation<TeamMemberInput, TeamMembershipOutput>({
      name,
      action: 'updateMembers',
      parse: parseTeamMemberInput,
      run: async (ctx, member) => {
        const system = systemContext(ctx);
        const entityId = await withRetries(isStaleWrite, () =>
          tryChangeTeams(system, member, nextTeams),
        );
        if (entityId === undefined) return { changed: false };
        emitAccessEvent('catalog.security.team_membership_changed', ctx, member.team, {
          'tayzu.catalog.team.change': change,
          'tayzu.catalog.entity.id': entityId,
        });
        return { changed: true };
      },
    });
  }

  const addMember = defineMembershipChange('team.member.add', 'added', (teams, team, person) => {
    assertCanBeMember(person);
    if (teams.includes(team)) return teams;
    if (teams.length >= limits.team.teamsPerUser) {
      limitExceeded('team.teamsPerUser', 'The person is in too many teams');
    }
    return [...teams, team];
  });

  const removeMember = defineMembershipChange('team.member.remove', 'removed', (teams, team) =>
    teams.includes(team) ? teams.filter((name) => name !== team) : teams,
  );

  const deleteTeam = defineTeamOperation<DeleteTeamInput, DeleteTeamOutput>({
    name: 'team.delete',
    action: 'delete',
    parse: parseDeleteTeamInput,
    run: async (ctx, { team }) => {
      // One for each call, because a refusal depends on who asks.
      const deleting = createInternalEntityService(
        { pool, authz, limits },
        { deletion: { detaches: MEMBERSHIP, refusalReader: ctx }, deadlockIsConflict: true },
      );
      // Not a reference violation: here it is the refusal of D5.
      const { detached } = await withRetries(isVersionConflict, () =>
        deleting.delete(systemContext(ctx), {
          blueprint: TEAM_BLUEPRINT_IDENTIFIER,
          identifier: team,
        }),
      );
      emitAccessEvent('catalog.security.team_deleted', ctx, team, {
        'tayzu.catalog.team.members_removed': detached,
      });
      return { membersRemoved: detached };
    },
  });

  return { create, update, addMember, removeMember, delete: deleteTeam };
}
