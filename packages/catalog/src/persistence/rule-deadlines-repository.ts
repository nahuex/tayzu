/**
 * The dates of the rules that are not passed, and the place of the loop that keeps them (057 design D2,
 * D8). Same rules as `./blueprints-repository.ts`.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { Deadline } from '../domain/rule-deadline.js';
import { uuidsOf } from './sql-arrays.js';

type Tx = NodePgDatabase;

const jsonOf = (rows: readonly unknown[]): SQL => sql`${JSON.stringify(rows)}::jsonb`;

const HAS_DEADLINE = sql`jsonb_path_exists(s.definition, '$.rules[*].deadline')`;

/** Before any other lock. The loop starts to look now, if it did not. */
export async function openDeadlines(tx: Tx, tenantId: string, now: Date): Promise<void> {
  await tx.execute(sql`
    insert into catalog_rule_deadline_cursor (tenant_id, last_seq, next_at)
    values (${tenantId}, coalesce(
      (select last_seq from catalog_tenant_sequence where tenant_id = ${tenantId}), 0), ${now})
    on conflict (tenant_id) do update
      set next_at = least(catalog_rule_deadline_cursor.next_at, excluded.next_at)
  `);
}

/** False when a scorecard has a deadline, or had one. The caller has the place. */
export async function closeDeadlines(tx: Tx, tenantId: string): Promise<boolean> {
  const { rowCount } = await tx.execute(sql`
    delete from catalog_rule_deadline_cursor c
    where c.tenant_id = ${tenantId}
      and not exists (select 1 from catalog_scorecard s
        where s.tenant_id = ${tenantId} and ${HAS_DEADLINE})
      and not exists (select 1 from catalog_rule_deadline_walk w where w.tenant_id = ${tenantId})
  `);
  return rowCount === 1;
}

export type DeadlineState = {
  readonly id: string;
  readonly version: number;
  readonly blueprint_id: string;
  readonly blueprint: string;
  readonly blueprint_version: number;
  /** Of its last pass. Null before the first one. */
  readonly basis: string | null;
  /** Whether that is the basis of these versions. */
  readonly is_current: boolean;
  readonly is_walking: boolean;
  /** The last entity of the pass. */
  readonly position: string | null;
  readonly next_at: string | null;
  /** False for one whose dates have to go. */
  readonly has_deadline: boolean;
};

/** The scorecards that have a deadline, or had one. */
export async function selectDeadlineStates(tx: Tx, tenantId: string): Promise<DeadlineState[]> {
  const { rows } = await tx.execute<DeadlineState>(sql`
    select s.id, s.version, b.id as blueprint_id, b.identifier as blueprint,
      b.version as blueprint_version, w.basis, coalesce(w.is_walking, false) as is_walking,
      w.position, w.next_at, ${HAS_DEADLINE} as has_deadline,
      coalesce(w.scorecard_version = s.version and w.blueprint_version = b.version, false)
        as is_current
    from catalog_scorecard s
    join catalog_blueprint b on b.tenant_id = s.tenant_id and b.id = s.blueprint_id
    left join catalog_rule_deadline_walk w on w.tenant_id = s.tenant_id and w.scorecard_id = s.id
    where s.tenant_id = ${tenantId} and (w.scorecard_id is not null or ${HAS_DEADLINE})
    order by b.identifier, s.id
  `);
  return rows;
}

export interface DeadlineWalk {
  readonly scorecard_id: string;
  readonly scorecard_version: number;
  readonly blueprint_version: number;
  readonly basis: string;
  readonly is_walking: boolean;
  readonly position: string | null;
  readonly next_at: string | null;
}

/** Of scorecards whose rows the caller locked. */
export async function saveWalks(
  tx: Tx,
  tenantId: string,
  walks: readonly DeadlineWalk[],
): Promise<void> {
  if (walks.length === 0) return;
  await tx.execute(sql`
    insert into catalog_rule_deadline_walk (tenant_id, scorecard_id, scorecard_version,
      blueprint_version, basis, is_walking, position, next_at)
    select ${tenantId}, w.scorecard_id, w.scorecard_version, w.blueprint_version, w.basis,
      w.is_walking, w.position, w.next_at
    from jsonb_to_recordset(${jsonOf(walks)}) as w(scorecard_id uuid, scorecard_version int,
      blueprint_version int, basis text, is_walking boolean, position uuid, next_at timestamptz)
    on conflict (tenant_id, scorecard_id) do update set
      scorecard_version = excluded.scorecard_version, blueprint_version = excluded.blueprint_version,
      basis = excluded.basis, is_walking = excluded.is_walking, position = excluded.position,
      next_at = excluded.next_at
  `);
}

/** A rule of an entity. */
export interface RuleOfEntity {
  readonly scorecardId: string;
  readonly entityId: string;
  readonly rule: string;
}

export const ruleKey = ({ scorecardId, entityId, rule }: RuleOfEntity): string =>
  `${scorecardId}/${entityId}/${rule}`;

interface Scope {
  readonly scorecardIds: readonly string[];
  readonly entityIds: readonly string[];
}

const inScope = (tenantId: string, { scorecardIds, entityIds }: Scope): SQL => sql`
  tenant_id = ${tenantId} and scorecard_id = any(${uuidsOf(scorecardIds)})
    and entity_id = any(${uuidsOf(entityIds)})`;

type DeadlineRow = {
  readonly scorecard_id: string;
  readonly entity_id: string;
  readonly rule: string;
  readonly basis: string;
  readonly since: string;
  readonly due_at: string;
  readonly notice_at: string | null;
  readonly told_due_at: string | null;
  readonly causes: readonly string[];
  readonly more_causes: boolean;
};

const dateOf = (value: string | null): Date | null => (value === null ? null : new Date(value));

export type StoredDeadline = RuleOfEntity & Deadline;

export async function selectDeadlines(
  tx: Tx,
  tenantId: string,
  scope: Scope,
): Promise<StoredDeadline[]> {
  const { rows } = await tx.execute<DeadlineRow>(sql`
    select scorecard_id, entity_id, rule, basis, since, due_at, notice_at, told_due_at,
      causes::text[] as causes, more_causes
    from catalog_rule_deadline where ${inScope(tenantId, scope)}
  `);
  return rows.map((row) => ({
    scorecardId: row.scorecard_id,
    entityId: row.entity_id,
    rule: row.rule,
    basis: row.basis,
    since: new Date(row.since),
    dueAt: new Date(row.due_at),
    noticeAt: dateOf(row.notice_at),
    toldDueAt: dateOf(row.told_due_at),
    causes: row.causes,
    moreCauses: row.more_causes,
  }));
}

export async function saveDeadlines(
  tx: Tx,
  tenantId: string,
  deadlines: readonly StoredDeadline[],
): Promise<void> {
  if (deadlines.length === 0) return;
  await tx.execute(sql`
    insert into catalog_rule_deadline (tenant_id, scorecard_id, entity_id, rule, basis, since, due_at,
      notice_at, told_due_at, causes, more_causes)
    select ${tenantId}, d."scorecardId", d."entityId", d.rule, d.basis, d.since, d."dueAt",
      d."noticeAt", d."toldDueAt", d.causes, d."moreCauses"
    from jsonb_to_recordset(${jsonOf(deadlines)}) as d("scorecardId" uuid, "entityId" uuid,
      rule text, basis text, since timestamptz, "dueAt" timestamptz, "noticeAt" timestamptz,
      "toldDueAt" timestamptz, causes bigint[], "moreCauses" boolean)
    on conflict (tenant_id, scorecard_id, entity_id, rule) do update set
      basis = excluded.basis, since = excluded.since, due_at = excluded.due_at,
      notice_at = excluded.notice_at, told_due_at = excluded.told_due_at,
      causes = excluded.causes, more_causes = excluded.more_causes
  `);
}

export async function deleteDeadlines(
  tx: Tx,
  tenantId: string,
  rules: readonly RuleOfEntity[],
): Promise<void> {
  if (rules.length === 0) return;
  await tx.execute(sql`
    delete from catalog_rule_deadline d
    using jsonb_to_recordset(${jsonOf(rules)}) as g("scorecardId" uuid, "entityId" uuid, rule text)
    where d.tenant_id = ${tenantId} and d.scorecard_id = g."scorecardId"
      and d.entity_id = g."entityId" and d.rule = g.rule
  `);
}

const DELETED_AT_ONCE = 5_000;

/** Of a scorecard with no deadline any more. False when there is more to delete. */
export async function leaveScorecard(
  tx: Tx,
  tenantId: string,
  scorecardId: string,
): Promise<boolean> {
  const ofIt = sql`tenant_id = ${tenantId} and scorecard_id = ${scorecardId}`;
  const { rowCount } = await tx.execute(sql`
    delete from catalog_rule_deadline where ${ofIt} and ctid = any(array(
      select ctid from catalog_rule_deadline where ${ofIt} limit ${DELETED_AT_ONCE}))
  `);
  if ((rowCount ?? 0) >= DELETED_AT_ONCE) return false;
  await tx.execute(sql`
    update catalog_rule_exception set state = 'ended'
    where ${ofIt} and state in ('waiting', 'approved')
  `);
  await tx.execute(sql`delete from catalog_rule_deadline_walk where ${ofIt}`);
  return true;
}

export type OpenException = RuleOfEntity & {
  readonly id: string;
  readonly basis: string;
  readonly state: 'waiting' | 'approved';
  readonly until: Date;
};

export async function selectOpenExceptions(
  tx: Tx,
  tenantId: string,
  scope: Scope,
): Promise<OpenException[]> {
  const { rows } = await tx.execute<{
    id: string;
    scorecard_id: string;
    entity_id: string;
    rule: string;
    basis: string;
    state: 'waiting' | 'approved';
    until: string;
  }>(sql`
    select id, scorecard_id, entity_id, rule, basis, state, until from catalog_rule_exception
    where ${inScope(tenantId, scope)} and state in ('waiting', 'approved')
  `);
  return rows.map(({ scorecard_id, entity_id, until, ...own }) => ({
    ...own,
    scorecardId: scorecard_id,
    entityId: entity_id,
    until: new Date(until),
  }));
}

export async function endExceptions(
  tx: Tx,
  tenantId: string,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;
  await tx.execute(sql`
    update catalog_rule_exception set state = 'ended'
    where tenant_id = ${tenantId} and id = any(${uuidsOf(ids)})
  `);
}

/** For who writes a date or decides an exception. False when nobody keeps the dates. */
export async function holdDeadlines(tx: Tx, tenantId: string): Promise<boolean> {
  const { rowCount } = await tx.execute(
    sql`select 1 from catalog_rule_deadline_cursor where tenant_id = ${tenantId} for update`,
  );
  return rowCount === 1;
}

const isDue = (tenantId: string, now: Date): SQL => sql`
  d.tenant_id = ${tenantId} and d.notice_at <= ${now}`;

export async function hasDueNotices(tx: Tx, tenantId: string, now: Date): Promise<boolean> {
  const { rowCount } = await tx.execute(
    sql`select 1 from catalog_rule_deadline d where ${isDue(tenantId, now)} limit 1`,
  );
  return rowCount === 1;
}

export type DueNotice = {
  readonly scorecard_id: string;
  readonly entity_id: string;
  readonly rule: string;
  readonly since: string;
  readonly due_at: string;
  readonly notice_at: string;
  readonly told_due_at: string | null;
  readonly causes: readonly string[];
  readonly more_causes: boolean;
  readonly blueprint: string;
  readonly scorecard: string;
  readonly entity: string;
  /** False when the loop did not look at it since its scorecard or its blueprint changed. */
  readonly is_current: boolean;
};

/** The oldest first. The caller has the place. */
export async function selectDueNotices(
  tx: Tx,
  tenantId: string,
  now: Date,
  limit: number,
): Promise<DueNotice[]> {
  const { rows } = await tx.execute<DueNotice>(sql`
    select d.scorecard_id, d.entity_id, d.rule, d.since, d.due_at, d.notice_at, d.told_due_at,
      d.causes::text[] as causes, d.more_causes, b.identifier as blueprint, s.identifier as scorecard,
      e.identifier as entity,
      coalesce(w.scorecard_version = s.version and w.blueprint_version = b.version
        and (not w.is_walking or d.entity_id <= w.position), false) as is_current
    from catalog_rule_deadline d
    join catalog_scorecard s on s.tenant_id = d.tenant_id and s.id = d.scorecard_id
    join catalog_blueprint b on b.tenant_id = s.tenant_id and b.id = s.blueprint_id
    join catalog_entity e on e.tenant_id = d.tenant_id and e.id = d.entity_id
    left join catalog_rule_deadline_walk w on w.tenant_id = d.tenant_id
      and w.scorecard_id = d.scorecard_id
    where ${isDue(tenantId, now)}
    order by d.notice_at, d.scorecard_id, d.entity_id, d.rule limit ${limit}
  `);
  return rows;
}

export async function saveNotices(
  tx: Tx,
  tenantId: string,
  notices: readonly (RuleOfEntity & Pick<Deadline, 'noticeAt' | 'toldDueAt'>)[],
): Promise<void> {
  if (notices.length === 0) return;
  await tx.execute(sql`
    update catalog_rule_deadline d set notice_at = n."noticeAt", told_due_at = n."toldDueAt"
    from jsonb_to_recordset(${jsonOf(notices)}) as n("scorecardId" uuid, "entityId" uuid, rule text,
      "noticeAt" timestamptz, "toldDueAt" timestamptz)
    where d.tenant_id = ${tenantId} and d.scorecard_id = n."scorecardId"
      and d.entity_id = n."entityId" and d.rule = n.rule
  `);
}
