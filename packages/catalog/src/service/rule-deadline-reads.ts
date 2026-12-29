/** Until when each entity has to pass its rules, for who reads it (057 design D6). */
import { RESOURCE_KINDS, type CerbosClient } from '@tayzu/authz';
import { withTenantTransaction } from '@tayzu/db';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

import { invalidField } from '../domain/customization-document.js';
import { CatalogError } from '../domain/errors.js';
import { defaultCatalogLimits, type CatalogLimits } from '../domain/limits.js';
import {
  assertCursorLength,
  decodeCursor,
  encodeCursor,
  invalidCursor,
  UUID_PATTERN,
} from '../domain/pagination.js';
import { RULE_IDENTIFIER_PATTERN } from '../domain/scorecard.js';
import { selectBlueprintRow } from '../persistence/blueprints-repository.js';
import { selectEntityRow } from '../persistence/entities-repository.js';
import {
  type DeadlineAnchor,
  type DeadlinePageRow,
  selectDeadlinesOf,
  selectDeadlinesPage,
  selectLastExceptions,
} from '../persistence/rule-exceptions-repository.js';
import { catalogEntity } from '../persistence/schema.js';
import {
  selectBlueprintScorecards,
  selectScorecardRow,
} from '../persistence/scorecards-repository.js';
import { readBrokenRules } from './broken-rules.js';
import { callerMay, callerMayEach } from './caller-may.js';
import { isOwnedBySql } from './entity-authz-attributes.js';
import { planEntityList } from './entity-list-plan.js';
import { entityCheck, loadEntityLists } from './entity-permissions.js';
import { type EntityInput, entityViewCheck } from './entity-view.js';
import { defineCatalogOperation } from './pipeline.js';
import {
  blueprintOf,
  isMoment,
  type ReadMemberNames,
  readNoNames,
  recordOnSpan,
  type RuleExceptionOutput,
  scorecardOf,
  toExceptions,
} from './rule-exceptions.js';
import { scorecardCheck } from './scorecard-check.js';
import { assertPageSize, withinTime } from './scorecard-reads.js';

export interface ListDeadlinesInput {
  readonly blueprint: string;
  readonly scorecard: string;
  /** Only what is late now. */
  readonly late?: boolean;
  /** Only the entities of the teams of the caller. */
  readonly mine?: boolean;
  readonly pageSize?: number;
  readonly cursor?: string;
}

export interface EntityDeadlinesOutput {
  readonly items: readonly {
    readonly scorecard: string;
    readonly rule: string;
    /** Both are absent when the rule is passed, or was not looked at since it changed. */
    readonly since?: string;
    readonly dueAt?: string;
    /** The last one that somebody asked for. */
    readonly exception?: RuleExceptionOutput;
  }[];
  readonly canAsk: boolean;
}

export interface ListDeadlinesOutput {
  readonly items: readonly {
    readonly entity: { readonly identifier: string; readonly title: string };
    readonly rule: string;
    readonly since: string;
    readonly dueAt: string;
    /** The one that is open. */
    readonly exception?: { readonly state: 'waiting' | 'approved'; readonly until: string };
  }[];
  readonly cursor?: string;
  /** Whether the caller may see the exceptions of the scorecard. */
  readonly canListExceptions: boolean;
}

export interface CreateRuleDeadlineServiceOptions {
  readonly pool: Pool;
  readonly authz: CerbosClient;
  readonly readNames?: ReadMemberNames;
  readonly limits?: CatalogLimits;
  readonly statementTimeoutMs?: number;
}

type Operation<Input, Output> = (rawContext: unknown, input: Input) => Promise<Output>;

export interface RuleDeadlineService {
  readonly ofEntity: Operation<EntityInput, EntityDeadlinesOutput>;
  readonly list: Operation<ListDeadlinesInput, ListDeadlinesOutput>;
}

const notFound = (what: string): CatalogError =>
  new CatalogError('CATALOG_NOT_FOUND', `${what} not found`);

const CURSOR_SEPARATOR = '/';

function parsePage(
  { pageSize = 50, cursor, late = false, mine = false }: ListDeadlinesInput,
  limits: CatalogLimits,
) {
  assertPageSize(pageSize, limits);
  if (typeof late !== 'boolean') invalidField('/late', 'Must be true or false');
  if (typeof mine !== 'boolean') invalidField('/mine', 'Must be true or false');
  const own = { limit: pageSize, isLate: late, isMine: mine };
  if (cursor === undefined) return { ...own, after: undefined };
  assertCursorLength(cursor, limits);
  const [dueAt, entityId, rule, ...rest] = decodeCursor(cursor).split(CURSOR_SEPARATOR);
  if (rest.length > 0 || !isMoment(dueAt)) invalidCursor();
  if (entityId === undefined || !UUID_PATTERN.test(entityId)) invalidCursor();
  if (rule === undefined || !RULE_IDENTIFIER_PATTERN.test(rule)) invalidCursor();
  const after: DeadlineAnchor = { dueAt, entityId, rule };
  return { ...own, after };
}

const isoOf = (moment: string): string => new Date(moment).toISOString();

const cursorOf = ({ due_at, entity_id, rule }: DeadlinePageRow): string =>
  encodeCursor([isoOf(due_at), entity_id, rule].join(CURSOR_SEPARATOR));

export function createRuleDeadlineService({
  pool,
  authz,
  readNames = readNoNames,
  limits = defaultCatalogLimits,
  statementTimeoutMs = 3000,
}: CreateRuleDeadlineServiceOptions): RuleDeadlineService {
  const ofEntity = defineCatalogOperation<EntityInput, EntityDeadlinesOutput>({
    name: 'rule_deadline.ofEntity',
    pool,
    authz,
    ...entityViewCheck,
    compose: async ({ ctx, input, authorizedAttributes }) => {
      const { tenantId } = ctx;
      const blueprint = blueprintOf(input);
      recordOnSpan(blueprint);
      const found = await withTenantTransaction(
        pool,
        ctx,
        async (client) => {
          const tx = drizzle(client);
          const blueprintRow = await selectBlueprintRow(tx, tenantId, blueprint);
          if (blueprintRow === undefined) throw notFound('Entity');
          const entity = await selectEntityRow(tx, tenantId, blueprintRow.id, input.entity);
          if (entity === undefined) throw notFound('Entity');
          const scorecards = await selectBlueprintScorecards(tx, tenantId, blueprint);
          const deadlines = await selectDeadlinesOf(tx, tenantId, entity.id);
          const dated = scorecards.filter(({ id }) =>
            deadlines.some(({ scorecard_id }) => scorecard_id === id),
          );
          const isBroken = await withinTime(() =>
            readBrokenRules(tx, tenantId, blueprintRow, dated, [entity.identifier]),
          );
          const listsOf = await loadEntityLists(ctx, client, [blueprint]);
          return {
            lists: listsOf(blueprint),
            scorecards,
            deadlines: deadlines.filter((own) =>
              isBroken(own.scorecard_id, own.rule, entity.identifier),
            ),
            exceptions: await withinTime(() => selectLastExceptions(tx, tenantId, entity.id)),
          };
        },
        { statementTimeoutMs },
      );
      const checks = [
        entityCheck(
          { blueprint, identifier: input.entity },
          'update',
          { ...authorizedAttributes },
          found.lists.ofAction('update'),
        ),
        ...found.scorecards.map(({ identifier }) => scorecardCheck('view', blueprint, identifier)),
      ];
      const [canAsk, ...canView] = await callerMayEach(authz, ctx, checks);
      const visible = found.scorecards.filter((_, index) => canView[index] === true);
      const isVisible = new Set(visible.map(({ id }) => id));
      const rows = found.exceptions.filter(({ scorecard_id }) => isVisible.has(scorecard_id));
      const exceptions = await toExceptions({ authz, readNames }, ctx, rows, new Date());

      const items = visible.flatMap(({ id, identifier, definition }) =>
        definition.rules.flatMap(({ identifier: rule }) => {
          const deadline = found.deadlines.find(
            (own) => own.scorecard_id === id && own.rule === rule,
          );
          const position = rows.findIndex((own) => own.scorecard_id === id && own.rule === rule);
          const exception = exceptions[position];
          if (deadline === undefined && exception === undefined) return [];
          return [
            {
              scorecard: identifier,
              rule,
              ...(deadline && { since: isoOf(deadline.since), dueAt: isoOf(deadline.due_at) }),
              ...(exception && { exception }),
            },
          ];
        }),
      );
      return { items, canAsk: canAsk === true };
    },
  });

  const list = defineCatalogOperation<ListDeadlinesInput, ListDeadlinesOutput>({
    name: 'rule_deadline.list',
    pool,
    authz,
    validateInput: (input) => {
      parsePage(input, limits);
    },
    authorization: ({ input }) => scorecardCheck('view', blueprintOf(input), scorecardOf(input)),
    compose: async ({ ctx, input }) => {
      const { tenantId } = ctx;
      const { isMine, ...page } = parsePage(input, limits);
      const [blueprint, identifier] = [blueprintOf(input), scorecardOf(input)];
      recordOnSpan(blueprint, identifier);
      const plan = await planEntityList(authz, ctx);
      const teams = [...(ctx.principal?.teams ?? [])];
      const { rows, isBroken } = await withTenantTransaction(
        pool,
        ctx,
        async (client) => {
          const tx = drizzle(client);
          const scorecard = await selectScorecardRow(tx, { tenantId, blueprint, identifier });
          if (scorecard === undefined) throw notFound('Scorecard');
          const blueprintRow = await selectBlueprintRow(tx, tenantId, blueprint);
          if (blueprintRow === undefined) throw notFound('Blueprint');
          if (plan.kind === 'denied' || (isMine && teams.length === 0)) {
            return { rows: [], isBroken: () => false };
          }
          return withinTime(async () => {
            const found = await selectDeadlinesPage(tx, tenantId, {
              ...page,
              scorecardId: scorecard.id,
              authorizationFilter: plan.filter,
              ownedBy: isMine ? isOwnedBySql(tenantId, sql`${catalogEntity.id}`, teams) : undefined,
              now: new Date(),
            });
            const entities = [...new Set(found.map(({ entity }) => entity))];
            const broken = await readBrokenRules(tx, tenantId, blueprintRow, [scorecard], entities);
            return {
              rows: found,
              isBroken: ({ rule, entity }: DeadlinePageRow) => broken(scorecard.id, rule, entity),
            };
          });
        },
        { statementTimeoutMs },
      );
      const canListExceptions = await callerMay(authz, ctx, {
        kind: RESOURCE_KINDS.scorecardException,
        action: 'list',
        resourceId: '_',
        attributes: { blueprintId: blueprint },
      });
      const own = rows.slice(0, page.limit);
      const last = own.at(-1);
      return {
        // One that is passed goes when the loop sees it: a page can have fewer until then.
        items: own.filter(isBroken).map((row) => ({
          entity: { identifier: row.entity, title: row.entity_title },
          rule: row.rule,
          since: isoOf(row.since),
          dueAt: isoOf(row.due_at),
          ...(row.exception_state !== null &&
            row.exception_until !== null && {
              exception: { state: row.exception_state, until: isoOf(row.exception_until) },
            }),
        })),
        ...(rows.length > own.length && last !== undefined && { cursor: cursorOf(last) }),
        canListExceptions,
      };
    },
  });

  return { ofEntity, list };
}
