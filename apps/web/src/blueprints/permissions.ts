/** The lists of who writes the entities of a blueprint (014 design D1, D2), as the page changes them. */
import { asList, asObject, type Json } from '../workflow-graph/json.js';

export const ACTIONS = ['register', 'update', 'unregister'] as const;
export type Action = (typeof ACTIONS)[number];
export const FIELD_KINDS = ['properties', 'relations'] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

export interface List {
  readonly hasMembers: boolean;
  readonly hasOwner: boolean;
  readonly teams: readonly string[];
  readonly users: readonly string[];
}
export const NOBODY: List = { hasMembers: false, hasOwner: false, teams: [], users: [] };

type Named = Readonly<Record<string, List>>;

/** An action that is not here keeps the general rule. */
export interface Lists extends Readonly<Record<FieldKind, Named>> {
  readonly actions: Readonly<Partial<Record<Action, List>>>;
}

/** What the API takes and gives. */
interface ListDocument {
  roles?: 'member'[];
  teams?: string[];
  users?: string[];
  ownedByTeam?: boolean;
}
export interface PermissionsDocument {
  readonly entities: Partial<Record<Action, ListDocument>> & {
    updateProperties?: Record<string, ListDocument>;
    updateRelations?: Record<string, ListDocument>;
  };
}

const KEYS = { properties: 'updateProperties', relations: 'updateRelations' } as const;

const textsOf = (value: unknown): readonly string[] =>
  (asList(value) ?? []).filter((each) => typeof each === 'string');

const listOf = (json: Json): List => ({
  hasMembers: textsOf(json['roles']).includes('member'),
  hasOwner: json['ownedByTeam'] === true,
  teams: textsOf(json['teams']),
  users: textsOf(json['users']),
});

const namedOf = (value: unknown): Named =>
  Object.fromEntries(
    Object.entries(asObject(value) ?? {}).map(([name, list]) => [
      name,
      listOf(asObject(list) ?? {}),
    ]),
  );

export function listsOf(document: unknown): Lists {
  const entities = asObject(asObject(document)?.['entities']) ?? {};
  return {
    actions: Object.fromEntries(
      ACTIONS.flatMap((action) => {
        const list = asObject(entities[action]);
        return list === undefined ? [] : [[action, listOf(list)]];
      }),
    ),
    properties: namedOf(entities[KEYS.properties]),
    relations: namedOf(entities[KEYS.relations]),
  };
}

/** Only what says something. */
const documentOfList = ({ hasMembers, hasOwner, teams, users }: List): ListDocument => ({
  ...(hasMembers && { roles: ['member'] }),
  ...(teams.length > 0 && { teams: [...teams] }),
  ...(users.length > 0 && { users: [...users] }),
  ...(hasOwner && { ownedByTeam: true }),
});

/** In one order, so that two that say the same are the same text. */
export function documentOf(lists: Lists): PermissionsDocument {
  const named = (kind: FieldKind) => {
    const all = Object.entries(lists[kind]).sort(([one], [other]) => (one < other ? -1 : 1));
    return all.length === 0
      ? {}
      : {
          [KEYS[kind]]: Object.fromEntries(all.map(([name, list]) => [name, documentOfList(list)])),
        };
  };
  return {
    entities: {
      ...Object.fromEntries(
        ACTIONS.flatMap((action) => {
          const list = lists.actions[action];
          return list === undefined ? [] : [[action, documentOfList(list)]];
        }),
      ),
      ...named('properties'),
      ...named('relations'),
    },
  };
}

export const textOf = (lists: Lists): string => JSON.stringify(documentOf(lists));

/** What was kept for the trip of a verification. */
export function readLists(text: string): Lists {
  try {
    return listsOf(JSON.parse(text) as unknown);
  } catch {
    return listsOf(undefined);
  }
}

/** `list` in the place of the one of `name`, or none. */
export function withList<Name extends string>(
  lists: Readonly<Partial<Record<Name, List>>>,
  name: Name,
  list: List | undefined,
): Readonly<Partial<Record<Name, List>>> {
  const rest = Object.fromEntries(Object.entries(lists).filter(([each]) => each !== name));
  return { ...rest, ...(list !== undefined && { [name]: list }) } as Partial<Record<Name, List>>;
}

/** The name of a field among those of both kinds. */
export const fieldKey = (kind: FieldKind, name: string): string => `${kind} ${name}`;

export function readFieldKey(key: string): { kind: FieldKind; name: string } | undefined {
  const [first, name] = key.split(' ');
  const kind = FIELD_KINDS.find((each) => each === first);
  return kind === undefined || name === undefined ? undefined : { kind, name };
}
