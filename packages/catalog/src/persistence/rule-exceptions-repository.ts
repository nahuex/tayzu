/**
 * The exceptions of the rules, and the pages of what is late (057 design D4, D6). Same rules as
 * `./blueprints-repository.ts`. The ones that write have the place of `holdDeadlines`.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { ActorType, Principal } from '../domain/context.js';
import type { ExceptionState } from '../domain/rule-exception.js';
import type { RuleOfEntity } from './rule-deadlines-repository.js';
import { catalogEntity } from './schema.js';

type Tx = NodePgDatabase;

export type ExceptionRow = {
  readonly id: string;
  readonly scorecard_id: string;
  readonly entity_id: string;
  readonly blueprint: string;
  readonly scorecard: string;
  readonly entity: string;
  readonly entity_title: string;
  readonly rule: string;
  readonly basis: string;
  readonly reason: string;
  readonly until: string;
  readonly state: ExceptionState;
  readonly asked_at: string;
  readonly asked_by_type: ActorType;
  readonly asked_by_id: string;
  readonly asked_for_type: ActorType | null;
  readonly asked_for_id: string | null;
  readonly decided_at: string | null;
  readonly decided_by_type: ActorType | null;
  readonly decided_by_id: string | null;
};

const EXCEPTION_COLUMNS = sql`x.id, x.scorecard_id, x.entity_id, b.identifier as blueprint,
  s.identifier as scorecard, ${catalogEntity.identifier} as entity,
  ${catalogEntity.title} as entity_title, x.rule, x.basis, x.reason, x.until, x.state, x.asked_at,
  x.asked_by_type, x.asked_by_id, x.asked_for_type, x.asked_for_id, x.decided_at,
  x.decided_by_type, x.decided_by_id`;

const FROM_EXCEPTION = sql`from catalog_rule_exception x
  join catalog_scorecard s on s.tenant_id = x.tenant_id and s.id = x.scorecard_id
  join catalog_blueprint b on b.tenant_id = s.tenant_id and b.id = s.blueprint_id
  join catalog_entity on ${catalogEntity.tenantId} = x.tenant_id and ${catalogEntity.id} = x.entity_id`;

export async function selectException(
  tx: Tx,
  tenantId: string,
  id: string,
): Promise<ExceptionRow | undefined> {
  const { rows } = await tx.execute<ExceptionRow>(sql`
    select ${EXCEPTION_COLUMNS} ${FROM_EXCEPTION} where x.tenant_id = ${tenantId} and x.id = ${id}
  `);
  return rows[0];
}

/** The last one of each rule of an entity. One that is open is always the last. */
export async function selectLastExceptions(
  tx: Tx,
  tenantId: string,
  entityId: string,
): Promise<ExceptionRow[]> {
  const { rows } = await tx.execute<ExceptionRow>(sql`
    select distinct on (x.scorecard_id, x.rule) ${EXCEPTION_COLUMNS} ${FROM_EXCEPTION}
    where x.tenant_id = ${tenantId} and x.entity_id = ${entityId}
    order by x.scorecard_id, x.rule, x.asked_at desc, x.id desc
  `);
  return rows;
}

const isWaitingAt = (now: Date): SQL => sql`(x.state = 'waiting' and x.until > ${now})`;

/** The last one of a page. */
export interface ExceptionAnchor {
  readonly isWaiting: boolean;
  readonly askedAt: string;
  readonly id: string;
}

interface PageOf<Anchor> {
  readonly scorecardId: string;
  /** What the caller may list. Without it, everything. */
  readonly authorizationFilter: SQL | undefined;
  readonly after: Anchor | undefined;
  readonly limit: number;
  readonly now: Date;
}

/** First the ones that wait, and the newest first. One more than `limit` when there is another. */
export async function selectExceptionsPage(
  tx: Tx,
  tenantId: string,
  { scorecardId, authorizationFilter, after, limit, now }: PageOf<ExceptionAnchor>,
): Promise<ExceptionRow[]> {
  const key = sql`(${isWaitingAt(now)}, x.asked_at, x.id)`;
  const isAfter =
    after === undefined
      ? sql`true`
      : sql`${key} < (${after.isWaiting}::boolean, ${after.askedAt}::timestamptz, ${after.id}::uuid)`;
  const { rows } = await tx.execute<ExceptionRow>(sql`
    select ${EXCEPTION_COLUMNS} ${FROM_EXCEPTION}
    where x.tenant_id = ${tenantId} and x.scorecard_id = ${scorecardId} and ${isAfter}
      and (${authorizationFilter ?? sql`true`})
    order by ${isWaitingAt(now)} desc, x.asked_at desc, x.id desc
    limit ${limit + 1}
  `);
  return rows;
}

export type WaitingCount = {
  readonly blueprint: string;
  readonly scorecard: string;
  readonly count: number;
};

/** How many wait in each scorecard, without those that `caller` asked for. */
export async function countWaitingExceptions(
  tx: Tx,
  tenantId: string,
  {
    caller,
    authorizationFilter,
    now,
  }: {
    readonly caller: Pick<Principal, 'type' | 'id'>;
    readonly authorizationFilter: SQL | undefined;
    readonly now: Date;
  },
): Promise<WaitingCount[]> {
  const { rows } = await tx.execute<WaitingCount>(sql`
    select b.identifier as blueprint, s.identifier as scorecard, count(*)::int as count
    ${FROM_EXCEPTION}
    where x.tenant_id = ${tenantId} and ${isWaitingAt(now)}
      and (x.asked_by_type, x.asked_by_id) <> (${caller.type}, ${caller.id})
      and (x.asked_for_type, x.asked_for_id) is distinct from (${caller.type}, ${caller.id})
      and (${authorizationFilter ?? sql`true`})
    group by b.identifier, s.identifier order by b.identifier, s.identifier
  `);
  return rows;
}

/** Of the organization, and of who asks now. */
export async function countWaiting(
  tx: Tx,
  tenantId: string,
  asker: Pick<Principal, 'type' | 'id'>,
  now: Date,
): Promise<{ readonly all: number; readonly own: number }> {
  const { rows } = await tx.execute<{ all: number; own: number }>(sql`
    select count(*)::int as "all",
      (count(*) filter (where x.asked_by_type = ${asker.type} and x.asked_by_id = ${asker.id}))::int
        as own
    from catalog_rule_exception x where x.tenant_id = ${tenantId} and ${isWaitingAt(now)}
  `);
  return rows[0] ?? { all: 0, own: 0 };
}

export interface NewException extends RuleOfEntity {
  readonly id: string;
  readonly basis: string;
  readonly reason: string;
  readonly until: Date;
  readonly askedAt: Date;
  readonly askedBy: Pick<Principal, 'type' | 'id'>;
  readonly askedFor: Pick<Principal, 'type' | 'id'> | undefined;
}

export async function insertException(tx: Tx, tenantId: string, own: NewException): Promise<void> {
  await tx.execute(sql`
    insert into catalog_rule_exception (tenant_id, id, scorecard_id, entity_id, rule, basis, reason,
      until, state, asked_at, asked_by_type, asked_by_id, asked_for_type, asked_for_id)
    values (${tenantId}, ${own.id}, ${own.scorecardId}, ${own.entityId}, ${own.rule}, ${own.basis},
      ${own.reason}, ${own.until}, 'waiting', ${own.askedAt}, ${own.askedBy.type}, ${own.askedBy.id},
      ${own.askedFor?.type ?? null}, ${own.askedFor?.id ?? null})
  `);
}

/**
 * Leaves the last one that nobody decided, for who still has it on the screen. Otherwise one person
 * alone could ask and take back for ever. The audit log has them all.
 */
export async function deleteUndecided(tx: Tx, tenantId: string, own: RuleOfEntity): Promise<void> {
  await tx.execute(sql`
    delete from catalog_rule_exception
    where tenant_id = ${tenantId} and id in (
      select x.id from catalog_rule_exception x
      where x.tenant_id = ${tenantId} and x.scorecard_id = ${own.scorecardId}
        and x.entity_id = ${own.entityId} and x.rule = ${own.rule}
        and x.state in ('withdrawn', 'ended') and x.decided_at is null
      order by x.asked_at desc, x.id desc offset 1
    )
  `);
}

/** Without `decidedBy`, who asked for it took it back. */
export async function saveException(
  tx: Tx,
  tenantId: string,
  {
    id,
    state,
    decidedBy,
    now,
  }: {
    readonly id: string;
    readonly state: ExceptionState;
    readonly decidedBy: Pick<Principal, 'type' | 'id'> | undefined;
    readonly now: Date;
  },
): Promise<void> {
  const decided =
    decidedBy === undefined
      ? sql``
      : sql`, decided_at = ${now}, decided_by_type = ${decidedBy.type}, decided_by_id = ${decidedBy.id}`;
  await tx.execute(sql`
    update catalog_rule_exception set state = ${state}${decided}
    where tenant_id = ${tenantId} and id = ${id}
  `);
}

export interface DeadlineAnchor {
  readonly dueAt: string;
  readonly entityId: string;
  readonly rule: string;
}

export type DeadlinePageRow = {
  readonly entity_id: string;
  readonly entity: string;
  readonly entity_title: string;
  readonly rule: string;
  readonly since: string;
  readonly due_at: string;
  /** Of the exception that is open. */
  readonly exception_state: 'waiting' | 'approved' | null;
  readonly exception_until: string | null;
};

/** The first to end at the top. One more than `limit` when there is another. */
export async function selectDeadlinesPage(
  tx: Tx,
  tenantId: string,
  {
    scorecardId,
    authorizationFilter,
    after,
    limit,
    now,
    isLate,
    ownedBy,
  }: PageOf<DeadlineAnchor> & {
    readonly isLate: boolean;
    /** Only the entities that this selects. */
    readonly ownedBy: SQL | undefined;
  },
): Promise<DeadlinePageRow[]> {
  const isAfter =
    after === undefined
      ? sql`true`
      : sql`(d.due_at, d.entity_id, d.rule)
          > (${after.dueAt}::timestamptz, ${after.entityId}::uuid, ${after.rule})`;
  const { rows } = await tx.execute<DeadlinePageRow>(sql`
    select d.entity_id, ${catalogEntity.identifier} as entity, ${catalogEntity.title} as entity_title,
      d.rule, d.since, d.due_at, x.state as exception_state, x.until as exception_until
    from catalog_rule_deadline d
    join catalog_entity on ${catalogEntity.tenantId} = d.tenant_id
      and ${catalogEntity.id} = d.entity_id
    left join catalog_rule_exception x on x.tenant_id = d.tenant_id
      and x.scorecard_id = d.scorecard_id and x.entity_id = d.entity_id and x.rule = d.rule
      and x.state in ('waiting', 'approved') and x.until > ${now}
    where d.tenant_id = ${tenantId} and d.scorecard_id = ${scorecardId} and ${isAfter}
      and ${isLate ? sql`d.due_at <= ${now}` : sql`true`}
      and (${ownedBy ?? sql`true`}) and (${authorizationFilter ?? sql`true`})
    order by d.due_at, d.entity_id, d.rule
    limit ${limit + 1}
  `);
  return rows;
}

export type OwnDeadlineRow = {
  readonly scorecard_id: string;
  readonly rule: string;
  readonly since: string;
  readonly due_at: string;
};

export async function selectDeadlinesOf(
  tx: Tx,
  tenantId: string,
  entityId: string,
): Promise<OwnDeadlineRow[]> {
  const { rows } = await tx.execute<OwnDeadlineRow>(sql`
    select scorecard_id, rule, since, due_at from catalog_rule_deadline
    where tenant_id = ${tenantId} and entity_id = ${entityId}
  `);
  return rows;
}
