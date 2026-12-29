/**
 * Who registers, changes and deletes the entities of a blueprint, and who changes each of its
 * properties and relations (014 design D1, D2). Pure.
 */
import type { ParsedBlueprintDefinition } from './blueprint-definition.js';
import { invalidField, limitExceeded, parseObject } from './customization-document.js';
import { withIssuePaths } from './errors.js';
import {
  parseEntityIdentifier,
  parsePropertyIdentifier,
  parseRelationIdentifier,
} from './identifiers.js';
import { defaultCatalogLimits, type CatalogLimits } from './limits.js';
import { parseSafeInput } from './safe-parse.js';

export const LISTED_ACTIONS = ['register', 'update', 'unregister'] as const;
export type ListedAction = (typeof LISTED_ACTIONS)[number];

/** Who can, besides an administrator and the moderators of the blueprint. An empty one is only for them. */
export interface PermissionList {
  readonly roles: readonly 'member'[];
  readonly teams: readonly string[];
  /** Emails: they never leave the service. */
  readonly users: readonly string[];
  readonly ownedByTeam: boolean;
}

/** An action without a list keeps the general rule, and so does a value without one. */
export interface BlueprintPermissions extends Readonly<
  Partial<Record<ListedAction, PermissionList>>
> {
  readonly updateProperties: Readonly<Record<string, PermissionList>>;
  readonly updateRelations: Readonly<Record<string, PermissionList>>;
}

const PROPERTIES = '/entities/updateProperties';
const RELATIONS = '/entities/updateRelations';

/** The people and the teams of the system have rules of their own. */
export const takesPermissions = (blueprint: string): boolean => !blueprint.startsWith('_');

/** The first two names of a path are fields; what follows is of the caller. */
const knownPath = (path: string): string => path.split('/').slice(0, 3).join('/');

function parseNames(
  value: unknown,
  path: string,
  { limit, max }: { readonly limit: string; readonly max: number },
): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) invalidField(path, 'Must be a list');
  if (value.length > max) limitExceeded(limit, `Has more than ${String(max)}`);
  return value.map((name) => parseEntityIdentifier(name, path));
}

function assertNoneTwice(names: readonly string[], path: string): void {
  if (new Set(names).size !== names.length) invalidField(path, 'Has the same one twice');
}

function parseList(value: unknown, path: string, { permissions }: CatalogLimits): PermissionList {
  const own = parseObject(value, path, ['roles', 'teams', 'users', 'ownedByTeam']);
  const { roles = [], ownedByTeam = false } = own;
  if (!Array.isArray(roles) || roles.length > 1 || roles.some((role) => role !== 'member')) {
    invalidField(`${path}/roles`, 'Can only have "member"');
  }
  if (typeof ownedByTeam !== 'boolean') {
    invalidField(`${path}/ownedByTeam`, 'Must be true or false');
  }
  const teams = parseNames(own['teams'], `${path}/teams`, {
    limit: 'permissions.maxTeams',
    max: permissions.maxTeams,
  });
  assertNoneTwice(teams, `${path}/teams`);
  const users = parseNames(own['users'], `${path}/users`, {
    limit: 'permissions.maxUsers',
    max: permissions.maxUsers,
  });
  // A service account has no @ in its identifier, and cannot be named yet (T5).
  if (users.some((user) => !user.includes('@'))) {
    invalidField(`${path}/users`, 'Must have emails');
  }
  assertNoneTwice(
    users.map((user) => user.toLowerCase()),
    `${path}/users`,
  );
  return { roles: roles as 'member'[], teams, users, ownedByTeam };
}

/** The list of each name. What is wrong inside one is told without its name. */
function parseFields(
  value: unknown,
  path: string,
  parseName: (name: unknown, path: string) => string,
  limits: CatalogLimits,
): Record<string, PermissionList> {
  const lists = Object.create(null) as Record<string, PermissionList>;
  if (value === undefined) return lists;
  // Every name is one of the caller: only that it is an object.
  const own = parseObject(value, path, Object.keys(value ?? {}));
  for (const [name, list] of Object.entries(own)) {
    lists[parseName(name, path)] = withIssuePaths(
      () => path,
      () => parseList(list, path, limits),
    );
  }
  return lists;
}

const sizeOf = (value: unknown): number =>
  typeof value === 'object' && value !== null ? Object.keys(value).length : 0;

export function parseBlueprintPermissions(
  input: unknown,
  limits: CatalogLimits = defaultCatalogLimits,
): BlueprintPermissions {
  const document = parseObject(
    withIssuePaths(knownPath, () => parseSafeInput(input)),
    '',
    ['entities'],
  );
  const own = parseObject(document['entities'], '/entities', [
    ...LISTED_ACTIONS,
    'updateProperties',
    'updateRelations',
  ]);
  const { updateProperties, updateRelations } = own;
  const { maxFields } = limits.permissions;
  if (sizeOf(updateProperties) + sizeOf(updateRelations) > maxFields) {
    limitExceeded('permissions.maxFields', `Has more than ${String(maxFields)} fields with a list`);
  }
  return {
    ...Object.fromEntries(
      LISTED_ACTIONS.filter((action) => own[action] !== undefined).map((action) => [
        action,
        parseList(own[action], `/entities/${action}`, limits),
      ]),
    ),
    updateProperties: parseFields(updateProperties, PROPERTIES, parsePropertyIdentifier, limits),
    updateRelations: parseFields(updateRelations, RELATIONS, parseRelationIdentifier, limits),
  };
}

/** A list only protects what a person writes: not the status, nor what Tayzu works out. */
export function assertPermissionFields(
  {
    updateProperties,
    updateRelations,
  }: Pick<BlueprintPermissions, 'updateProperties' | 'updateRelations'>,
  { schema, relations }: Pick<ParsedBlueprintDefinition, 'schema' | 'relations'>,
): void {
  const has = (known: object, lists: object): boolean =>
    Object.keys(lists).every((name) => Object.hasOwn(known, name));
  if (!has(schema.properties, updateProperties)) {
    invalidField(
      PROPERTIES,
      'Has a property that the blueprint does not have, or that is calculated',
    );
  }
  if (!has(relations, updateRelations)) {
    invalidField(RELATIONS, 'Has a relation that the blueprint does not have');
  }
}
