/**
 * The stored results of the rules, the passes over the entities and the place of a tenant (013
 * design D2, D7). Same rules as `./blueprints-repository.ts`.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { RULE_RESULT_IDENTIFIER, type StoredResult } from '../domain/rule-result.js';
import type { ResolvedScorecard, ScorecardDefinition } from '../domain/scorecard.js';
import { catalogEntity } from './schema.js';
import { readyEntities } from './scorecard-sql.js';
import { scorecardColumns, type RuleResults } from './scorecards-repository.js';
import { textsOf, uuidsOf } from './sql-arrays.js';

type Tx = NodePgDatabase;

/** A bigint, as text. */
export type Seq = string;

const jsonOf = (rows: readonly unknown[]): SQL => sql`${JSON.stringify(rows)}::jsonb`;

export type Place = {
  /** Another one after each step of any worker. */
  readonly mark: string;
  readonly position: Seq;
  /** Of the last change in the catalog, that is also in the calculations of the tenant. */
  readonly last: Seq;
};

/** Each loop has its own place. */
export type Cursor = 'catalog_rule_result_cursor' | 'catalog_rule_deadline_cursor';

export async function selectPlace(
  tx: Tx,
  tenantId: string,
  cursor: Cursor = 'catalog_rule_result_cursor',
): Promise<Place | undefined> {
  const { rows } = await tx.execute<Place>(sql`
    select c.xmin::text as mark, c.last_seq as position,
      greatest(c.last_seq, least(coalesce(s.last_seq, 0), k.last_seq)) as last
    from ${sql.identifier(cursor)} c
    left join catalog_tenant_sequence s on s.tenant_id = c.tenant_id
    left join catalog_calculation_cursor k on k.tenant_id = c.tenant_id
    where c.tenant_id = ${tenantId}
  `);
  return rows[0];
}

/** False when another worker did a step since `mark`, or the results are not kept any more. */
export async function movePlace(
  tx: Tx,
  tenantId: string,
  { mark, to, nextAt }: { readonly mark: string; readonly to: Seq; readonly nextAt: Date },
  cursor: Cursor = 'catalog_rule_result_cursor',
): Promise<boolean> {
  const { rowCount } = await tx.execute(sql`
    update ${sql.identifier(cursor)} set last_seq = ${to}, next_at = ${nextAt}
    where tenant_id = ${tenantId} and xmin = ${mark}::text::xid
  `);
  return rowCount === 1;
}

/** Why every entity is evaluated. */
export type PassReason = 'first' | 'time';

export type ScorecardState = {
  readonly id: string;
  readonly version: number;
  readonly blueprint_id: string;
  readonly blueprint: string;
  readonly blueprint_version: number;
  /** Of its last pass. Null before the first one. */
  readonly basis: string | null;
  /** Whether that is the basis of these versions. */
  readonly is_current: boolean;
  readonly reason: PassReason | null;
  /** The last entity of the pass. */
  readonly position: string | null;
  readonly next_at: string | null;
};

/** Every scorecard. The ones of a system blueprint are not here: an email would go out (D2). */
export async function selectScorecardStates(tx: Tx, tenantId: string): Promise<ScorecardState[]> {
  const { rows } = await tx.execute<ScorecardState>(sql`
    select s.id, s.version, b.id as blueprint_id, b.identifier as blueprint,
      b.version as blueprint_version, w.basis, w.reason, w.position, w.next_at,
      coalesce(w.scorecard_version = s.version and w.blueprint_version = b.version, false)
        as is_current
    from catalog_scorecard s
    join catalog_blueprint b on b.tenant_id = s.tenant_id and b.id = s.blueprint_id
    left join catalog_rule_result_walk w on w.tenant_id = s.tenant_id and w.scorecard_id = s.id
    where s.tenant_id = ${tenantId} and left(b.identifier, 1) <> '_'
    order by b.identifier, s.id
  `);
  return rows;
}

export async function selectDefinitions(
  tx: Tx,
  tenantId: string,
  ids: readonly string[],
): Promise<ReadonlyMap<string, ScorecardDefinition>> {
  const { rows } = await tx.execute<{ id: string; definition: ScorecardDefinition }>(sql`
    select id, definition from catalog_scorecard
    where tenant_id = ${tenantId} and id = any(${uuidsOf(ids)})
  `);
  return new Map(rows.map(({ id, definition }) => [id, definition]));
}

export interface Pass {
  readonly scorecard_id: string;
  readonly scorecard_version: number;
  readonly blueprint_version: number;
  readonly basis: string;
  readonly reason: PassReason | null;
  readonly position: string | null;
  readonly next_at: string | null;
}

/** Of scorecards whose rows the caller locked. */
export async function savePasses(tx: Tx, tenantId: string, passes: readonly Pass[]): Promise<void> {
  if (passes.length === 0) return;
  await tx.execute(sql`
    insert into catalog_rule_result_walk (tenant_id, scorecard_id, scorecard_version,
      blueprint_version, basis, reason, position, next_at)
    select ${tenantId}, p.scorecard_id, p.scorecard_version, p.blueprint_version, p.basis, p.reason,
      p.position, p.next_at
    from jsonb_to_recordset(${jsonOf(passes)}) as p(scorecard_id uuid, scorecard_version int,
      blueprint_version int, basis text, reason text, position uuid, next_at timestamptz)
    on conflict (tenant_id, scorecard_id) do update set
      scorecard_version = excluded.scorecard_version, blueprint_version = excluded.blueprint_version,
      basis = excluded.basis, reason = excluded.reason, position = excluded.position,
      next_at = excluded.next_at
  `);
}

/** The most people, agents and machines whose change of one entity a result names. */
export const MAX_CAUSES = 50;

/** Who did a change, and for whom, as one text. */
export type Author = string;

/** Of a row of `catalog_change_event` with the name `alias`. */
export const authorOf = (alias: SQL): SQL => sql`jsonb_build_array(${alias}.actor_type,
  ${alias}.actor_id, ${alias}.on_behalf_of_type, ${alias}.on_behalf_of_id)::text`;

export type ChangedEntity = {
  readonly blueprint: string;
  readonly identifier: string;
  readonly first: Seq;
  readonly first_at: string;
  /** The last change of each author, the oldest first: nobody hides behind many of their own. */
  readonly causes: readonly Seq[];
  /** The ones of `causes`. */
  readonly by: readonly Author[];
  readonly authors: number;
};

/** The entities of `blueprints` that changed after `after`, first the one that did it first. */
export async function selectChangedEntities(
  tx: Tx,
  tenantId: string,
  {
    after,
    until,
    blueprints,
    identifiers,
    limit,
  }: {
    readonly after: Seq;
    readonly until?: Seq;
    readonly blueprints: readonly string[];
    readonly identifiers?: readonly string[];
    readonly limit: number;
  },
): Promise<ChangedEntity[]> {
  const only =
    identifiers === undefined
      ? sql``
      : sql` and resource_identifier = any(${textsOf(identifiers)})`;
  const inTime = until === undefined ? sql`` : sql` and e.seq <= ${until}`;
  const { rows } = await tx.execute<ChangedEntity>(sql`
    select blueprint_identifier as blueprint, resource_identifier as identifier,
      min(first)::text as first, min(first_at) as first_at, count(*)::int as authors,
      array(select unnest((array_agg(last order by last desc))[1:${MAX_CAUSES}::int])
        order by 1)::text[] as causes,
      (array_agg(author order by last desc))[1:${MAX_CAUSES}::int] as by
    from (
      select blueprint_identifier, resource_identifier,
        coalesce(setter.author, ${authorOf(sql`e`)}) as author, min(e.seq) as first,
        max(coalesce(setter.seq, e.seq)) as last, min(occurred_at) as first_at
      from catalog_change_event e
      -- The end of a timer is of who set it, and not of the time (060 design D3).
      left join lateral (
        select s.seq, ${authorOf(sql`s`)} as author from catalog_change_event s
        where s.tenant_id = e.tenant_id and s.seq = (e.snapshot #>> '{timer,setSeq}')::bigint
      ) setter on e.action = 'timer_expired'
      where e.tenant_id = ${tenantId} and e.seq > ${after}${inTime} and resource_kind = 'entity'
        and blueprint_identifier = any(${textsOf(blueprints)})${only}
      group by blueprint_identifier, resource_identifier, 3
    ) of_author
    group by blueprint_identifier, resource_identifier
    order by min(first) limit ${limit}
  `);
  return rows;
}

/** Which entities of a blueprint: these, or the ones that follow another. */
export type Selection =
  | { readonly identifiers: readonly string[] }
  | { readonly after: string | null; readonly limit: number };

export interface EvaluatedEntity {
  readonly id: string;
  readonly identifier: string;
  /** In the order of the scorecards. */
  readonly results: readonly RuleResults[];
}

/** By their id. */
export async function evaluateEntities(
  tx: Tx,
  { tenantId, blueprintId }: { readonly tenantId: string; readonly blueprintId: string },
  selection: Selection,
  scorecards: readonly ResolvedScorecard[],
): Promise<EvaluatedEntity[]> {
  const { id, identifier } = catalogEntity;
  const rest =
    'identifiers' in selection
      ? sql`and ${identifier} = any(${textsOf(selection.identifiers)}) order by ${id}`
      : sql`and (${selection.after}::uuid is null or ${id} > ${selection.after}::uuid)
          order by ${id} limit ${selection.limit}`;
  const selected = sql`from catalog_entity
    where ${catalogEntity.tenantId} = ${tenantId}
      and ${catalogEntity.blueprintId} = ${blueprintId} ${rest}`;
  const among = sql`select ${id} ${selected}`;
  const { rows } = await tx.execute<{ id: string; identifier: string } & Record<string, unknown>>(
    sql`
      select ${id}, ${identifier}${scorecardColumns(scorecards, { tenantId, among })}
      from ${readyEntities(selected)}
      order by ${id}
    `,
  );
  return rows.map((row) => ({
    id: row.id,
    identifier: row.identifier,
    results: scorecards.map((_, index) => row[`s${String(index)}`] as RuleResults),
  }));
}

export const resultKey = (scorecardId: string, entityId: string): string =>
  `${scorecardId}/${entityId}`;

export async function selectStoredResults(
  tx: Tx,
  tenantId: string,
  scorecardIds: readonly string[],
  entityIds: readonly string[],
): Promise<ReadonlyMap<string, StoredResult>> {
  const { rows } = await tx.execute<
    { scorecard_id: string; entity_id: string } & Record<keyof StoredResult, unknown>
  >(sql`
    select scorecard_id, entity_id, failed, level, basis from catalog_rule_result
    where tenant_id = ${tenantId} and scorecard_id = any(${uuidsOf(scorecardIds)})
      and entity_id = any(${uuidsOf(entityIds)})
  `);
  return new Map(
    rows.map(({ scorecard_id, entity_id, ...stored }) => [
      resultKey(scorecard_id, entity_id),
      stored as unknown as StoredResult,
    ]),
  );
}

/** Those of `ids` that are still there, and stay until the end of the transaction. */
export async function keepRows(
  tx: Tx,
  table: 'catalog_scorecard' | 'catalog_entity',
  tenantId: string,
  ids: readonly string[],
): Promise<ReadonlySet<string>> {
  if (ids.length === 0) return new Set();
  const { rows } = await tx.execute<{ id: string }>(sql`
    select id from ${sql.identifier(table)}
    where tenant_id = ${tenantId} and id = any(${uuidsOf(ids)})
    order by id for key share
  `);
  return new Set(rows.map(({ id }) => id));
}

export interface ResultToStore {
  readonly scorecard_id: string;
  readonly entity_id: string;
  /** Null to delete it. */
  readonly result: StoredResult | null;
}

export async function saveResults(
  tx: Tx,
  tenantId: string,
  results: readonly ResultToStore[],
): Promise<void> {
  const gone = results.filter(({ result }) => result === null);
  if (gone.length > 0) {
    await tx.execute(sql`
      delete from catalog_rule_result r
      using jsonb_to_recordset(${jsonOf(gone)}) as g(scorecard_id uuid, entity_id uuid)
      where r.tenant_id = ${tenantId} and r.scorecard_id = g.scorecard_id
        and r.entity_id = g.entity_id
    `);
  }
  const kept = results.flatMap(({ result, ...key }) =>
    result === null ? [] : [{ ...key, ...result }],
  );
  if (kept.length === 0) return;
  await tx.execute(sql`
    insert into catalog_rule_result (tenant_id, scorecard_id, entity_id, failed, level, basis)
    select ${tenantId}, k.scorecard_id, k.entity_id, k.failed, k.level, k.basis
    from jsonb_to_recordset(${jsonOf(kept)}) as k(scorecard_id uuid, entity_id uuid, failed jsonb,
      level smallint, basis text)
    on conflict (tenant_id, scorecard_id, entity_id) do update set
      failed = excluded.failed, level = excluded.level, basis = excluded.basis
  `);
}

export async function countResults(tx: Tx, tenantId: string, scorecardId: string): Promise<number> {
  const { rows } = await tx.execute<{ count: number }>(sql`
    select count(*)::int as count from catalog_rule_result
    where tenant_id = ${tenantId} and scorecard_id = ${scorecardId}
  `);
  return rows[0]?.count ?? 0;
}

export interface ResultEvent {
  readonly identifier: string;
  readonly snapshot: unknown;
}

/** Nobody did it: the changes of the entity are in the snapshot. */
const ACTOR = { type: 'system', id: 'rule-results' } as const;

/** As `appendChangeEvent`, many at once. `timer_expired`: of a deadline, and nothing of the result changed. */
export async function appendResultEvents(
  tx: Tx,
  tenantId: string,
  events: readonly ResultEvent[],
  now: Date,
  action: 'updated' | 'timer_expired' = 'updated',
): Promise<void> {
  if (events.length === 0) return;
  const changed = action === 'updated' ? ['result'] : [];
  await tx.execute(sql`
    with counted as (
      insert into catalog_tenant_sequence (tenant_id, last_seq)
      values (${tenantId}, ${events.length}::int)
      on conflict (tenant_id)
      do update set last_seq = catalog_tenant_sequence.last_seq + ${events.length}::int
      returning last_seq
    )
    insert into catalog_change_event
      (tenant_id, seq, occurred_at, actor_type, actor_id, action, resource_kind,
       blueprint_identifier, resource_identifier, version, changed_fields, snapshot)
    select ${tenantId}, c.last_seq - ${events.length}::int + e.place, ${now}, ${ACTOR.type},
      ${ACTOR.id}, ${action}, 'rule_result', ${RULE_RESULT_IDENTIFIER}, e.value ->> 'identifier', 1,
      ${textsOf(changed)}, e.value -> 'snapshot'
    from counted c, jsonb_array_elements(${jsonOf(events)}) with ordinality as e(value, place)
  `);
}

/** The first lock of who writes the results, so that two of them never wait for each other. */
async function holdPlace(tx: Tx, tenantId: string): Promise<void> {
  await tx.execute(
    sql`select 1 from catalog_rule_result_cursor where tenant_id = ${tenantId} for update`,
  );
}

/** Less than the second after which PostgreSQL ends one of two that wait for each other. */
const GIVES_WAY_MS = 500;

/** This transaction fails, instead of somebody's change, when it has to wait for a lock. */
export async function giveWay(tx: Tx): Promise<void> {
  await tx.execute(sql`select set_config('lock_timeout', ${String(GIVES_WAY_MS)}, true)`);
}

/** Every scorecard starts again, and nothing from before `lastSeq` is read. */
export async function openPlace(
  tx: Tx,
  tenantId: string,
  { lastSeq, now }: { readonly lastSeq: Seq; readonly now: Date },
): Promise<void> {
  await holdPlace(tx, tenantId);
  await tx.execute(sql`delete from catalog_rule_result_walk where tenant_id = ${tenantId}`);
  await tx.execute(sql`
    insert into catalog_rule_result_cursor (tenant_id, last_seq, next_at)
    values (${tenantId}, ${lastSeq}, ${now})
    on conflict (tenant_id) do update set last_seq = excluded.last_seq, next_at = excluded.next_at
  `);
}

const DELETED_AT_ONCE = 5_000;

/** True when nothing is left. The place goes last, so that a worker comes back for the rest. */
export async function deleteResults(tx: Tx, tenantId: string): Promise<boolean> {
  await holdPlace(tx, tenantId);
  await tx.execute(sql`delete from catalog_rule_result_walk where tenant_id = ${tenantId}`);
  const { rowCount } = await tx.execute(sql`
    delete from catalog_rule_result where tenant_id = ${tenantId} and ctid = any(array(
      select ctid from catalog_rule_result where tenant_id = ${tenantId} limit ${DELETED_AT_ONCE}))
  `);
  if ((rowCount ?? 0) >= DELETED_AT_ONCE) return false;
  await tx.execute(sql`delete from catalog_rule_result_cursor where tenant_id = ${tenantId}`);
  return true;
}
