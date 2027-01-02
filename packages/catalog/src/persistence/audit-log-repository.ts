/** The reads of the audit log: the two tables of changes as one, by `seq` (015 design D1, D5). */
import { sql, type SQL } from 'drizzle-orm';

import type { AuditKind } from '../domain/audit-kinds.js';
import type { AuditFilters } from '../domain/audit-log.js';
import type { ActorType } from '../domain/context.js';
import {
  TEAM_BLUEPRINT_IDENTIFIER,
  USER_BLUEPRINT_IDENTIFIER,
  WORKFLOW_BLUEPRINT_IDENTIFIER,
} from '../domain/identifiers.js';
import type { BlueprintRepositoryTx } from './blueprints-repository.js';

/** Of the values of a page. Two of 256 KiB in each of 200 records would be 100 MB. */
const MAX_PAGE_BYTES = 1024 * 1024;

/** The kinds that `catalog_change_event` has. The others are of `audit_event`. */
const KINDS_OF_CHANGES = {
  blueprint: sql`resource_kind = 'blueprint'`,
  entity: sql`(resource_kind = 'entity' and blueprint_identifier not in (${USER_BLUEPRINT_IDENTIFIER}, ${TEAM_BLUEPRINT_IDENTIFIER}))`,
  person: sql`(resource_kind = 'entity' and blueprint_identifier = ${USER_BLUEPRINT_IDENTIFIER})`,
  team: sql`(resource_kind = 'entity' and blueprint_identifier = ${TEAM_BLUEPRINT_IDENTIFIER})`,
} satisfies Partial<Record<AuditKind, SQL>>;

const isOfChanges = (kind: AuditKind): kind is keyof typeof KINDS_OF_CHANGES =>
  Object.hasOwn(KINDS_OF_CHANGES, kind);

/** From `first`, and before `end`. */
export interface SeqRange {
  readonly first: bigint;
  readonly end: bigint;
}

// A `type` and not an interface: the client wants an index signature.
export type AuditLogRow = {
  readonly source: 'change' | 'audit';
  readonly seq: string;
  readonly occurred_at: string;
  readonly actor_type: ActorType;
  readonly actor_id: string;
  readonly on_behalf_of_type: ActorType | null;
  readonly on_behalf_of_id: string | null;
  readonly action: string;
  readonly resource_kind: string;
  readonly resource_id: string;
  readonly resource_name: string | null;
  readonly blueprint_identifier: string | null;
  readonly changed_fields: readonly string[];
  /** Of a change, the snapshots as they are stored. One that is deleted has its own in `before`. */
  readonly before: Record<string, unknown> | null;
  readonly after: Record<string, unknown> | null;
  /** How many there were before the limits of a page. */
  readonly found: number;
};

/** The first rows of `table` from `seq`, or the last ones before it, of both tables. */
function nearest(tenantId: string, side: 'from' | 'before', seq: SQL): SQL {
  const own = (table: SQL): SQL =>
    side === 'from'
      ? sql`(select seq, occurred_at from ${table} where tenant_id = ${tenantId} and seq >= ${seq} order by seq limit 1)`
      : sql`(select seq, occurred_at from ${table} where tenant_id = ${tenantId} and seq < ${seq} order by seq desc limit 1)`;
  const order = side === 'from' ? sql`seq` : sql`seq desc`;
  return sql`select seq, occurred_at from (${own(sql`catalog_change_event`)} union all ${own(sql`audit_event`)}) as both_tables order by ${order} limit 1`;
}

/** The newest one before `end`, whatever it is. */
export async function selectNewestBefore(
  tx: BlueprintRepositoryTx,
  tenantId: string,
  end: bigint,
): Promise<{ readonly seq: bigint; readonly at: Date } | undefined> {
  const { rows } = await tx.execute<{ seq: string; occurred_at: string }>(
    nearest(tenantId, 'before', sql`${String(end)}::bigint`),
  );
  const row = rows[0];
  return row && { seq: BigInt(row.seq), at: new Date(row.occurred_at) };
}

/**
 * Where `at` is in the order of `seq`, with a search by halves over the primary keys: no row before
 * the answer is later than `at`, but for the time that a transaction can take (design D5).
 *
 * `middle` is a column because the policy of the tenant goes first: a sum can fail, so PostgreSQL
 * would not look for one in the index, and it would read the whole organization each time.
 */
export async function findSeqAt(
  tx: BlueprintRepositoryTx,
  tenantId: string,
  at: Date,
  end: bigint,
): Promise<bigint> {
  const { rows } = await tx.execute<{ seq: string }>(sql`
    with recursive halves (low, high, middle) as (
      select 1::bigint, ${String(end)}::bigint, 1 + (${String(end)}::bigint - 1) / 2
      union all
      select low, high, low + (high - low) / 2
      from (
        select case when next.is_before then next.seq + 1 else halves.low end as low,
               case when next.is_before then halves.high else halves.middle end as high
        from halves
        cross join lateral (
          select max(probe.seq) as seq,
                 coalesce(bool_and(probe.seq < halves.high
                   and probe.occurred_at < ${at.toISOString()}::timestamptz), false) as is_before
          from (${nearest(tenantId, 'from', sql`halves.middle`)}) as probe
        ) as next
        where halves.low < halves.high
      ) as half
    )
    select low as seq from halves where low >= high limit 1
  `);
  const row = rows[0];
  if (row === undefined) throw new Error('unreachable: the halves always end');
  return BigInt(row.seq);
}

function whereFilters(filters: AuditFilters): SQL[] {
  const { author, actions, blueprint, resource, from, to } = filters;
  // The first condition is the one of the indexes by person, and the second one is their own limit.
  const byPerson = (id: string): SQL =>
    sql`(coalesce(on_behalf_of_id, actor_id) = ${id}
         and (actor_type = 'user' or on_behalf_of_id is not null)
         and coalesce(on_behalf_of_type, actor_type) = 'user')`;
  const stored = actions?.flatMap((action) =>
    action === 'updated' ? [action, 'status_updated'] : [action],
  );
  return [
    ...(author === undefined
      ? []
      : [
          author.type === 'user'
            ? byPerson(author.id)
            : sql`(actor_type = ${author.type} and actor_id = ${author.id})`,
        ]),
    ...(stored ? [sql`action = any(${sql.param(stored)}::text[])`] : []),
    ...(blueprint === undefined ? [] : [sql`blueprint_identifier = ${blueprint}`]),
    ...(from ? [sql`occurred_at >= ${from.toISOString()}::timestamptz`] : []),
    ...(to ? [sql`occurred_at < ${to.toISOString()}::timestamptz`] : []),
    ...(resource === undefined ? [] : [sql`resource_id = ${resource}`]),
  ];
}

const AUTHOR = sql`actor_type, actor_id, on_behalf_of_type, on_behalf_of_id`;

/** At most `limit` of `range`, the newest first, without the ones that pass the bytes of a page. */
export async function selectAuditLogRows(
  tx: BlueprintRepositoryTx,
  tenantId: string,
  filters: AuditFilters,
  { first, end }: SeqRange,
  limit: number,
): Promise<AuditLogRow[]> {
  const { kinds } = filters;
  const ofChanges = kinds?.filter(isOfChanges).map((kind) => KINDS_OF_CHANGES[kind]);
  const ofAudit = kinds?.filter((kind) => !isOfChanges(kind));
  const own = sql`tenant_id = ${tenantId} and seq >= ${String(first)}::bigint and seq < ${String(end)}::bigint`;
  const wanted = sql.join([own, ...whereFilters(filters)], sql` and `);

  const changes = sql`
    select 'change' as source, seq, occurred_at, ${AUTHOR}, action, resource_kind, resource_id,
           null as resource_name, blueprint_identifier, changed_fields,
           case when action = 'deleted' then snapshot end as before,
           case when action <> 'deleted' then snapshot end as after
    from (select *, resource_identifier as resource_id from catalog_change_event) as change
    where ${wanted} and action <> 'timer_expired'
      and blueprint_identifier <> ${WORKFLOW_BLUEPRINT_IDENTIFIER}
      and ${ofChanges ? sql`(${sql.join(ofChanges, sql` or `)})` : sql`resource_kind in ('blueprint', 'entity')`}
    order by seq desc limit ${limit}`;
  const records = sql`
    select 'audit' as source, seq, occurred_at, ${AUTHOR}, action, resource_kind, resource_id,
           resource_name, blueprint_identifier, changed_fields, before, after
    from audit_event
    where ${wanted}
      ${ofAudit ? sql`and resource_kind = any(${sql.param(ofAudit)}::text[])` : sql``}
    order by seq desc limit ${limit}`;
  const tables = [
    ...(ofChanges?.length === 0 ? [] : [changes]),
    ...(ofAudit?.length === 0 ? [] : [records]),
  ];

  const { rows } = await tx.execute<AuditLogRow>(sql`
    with page as materialized (
      select * from (${sql.join(
        tables.map((table) => sql`(${table})`),
        sql` union all `,
      )}) as both_tables
      order by seq desc limit ${limit}
    ), valued as (
      select page.*, coalesce(page.before, previous.snapshot) as value_before,
             row_number() over newest as place, count(*) over ()::integer as found,
             sum(coalesce(octet_length(coalesce(page.before, previous.snapshot)::text), 0)
               + coalesce(octet_length(page.after::text), 0)) over newest as bytes
      from page
      left join lateral (
        select snapshot from catalog_change_event as earlier
        where page.source = 'change' and page.action in ('updated', 'status_updated')
          and earlier.tenant_id = ${tenantId}
          and earlier.blueprint_identifier = page.blueprint_identifier
          and earlier.resource_identifier = page.resource_id
          and earlier.resource_kind = page.resource_kind
          and earlier.action <> 'timer_expired' and earlier.seq < page.seq
        order by earlier.seq desc limit 1
      ) as previous on true
      window newest as (order by page.seq desc)
    )
    select source, seq, occurred_at, ${AUTHOR}, action, resource_kind, resource_id, resource_name,
           blueprint_identifier, changed_fields, value_before as before, after, found
    from valued
    where place = 1 or bytes <= ${MAX_PAGE_BYTES}
    order by seq desc
  `);
  return rows;
}

/** Since when the history of an entity is its own: the one before had its identifier too (D4). */
export async function findCreationSeq(
  tx: BlueprintRepositoryTx,
  tenantId: string,
  blueprint: string,
  entity: string,
): Promise<bigint> {
  const { rows } = await tx.execute<{ seq: string }>(sql`
    select seq from catalog_change_event
    where tenant_id = ${tenantId} and blueprint_identifier = ${blueprint}
      and resource_identifier = ${entity} and resource_kind = 'entity' and action = 'created'
    order by seq desc limit 1
  `);
  return BigInt(rows[0]?.seq ?? 1);
}
