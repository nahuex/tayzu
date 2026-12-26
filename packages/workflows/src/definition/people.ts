/** Who a node or a trigger names: by role, one by one, or by team (006 design D6). */
import { ENTITY_IDENTIFIER_PATTERN } from '@tayzu/catalog';

import { childPath, readChoice, readList, readMatch, readStructure, readText } from './read.js';

const ROLES = ['admin', 'member'] as const;

export interface People {
  readonly roles: readonly (typeof ROLES)[number][];
  /** The identifiers of their `_user` entities. */
  readonly users: readonly string[];
  readonly teams: readonly string[];
}

export function readEntityIdentifier(value: unknown, path: string): string {
  return readMatch(value, path, ENTITY_IDENTIFIER_PATTERN);
}

function readItems<Item>(
  value: unknown,
  path: string,
  read: (item: unknown, path: string) => Item,
): readonly Item[] {
  if (value === undefined) return [];
  return readList(value, path).map((item, index) => read(item, childPath(path, index)));
}

export function readPeople(value: unknown, path: string): People {
  const { roles, users, teams } = readStructure(value ?? {}, path, ['roles', 'users', 'teams']);
  return {
    roles: readItems(roles, `${path}/roles`, (role, at) =>
      readChoice(readText(role, at).toLowerCase(), at, ROLES),
    ),
    users: readItems(users, `${path}/users`, readEntityIdentifier),
    teams: readItems(teams, `${path}/teams`, readEntityIdentifier),
  };
}
