/**
 * The permissions of a blueprint (014 design D1, D5, D8): an administrator reads and saves them. Who
 * writes an entity is decided with them in `./entity-permissions.ts`.
 */
import type { CerbosClient } from '@tayzu/authz';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import {
  assertPermissionFields,
  type BlueprintPermissions,
  LISTED_ACTIONS,
  parseBlueprintPermissions,
  type PermissionList,
  takesPermissions,
} from '../domain/blueprint-permissions.js';
import type { ParsedBlueprintDefinition } from '../domain/blueprint-definition.js';
import { areCanonicallyEqual } from '../domain/canonical.js';
import type { CatalogContext } from '../domain/context.js';
import { invalidField, parseObject } from '../domain/customization-document.js';
import { CatalogError } from '../domain/errors.js';
import { TEAM_BLUEPRINT_IDENTIFIER, USER_BLUEPRINT_IDENTIFIER } from '../domain/identifiers.js';
import { type CatalogLimits, defaultCatalogLimits } from '../domain/limits.js';
import { parseSafeInput } from '../domain/safe-parse.js';
import { appendAuditEvent } from '../persistence/audit-events.js';
import {
  selectPermissionsRow,
  writePermissionsRow,
} from '../persistence/blueprint-permissions-repository.js';
import {
  type BlueprintRepositoryTx,
  type BlueprintRow,
  findBlueprintIdByIdentifier,
} from '../persistence/blueprints-repository.js';
import { findEntityIdsByIdentifiers } from '../persistence/entities-repository.js';
import { loadBlueprintDefinition } from './blueprints.js';
import { permissionsRecord } from './audit-records.js';
import { defineCatalogOperation } from './pipeline.js';
import {
  type GetPermissionsInput,
  listsOf,
  NO_PERMISSIONS,
  permissionsCheck,
  readStored,
  recordListed,
  requireBlueprint,
  systemBlueprint,
} from './permissions-access.js';
import {
  defineExplain,
  type ExplainPermissionsInput,
  type ExplainPermissionsOutput,
  type ReadCaller,
} from './blueprint-permissions-explain.js';

export interface SetPermissionsInput extends GetPermissionsInput {
  /** The whole document: `parseBlueprintPermissions` checks it. */
  readonly permissions: unknown;
  /** The version the change is based on; absent for the first ones. */
  readonly expectedVersion?: number;
}

/** What the lists name and does not exist any more: it gives nothing to anybody. */
export interface UnknownNames {
  readonly teams: readonly string[];
  readonly users: readonly string[];
  readonly properties: readonly string[];
  readonly relations: readonly string[];
}

export interface PermissionsOutput {
  /** As it was given. `null` when the blueprint has none, so the general rules decide. */
  readonly permissions: PermissionsDocument | null;
  readonly version: number | null;
  readonly unknown: UnknownNames;
  /**
   * Something is saved and nobody can read it: `permissions` is `null`, and the general rules do not
   * decide. With `version` an administrator saves them again.
   */
  readonly isUnreadable?: true;
}

export interface PermissionsDocument {
  readonly entities: Partial<Readonly<Record<string, unknown>>>;
}

export interface BlueprintPermissionsService {
  readonly get: (rawContext: unknown, input: GetPermissionsInput) => Promise<PermissionsOutput>;
  readonly set: (rawContext: unknown, input: SetPermissionsInput) => Promise<PermissionsOutput>;
  readonly explain: (
    rawContext: unknown,
    input: ExplainPermissionsInput,
  ) => Promise<ExplainPermissionsOutput>;
}

export interface CreateBlueprintPermissionsServiceOptions {
  readonly pool: Pool;
  readonly authz: CerbosClient;
  readonly limits?: CatalogLimits;
  /** For `explain`. Without it, it knows nobody. */
  readonly readCaller?: ReadCaller;
}

function parseSetInput(input: unknown, limits: CatalogLimits) {
  const own = parseObject(input, '', ['blueprint', 'permissions', 'expectedVersion']);
  const permissions = parseBlueprintPermissions(own['permissions'], limits);
  const document = parseSafeInput(own['permissions']) as PermissionsDocument;
  return { permissions, document, expectedVersion: own['expectedVersion'] };
}

const namesIn = (permissions: BlueprintPermissions, key: 'teams' | 'users'): Set<string> =>
  new Set(listsOf(permissions).flatMap(([, list]) => list[key]));

interface KnownNames {
  /** The internal id of each one that exists, by the name in the list. */
  readonly teams: ReadonlyMap<string, string>;
  readonly users: ReadonlyMap<string, string>;
}

async function findIds(
  tx: BlueprintRepositoryTx,
  tenantId: string,
  blueprint: string,
  names: ReadonlySet<string>,
): Promise<ReadonlyMap<string, string>> {
  const blueprintId = await findBlueprintIdByIdentifier(tx, tenantId, blueprint);
  if (blueprintId === undefined || names.size === 0) return new Map();
  return findEntityIdsByIdentifiers(tx, tenantId, blueprintId, [...names]);
}

/** The letter case of an email does not matter, and that of a team does. */
async function findNames(
  tx: BlueprintRepositoryTx,
  tenantId: string,
  permissions: readonly BlueprintPermissions[],
): Promise<KnownNames> {
  const all = (key: 'teams' | 'users') =>
    new Set(permissions.flatMap((each) => [...namesIn(each, key)]));
  const emails = all('users');
  const users = await findIds(
    tx,
    tenantId,
    USER_BLUEPRINT_IDENTIFIER,
    new Set([...emails].flatMap((email) => [email, email.toLowerCase()])),
  );
  return {
    teams: await findIds(tx, tenantId, TEAM_BLUEPRINT_IDENTIFIER, all('teams')),
    users: new Map(
      [...emails].flatMap((email) => {
        const id = users.get(email) ?? users.get(email.toLowerCase());
        return id === undefined ? [] : [[email, id]];
      }),
    ),
  };
}

const missing = (names: Iterable<string>, known: { has: (name: string) => boolean }): string[] =>
  [...names].filter((name) => !known.has(name)).sort();

const fieldsOf = (fields: object) => ({ has: (name: string) => Object.hasOwn(fields, name) });

function unknownNames(
  permissions: BlueprintPermissions,
  { schema, relations }: ParsedBlueprintDefinition,
  known: KnownNames,
): UnknownNames {
  return {
    teams: missing(namesIn(permissions, 'teams'), known.teams),
    users: missing(namesIn(permissions, 'users'), known.users),
    properties: missing(Object.keys(permissions.updateProperties), fieldsOf(schema.properties)),
    relations: missing(Object.keys(permissions.updateRelations), fieldsOf(relations)),
  };
}

/** Refuses a name that does not exist. One that was saved before stays: somebody deleted it later. */
function assertKnown(
  permissions: BlueprintPermissions,
  before: BlueprintPermissions,
  definition: ParsedBlueprintDefinition,
  known: KnownNames,
): void {
  for (const key of ['teams', 'users'] as const) {
    const saved = namesIn(before, key);
    for (const [path, list] of listsOf(permissions)) {
      if (list[key].every((name) => known[key].has(name) || saved.has(name))) continue;
      const isOfField = path.startsWith('/entities/update') && path !== '/entities/update';
      invalidField(isOfField ? path : `${path}/${key}`, 'Has one that does not exist');
    }
  }
  const added = (
    lists: Readonly<Record<string, PermissionList>>,
    saved: Readonly<Record<string, PermissionList>>,
  ) => Object.fromEntries(Object.entries(lists).filter(([name]) => !Object.hasOwn(saved, name)));
  assertPermissionFields(
    {
      updateProperties: added(permissions.updateProperties, before.updateProperties),
      updateRelations: added(permissions.updateRelations, before.updateRelations),
    },
    definition,
  );
}

/** Internal ids, and never an email. One that does not exist any more has none. */
function idsThatLeft(
  from: BlueprintPermissions,
  to: BlueprintPermissions,
  known: KnownNames,
): string[] {
  return (['teams', 'users'] as const)
    .flatMap((key) =>
      missing(namesIn(from, key), namesIn(to, key)).flatMap((name) => known[key].get(name) ?? []),
    )
    .sort();
}

function versionConflict(): CatalogError {
  return new CatalogError('CATALOG_VERSION_CONFLICT', 'Permissions were updated by someone else');
}

export function createBlueprintPermissionsService({
  pool,
  authz,
  limits = defaultCatalogLimits,
  readCaller = () => Promise.resolve(undefined),
}: CreateBlueprintPermissionsServiceOptions): BlueprintPermissionsService {
  async function describe(
    tx: BlueprintRepositoryTx,
    { tenantId }: CatalogContext,
    blueprint: BlueprintRow,
    permissions: BlueprintPermissions,
  ): Promise<UnknownNames> {
    recordListed(permissions);
    return unknownNames(
      permissions,
      await loadBlueprintDefinition(tx, tenantId, blueprint),
      await findNames(tx, tenantId, [permissions]),
    );
  }

  const get = defineCatalogOperation<GetPermissionsInput, PermissionsOutput>({
    name: 'blueprint.permissions.get',
    pool,
    authz,
    authorization: ({ input }) => permissionsCheck(input),
    handler: async ({ ctx, client, input }) => {
      const tx = drizzle(client);
      const blueprint = await requireBlueprint(tx, ctx.tenantId, input);
      const row = await selectPermissionsRow(tx, ctx.tenantId, blueprint.id);
      const permissions = row === undefined ? NO_PERMISSIONS : readStored(row.permissions);
      return {
        output: {
          permissions:
            permissions === undefined
              ? null
              : ((row?.permissions ?? null) as PermissionsDocument | null),
          version: row?.version ?? null,
          unknown: await describe(tx, ctx, blueprint, permissions ?? NO_PERMISSIONS),
          ...(permissions === undefined && { isUnreadable: true }),
        },
      };
    },
  });

  const set = defineCatalogOperation<SetPermissionsInput, PermissionsOutput>({
    name: 'blueprint.permissions.set',
    pool,
    authz,
    authorization: ({ input }) => permissionsCheck(input),
    validateInput: (input) => {
      parseSetInput(input, limits);
    },
    handler: async ({ ctx, client, input }) => {
      // Pure and already checked by `validateInput`; parsed again for its values.
      const { permissions, document, expectedVersion } = parseSetInput(input, limits);
      if (!takesPermissions(input.blueprint)) {
        throw systemBlueprint();
      }
      const { tenantId } = ctx;
      const tx = drizzle(client);
      // Every write of an entity holds it `for share`, so none is between its decision and its end.
      const blueprint = await requireBlueprint(tx, tenantId, input, { forUpdate: true });
      const current = await selectPermissionsRow(tx, tenantId, blueprint.id);
      // With none the only valid version is an absent one, and the reverse.
      if (expectedVersion !== current?.version) throw versionConflict();

      const before = (current && readStored(current.permissions)) ?? NO_PERMISSIONS;
      const definition = await loadBlueprintDefinition(tx, tenantId, blueprint);
      const known = await findNames(tx, tenantId, [permissions, before]);
      assertKnown(permissions, before, definition, known);
      recordListed(permissions);
      const unknown = unknownNames(permissions, definition, known);

      if (current !== undefined && areCanonicallyEqual(current.permissions, document)) {
        return { output: { permissions: document, version: current.version, unknown } };
      }

      const version = (current?.version ?? 0) + 1;
      await writePermissionsRow(tx, {
        tenantId,
        blueprintId: blueprint.id,
        permissions: document,
        version,
        now: new Date(),
        actor: ctx.actor,
      });
      await appendAuditEvent(tx, ctx, {
        action: current ? 'updated' : 'created',
        ...permissionsRecord(blueprint.identifier),
        ...(current && { before: current.permissions as object }),
        after: document,
      });
      return {
        output: { permissions: document, version, unknown },
        audit: {
          mutation: current ? 'updated' : 'created',
          resourceKind: 'blueprint_permissions',
          blueprintIdentifier: blueprint.identifier,
          resourceIdentifier: blueprint.identifier,
          version,
          permissions: {
            changed: [...LISTED_ACTIONS, 'updateProperties' as const, 'updateRelations' as const]
              .filter((name) => !areCanonicallyEqual(before[name], permissions[name]))
              .sort(),
            added: idsThatLeft(permissions, before, known),
            removed: idsThatLeft(before, permissions, known),
          },
        },
      };
    },
  });

  return { get, set, explain: defineExplain({ pool, authz, limits, readCaller }) };
}
