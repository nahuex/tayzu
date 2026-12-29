/** The timers of the entities that have not ended (060 design D2, D9). Same rules as `./blueprints-repository.ts`. */
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { ENTITY_COLUMNS, type EntityRow } from './entities-repository.js';
import { type Author, authorOf, type Seq } from './rule-results-repository.js';
import { textsOf, uuidsOf } from './sql-arrays.js';

type Tx = NodePgDatabase;

export interface TimerToKeep {
  readonly property: string;
  /** Null for one that was already too old: it never ends. */
  readonly endsAt: Date | null;
}

export type EndedTimer = {
  readonly entity_id: string;
  readonly property: string;
  readonly ends_at: string;
  readonly set_seq: Seq;
  readonly set_at: string | null;
};

/** What a write of an entity changed. The entity is locked. */
export async function saveTimers(
  tx: Tx,
  { tenantId, entityId }: { readonly tenantId: string; readonly entityId: string },
  changes: {
    readonly kept: readonly TimerToKeep[];
    readonly gone: readonly string[];
    readonly setSeq: bigint;
  },
): Promise<void> {
  const { kept, gone, setSeq } = changes;
  for (const { property, endsAt } of kept) {
    await tx.execute(sql`
      insert into catalog_timer (tenant_id, entity_id, property, ends_at, set_seq)
      values (${tenantId}, ${entityId}, ${property}, ${endsAt}, ${setSeq})
      on conflict (tenant_id, entity_id, property)
      do update set ends_at = excluded.ends_at, set_seq = excluded.set_seq
    `);
  }
  if (gone.length === 0) return;
  await tx.execute(sql`
    delete from catalog_timer
    where tenant_id = ${tenantId} and entity_id = ${entityId} and property = any(${textsOf(gone)})
  `);
}

/** In the save of a blueprint: the ones of a property that is not a timer any more. */
export async function deleteTimers(
  tx: Tx,
  tenantId: string,
  blueprintId: string,
  properties: readonly string[],
): Promise<void> {
  await tx.execute(sql`
    delete from catalog_timer t using catalog_entity e
    where t.tenant_id = ${tenantId} and t.property = any(${textsOf(properties)})
      and e.tenant_id = ${tenantId} and e.id = t.entity_id and e.blueprint_id = ${blueprintId}
  `);
}

/** Those that were too old when they were written. */
export async function selectIgnoredTimers(
  tx: Tx,
  tenantId: string,
  entityId: string,
): Promise<string[]> {
  const { rows } = await tx.execute<{ property: string }>(sql`
    select property from catalog_timer
    where tenant_id = ${tenantId} and entity_id = ${entityId} and ends_at is null order by property
  `);
  return rows.map(({ property }) => property);
}

export type Setter = {
  /** Their last change that set one. */
  readonly seq: Seq;
  readonly author: Author;
};

/** Who set the ones that ended and have no change yet, by the entity. */
export async function selectSettersOfEnded(
  tx: Tx,
  tenantId: string,
  entityIds: readonly string[],
  now: Date,
): Promise<ReadonlyMap<string, readonly Setter[]>> {
  const { rows } = await tx.execute<{ entity_id: string } & Setter>(sql`
    select t.entity_id, max(t.set_seq)::text as seq, ${authorOf(sql`s`)} as author
    from catalog_timer t
    join catalog_change_event s on s.tenant_id = t.tenant_id and s.seq = t.set_seq
    where t.tenant_id = ${tenantId} and t.entity_id = any(${uuidsOf(entityIds)})
      and t.ends_at <= ${now}
    group by t.entity_id, author
  `);
  const setters = new Map<string, Setter[]>();
  for (const { entity_id, ...setter } of rows) {
    setters.set(entity_id, [...(setters.get(entity_id) ?? []), setter]);
  }
  return setters;
}

export async function hasEndedTimers(tx: Tx, tenantId: string, now: Date): Promise<boolean> {
  const { rowCount } = await tx.execute(
    sql`select 1 from catalog_timer where tenant_id = ${tenantId} and ends_at <= ${now} limit 1`,
  );
  return rowCount === 1;
}

/** The place of the next change. Who writes one has it last, so nobody waits for the turn with it. */
export async function holdNextChange(tx: Tx, tenantId: string): Promise<void> {
  await tx.execute(
    sql`select 1 from catalog_tenant_sequence where tenant_id = ${tenantId} for update`,
  );
}

export type EntityOfTimer = EntityRow & { readonly blueprint: string };

/** With a timer that ended, first the oldest. One that somebody is writing is left for later. */
export async function lockEntitiesWithEnded(
  tx: Tx,
  tenantId: string,
  now: Date,
  limit: number,
): Promise<EntityOfTimer[]> {
  // As a write: the blueprint is not saved meanwhile.
  const blueprints = await tx.execute<{ id: string; identifier: string }>(sql`
    select id, identifier from catalog_blueprint
    where tenant_id = ${tenantId} and id in (
      select e.blueprint_id from catalog_timer t
      join catalog_entity e on e.tenant_id = t.tenant_id and e.id = t.entity_id
      where t.tenant_id = ${tenantId} and t.ends_at <= ${now})
    for share skip locked
  `);
  const identifiers = new Map(blueprints.rows.map(({ id, identifier }) => [id, identifier]));
  const { rows } = await tx.execute<EntityRow>(sql`
    select ${ENTITY_COLUMNS} from catalog_entity
    join (
      select entity_id, min(ends_at) as first from catalog_timer
      where tenant_id = ${tenantId} and ends_at <= ${now} group by entity_id
    ) ended on ended.entity_id = id
    where tenant_id = ${tenantId} and blueprint_id = any(${uuidsOf([...identifiers.keys()])})
    order by ended.first, id limit ${limit}
    for update of catalog_entity skip locked
  `);
  return rows.flatMap((row) => {
    const blueprint = identifiers.get(row.blueprint_id);
    return blueprint === undefined ? [] : [{ ...row, blueprint }];
  });
}

/** Takes out the ones that ended, of entities that are locked. */
export async function takeEndedTimers(
  tx: Tx,
  tenantId: string,
  entityIds: readonly string[],
  now: Date,
  limit: number,
): Promise<EndedTimer[]> {
  const { rows } = await tx.execute<EndedTimer>(sql`
    with taken as (
      delete from catalog_timer t using (
        select entity_id, property from catalog_timer
        where tenant_id = ${tenantId} and entity_id = any(${uuidsOf(entityIds)})
          and ends_at <= ${now}
        order by ends_at, entity_id, property limit ${limit}
      ) next
      where t.tenant_id = ${tenantId} and t.entity_id = next.entity_id
        and t.property = next.property
      returning t.entity_id, t.property, t.ends_at, t.set_seq
    )
    select taken.entity_id, taken.property, taken.ends_at, taken.set_seq::text as set_seq,
      m.occurred_at as set_at
    from taken
    left join catalog_change_event m on m.tenant_id = ${tenantId} and m.seq = taken.set_seq
    order by taken.ends_at, taken.entity_id, taken.property
  `);
  return rows;
}
