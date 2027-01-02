/**
 * The host-supplied catalog context (spec Conventions, "Catalog context";
 * design D3). `parseCatalogContext` fails closed: it never defaults a
 * missing `tenantId`, never invents an actor, and never accepts a shape it
 * cannot fully validate.
 */
import { CatalogError } from './errors.js';
import { ENTITY_IDENTIFIER_PATTERN } from './identifiers.js';

export type ActorType = 'user' | 'agent' | 'integration' | 'system' | 'workflow';

export interface Principal {
  type: ActorType;
  id: string;
}

/** Who caused what a workflow does. */
export interface ChangeCause {
  /** `null` for a schedule. */
  readonly by: readonly Principal[] | null;
  /** There is somebody that nobody knows. */
  readonly unknown: boolean;
}

/**
 * A `type` alias, not an `interface`: a value of this shape must remain
 * structurally assignable to `Record<string, unknown>` at call sites (the
 * raw, host-supplied context an oRPC client forwards per call, `api/router.ts`),
 * which TypeScript only allows for object types without an index-signature
 * check quirk that `interface` triggers.
 */
export type CatalogContext = {
  tenantId: string;
  actor: Principal & { onBehalfOf?: Principal };
  /** Of a workflow. It is kept with what it changes, and nobody sees it (060 design D3). */
  cause?: ChangeCause;
  /**
   * Host-supplied authorization attributes (002 design Q26), filled only by
   * `resolveContext`. Missing or empty `roles` makes Cerbos deny; no default
   * role is ever invented.
   */
  principal?: AuthorizationPrincipal;
  /**
   * The session of a person, from the host (004 design D2). It never reaches
   * Cerbos, telemetry or an address.
   */
  sessionId?: string;
};

export interface AuthorizationPrincipal {
  roles: readonly string[];
  teams?: readonly string[];
  moderatedBlueprints?: readonly string[];
  /**
   * The identifier of the caller's `_user` entity (005 D4). It is an email, so
   * it never reaches Cerbos or telemetry.
   */
  userIdentifier?: string;
}

const TENANT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const ACTOR_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;
const SESSION_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;

/**
 * The allowed actor types (spec Conventions). Membership is checked on a
 * value read out with bracket access, never on `<...>.type` itself, so the
 * actor type stays a validated piece of data rather than a code-path switch
 * (design D3).
 */
export const ACTOR_TYPES: ReadonlySet<string> = new Set([
  'user',
  'agent',
  'integration',
  'system',
  'workflow',
]);

/** A workflow acts for somebody, and nobody acts for a workflow (006 design D7). */
const ON_BEHALF_OF_TYPES: ReadonlySet<string> = new Set(['user', 'agent', 'integration', 'system']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rejectContext(reason: 'missing_tenant' | 'invalid_actor'): never {
  throw new CatalogError('CATALOG_CONTEXT_REQUIRED', 'Catalog context is missing or invalid', {
    details: { reason },
  });
}

/**
 * Validates the shape shared by `actor` and `actor.onBehalfOf`. Returns a
 * fresh `Principal`, or `undefined` when the value is not well-formed.
 */
function parsePrincipal(value: unknown, types: ReadonlySet<string>): Principal | undefined {
  if (!isRecord(value)) return undefined;

  const type = value['type'];
  const id = value['id'];

  if (typeof type !== 'string' || !types.has(type)) return undefined;
  if (typeof id !== 'string' || !ACTOR_ID_PATTERN.test(id)) return undefined;

  return { type: type as ActorType, id };
}

/** A malformed one is of somebody that nobody knows, and not of nobody. */
function parseCause(value: unknown): ChangeCause {
  const lost = { by: null, unknown: true };
  if (!isRecord(value) || typeof value['unknown'] !== 'boolean') return lost;
  const { by, unknown } = value;
  if (by === null) return { by, unknown };
  if (!Array.isArray(by)) return lost;
  const known = by.map((one) => parsePrincipal(one, ACTOR_TYPES));
  return known.every((one) => one !== undefined) ? { by: known, unknown } : lost;
}

/** A fresh array when `value` is an array of strings, otherwise `undefined`. */
function parseStringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items: unknown[] = value;
  if (!items.every((item): item is string => typeof item === 'string')) return undefined;
  return [...items];
}

/**
 * A malformed `principal` is dropped, never repaired: the missing principal
 * then denies at the authorization stage (fail closed, design Q26). A malformed
 * `userIdentifier` grants nothing, so it drops only itself (005 D4).
 */
function parseAuthorizationPrincipal(value: unknown): AuthorizationPrincipal | undefined {
  if (!isRecord(value)) return undefined;
  const roles = parseStringList(value['roles']);
  if (!roles) return undefined;
  const principal: AuthorizationPrincipal = { roles };
  if (value['teams'] !== undefined) {
    const teams = parseStringList(value['teams']);
    if (!teams) return undefined;
    principal.teams = teams;
  }
  if (value['moderatedBlueprints'] !== undefined) {
    const moderatedBlueprints = parseStringList(value['moderatedBlueprints']);
    if (!moderatedBlueprints) return undefined;
    principal.moderatedBlueprints = moderatedBlueprints;
  }
  const userIdentifier = value['userIdentifier'];
  if (typeof userIdentifier === 'string' && ENTITY_IDENTIFIER_PATTERN.test(userIdentifier)) {
    principal.userIdentifier = userIdentifier;
  }
  return principal;
}

export function parseCatalogContext(input: unknown): CatalogContext {
  if (!isRecord(input)) rejectContext('missing_tenant');

  const tenantId = input['tenantId'];
  if (typeof tenantId !== 'string' || !TENANT_ID_PATTERN.test(tenantId)) {
    rejectContext('missing_tenant');
  }

  const rawActor = input['actor'];
  const actor = parsePrincipal(rawActor, ACTOR_TYPES);
  if (!actor) rejectContext('invalid_actor');

  const context: CatalogContext = { tenantId, actor };

  if (isRecord(rawActor) && 'onBehalfOf' in rawActor) {
    const onBehalfOf = parsePrincipal(rawActor['onBehalfOf'], ON_BEHALF_OF_TYPES);
    if (!onBehalfOf) rejectContext('invalid_actor');
    context.actor = { ...actor, onBehalfOf };
  }

  if (input['cause'] !== undefined) context.cause = parseCause(input['cause']);

  const principal = parseAuthorizationPrincipal(input['principal']);
  if (principal) context.principal = principal;

  // A malformed one is dropped: what needs a session then refuses.
  const sessionId = input['sessionId'];
  if (typeof sessionId === 'string' && SESSION_ID_PATTERN.test(sessionId)) {
    context.sessionId = sessionId;
  }

  return context;
}
