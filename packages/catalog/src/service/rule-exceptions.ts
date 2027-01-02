/**
 * More time for a rule that an entity does not pass (057 design D4, D5): somebody asks, and another
 * person decides. No change event is written, and the level stays as it is.
 */
import { trace } from '@opentelemetry/api';
import { type CerbosClient, RESOURCE_KINDS } from '@tayzu/authz';
import { withTenantTransaction } from '@tayzu/db';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool, PoolClient } from 'pg';
import { uuidv7 } from 'uuidv7';

import type { CatalogContext, Principal } from '../domain/context.js';
import { invalidField, limitExceeded, parseObject } from '../domain/customization-document.js';
import { CatalogError } from '../domain/errors.js';
import {
  BLUEPRINT_IDENTIFIER_PATTERN,
  guardIdentifier,
  SCORECARD_IDENTIFIER_PATTERN,
} from '../domain/identifiers.js';
import { defaultCatalogLimits, type CatalogLimits } from '../domain/limits.js';
import {
  assertCursorLength,
  decodeCursor,
  encodeCursor,
  invalidCursor,
  UUID_PATTERN,
} from '../domain/pagination.js';
import { deadlineOf, hasDeadline, ruleBasisOf } from '../domain/rule-deadline.js';
import {
  assertGivesTime,
  type ExceptionState,
  parseExceptionRequest,
  stateAt,
} from '../domain/rule-exception.js';
import { appendAuditEvent } from '../persistence/audit-events.js';
import { selectBlueprintRow } from '../persistence/blueprints-repository.js';
import { selectEntityRow } from '../persistence/entities-repository.js';
import {
  endExceptions,
  holdDeadlines,
  saveDeadlines,
  selectDeadlines,
  selectOpenExceptions,
} from '../persistence/rule-deadlines-repository.js';
import {
  countWaiting,
  countWaitingExceptions,
  type ExceptionAnchor,
  type ExceptionRow,
  deleteUndecided,
  insertException,
  saveException,
  selectException,
  selectExceptionsPage,
} from '../persistence/rule-exceptions-repository.js';
import { keepRows } from '../persistence/rule-results-repository.js';
import { selectScorecardRow } from '../persistence/scorecards-repository.js';
import { countException } from '../telemetry/rule-deadlines.js';
import { callerMay, callerMayEach } from './caller-may.js';
import {
  assertAuthorizedStateUnchanged,
  loadEntityAuthzAttributes,
} from './entity-authz-attributes.js';
import { planEntityList } from './entity-list-plan.js';
import { entityUpdateCheck, entityViewCheck } from './entity-view.js';
import { loadFilterBlueprint } from './filter-blueprints.js';
import {
  type AuthorizationDeclaration,
  type CatalogMutationAudit,
  defineCatalogOperation,
  inputString,
  PLAN_AUTHORIZED,
} from './pipeline.js';
import { assertPageSize, withinTime } from './scorecard-reads.js';

/** The names of the members of the organization of `ctx`, by id. Only the host knows them. */
export type ReadMemberNames = (
  ctx: CatalogContext,
  ids: readonly string[],
) => Promise<ReadonlyMap<string, string>>;

export interface AskExceptionInput {
  readonly blueprint: string;
  readonly entity: string;
  readonly scorecard: string;
  readonly rule: string;
  readonly reason: string;
  /** A date and a time with their zone. */
  readonly until: string;
}
export interface ExceptionInput {
  readonly exception: string;
}
export interface ListExceptionsInput {
  readonly blueprint: string;
  readonly scorecard: string;
  readonly pageSize?: number;
  readonly cursor?: string;
}

/** Somebody. Its name is `null` when there is none, or when the person is not here any more. */
export interface NamedActor {
  readonly type: Principal['type'];
  readonly id: string;
  readonly name: string | null;
}

export interface RuleExceptionOutput {
  readonly id: string;
  readonly rule: string;
  readonly reason: string;
  readonly until: string;
  readonly state: ExceptionState;
  readonly askedAt: string;
  readonly askedBy: NamedActor;
  readonly askedFor?: NamedActor;
  /** False when nobody knows who is behind the program that asked. */
  readonly isPersonKnown: boolean;
  readonly decidedAt?: string;
  readonly decidedBy?: NamedActor;
  /** To approve or refuse one that waits, or to take back an approved one. */
  readonly canDecide: boolean;
  readonly canWithdraw: boolean;
}

export interface ExceptionOutput {
  readonly id: string;
  readonly state: ExceptionState;
}

export interface ListExceptionsOutput {
  readonly items: readonly (RuleExceptionOutput & {
    readonly entity: { readonly identifier: string; readonly title: string };
  })[];
  readonly cursor?: string;
}

export interface WaitingExceptionsOutput {
  readonly items: readonly {
    readonly blueprint: string;
    readonly scorecard: string;
    readonly count: number;
  }[];
}

export interface CreateRuleExceptionServiceOptions {
  readonly pool: Pool;
  readonly authz: CerbosClient;
  readonly readNames?: ReadMemberNames;
  readonly limits?: CatalogLimits;
  /** Of a list. */
  readonly statementTimeoutMs?: number;
}

type Operation<Input, Output> = (rawContext: unknown, input: Input) => Promise<Output>;

export interface RuleExceptionService {
  readonly ask: Operation<AskExceptionInput, ExceptionOutput>;
  readonly withdraw: Operation<ExceptionInput, ExceptionOutput>;
  readonly approve: Operation<ExceptionInput, ExceptionOutput>;
  readonly reject: Operation<ExceptionInput, ExceptionOutput>;
  readonly revoke: Operation<ExceptionInput, ExceptionOutput>;
  readonly list: Operation<ListExceptionsInput, ListExceptionsOutput>;
  /** How many wait for the caller, by scorecard. */
  readonly waiting: Operation<Record<string, never>, WaitingExceptionsOutput>;
}

const notFound = (what = 'Exception'): CatalogError =>
  new CatalogError('CATALOG_NOT_FOUND', `${what} not found`);

const closed = (): CatalogError =>
  new CatalogError('RULE_EXCEPTION_CLOSED', 'It does not wait for this decision');

const actorOf = (
  type: Principal['type'] | null,
  id: string | null,
): Pick<Principal, 'type' | 'id'> | undefined =>
  type === null || id === null ? undefined : { type, id };

const askedByOf = (row: ExceptionRow) => ({ type: row.asked_by_type, id: row.asked_by_id });
const askedForOf = (row: ExceptionRow) => actorOf(row.asked_for_type, row.asked_for_id);

/** Who asked, or the person for whom somebody asked. */
const isAskerOf = (row: ExceptionRow, { type, id }: CatalogContext['actor']): boolean =>
  [askedByOf(row), askedForOf(row)].some((asker) => asker?.type === type && asker.id === id);

type Decision = 'approve' | 'reject' | 'revoke' | 'withdraw';

const attributesFor = (ctx: CatalogContext, blueprintId: string, isAsker: boolean) => ({
  blueprintId,
  isAsker,
  deciderType: ctx.actor.type,
});

const checkOf = (
  ctx: CatalogContext,
  row: ExceptionRow,
  action: Decision,
): AuthorizationDeclaration => ({
  kind: RESOURCE_KINDS.scorecardException,
  action,
  resourceId: row.id,
  attributes: attributesFor(ctx, row.blueprint, isAskerOf(row, ctx.actor)),
});

/** What the page of one can offer: nothing when it is over. */
function offerOf(ctx: CatalogContext, row: ExceptionRow, now: Date): Decision | undefined {
  const state = stateAt(row.state, new Date(row.until), now);
  if (state === 'waiting') return isAskerOf(row, ctx.actor) ? 'withdraw' : 'approve';
  return state === 'approved' ? 'revoke' : undefined;
}

/** As the caller sees them, with the names of the people. With no connection held. */
export async function toExceptions(
  { authz, readNames }: { readonly authz: CerbosClient; readonly readNames: ReadMemberNames },
  ctx: CatalogContext,
  rows: readonly ExceptionRow[],
  now: Date,
): Promise<RuleExceptionOutput[]> {
  const offers = rows.map((row) => offerOf(ctx, row, now));
  const asked = rows.flatMap((row, index) => {
    const offer = offers[index];
    return offer === undefined ? [] : [{ id: row.id, check: checkOf(ctx, row, offer) }];
  });
  const answers = await callerMayEach(
    authz,
    ctx,
    asked.map(({ check }) => check),
  );
  const allowed = new Set(asked.filter((_, index) => answers[index] === true).map(({ id }) => id));
  const people = rows.flatMap((row) => [
    row.asked_by_id,
    row.asked_for_id ?? [],
    row.decided_by_id ?? [],
  ]);
  const names = await readNames(ctx, [...new Set(people.flat())]);
  const named = (actor: Pick<Principal, 'type' | 'id'>): NamedActor => ({
    ...actor,
    name: names.get(actor.id) ?? null,
  });
  return rows.map((row, index) => {
    const askedBy = askedByOf(row);
    const askedFor = askedForOf(row);
    const decidedBy = actorOf(row.decided_by_type, row.decided_by_id);
    const can = allowed.has(row.id) ? offers[index] : undefined;
    return {
      id: row.id,
      rule: row.rule,
      reason: row.reason,
      until: new Date(row.until).toISOString(),
      state: stateAt(row.state, new Date(row.until), now),
      askedAt: new Date(row.asked_at).toISOString(),
      askedBy: named(askedBy),
      ...(askedFor && { askedFor: named(askedFor) }),
      isPersonKnown: [askedBy, askedFor].some((asker) => asker?.type === 'user'),
      ...(row.decided_at !== null && { decidedAt: new Date(row.decided_at).toISOString() }),
      ...(decidedBy && { decidedBy: named(decidedBy) }),
      canDecide: can === 'approve' || can === 'revoke',
      canWithdraw: can === 'withdraw',
    };
  });
}

const VERSION: Readonly<Record<ExceptionState, number>> = {
  waiting: 1,
  approved: 2,
  rejected: 2,
  withdrawn: 2,
  ended: 2,
  revoked: 3,
};

function auditOf(
  own: Pick<ExceptionRow, 'id' | 'blueprint' | 'scorecard_id' | 'entity_id'>,
  {
    state,
    until,
    askedBy,
  }: {
    readonly state: ExceptionState;
    readonly until: Date;
    readonly askedBy: Pick<Principal, 'type' | 'id'>;
  },
): CatalogMutationAudit {
  return {
    mutation: state === 'waiting' ? 'created' : 'updated',
    resourceKind: 'rule_exception',
    blueprintIdentifier: own.blueprint,
    resourceIdentifier: own.id,
    version: VERSION[state],
    exception: {
      state,
      until: until.toISOString(),
      entityId: own.entity_id,
      scorecardId: own.scorecard_id,
      askedBy,
    },
  };
}

/** Where the input says, for the span and the checks. Nothing is called `_`. */
export const blueprintOf = (input: unknown): string =>
  guardIdentifier(inputString(input, 'blueprint'), BLUEPRINT_IDENTIFIER_PATTERN);
export const scorecardOf = (input: unknown): string =>
  guardIdentifier(inputString(input, 'scorecard'), SCORECARD_IDENTIFIER_PATTERN);

export function recordOnSpan(blueprint: string, scorecard?: string): void {
  trace.getActiveSpan()?.setAttributes({
    'tayzu.catalog.blueprint.identifier': blueprint,
    ...(scorecard !== undefined && { 'tayzu.catalog.scorecard.identifier': scorecard }),
  });
}

/** The place of the dates. Who saves a group can have it for longer than an operation waits. */
const takeDates = (tx: NodePgDatabase, tenantId: string): Promise<boolean> =>
  withinTime(
    () => holdDeadlines(tx, tenantId),
    () => {
      throw new CatalogError('CATALOG_VERSION_CONFLICT', 'The deadlines are being changed');
    },
  );

const CURSOR_SEPARATOR = '/';

/** As `toISOString` writes it, which is how a cursor has it. */
export function isMoment(value: string | undefined): value is string {
  const time = Date.parse(value ?? '');
  return !Number.isNaN(time) && new Date(time).toISOString() === value;
}

function parsePage(
  { pageSize = 50, cursor }: ListExceptionsInput,
  limits: CatalogLimits,
): { readonly limit: number; readonly after: ExceptionAnchor | undefined } {
  assertPageSize(pageSize, limits);
  if (cursor === undefined) return { limit: pageSize, after: undefined };
  assertCursorLength(cursor, limits);
  const [group, askedAt, id, ...rest] = decodeCursor(cursor).split(CURSOR_SEPARATOR);
  if (rest.length > 0 || (group !== 'waiting' && group !== 'over')) invalidCursor();
  if (!isMoment(askedAt) || id === undefined || !UUID_PATTERN.test(id)) invalidCursor();
  return { limit: pageSize, after: { isWaiting: group === 'waiting', askedAt, id } };
}

const cursorOf = (row: ExceptionRow, now: Date): string => {
  const isWaiting = stateAt(row.state, new Date(row.until), now) === 'waiting';
  const parts = [isWaiting ? 'waiting' : 'over', new Date(row.asked_at).toISOString(), row.id];
  return encodeCursor(parts.join(CURSOR_SEPARATOR));
};

export const readNoNames: ReadMemberNames = () => Promise.resolve(new Map());

/** The date of its rule is another one from now. False when the rule is not as it was. */
async function moveDate(
  tx: NodePgDatabase,
  tenantId: string,
  row: ExceptionRow,
  until: Date | undefined,
  now: Date,
): Promise<boolean> {
  const { scorecard_id: scorecardId, entity_id: entityId, rule } = row;
  const scope = { scorecardIds: [scorecardId], entityIds: [entityId] };
  const stored = (await selectDeadlines(tx, tenantId, scope)).find((own) => own.rule === rule);
  if (stored === undefined) return false;
  const { blueprint, scorecard: identifier } = row;
  const scorecard = await selectScorecardRow(tx, { tenantId, blueprint, identifier });
  const blueprintRow = await selectBlueprintRow(tx, tenantId, blueprint);
  const current = scorecard?.definition.rules.find((own) => own.identifier === rule);
  if (scorecard === undefined || blueprintRow === undefined || current === undefined) return false;
  if (!hasDeadline(current)) return false;
  const definedOn = await loadFilterBlueprint(tx, tenantId, blueprintRow);
  const basis = ruleBasisOf(scorecard.definition, current, definedOn);
  if (basis !== row.basis || basis !== stored.basis) return false;
  const { causes, moreCauses } = stored;
  const { deadline } = current;
  const next = deadlineOf(stored, { basis, deadline, until, causes, moreCauses }, now);
  await saveDeadlines(tx, tenantId, [{ scorecardId, entityId, rule, ...next }]);
  return true;
}

export function createRuleExceptionService({
  pool,
  authz,
  readNames = readNoNames,
  limits = defaultCatalogLimits,
  statementTimeoutMs = 3000,
}: CreateRuleExceptionServiceOptions): RuleExceptionService {
  const ask = defineCatalogOperation<AskExceptionInput, ExceptionOutput>({
    name: 'rule_exception.ask',
    pool,
    authz,
    ...entityUpdateCheck,
    validateInput: (input) => {
      parseExceptionRequest(input);
    },
    handler: async ({ ctx, client, input, authorizedAttributes }) => {
      const { blueprint, entity, scorecard, rule, reason, until } = parseExceptionRequest(input);
      const { tenantId, actor } = ctx;
      recordOnSpan(blueprint, scorecard);
      const tx = drizzle(client);
      // Before any other lock, and from here nobody else asks or decides.
      const hasDates = await takeDates(tx, tenantId);
      const row = await selectScorecardRow(tx, { tenantId, blueprint, identifier: scorecard });
      if (
        row === undefined ||
        !(await keepRows(tx, 'catalog_scorecard', tenantId, [row.id])).has(row.id)
      ) {
        throw notFound('Scorecard');
      }
      const blueprintRow = await selectBlueprintRow(tx, tenantId, blueprint);
      const own =
        blueprintRow &&
        (await selectEntityRow(tx, tenantId, blueprintRow.id, entity, { forUpdate: true }));
      if (own === undefined || authorizedAttributes === undefined) throw notFound('Entity');
      await assertAuthorizedStateUnchanged({
        ctx,
        client,
        input: { blueprint, identifier: entity },
        authorized: authorizedAttributes,
      });

      const now = new Date();
      const scope = { scorecardIds: [row.id], entityIds: [own.id] };
      const deadline = hasDates
        ? (await selectDeadlines(tx, tenantId, scope)).find((stored) => stored.rule === rule)
        : undefined;
      if (deadline === undefined) invalidField('/rule', 'The rule has no date for this entity');
      assertGivesTime(until, deadline.dueAt, now, limits);

      const open = (await selectOpenExceptions(tx, tenantId, scope)).filter(
        (exception) => exception.rule === rule,
      );
      if (open.some((exception) => exception.until > now)) {
        throw new CatalogError('CATALOG_ALREADY_EXISTS', 'The rule already has an exception');
      }
      await endExceptions(
        tx,
        tenantId,
        open.map(({ id }) => id),
      );
      const askedBy = { type: actor.type, id: actor.id };
      const waiting = await countWaiting(tx, tenantId, askedBy, now);
      if (waiting.own >= limits.ruleException.maxWaitingPerAsker) {
        limitExceeded('ruleException.maxWaitingPerAsker', 'Too many exceptions wait for an answer');
      }
      if (waiting.all >= limits.ruleException.maxWaiting) {
        limitExceeded('ruleException.maxWaiting', 'Too many exceptions wait for an answer');
      }

      await deleteUndecided(tx, tenantId, { scorecardId: row.id, entityId: own.id, rule });
      const id = uuidv7();
      const { onBehalfOf } = actor;
      await insertException(tx, tenantId, {
        id,
        scorecardId: row.id,
        entityId: own.id,
        rule,
        basis: deadline.basis,
        reason,
        until,
        askedAt: now,
        askedBy,
        askedFor: onBehalfOf && { type: onBehalfOf.type, id: onBehalfOf.id },
      });
      await appendAuditEvent(tx, ctx, {
        action: 'created',
        kind: 'rule_exception',
        id,
        name: rule,
        blueprint,
        after: { state: 'waiting', until: until.toISOString(), reason, scorecard, entity },
      });
      const where = { id, blueprint, scorecard_id: row.id, entity_id: own.id };
      return {
        output: { id, state: 'waiting' },
        audit: auditOf(where, { state: 'waiting', until, askedBy }),
      };
    },
  });

  /** One that is not there, or is of an entity that the caller cannot see: nobody tells which. */
  async function requireVisible(
    ctx: CatalogContext,
    client: PoolClient,
    { exception }: ExceptionInput,
  ): Promise<ExceptionRow> {
    const row = await selectException(drizzle(client), ctx.tenantId, exception);
    if (row === undefined) throw notFound();
    const input = { blueprint: row.blueprint, entity: row.entity };
    const attributes = await loadEntityAuthzAttributes({
      ctx,
      client,
      input: { blueprint: row.blueprint, identifier: row.entity },
    });
    if (attributes === undefined) throw notFound();
    const view = entityViewCheck.authorization({ input });
    const check = { ...view, attributes: { ...view.attributes, ...attributes } };
    if (!(await callerMay(authz, ctx, check))) throw notFound();
    return row;
  }

  function decide(
    action: Decision,
    { from, to }: { readonly from: ExceptionState; readonly to: ExceptionState },
  ) {
    return defineCatalogOperation<ExceptionInput, ExceptionOutput>({
      name: `rule_exception.${action}`,
      pool,
      authz,
      validateInput: (input) => {
        const { exception } = parseObject(input, '', ['exception']);
        // One with another shape is of nothing.
        if (typeof exception !== 'string' || !UUID_PATTERN.test(exception)) throw notFound();
      },
      // Who asked and its blueprint never change, so the check holds.
      loadAttributes: async ({ ctx, client, input }) =>
        checkOf(ctx, await requireVisible(ctx, client, input), action).attributes,
      authorization: ({ input }) => ({
        kind: RESOURCE_KINDS.scorecardException,
        action,
        resourceId: inputString(input, 'exception'),
      }),
      handler: async ({ ctx, client, input }) => {
        const { tenantId, actor } = ctx;
        const tx = drizzle(client);
        const hasDates = await takeDates(tx, tenantId);
        const row = await selectException(tx, tenantId, input.exception);
        if (row === undefined) throw notFound();
        recordOnSpan(row.blueprint, row.scorecard);
        const now = new Date();
        const until = new Date(row.until);
        if (!hasDates || stateAt(row.state, until, now) !== from) throw closed();
        const scorecards = await keepRows(tx, 'catalog_scorecard', tenantId, [row.scorecard_id]);
        const entities = await keepRows(tx, 'catalog_entity', tenantId, [row.entity_id]);
        if (scorecards.size === 0 || entities.size === 0) throw notFound();

        if (to === 'approved' && !(await moveDate(tx, tenantId, row, until, now))) throw closed();
        // A rule that is passed, or that changed, has no date to put back.
        if (to === 'revoked') await moveDate(tx, tenantId, row, undefined, now);
        await saveException(tx, tenantId, {
          id: row.id,
          state: to,
          decidedBy: to === 'withdrawn' ? undefined : { type: actor.type, id: actor.id },
          now,
        });
        await appendAuditEvent(tx, ctx, {
          action: 'updated',
          kind: 'rule_exception',
          id: row.id,
          name: row.rule,
          blueprint: row.blueprint,
          before: { state: from },
          after: { state: to },
        });
        return {
          output: { id: row.id, state: to },
          audit: auditOf(row, { state: to, until, askedBy: askedByOf(row) }),
        };
      },
    });
  }

  const list = defineCatalogOperation<ListExceptionsInput, ListExceptionsOutput>({
    name: 'rule_exception.list',
    pool,
    authz,
    validateInput: (input) => {
      parsePage(input, limits);
    },
    authorization: ({ input }) => ({
      kind: RESOURCE_KINDS.scorecardException,
      action: 'list',
      resourceId: '_',
      attributes: { blueprintId: blueprintOf(input) },
    }),
    compose: async ({ ctx, input }) => {
      const { tenantId } = ctx;
      const page = parsePage(input, limits);
      const [blueprint, identifier] = [blueprintOf(input), scorecardOf(input)];
      recordOnSpan(blueprint, identifier);
      const plan = await planEntityList(authz, ctx);
      const now = new Date();
      const rows = await withTenantTransaction(
        pool,
        ctx,
        async (client) => {
          const tx = drizzle(client);
          const scorecard = await selectScorecardRow(tx, { tenantId, blueprint, identifier });
          if (scorecard === undefined) throw notFound('Scorecard');
          if (plan.kind === 'denied') return [];
          return withinTime(() =>
            selectExceptionsPage(tx, tenantId, {
              ...page,
              scorecardId: scorecard.id,
              authorizationFilter: plan.filter,
              now,
            }),
          );
        },
        { statementTimeoutMs },
      );
      const own = rows.slice(0, page.limit);
      const last = own.at(-1);
      const items = await toExceptions({ authz, readNames }, ctx, own, now);
      return {
        items: items.map((item, index) => ({
          ...item,
          entity: { identifier: own[index]?.entity ?? '', title: own[index]?.entity_title ?? '' },
        })),
        ...(rows.length > own.length && last !== undefined && { cursor: cursorOf(last, now) }),
      };
    },
  });

  const waiting = defineCatalogOperation<Record<string, never>, WaitingExceptionsOutput>({
    name: 'rule_exception.waiting',
    pool,
    authz,
    authorization: PLAN_AUTHORIZED,
    validateInput: (input) => {
      parseObject(input, '', []);
    },
    compose: async ({ ctx }) => {
      const { tenantId, actor } = ctx;
      const plan = await planEntityList(authz, ctx);
      if (plan.kind === 'denied') return { items: [] };
      const counts = await withTenantTransaction(
        pool,
        ctx,
        (client) =>
          withinTime(() =>
            countWaitingExceptions(drizzle(client), tenantId, {
              caller: { type: actor.type, id: actor.id },
              authorizationFilter: plan.filter,
              now: new Date(),
            }),
          ),
        { statementTimeoutMs },
      );
      const blueprints = [...new Set(counts.map(({ blueprint }) => blueprint))];
      const answers = await callerMayEach(
        authz,
        ctx,
        blueprints.map((blueprint) => ({
          kind: RESOURCE_KINDS.scorecardException,
          action: 'approve',
          resourceId: '_',
          attributes: attributesFor(ctx, blueprint, false),
        })),
      );
      const own = new Set(blueprints.filter((_, index) => answers[index] === true));
      return { items: counts.filter(({ blueprint }) => own.has(blueprint)) };
    },
  });

  const counted =
    <Input>(
      operation: Operation<Input, ExceptionOutput>,
      outcome: Parameters<typeof countException>[0],
    ): Operation<Input, ExceptionOutput> =>
    async (rawContext, input) => {
      const output = await operation(rawContext, input);
      countException(outcome);
      return output;
    };

  return {
    ask: counted(ask, 'requested'),
    withdraw: counted(decide('withdraw', { from: 'waiting', to: 'withdrawn' }), 'withdrawn'),
    approve: counted(decide('approve', { from: 'waiting', to: 'approved' }), 'approved'),
    reject: counted(decide('reject', { from: 'waiting', to: 'rejected' }), 'rejected'),
    revoke: counted(decide('revoke', { from: 'approved', to: 'revoked' }), 'revoked'),
    list,
    waiting,
  };
}
