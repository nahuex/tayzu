/**
 * What somebody could do with the entities of a blueprint, and why (014 design D4). Cerbos decides it
 * as in a real write, and the rule of the policy that decided is the reason: nothing here repeats one.
 */
import { randomUUID } from 'node:crypto';

import { SeverityNumber } from '@opentelemetry/api-logs';
import { type CerbosClient, MAX_RESOURCES_PER_CHECK } from '@tayzu/authz';
import { withTenantTransaction } from '@tayzu/db';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool, PoolClient } from 'pg';

import {
  type BlueprintPermissions,
  parseBlueprintPermissions,
  takesPermissions,
} from '../domain/blueprint-permissions.js';
import type { AuthorizationPrincipal, CatalogContext } from '../domain/context.js';
import { parseObject } from '../domain/customization-document.js';
import { CatalogError, withIssuePaths } from '../domain/errors.js';
import { ENTITY_IDENTIFIER_PATTERN, USER_BLUEPRINT_IDENTIFIER } from '../domain/identifiers.js';
import type { CatalogLimits } from '../domain/limits.js';
import { selectPermissionsRow } from '../persistence/blueprint-permissions-repository.js';
import {
  findBlueprintIdByIdentifier,
  type BlueprintRepositoryTx,
} from '../persistence/blueprints-repository.js';
import { findEntityIdsByIdentifiers } from '../persistence/entities-repository.js';
import { logger } from '../telemetry/instruments.js';
import {
  type GetPermissionsInput,
  NO_PERMISSIONS,
  permissionsCheck,
  recordListed,
  requireBlueprint,
  requireStored,
  systemBlueprint,
} from './permissions-access.js';
import {
  type EntityAuthzAttributes,
  loadEntityAuthzAttributes,
} from './entity-authz-attributes.js';
import { entityCheck, listsFor } from './entity-permissions.js';
import {
  type AuthorizationDeclaration,
  buildCheckRequest,
  defineCatalogOperation,
} from './pipeline.js';

/** What the policy says of itself: the outputs of `catalog_entity`, in the order that they are told. */
const ALLOWS = [
  'admin',
  'moderator',
  'member_role',
  'team',
  'person',
  'owning_team',
  'general',
  'creator',
] as const;
const DENIES = ['locked'] as const;

export const PERMISSION_REASONS = [...ALLOWS, ...DENIES, 'not_listed', 'disabled'] as const;
export type PermissionReason = (typeof PERMISSION_REASONS)[number];

export interface PermissionAnswer {
  readonly allowed: boolean;
  /** With `general`, a "no" is the general rule that does not let them. */
  readonly reason: PermissionReason;
}

/** Somebody of the organization, as the sign-in tells Cerbos about them. */
export interface Caller {
  readonly isActive: boolean;
  /** One for a person, and one for each credential of a service account. */
  readonly ids: readonly string[];
  readonly principal: AuthorizationPrincipal;
}

/** `undefined` for somebody who is not of the organization. */
export type ReadCaller = (
  ctx: Pick<CatalogContext, 'tenantId'>,
  identifier: string,
) => Promise<Caller | undefined>;

export interface ExplainPermissionsInput extends GetPermissionsInput {
  /** The identifier in `_user`. */
  readonly person: string;
  /** Without one, it is about an entity that nobody owns and somebody else created. */
  readonly entity?: string;
  /** Not saved yet. `null` for none, and absent for the saved ones. */
  readonly permissions?: unknown;
}

export interface ExplainPermissionsOutput {
  readonly isActive: boolean;
  readonly actions: Readonly<Record<'register' | 'update' | 'unregister', PermissionAnswer>>;
  readonly properties: readonly (PermissionAnswer & { readonly name: string })[];
  readonly relations: readonly (PermissionAnswer & { readonly name: string })[];
}

function parseExplainInput(input: unknown, limits: CatalogLimits) {
  const own = parseObject(input, '', ['blueprint', 'person', 'entity', 'permissions']);
  const { permissions } = own;
  if (permissions === undefined) return { draft: undefined };
  if (permissions === null) return { draft: NO_PERMISSIONS };
  const draft = withIssuePaths(
    (path) => `/permissions${path}`,
    () => parseBlueprintPermissions(permissions, limits),
  );
  return { draft };
}

const notFound = (what: 'Person' | 'Entity'): CatalogError =>
  new CatalogError('CATALOG_NOT_FOUND', `${what} not found`);

/** PostgreSQL refuses some of the texts that are not an identifier. */
function named(identifier: string, what: 'Person' | 'Entity'): string {
  if (!ENTITY_IDENTIFIER_PATTERN.test(identifier)) throw notFound(what);
  return identifier;
}

async function findPersonId(
  tx: BlueprintRepositoryTx,
  tenantId: string,
  person: string,
): Promise<string> {
  const blueprintId = await findBlueprintIdByIdentifier(tx, tenantId, USER_BLUEPRINT_IDENTIFIER);
  const ids =
    blueprintId === undefined
      ? undefined
      : await findEntityIdsByIdentifiers(tx, tenantId, blueprintId, [named(person, 'Person')]);
  const id = ids?.get(person);
  if (id === undefined) throw notFound('Person');
  return id;
}

async function readEntity(
  ctx: CatalogContext,
  client: PoolClient,
  { blueprint, entity }: ExplainPermissionsInput,
): Promise<EntityAuthzAttributes> {
  // Nobody created it, for the rule of who did.
  if (entity === undefined) return {};
  const input = { blueprint, identifier: named(entity, 'Entity') };
  const attributes = await loadEntityAuthzAttributes({ ctx, client, input });
  if (attributes === undefined) throw notFound('Entity');
  return attributes;
}

/** The rule that decided. A "no" of nobody is the list, or the general rule, that has no place for them. */
function reasonOf(
  isAllowed: boolean,
  isListed: boolean,
  outputs: readonly { readonly value: unknown }[],
): PermissionReason {
  const said = new Set(outputs.map(({ value }) => value));
  const reasons: readonly PermissionReason[] = isAllowed ? ALLOWS : DENIES;
  return reasons.find((reason) => said.has(reason)) ?? (isListed ? 'not_listed' : 'general');
}

/** As `callerMayEach`, with the reason. It is a read, so no decision is recorded. */
async function answerEach(
  authz: CerbosClient,
  who: CatalogContext,
  declarations: readonly AuthorizationDeclaration[],
): Promise<readonly PermissionAnswer[]> {
  const answers: PermissionAnswer[] = [];
  for (let start = 0; start < declarations.length; start += MAX_RESOURCES_PER_CHECK) {
    const group = declarations.slice(start, start + MAX_RESOURCES_PER_CHECK);
    const requests = group.map((declaration) => buildCheckRequest(who, declaration));
    const principal = requests[0]?.principal;
    if (principal === undefined) break;
    const { results } = await authz.checkResources({
      // The log of decisions tells it from a real write.
      requestId: `explain-${randomUUID()}`,
      principal,
      resources: requests.flatMap(({ resources }) => resources),
    });
    for (const [index, { action, attributes }] of group.entries()) {
      const result = results[index];
      const allowed = result?.isAllowed(action) === true;
      const isListed = attributes?.['isListed'] === true;
      answers.push({ allowed, reason: reasonOf(allowed, isListed, result?.outputs ?? []) });
    }
  }
  return answers;
}

const DISABLED: PermissionAnswer = { allowed: false, reason: 'disabled' };

export function defineExplain({
  pool,
  authz,
  limits,
  readCaller,
}: {
  readonly pool: Pool;
  readonly authz: CerbosClient;
  readonly limits: CatalogLimits;
  readonly readCaller: ReadCaller;
}) {
  /** Each action, and then each value with a list, in the order of the answer. */
  function questionsFor(
    who: CatalogContext,
    { blueprint, entity = '' }: ExplainPermissionsInput,
    permissions: BlueprintPermissions,
    stored: EntityAuthzAttributes,
  ) {
    const lists = listsFor(who, permissions);
    const name = { blueprint, identifier: entity };
    const { ownerTeam } = stored;
    const next = { createdBy: who.actor.id, ...(ownerTeam !== undefined && { ownerTeam }) };
    const values = (own: object, listOf: typeof lists.ofProperty) =>
      Object.keys(own)
        .sort()
        .map((field) => ({
          field,
          check: entityCheck(name, 'set_value', stored, listOf(field) ?? {}),
        }));
    return {
      actions: [
        entityCheck(name, 'create', next, lists.ofAction('register')),
        entityCheck(name, 'update', stored, lists.ofAction('update')),
        entityCheck(name, 'delete', stored, lists.ofAction('unregister')),
      ],
      properties: values(permissions.updateProperties, lists.ofProperty),
      relations: values(permissions.updateRelations, lists.ofRelation),
    };
  }

  return defineCatalogOperation<ExplainPermissionsInput, ExplainPermissionsOutput>({
    name: 'blueprint.permissions.explain',
    pool,
    authz,
    authorization: ({ input }) => permissionsCheck(input),
    validateInput: (input) => {
      parseExplainInput(input, limits);
    },
    compose: async ({ ctx, input }) => {
      if (!takesPermissions(input.blueprint)) throw systemBlueprint();
      const { tenantId } = ctx;
      const { draft } = parseExplainInput(input, limits);
      const { permissions, personId, stored } = await withTenantTransaction(
        pool,
        ctx,
        async (client) => {
          const tx = drizzle(client);
          const { id } = await requireBlueprint(tx, tenantId, input);
          return {
            permissions: draft ?? requireStored(await selectPermissionsRow(tx, tenantId, id)),
            personId: await findPersonId(tx, tenantId, input.person),
            stored: await readEntity(ctx, client, input),
          };
        },
      );
      recordListed(permissions);
      // No connection is held from here on.
      const caller = await readCaller({ tenantId }, input.person);
      if (caller === undefined) throw notFound('Person');

      const createdBy = stored['createdBy'];
      const id = caller.ids.find((own) => own === createdBy) ?? caller.ids[0] ?? personId;
      const who: CatalogContext = {
        tenantId,
        actor: { type: 'user', id },
        principal: caller.principal,
      };
      const { actions, properties, relations } = questionsFor(who, input, permissions, stored);
      const checks = [...actions, ...[...properties, ...relations].map(({ check }) => check)];
      const answers = caller.isActive
        ? await answerEach(authz, who, checks)
        : checks.map(() => DISABLED);
      const answerAt = (index: number): PermissionAnswer => {
        const answer = answers[index];
        if (answer === undefined) throw new Error('unreachable: each question has an answer');
        return answer;
      };

      const { onBehalfOf } = ctx.actor;
      logger.emit({
        eventName: 'catalog.audit.permissions_explained',
        severityNumber: SeverityNumber.INFO,
        attributes: {
          'tayzu.tenant.id': tenantId,
          'tayzu.actor.type': ctx.actor.type,
          'tayzu.actor.id': ctx.actor.id,
          ...(onBehalfOf && {
            'tayzu.actor.on_behalf_of.type': onBehalfOf.type,
            'tayzu.actor.on_behalf_of.id': onBehalfOf.id,
          }),
          'tayzu.catalog.blueprint.identifier': input.blueprint,
          'tayzu.catalog.permissions.person.id': personId,
        },
      });

      return {
        isActive: caller.isActive,
        actions: { register: answerAt(0), update: answerAt(1), unregister: answerAt(2) },
        properties: properties.map(({ field }, index) => ({
          name: field,
          ...answerAt(actions.length + index),
        })),
        relations: relations.map(({ field }, index) => ({
          name: field,
          ...answerAt(actions.length + properties.length + index),
        })),
      };
    },
  });
}
