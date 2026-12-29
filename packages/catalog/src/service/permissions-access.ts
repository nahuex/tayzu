/** What the operations on the permissions of a blueprint share (014 design D5, D8). */
import { trace } from '@opentelemetry/api';
import { RESOURCE_KINDS } from '@tayzu/authz';

import {
  type BlueprintPermissions,
  LISTED_ACTIONS,
  parseBlueprintPermissions,
  type PermissionList,
} from '../domain/blueprint-permissions.js';
import { CatalogError, isCatalogError } from '../domain/errors.js';
import { BLUEPRINT_IDENTIFIER_PATTERN, guardIdentifier } from '../domain/identifiers.js';
import type { PermissionsRow } from '../persistence/blueprint-permissions-repository.js';
import {
  type BlueprintRepositoryTx,
  type BlueprintRow,
  selectBlueprintRow,
} from '../persistence/blueprints-repository.js';
import type { AuthorizationDeclaration } from './pipeline.js';

export interface GetPermissionsInput {
  readonly blueprint: string;
}

export const NO_PERMISSIONS: BlueprintPermissions = { updateProperties: {}, updateRelations: {} };

export function permissionsCheck({ blueprint }: GetPermissionsInput): AuthorizationDeclaration {
  const blueprintId = blueprintOf({ blueprint });
  return {
    kind: RESOURCE_KINDS.catalogBlueprint,
    action: 'manage_permissions',
    resourceId: blueprintId,
    attributes: { blueprintId },
  };
}

/** A malformed one becomes `_`, which no blueprint has. */
function blueprintOf({ blueprint }: GetPermissionsInput): string {
  return guardIdentifier(blueprint, BLUEPRINT_IDENTIFIER_PATTERN);
}

/** Records the blueprint on the span of the operation and reads its row, or fails as not found. */
export async function requireBlueprint(
  tx: BlueprintRepositoryTx,
  tenantId: string,
  input: GetPermissionsInput,
  options: { readonly forUpdate?: boolean } = {},
): Promise<BlueprintRow> {
  const identifier = blueprintOf(input);
  trace.getActiveSpan()?.setAttribute('tayzu.catalog.blueprint.identifier', identifier);
  const row = await selectBlueprintRow(tx, tenantId, identifier, options);
  if (!row) throw new CatalogError('CATALOG_NOT_FOUND', 'Blueprint not found');
  return row;
}

export const systemBlueprint = (): CatalogError =>
  new CatalogError(
    'CATALOG_RESERVED_IDENTIFIER',
    'A blueprint of the system cannot have permissions',
  );

/** Every list, with the path that an error about it tells. The names of the fields are never in it. */
export function listsOf(
  permissions: BlueprintPermissions,
): readonly (readonly [string, PermissionList])[] {
  const ofFields = (path: string, lists: Readonly<Record<string, PermissionList>>) =>
    Object.values(lists).map((list) => [`/entities/${path}`, list] as const);
  return [
    ...LISTED_ACTIONS.flatMap((action) => {
      const list = permissions[action];
      return list === undefined ? [] : [[`/entities/${action}`, list] as const];
    }),
    ...ofFields('updateProperties', permissions.updateProperties),
    ...ofFields('updateRelations', permissions.updateRelations),
  ];
}

export function recordListed(permissions: BlueprintPermissions): void {
  trace
    .getActiveSpan()
    ?.setAttribute('tayzu.catalog.permissions.listed', listsOf(permissions).length);
}

/** `undefined` when nobody can read what is stored: only an administrator writes there, until it is saved again. */
export function readStored(stored: unknown): BlueprintPermissions | undefined {
  try {
    return parseBlueprintPermissions(stored);
  } catch (error: unknown) {
    if (isCatalogError(error)) return undefined;
    throw error;
  }
}

export function requireStored(row: PermissionsRow | undefined): BlueprintPermissions {
  const permissions = row === undefined ? NO_PERMISSIONS : readStored(row.permissions);
  if (permissions === undefined) throw new Error('The stored permissions cannot be read');
  return permissions;
}
