/**
 * Who may write an entity, by the lists of its blueprint (014 design D1 to D3). Cerbos decides: here
 * are the attributes of each list, and what a write has to ask.
 */
import { RESOURCE_KINDS } from '@tayzu/authz';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { PoolClient } from 'pg';

import {
  type BlueprintPermissions,
  type ListedAction,
  parseBlueprintPermissions,
  type PermissionList,
  takesPermissions,
} from '../domain/blueprint-permissions.js';
import { areCanonicallyEqual } from '../domain/canonical.js';
import type { CatalogContext } from '../domain/context.js';
import { AuthorizationError, isCatalogError } from '../domain/errors.js';
import { OWNER_TEAM_RELATION } from '../domain/identifiers.js';
import { selectPermissionsByBlueprint } from '../persistence/blueprint-permissions-repository.js';
import type { EntityAuthzAttributes } from './entity-authz-attributes.js';
import {
  type AuthorizationDeclaration,
  type InsideDecision,
  inputString,
  maskUserIdentifier,
} from './pipeline.js';

type Attributes = NonNullable<AuthorizationDeclaration['attributes']>;

/** The general rule of the policy: without this attribute, it gives nothing. */
export const GENERAL_RULE = { isListed: false } as const;

/** The attributes of each list of one blueprint, for one caller. */
export interface EntityLists {
  readonly ofAction: (action: ListedAction) => Attributes;
  /** `undefined` for a value without a list, which goes with the entity. */
  readonly ofProperty: (name: string) => Attributes | undefined;
  readonly ofRelation: (name: string) => Attributes | undefined;
}

const NO_LISTS: EntityLists = {
  ofAction: () => GENERAL_RULE,
  ofProperty: () => undefined,
  ofRelation: () => undefined,
};

/** A list with nobody: only an administrator and a moderator. It is never "no list". */
const UNREADABLE: EntityLists = { ...NO_LISTS, ofAction: () => ({ isListed: true }) };

/** The email of a person never leaves the service: only whether it is the one of the caller. */
function listAttributes(
  { principal }: Pick<CatalogContext, 'principal'>,
  { roles, teams, users, ownedByTeam }: PermissionList,
): Attributes {
  const caller = principal?.userIdentifier?.toLowerCase();
  return {
    isListed: true,
    permittedRoles: roles,
    permittedTeams: teams,
    namedUser: users.some((user) => user.toLowerCase() === caller),
    permitsOwner: ownedByTeam,
  };
}

export function listsFor(
  ctx: Pick<CatalogContext, 'principal'>,
  permissions: BlueprintPermissions,
): EntityLists {
  const listOf = (lists: Readonly<Record<string, PermissionList>>) => (name: string) => {
    const list = Object.hasOwn(lists, name) ? lists[name] : undefined;
    return list && listAttributes(ctx, list);
  };
  return {
    ofAction: (action) => {
      const list = permissions[action];
      return list === undefined ? GENERAL_RULE : listAttributes(ctx, list);
    },
    ofProperty: listOf(permissions.updateProperties),
    ofRelation: listOf(permissions.updateRelations),
  };
}

/** `stored` is what the table has, or `undefined` when the blueprint has no permissions. */
export function readEntityLists(
  ctx: Pick<CatalogContext, 'principal'>,
  stored: unknown,
): EntityLists {
  if (stored === undefined) return NO_LISTS;
  try {
    return listsFor(ctx, parseBlueprintPermissions(stored));
  } catch (error: unknown) {
    if (isCatalogError(error)) return UNREADABLE;
    throw error;
  }
}

/** The lists of each of `blueprints`, by its identifier. */
export async function loadEntityLists(
  ctx: CatalogContext,
  client: PoolClient,
  blueprints: readonly string[],
): Promise<(blueprint: string) => EntityLists> {
  const stored = await loadStoredPermissions(ctx, client, blueprints);
  const lists = new Map(
    [...stored].map(([blueprint, permissions]) => [blueprint, readEntityLists(ctx, permissions)]),
  );
  return (blueprint) => lists.get(blueprint) ?? NO_LISTS;
}

function loadStoredPermissions(
  { tenantId }: CatalogContext,
  client: PoolClient,
  blueprints: readonly string[],
): Promise<ReadonlyMap<string, unknown>> {
  const own = [...new Set(blueprints)].filter(takesPermissions);
  return selectPermissionsByBlueprint(drizzle(client), tenantId, own);
}

/** The lists of `blueprint`, or `undefined` when it has no permissions. */
export async function findEntityLists(
  ctx: CatalogContext,
  client: PoolClient,
  blueprint: string,
): Promise<EntityLists | undefined> {
  const stored = await loadStoredPermissions(ctx, client, [blueprint]);
  return stored.has(blueprint) ? readEntityLists(ctx, stored.get(blueprint)) : undefined;
}

/**
 * For the pipeline: with permissions, the write decides after its locks. Before them the caller only
 * has to see the entity, so that nobody else learns what is wrong with what they send.
 */
export async function decidesAfterLocks({
  ctx,
  client,
  input,
}: {
  readonly ctx: CatalogContext;
  readonly client: PoolClient;
  readonly input: unknown;
}): Promise<AuthorizationDeclaration | undefined> {
  const blueprint = inputString(input, 'blueprint');
  const stored = await loadStoredPermissions(ctx, client, [blueprint]);
  if (!stored.has(blueprint)) return undefined;
  return entityCheck({ blueprint, identifier: inputString(input, 'identifier') }, 'view', {});
}

interface EntityName {
  readonly blueprint: string;
  readonly identifier: string;
}

export function entityCheck(
  { blueprint, identifier }: EntityName,
  action: 'view' | 'create' | 'update' | 'delete' | 'set_value',
  ...attributes: readonly Attributes[]
): AuthorizationDeclaration {
  return {
    kind: RESOURCE_KINDS.catalogEntity,
    action,
    resourceId: maskUserIdentifier(blueprint, identifier),
    attributes: Object.assign({}, ...attributes, { blueprintId: blueprint }) as Attributes,
  };
}

/**
 * The names whose value changes. A default that the blueprint puts where there was nothing is not a
 * change of who writes.
 */
export function changedNames(
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
  sent: Readonly<Record<string, unknown>> = {},
): string[] {
  const valueOf = (values: Readonly<Record<string, unknown>>, name: string): unknown =>
    Object.hasOwn(values, name) ? values[name] : undefined;
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (name) =>
      !areCanonicallyEqual(valueOf(before, name), valueOf(after, name)) &&
      (Object.hasOwn(before, name) || Object.hasOwn(sent, name)),
  );
}

/** A relation with an empty list is the same as one without a value. */
function withTargets(relations: object = {}): Readonly<Record<string, unknown>> {
  return Object.fromEntries(
    Object.entries(relations).filter(([, value]) => !Array.isArray(value) || value.length > 0),
  );
}

/** {@link changedNames} of relations. */
export const changedRelations = (
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
  sent?: Readonly<Record<string, unknown>>,
): string[] => changedNames(withTargets(before), withTargets(after), sent);

/** One thing to ask, and the values that depend on it. None when it is the whole write. */
export interface EntityQuestion {
  readonly declaration: AuthorizationDeclaration;
  readonly fields: readonly string[];
}

interface ChangedValues {
  readonly scope: 'spec' | 'status';
  readonly properties?: readonly string[];
  readonly relations?: readonly string[];
}

/** One question for each different list, and the values without one. */
function askValues(
  entity: EntityName,
  attributes: EntityAuthzAttributes,
  lists: EntityLists,
  { scope, properties = [], relations = [] }: ChangedValues,
): { readonly questions: readonly EntityQuestion[]; readonly unlisted: readonly string[] } {
  const byList = new Map<string, { readonly list: Attributes; readonly fields: string[] }>();
  const unlisted: string[] = [];
  const add = (field: string, list: Attributes | undefined): void => {
    if (list === undefined) {
      unlisted.push(field);
      return;
    }
    const key = JSON.stringify(list);
    const own = byList.get(key) ?? { list, fields: [] };
    own.fields.push(field);
    byList.set(key, own);
  };
  for (const name of properties) add(`/${scope}/properties/${name}`, lists.ofProperty(name));
  for (const name of relations) add(`/${scope}/relations/${name}`, lists.ofRelation(name));
  const questions = [...byList.values()].map(({ list, fields }) => ({
    declaration: entityCheck(entity, 'set_value', attributes, list),
    fields,
  }));
  return { questions, unlisted };
}

const wholeWrite = (declaration: AuthorizationDeclaration): EntityQuestion => ({
  declaration,
  fields: [],
});

/** To register: the list of `register`, and the one of each value that is sent. */
export function askToCreate(
  entity: EntityName,
  next: EntityAuthzAttributes,
  lists: EntityLists,
  sent: { readonly properties?: object | undefined; readonly relations?: object | undefined } = {},
): readonly EntityQuestion[] {
  const namesOf = (values: object = {}): string[] =>
    Object.entries(values).flatMap(([name, value]) => (value === null ? [] : [name]));
  const { questions } = askValues(
    entity,
    // It is about an entity that is locked already, and this one is not there yet.
    { ...next, locked: false },
    lists,
    {
      scope: 'spec',
      properties: namesOf(sent.properties),
      relations: namesOf(withTargets(sent.relations)),
    },
  );
  return [
    wholeWrite(entityCheck(entity, 'create', next, lists.ofAction('register'))),
    ...questions,
  ];
}

/**
 * To change: the list of `update` when a value without a list changes, or nothing does, and the list
 * of each of the others. `newOwner` is what the entity would be, when it gets another owner.
 */
export function askToUpdate(
  entity: EntityName,
  stored: EntityAuthzAttributes,
  lists: EntityLists,
  {
    changed,
    changesTitle = false,
    newOwner,
  }: {
    readonly changed: ChangedValues;
    readonly changesTitle?: boolean;
    readonly newOwner?: EntityAuthzAttributes | undefined;
  },
): readonly EntityQuestion[] {
  const { questions, unlisted } = askValues(entity, stored, lists, changed);
  const isWhole =
    changesTitle || changed.scope === 'status' || unlisted.length > 0 || questions.length === 0;
  return [
    ...(isWhole
      ? [wholeWrite(entityCheck(entity, 'update', stored, lists.ofAction('update')))]
      : []),
    // The rule of 002 on both sides: nobody makes an entity theirs, or gives it, by a list of `update`.
    ...(newOwner !== undefined && lists.ofRelation(OWNER_TEAM_RELATION) === undefined
      ? [
          wholeWrite(entityCheck(entity, 'update', stored, GENERAL_RULE)),
          wholeWrite(entityCheck(entity, 'create', newOwner, GENERAL_RULE)),
        ]
      : []),
    ...questions,
  ];
}

export const askToDelete = (
  entity: EntityName,
  stored: EntityAuthzAttributes,
  lists: EntityLists,
): readonly EntityQuestion[] => [
  wholeWrite(entityCheck(entity, 'delete', stored, lists.ofAction('unregister'))),
];

/** Everything or nothing. The refusal has the names of the values, and never the values. */
export async function decide(
  { ask }: InsideDecision,
  questions: readonly EntityQuestion[],
): Promise<void> {
  const answers = await ask(questions.map(({ declaration }) => declaration));
  const refused = questions.filter((_question, index) => answers[index] !== true);
  if (refused.length === 0 && questions.length > 0) return;
  const isWhole = refused.some(({ fields }) => fields.length === 0);
  throw new AuthorizationError(isWhole ? [] : refused.flatMap(({ fields }) => fields).sort());
}
