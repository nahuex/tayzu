/**
 * The operation pipeline (tasks 6.2, 6.3; design D3, D5, D9, D11).
 * `defineCatalogOperation` is the **only** entry point a catalog operation
 * goes through: context validation, the operation span, the tenant
 * transaction, error mapping and sanitization, the `operation.duration`
 * histogram, and the mutation audit trail. There is no second path (design
 * D3): actor type is read here only as data (attribution, and the common
 * span attributes), never to select behavior, which is why this file is one
 * of the two the actor-type lint rule allowlists.
 *
 * The runtime flow:
 *
 * 1. `parseCatalogContext(rawContext)`. On failure: count
 *    `tayzu.catalog.context.rejections`, emit the WARN log
 *    `catalog.security.context_rejected`, and rethrow. No span starts, and
 *    the handler never runs.
 * 1a. `validateInput(input)`, when declared (003 design D5): input limits
 *    checked inside the span but before authorization and the tenant
 *    transaction, so a rejected input makes no Cerbos or database call. A
 *    thrown `CatalogError` is mapped as in step 4. Then `takePlace(ctx)`, when
 *    declared (005 design D5), whose place is freed when the operation ends.
 * 1b. Authorization (task 9.1, 002 design D10): Cerbos `CheckResources`,
 *    before the tenant transaction opens. A deny throws `AUTH_FORBIDDEN`,
 *    emits `catalog.security.authz_denied` and counts
 *    `tayzu.authz.decisions`. A missing or empty principal is a deny, and a
 *    Cerbos failure is never an allow.
 * 2. Start span `<spanPrefix>.<name>` (`catalog.<name>` by default) with the common
 *    attributes, and make it the active span for the rest of the operation.
 * 3. Run `withTenantTransaction(pool, ctx, (client) => handler({ ctx, client,
 *    input }))` (`@tayzu/db`, design D5). An operation made of other
 *    operations declares `compose` instead, which gets no connection (053
 *    design D2).
 * 4. On a thrown `CatalogError`: span status `ERROR`, `error.type` = the
 *    code, no exception event, the error's own message never reaches the
 *    span. Outcome `client_error`.
 * 5. On any other thrown value: span status `ERROR`, `error.type` =
 *    `'internal'`, and exactly one sanitized `exception` event (type,
 *    SQLSTATE, constraint, and the stack without its message line; design
 *    D11). The ERROR log `catalog.internal_error` carries the same
 *    attributes. Outcome `server_error`. The pipeline never fabricates a
 *    `CatalogError` for this case: the original value propagates unchanged.
 * 6. On success: outcome `success`. If the handler's result carries `audit`,
 *    emit `catalog.audit.mutation` (INFO) after the transaction has
 *    committed.
 * 7. In every case, record `tayzu.catalog.operation.duration`.
 */
import type { Attributes } from '@opentelemetry/api';
import { context, SpanStatusCode, trace } from '@opentelemetry/api';
import { SeverityNumber } from '@opentelemetry/api-logs';
import {
  buildAttributes,
  MAX_RESOURCES_PER_CHECK,
  RESOURCE_KINDS,
  teamsForAuthz,
  type CerbosClient,
  type ResourceKind,
} from '@tayzu/authz';
import { withTenantTransaction } from '@tayzu/db';
import { stacktraceWithoutMessage } from '@tayzu/observability/stacktrace';
import type { Pool, PoolClient } from 'pg';

import type { CatalogContext, Principal } from '../domain/context.js';
import { parseCatalogContext } from '../domain/context.js';
import {
  AuthorizationError,
  CatalogError,
  isAuthorizationError,
  isCatalogError,
  type CatalogErrorCode,
} from '../domain/errors.js';
import {
  BLUEPRINT_IDENTIFIER_PATTERN,
  ENTITY_IDENTIFIER_PATTERN,
  SCORECARD_IDENTIFIER_PATTERN,
  USER_BLUEPRINT_IDENTIFIER,
  guardIdentifier,
} from '../domain/identifiers.js';
import { SCORECARD_GROUP_IDENTIFIER_PATTERN } from '../domain/scorecard-group.js';
import { UUID_PATTERN } from '../domain/pagination.js';
import { USER_ENTITY_IDENTIFIER_PLACEHOLDER } from '../telemetry/contract.js';
import { pgErrorInfo } from '../persistence/db-errors.js';
import {
  authzCheckDurationHistogram,
  authzDecisionsCounter,
  authzErrorsCounter,
  contextRejectionsCounter,
  logger,
  operationDurationHistogram,
  tracer,
  validationFailuresCounter,
} from '../telemetry/instruments.js';

const TENANT_ATTRIBUTE = 'tayzu.tenant.id';
const ACTOR_TYPE_ATTRIBUTE = 'tayzu.actor.type';
const ACTOR_ID_ATTRIBUTE = 'tayzu.actor.id';
const ACTOR_ON_BEHALF_OF_TYPE_ATTRIBUTE = 'tayzu.actor.on_behalf_of.type';
const ACTOR_ON_BEHALF_OF_ID_ATTRIBUTE = 'tayzu.actor.on_behalf_of.id';
const OPERATION_ATTRIBUTE = 'tayzu.catalog.operation';
const OUTCOME_ATTRIBUTE = 'tayzu.catalog.outcome';
const ERROR_TYPE_ATTRIBUTE = 'error.type';
const AUTHZ_KIND_ATTRIBUTE = 'tayzu.authz.resource.kind';
const AUTHZ_CALL_ID_ATTRIBUTE = 'tayzu.authz.cerbos.call_id';
const AUTHZ_ACTION_ATTRIBUTE = 'tayzu.authz.action';
const AUTHZ_DECISION_ATTRIBUTE = 'tayzu.authz.decision';
const CONTEXT_REASON_ATTRIBUTE = 'tayzu.catalog.context.reason';

/**
 * design.md, Metrics table: `tayzu.catalog.validation.failures`'s allowed
 * `error.type` values ("Client-quality and misuse signal", SEC06). Every
 * other `CatalogError` code (`CATALOG_CONTEXT_REQUIRED`, `CATALOG_NOT_FOUND`,
 * `CATALOG_ALREADY_EXISTS`, `CATALOG_VERSION_CONFLICT`) never increments it.
 */
const VALIDATION_FAILURE_CODES: ReadonlySet<CatalogErrorCode> = new Set([
  'CATALOG_VALIDATION_FAILED',
  'CATALOG_REFERENCE_VIOLATION',
  'CATALOG_SCHEMA_INCOMPATIBLE',
  'CATALOG_LIMIT_EXCEEDED',
  'CATALOG_RESERVED_IDENTIFIER',
]);

type OperationOutcome = 'success' | 'client_error' | 'server_error';

export type MutationKind = 'created' | 'updated' | 'status_updated' | 'deleted' | 'detached';

interface MutationAuditBase {
  readonly mutation: MutationKind;
  readonly resourceIdentifier: string;
  readonly version: number;
}

/** Catalog data: the mutation also wrote a `catalog_change_event` row. */
interface CatalogDataMutationAudit extends MutationAuditBase {
  readonly resourceKind: 'blueprint' | 'entity';
  readonly blueprintIdentifier: string;
  readonly changeEventSeq: bigint;
}

/** 047 design D9: the layout of a blueprint, with no change event. */
interface LayoutMutationAudit extends MutationAuditBase {
  readonly resourceKind: 'layout';
  readonly blueprintIdentifier: string;
}

/** 012 design, observability contract: a scorecard, with no change event. */
interface ScorecardMutationAudit extends MutationAuditBase {
  readonly resourceKind: 'scorecard';
  readonly blueprintIdentifier: string;
}

/** 047 design D9: a saved view, with no change event; the audit tells a shared one from a personal one. */
interface SavedViewMutationAudit extends MutationAuditBase {
  readonly resourceKind: 'saved_view';
  readonly blueprintIdentifier: string;
  readonly visibility: 'personal' | 'shared';
}

/** 047 design D9: the organization's appearance, with no blueprint and no change event. */
interface AppearanceMutationAudit extends MutationAuditBase {
  readonly resourceKind: 'appearance';
}

/** 013 design D4: a group of scorecards, which has several blueprints and no change event. */
interface ScorecardGroupMutationAudit extends MutationAuditBase {
  readonly resourceKind: 'scorecard_group';
}

/** 057 design D5: more time for a rule of an entity, with no change event. Its reason is not here. */
interface RuleExceptionMutationAudit extends MutationAuditBase {
  readonly resourceKind: 'rule_exception';
  readonly blueprintIdentifier: string;
  readonly exception: {
    readonly state: string;
    readonly until: string;
    /** Internal ids. */
    readonly entityId: string;
    readonly scorecardId: string;
    readonly askedBy: Principal;
  };
}

/** 014 design D5: who writes the entities of a blueprint, with no change event. */
interface PermissionsMutationAudit extends MutationAuditBase {
  readonly resourceKind: 'blueprint_permissions';
  readonly blueprintIdentifier: string;
  readonly permissions: {
    /** The names of the actions. Those of the properties are of the tenant. */
    readonly changed: readonly string[];
    /** Internal ids of people and teams. */
    readonly added: readonly string[];
    readonly removed: readonly string[];
  };
}

/** design.md, log events table ("catalog.audit.mutation"): what a successful mutation reports. */
export type CatalogMutationAudit =
  | CatalogDataMutationAudit
  | LayoutMutationAudit
  | ScorecardMutationAudit
  | ScorecardGroupMutationAudit
  | SavedViewMutationAudit
  | RuleExceptionMutationAudit
  | PermissionsMutationAudit
  | AppearanceMutationAudit;

/**
 * `output` is what the operation returns to its caller. `audit`, present
 * only for a successful mutation, is consumed by the pipeline to emit
 * `catalog.audit.mutation` after commit; it is never returned to the caller.
 */
export interface CatalogOperationResult<Output> {
  readonly output: Output;
  /** A list when it changed several resources. */
  readonly audit?: CatalogMutationAudit | readonly CatalogMutationAudit[];
}

/** What a handler has to decide, over what it locked (014 design D3). */
export interface InsideDecision {
  /** Nobody decided yet: a handler that ends without asking is undone. */
  readonly isPending: boolean;
  /** An answer for each declaration, in their order. A missing one is a "no". */
  readonly ask: (declarations: readonly AuthorizationDeclaration[]) => Promise<readonly boolean[]>;
}

export interface CatalogOperationHandlerParams<Input> {
  readonly ctx: CatalogContext;
  /** From `withTenantTransaction`: `app.tenant_id` and `statement_timeout` are already set. */
  readonly client: PoolClient;
  readonly input: Input;
  /**
   * What `loadAttributes` returned for the authorization (task 13.6): `undefined`
   * when it found no entity or the operation has no `loadAttributes`. A handler
   * that writes re-verifies it after its own `FOR UPDATE`.
   */
  readonly authorizedAttributes: AuthorizationDeclaration['attributes'];
  readonly decision: InsideDecision;
}

export type CatalogOperationHandler<Input, Output> = (
  params: CatalogOperationHandlerParams<Input>,
) => Promise<CatalogOperationResult<Output>>;

/** The value of an attribute that Cerbos receives. A list is of identifiers (006 design D6). */
export type AuthorizationAttribute = string | number | boolean | readonly string[];

/** What an operation asks Cerbos: one action on one resource (design Q27). */
export interface AuthorizationDeclaration {
  readonly kind: ResourceKind;
  readonly action: string;
  readonly resourceId: string;
  /** Extra resource attributes; `tenantId` is always added from the context. */
  readonly attributes?: Readonly<Record<string, AuthorizationAttribute>>;
}

/**
 * Declares an operation authorized by a Cerbos `PlanResources` query plan the
 * handler folds into its own query (design D11), so the pipeline runs no
 * `CheckResources` for it. Still an explicit, mandatory declaration (Q27).
 */
export const PLAN_AUTHORIZED = { mode: 'plan' } as const;

/**
 * Declares an operation over a list, that asks Cerbos for each item inside and says nothing of
 * those that the caller may not use (056 design D1). As explicit and mandatory as the others.
 */
export const CHECKED_INSIDE = { mode: 'inside' } as const;

/**
 * Mandatory (design Q27): what the pipeline checks before the transaction. Receives the
 * still-untrusted input, so it must read it defensively.
 */
type OperationAuthorization<Input> =
  | ((params: { readonly ctx: CatalogContext; readonly input: Input }) => AuthorizationDeclaration)
  | typeof PLAN_AUTHORIZED;

interface CommonOperationOptions<Input> {
  /** For example `'entity.upsert'`: span `catalog.entity.upsert`, attribute value `'entity.upsert'`. */
  readonly name: string;
  /** The first part of the name of the span (004 design D9). `'catalog'` by default. */
  readonly spanPrefix?:
    'catalog' | 'integrations' | 'workflows' | 'workflowSecrets' | 'workflowInputs';
  /** The production connection pool this operation runs against. */
  readonly pool: Pool;
  /** The Cerbos client the authorization stage calls (design Q27). */
  readonly authz: CerbosClient;
  /**
   * Optional (003 design D5): checks the still-untrusted input before
   * authorization and the tenant transaction, so a rejected input makes no
   * database round trip. It throws a `CatalogError` to reject; it must be
   * pure (no I/O).
   */
  readonly validateInput?: (input: Input) => void;
  /**
   * Optional (005 design D5): takes a place among the calls in progress, after
   * `validateInput` and before any Cerbos call or connection. It throws a
   * `CatalogError` when there is none, else returns the function that frees it.
   */
  readonly takePlace?: (ctx: CatalogContext) => () => void;
  /**
   * Optional (011 design D4): slow work on the input, once the caller is authorized and before a
   * connection is taken. It throws a `CatalogError` to reject.
   */
  readonly prepare?: (params: {
    readonly ctx: CatalogContext;
    readonly input: Input;
  }) => Promise<void>;
  /**
   * Optional (053 design D4): the error to record and to throw for the one that ended
   * the operation, the commit included. Return the same one when it has no other meaning.
   */
  readonly mapError?: (error: unknown) => unknown;
  /**
   * Overrides `withTenantTransaction`'s default 5 s `statement_timeout`
   * (design D5). Design Risks: "`statement_timeout` raised only for this
   * operation (30 s)" -- used by `blueprints.update`'s compatibility check
   * (design D7), which streams every entity of a blueprint.
   */
  readonly statementTimeoutMs?: number;
  /**
   * Optional (design Q34): runs in its own tenant-scoped transaction before
   * the check and returns the entity attributes the check sends. Its
   * attributes win over the declaration's, except `tenantId`. Any failure
   * propagates, so the operation fails closed.
   */
  readonly loadAttributes?: (params: {
    readonly ctx: CatalogContext;
    readonly client: PoolClient;
    readonly input: Input;
  }) => Promise<AuthorizationDeclaration['attributes']>;
  /**
   * Optional (design Q53): when `loadAttributes` finds no entity, the check
   * uses this declaration instead (for `upsert`, a `create` with the new
   * entity's attributes). It may throw to fail closed.
   */
  readonly authorizationWhenMissing?: (params: {
    readonly ctx: CatalogContext;
    readonly input: Input;
  }) => AuthorizationDeclaration | Promise<AuthorizationDeclaration>;
  /**
   * Optional (design Q63): an additional check run after the main one, only
   * when `loadAttributes` found an entity. `stored` are the loaded
   * attributes. Return `undefined` when no extra check applies. It may throw
   * to fail closed.
   */
  readonly additionalAuthorization?: (params: {
    readonly ctx: CatalogContext;
    readonly input: Input;
    readonly stored: NonNullable<AuthorizationDeclaration['attributes']>;
  }) => AuthorizationDeclaration | undefined | Promise<AuthorizationDeclaration | undefined>;
}

/** What the operation does once it is authorized: exactly one of the two. */
type OperationBody<Input, Output> =
  | {
      readonly authorization: OperationAuthorization<Input>;
      readonly handler: CatalogOperationHandler<Input, Output>;
      /**
       * Optional (014 design D3): whether the handler decides, after its locks. It returns what has to be
       * allowed before that, in place of `authorization` and of the two below, or `undefined`.
       */
      readonly decidesInside?: (params: {
        readonly ctx: CatalogContext;
        readonly client: PoolClient;
        readonly input: Input;
      }) => Promise<AuthorizationDeclaration | undefined>;
      readonly compose?: undefined;
    }
  | {
      readonly authorization: OperationAuthorization<Input> | typeof CHECKED_INSIDE;
      readonly handler?: undefined;
      readonly decidesInside?: undefined;
      /**
       * For an operation made of other operations, each with its own transaction (053
       * design D2). It runs with no connection held, so that calls waiting for one
       * cannot block each other. The operations it calls emit their own audit.
       */
      readonly compose: (params: {
        readonly ctx: CatalogContext;
        readonly input: Input;
        /** As a handler receives it. */
        readonly authorizedAttributes: AuthorizationDeclaration['attributes'];
      }) => Promise<Output>;
    };

export type DefineCatalogOperationOptions<Input, Output> = CommonOperationOptions<Input> &
  OperationBody<Input, Output>;

/** Reads `error.details.reason`, falling back to `'invalid_actor'` if it is ever missing. */
function contextRejectionReason(error: CatalogError): string {
  const reason = error.details?.['reason'];
  return typeof reason === 'string' ? reason : 'invalid_actor';
}

/** Design D3 step 1: counts the rejection and emits the matching WARN log, with the same two attributes. */
function recordContextRejection(operationName: string, reason: string): void {
  const attributes: Attributes = {
    [OPERATION_ATTRIBUTE]: operationName,
    [CONTEXT_REASON_ATTRIBUTE]: reason,
  };
  contextRejectionsCounter.add(1, attributes);
  logger.emit({
    eventName: 'catalog.security.context_rejected',
    severityNumber: SeverityNumber.WARN,
    attributes,
  });
}

/**
 * Design D3 step 5, D11: sanitizes an unknown thrown value down to exactly
 * `exception.type`, `exception.stacktrace`, and (only when the driver
 * supplies them) `db.response.status_code` (SQLSTATE) and
 * `tayzu.db.constraint`. Never the error's `.message`, Postgres `detail` or
 * `where`, or any bind value.
 *
 * `code` and `constraint` are read through `pgErrorInfo`'s `.cause`-unwrapping
 * loop (`persistence/db-errors.ts`), not off the top-level thrown value: a
 * real database write goes through drizzle-orm's query builder
 * (`tx.execute(sql\`...\`)`), which wraps every failure in its own
 * `DrizzleQueryError` and moves the underlying `pg` `DatabaseError` (where
 * `code`/`constraint` actually live) to `error.cause`.
 */
function sanitizeUnknownError(error: unknown): Attributes {
  const exceptionType =
    typeof error === 'object' && error !== null ? error.constructor.name : typeof error;

  const attributes: Record<string, string> = {
    'exception.type': exceptionType,
    'exception.stacktrace': stacktraceWithoutMessage(error),
  };

  const info = pgErrorInfo(error);
  if (info.code !== undefined) {
    attributes['db.response.status_code'] = info.code;
  }
  if (info.constraint !== undefined) {
    attributes['tayzu.db.constraint'] = info.constraint;
  }

  return attributes;
}

function emitInternalErrorLog(operationName: string, sanitized: Attributes): void {
  logger.emit({
    eventName: 'catalog.internal_error',
    severityNumber: SeverityNumber.ERROR,
    attributes: {
      [OPERATION_ATTRIBUTE]: operationName,
      ...sanitized,
    },
  });
}

/**
 * A `_user` entity's identifier is the member's email (or a service account's
 * id), so telemetry and Cerbos requests carry one fixed placeholder instead
 * (043 Q107, Q113, Q119). Other blueprints keep their identifier.
 */
export function maskUserIdentifier(blueprint: string, identifier: string): string {
  return blueprint === USER_BLUEPRINT_IDENTIFIER ? USER_ENTITY_IDENTIFIER_PLACEHOLDER : identifier;
}

/**
 * Design.md, log events table: `catalog.audit.mutation`, emitted after the transaction commits.
 * The blueprint, the change-event sequence and the visibility are absent when the resource has
 * none (047 D9).
 */
export function emitAuditMutationLog(
  ctx: CatalogContext,
  audit: CatalogMutationAudit | readonly CatalogMutationAudit[],
): void {
  for (const each of [audit].flat()) emitOneAudit(ctx, each);
}

function emitOneAudit(ctx: CatalogContext, audit: CatalogMutationAudit): void {
  const attributes: Record<string, string | number | string[]> = {
    [TENANT_ATTRIBUTE]: ctx.tenantId,
    [ACTOR_TYPE_ATTRIBUTE]: ctx.actor.type,
    [ACTOR_ID_ATTRIBUTE]: ctx.actor.id,
    'tayzu.catalog.mutation': audit.mutation,
    'tayzu.catalog.resource.kind': audit.resourceKind,
    'tayzu.catalog.resource.identifier':
      audit.resourceKind === 'entity'
        ? maskUserIdentifier(audit.blueprintIdentifier, audit.resourceIdentifier)
        : audit.resourceIdentifier,
    'tayzu.catalog.version': audit.version,
  };
  if ('blueprintIdentifier' in audit) {
    attributes['tayzu.catalog.blueprint.identifier'] = audit.blueprintIdentifier;
  }
  if (audit.resourceKind === 'blueprint' || audit.resourceKind === 'entity') {
    attributes['tayzu.catalog.change_event.seq'] = Number(audit.changeEventSeq);
  }
  if (audit.resourceKind === 'saved_view') {
    attributes['tayzu.catalog.view.visibility'] = audit.visibility;
  }
  if (audit.resourceKind === 'rule_exception') {
    const { state, until, entityId, scorecardId, askedBy } = audit.exception;
    attributes['tayzu.catalog.rule_exception.state'] = state;
    attributes['tayzu.catalog.rule_exception.until'] = until;
    attributes['tayzu.catalog.rule_exception.entity.id'] = entityId;
    attributes['tayzu.catalog.rule_exception.scorecard.id'] = scorecardId;
    attributes['tayzu.catalog.rule_exception.asked_by.type'] = askedBy.type;
    attributes['tayzu.catalog.rule_exception.asked_by.id'] = askedBy.id;
  }
  if (audit.resourceKind === 'blueprint_permissions') {
    const { changed, added, removed } = audit.permissions;
    attributes['tayzu.catalog.permissions.changed'] = [...changed];
    attributes['tayzu.catalog.permissions.added'] = [...added];
    attributes['tayzu.catalog.permissions.removed'] = [...removed];
  }

  const onBehalfOf = ctx.actor.onBehalfOf;
  if (onBehalfOf) {
    attributes[ACTOR_ON_BEHALF_OF_TYPE_ATTRIBUTE] = onBehalfOf.type;
    attributes[ACTOR_ON_BEHALF_OF_ID_ATTRIBUTE] = onBehalfOf.id;
  }

  logger.emit({
    eventName: 'catalog.audit.mutation',
    severityNumber: SeverityNumber.INFO,
    attributes,
  });
}

interface RecordOperationDurationParams {
  readonly operationName: string;
  readonly ctx: CatalogContext;
  readonly outcome: OperationOutcome;
  readonly durationSeconds: number;
  readonly errorType?: string;
}

/** Design.md, Metrics table: `tayzu.catalog.operation.duration`, recorded in every case (step 7). */
function recordOperationDuration(params: RecordOperationDurationParams): void {
  const attributes: Record<string, string> = {
    [OPERATION_ATTRIBUTE]: params.operationName,
    [OUTCOME_ATTRIBUTE]: params.outcome,
    [TENANT_ATTRIBUTE]: params.ctx.tenantId,
    [ACTOR_TYPE_ATTRIBUTE]: params.ctx.actor.type,
  };
  if (params.errorType !== undefined) {
    attributes[ERROR_TYPE_ATTRIBUTE] = params.errorType;
  }
  operationDurationHistogram.record(params.durationSeconds, attributes);
}

/**
 * A string field of the still-untrusted input, or `'_'` when it is not one.
 * Cerbos needs a non-empty resource id; a malformed input is rejected by the
 * handler's own validation once the check allows it.
 */
export function inputString(input: unknown, key: string): string {
  if (typeof input !== 'object' || input === null) return '_';
  const value = (input as Record<string, unknown>)[key];
  return typeof value === 'string' && value.length > 0 ? value : '_';
}

/** 048 design D10 (Q32): the pattern each guarded resource id and attribute must match. */
const GUARDED_RESOURCE_ID_PATTERNS: Readonly<Partial<Record<ResourceKind, RegExp>>> = {
  [RESOURCE_KINDS.catalogBlueprint]: BLUEPRINT_IDENTIFIER_PATTERN,
  [RESOURCE_KINDS.catalogEntity]: ENTITY_IDENTIFIER_PATTERN,
  [RESOURCE_KINDS.team]: ENTITY_IDENTIFIER_PATTERN,
  [RESOURCE_KINDS.blueprintLayout]: BLUEPRINT_IDENTIFIER_PATTERN,
  [RESOURCE_KINDS.savedView]: UUID_PATTERN,
  [RESOURCE_KINDS.scorecard]: SCORECARD_IDENTIFIER_PATTERN,
  [RESOURCE_KINDS.scorecardGroup]: SCORECARD_GROUP_IDENTIFIER_PATTERN,
  [RESOURCE_KINDS.scorecardException]: UUID_PATTERN,
  [RESOURCE_KINDS.organizationAppearance]: /^appearance$/,
  [RESOURCE_KINDS.integration]: UUID_PATTERN,
  // The one of a workflow has no `_` before it, as a blueprint can.
  [RESOURCE_KINDS.workflow]: /^[A-Za-z][A-Za-z0-9_-]{0,63}$/,
  [RESOURCE_KINDS.workflowRun]: UUID_PATTERN,
  // The name of a secret stays here (006 design D11).
  [RESOURCE_KINDS.workflowSecret]: /^secrets$/,
  [RESOURCE_KINDS.workflowInput]: UUID_PATTERN,
};
const GUARDED_ATTRIBUTE_PATTERNS: Readonly<Record<string, RegExp>> = {
  blueprintId: BLUEPRINT_IDENTIFIER_PATTERN,
  ownerTeam: ENTITY_IDENTIFIER_PATTERN,
  visibility: /^(?:shared|personal)$/,
};

/**
 * 048 design D10 (Q32): shape-guards the resource id and the `blueprintId`,
 * `ownerTeam` and `visibility` attributes of a Cerbos check, so a value that is
 * not valid reaches the engine (and its decision log) as the fixed
 * `_`, which matches no grant: no blueprint can be called `_`, and `teamsForAuthz`
 * leaves it out of the caller's teams (053 design D6). Valid values, the fixed ids
 * and the masked `_user` placeholder pass unchanged. `viewOwnerId` is not guarded: it
 * is a trusted actor id, never caller text (047 design D7). Pure; returns a
 * null-prototype copy.
 */
export function guardCheckResource(
  kind: ResourceKind,
  id: string,
  attributes: Readonly<Record<string, AuthorizationAttribute>> | undefined,
): { id: string; attributes: Record<string, string | number | boolean | string[]> } {
  const idPattern = GUARDED_RESOURCE_ID_PATTERNS[kind];
  const guarded = Object.create(null) as Record<string, string | number | boolean | string[]>;
  for (const [key, value] of Object.entries(attributes ?? {})) {
    const pattern = Object.hasOwn(GUARDED_ATTRIBUTE_PATTERNS, key)
      ? GUARDED_ATTRIBUTE_PATTERNS[key]
      : undefined;
    if (pattern !== undefined) guarded[key] = guardIdentifier(value, pattern);
    else guarded[key] = typeof value === 'object' ? [...value] : value;
  }
  return {
    id: idPattern === undefined ? id : guardIdentifier(id, idPattern),
    attributes: guarded,
  };
}

/**
 * The Cerbos `CheckResources` request of one declaration, with its resource
 * guarded. Every check of the catalog that names its resource is built here.
 */
export function buildCheckRequest(ctx: CatalogContext, declaration: AuthorizationDeclaration) {
  const { kind, action } = declaration;
  const resource = guardCheckResource(kind, declaration.resourceId, declaration.attributes);
  return {
    principal: {
      id: ctx.actor.id,
      roles: [...(ctx.principal?.roles ?? [])],
      attr: buildAttributes(ctx.tenantId, {
        teams: teamsForAuthz(ctx.principal?.teams),
        moderatedBlueprints: [...(ctx.principal?.moderatedBlueprints ?? [])],
      }),
    },
    resources: [
      {
        resource: {
          kind,
          id: resource.id,
          attr: buildAttributes(ctx.tenantId, resource.attributes),
        },
        actions: [action],
      },
    ],
  };
}

/**
 * One `CheckResources` for up to `MAX_RESOURCES_PER_CHECK` declarations of the same kind and action,
 * with an answer for each, in their order. A principal without roles gets a "no" with no call.
 */
async function check(
  authz: CerbosClient,
  ctx: CatalogContext,
  declarations: readonly AuthorizationDeclaration[],
): Promise<readonly boolean[]> {
  const [first] = declarations;
  if (first === undefined) return [];
  const { kind, action } = first;
  const requests = declarations.map((declaration) => buildCheckRequest(ctx, declaration));
  const principal = requests[0]?.principal;
  const startedAtMillis = Date.now();

  const parentContext = context.active();
  let answers = declarations.map(() => false);
  if (principal !== undefined && principal.roles.length > 0) {
    const { results } = await tracer.startActiveSpan('authz.check', async (checkSpan) => {
      checkSpan.setAttributes({ [AUTHZ_KIND_ATTRIBUTE]: kind, [AUTHZ_ACTION_ATTRIBUTE]: action });
      try {
        const checked = await authz.checkResources({
          principal,
          resources: requests.flatMap(({ resources }) => resources),
        });
        // Correlates the Cerbos decision log with the trace (design D14).
        const callId = checked.cerbosCallId;
        if (callId !== '') {
          checkSpan.setAttribute(AUTHZ_CALL_ID_ATTRIBUTE, callId);
          trace.getSpan(parentContext)?.setAttribute(AUTHZ_CALL_ID_ATTRIBUTE, callId);
        }
        return checked;
      } finally {
        checkSpan.end();
      }
    });
    answers = declarations.map((_each, index) => results[index]?.isAllowed(action) === true);
  }
  authzCheckDurationHistogram.record(elapsedSeconds(startedAtMillis), {
    [AUTHZ_KIND_ATTRIBUTE]: kind,
  });
  return answers;
}

/**
 * Design D10: `CheckResources` for one action. Never allows on a missing
 * principal (no Cerbos call is made), and a Cerbos failure propagates as an
 * unknown error, which the pipeline records sanitized and never turns into
 * an allow.
 */
async function authorize(
  authz: CerbosClient,
  ctx: CatalogContext,
  declaration: AuthorizationDeclaration,
): Promise<void> {
  const [allowed = false] = await check(authz, ctx, [declaration]);
  recordAuthzDecision(ctx, declaration.kind, declaration.action, allowed);
  if (!allowed) throw new AuthorizationError();
}

/** The questions of one write (014 design D3). Those of one action count as one decision. */
async function authorizeEach(
  authz: CerbosClient,
  ctx: CatalogContext,
  declarations: readonly AuthorizationDeclaration[],
): Promise<readonly boolean[]> {
  const answers = declarations.map(() => false);
  for (const action of new Set(declarations.map((declaration) => declaration.action))) {
    const own = declarations.flatMap((declaration, index) =>
      declaration.action === action ? [{ declaration, index }] : [],
    );
    for (let start = 0; start < own.length; start += MAX_RESOURCES_PER_CHECK) {
      const group = own.slice(start, start + MAX_RESOURCES_PER_CHECK);
      const allowed = await check(
        authz,
        ctx,
        group.map(({ declaration }) => declaration),
      );
      for (const [place, { index }] of group.entries()) answers[index] = allowed[place] === true;
    }
    const [first] = own;
    if (first !== undefined) {
      const isAllowed = own.every(({ index }) => answers[index] === true);
      recordAuthzDecision(ctx, first.declaration.kind, action, isAllowed);
    }
  }
  return answers;
}

/**
 * Counts one authorization decision and, on a deny, emits
 * `catalog.security.authz_denied`. Shared with the identity router (043 task
 * 5.3), so there is a single instrument. Carries opaque identifiers only.
 */
export function recordAuthzDecision(
  ctx: {
    readonly tenantId: string;
    readonly actor: { readonly type: string; readonly id: string };
  },
  kind: string,
  action: string,
  allowed: boolean,
): void {
  authzDecisionsCounter.add(1, {
    [TENANT_ATTRIBUTE]: ctx.tenantId,
    [AUTHZ_KIND_ATTRIBUTE]: kind,
    [AUTHZ_ACTION_ATTRIBUTE]: action,
    [AUTHZ_DECISION_ATTRIBUTE]: allowed ? 'allow' : 'deny',
  });
  if (allowed) return;

  logger.emit({
    eventName: 'catalog.security.authz_denied',
    severityNumber: SeverityNumber.WARN,
    attributes: {
      [TENANT_ATTRIBUTE]: ctx.tenantId,
      [ACTOR_TYPE_ATTRIBUTE]: ctx.actor.type,
      [ACTOR_ID_ATTRIBUTE]: ctx.actor.id,
      [AUTHZ_KIND_ATTRIBUTE]: kind,
      [AUTHZ_ACTION_ATTRIBUTE]: action,
    },
  });
}

/**
 * Counts one authorization-engine error, apart from `tayzu.authz.decisions`, so an outage
 * is never read as a deny (048 design D11). Resource kind and action only.
 */
export function recordAuthzError(kind: string, action: string): void {
  authzErrorsCounter.add(1, {
    [AUTHZ_KIND_ATTRIBUTE]: kind,
    [AUTHZ_ACTION_ATTRIBUTE]: action,
  });
}

function elapsedSeconds(startedAtMillis: number): number {
  return (Date.now() - startedAtMillis) / 1000;
}

/**
 * Declares one catalog operation. There is no other way to build the
 * function a service or API layer calls (design D3).
 */
export function defineCatalogOperation<Input, Output>(
  options: DefineCatalogOperationOptions<Input, Output>,
): (rawContext: unknown, input: Input) => Promise<Output> {
  const {
    name,
    spanPrefix = 'catalog',
    pool,
    statementTimeoutMs,
    authz,
    authorization,
    validateInput,
    takePlace,
    prepare,
    mapError = (error) => error,
    loadAttributes,
    decidesInside,
    authorizationWhenMissing,
    additionalAuthorization,
  } = options;
  const spanName = `${spanPrefix}.${name}`;

  return async function catalogOperation(rawContext: unknown, input: Input): Promise<Output> {
    let ctx: CatalogContext;
    try {
      ctx = parseCatalogContext(rawContext);
    } catch (error) {
      if (isCatalogError(error) && error.code === 'CATALOG_CONTEXT_REQUIRED') {
        recordContextRejection(name, contextRejectionReason(error));
      }
      throw error;
    }

    const span = tracer.startSpan(spanName, {
      attributes: {
        [TENANT_ATTRIBUTE]: ctx.tenantId,
        [ACTOR_TYPE_ATTRIBUTE]: ctx.actor.type,
        [ACTOR_ID_ATTRIBUTE]: ctx.actor.id,
        [OPERATION_ATTRIBUTE]: name,
      },
    });
    const startedAtMillis = Date.now();

    return context.with(trace.setSpan(context.active(), span), async () => {
      let freePlace: (() => void) | undefined;
      try {
        validateInput?.(input);
        freePlace = takePlace?.(ctx);
        let authorized: AuthorizationDeclaration['attributes'];
        let isPending = false;
        if (typeof authorization === 'function') {
          const declaration = authorization({ ctx, input });
          const { loaded, first } =
            loadAttributes === undefined
              ? {}
              : await withTenantTransaction(pool, ctx, async (client) => ({
                  loaded: await loadAttributes({ ctx, client, input }),
                  first: await decidesInside?.({ ctx, client, input }),
                }));
          authorized = loaded;
          isPending = first !== undefined;
          const withLoaded = (own: AuthorizationDeclaration): AuthorizationDeclaration =>
            loaded === undefined ? own : { ...own, attributes: { ...own.attributes, ...loaded } };
          if (first !== undefined) {
            await authorize(authz, ctx, withLoaded(first));
          } else if (loaded === undefined) {
            const isMissing =
              loadAttributes !== undefined && authorizationWhenMissing !== undefined;
            await authorize(
              authz,
              ctx,
              isMissing ? await authorizationWhenMissing({ ctx, input }) : declaration,
            );
          } else {
            await authorize(authz, ctx, withLoaded(declaration));
            const extra = await additionalAuthorization?.({ ctx, input, stored: loaded });
            if (extra !== undefined) await authorize(authz, ctx, extra);
          }
        }
        await prepare?.({ ctx, input });
        const result: CatalogOperationResult<Output> =
          options.compose !== undefined
            ? { output: await options.compose({ ctx, input, authorizedAttributes: authorized }) }
            : await withTenantTransaction(
                pool,
                ctx,
                async (client) => {
                  let isDecided = !isPending;
                  const decision: InsideDecision = {
                    isPending,
                    ask: (declarations) => {
                      isDecided = true;
                      return authorizeEach(authz, ctx, declarations);
                    },
                  };
                  const handled = await options.handler({
                    ctx,
                    client,
                    input,
                    authorizedAttributes: authorized,
                    decision,
                  });
                  // The transaction is undone.
                  if (!isDecided) throw new AuthorizationError();
                  return handled;
                },
                { statementTimeoutMs },
              );

        if (result.audit) {
          emitAuditMutationLog(ctx, result.audit);
        }
        recordOperationDuration({
          operationName: name,
          ctx,
          outcome: 'success',
          durationSeconds: elapsedSeconds(startedAtMillis),
        });
        span.end();
        return result.output;
      } catch (thrown) {
        const error = mapError(thrown);
        span.setStatus({ code: SpanStatusCode.ERROR });

        if (isAuthorizationError(error)) {
          span.setAttribute(ERROR_TYPE_ATTRIBUTE, error.code);
          recordOperationDuration({
            operationName: name,
            ctx,
            outcome: 'client_error',
            durationSeconds: elapsedSeconds(startedAtMillis),
            errorType: error.code,
          });
        } else if (isCatalogError(error)) {
          span.setAttribute(ERROR_TYPE_ATTRIBUTE, error.code);
          if (VALIDATION_FAILURE_CODES.has(error.code)) {
            validationFailuresCounter.add(1, {
              [TENANT_ATTRIBUTE]: ctx.tenantId,
              [OPERATION_ATTRIBUTE]: name,
              [ERROR_TYPE_ATTRIBUTE]: error.code,
            });
          }
          recordOperationDuration({
            operationName: name,
            ctx,
            outcome: 'client_error',
            durationSeconds: elapsedSeconds(startedAtMillis),
            errorType: error.code,
          });
        } else {
          span.setAttribute(ERROR_TYPE_ATTRIBUTE, 'internal');
          const sanitized = sanitizeUnknownError(error);
          span.addEvent('exception', sanitized);
          emitInternalErrorLog(name, sanitized);
          recordOperationDuration({
            operationName: name,
            ctx,
            outcome: 'server_error',
            durationSeconds: elapsedSeconds(startedAtMillis),
            errorType: 'internal',
          });
        }

        span.end();
        throw error;
      } finally {
        freePlace?.();
      }
    });
  };
}
