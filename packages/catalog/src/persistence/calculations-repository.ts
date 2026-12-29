/**
 * What the calculations gave, and the place of a tenant in its changes and its passes (011 design D4,
 * D8). Same rules as `./blueprints-repository.ts`.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { pgErrorInfo, QUERY_CANCELED_SQLSTATE } from './db-errors.js';
import type { Seq } from './rule-results-repository.js';
import { textsOf } from './sql-arrays.js';

type Tx = NodePgDatabase;

/** Of one blueprint. */
export interface CalculationPass {
  /** Of the calculations that its values are of. */
  readonly basis: string;
  /** Under way: every entity without a value of this basis, or all of them after an hour. */
  readonly walk?: { readonly reason: 'first' | 'time'; readonly after: string | null };
  /** When its values have to be worked out again with no change. */
  readonly nextAt?: string;
}

export type CalculationPlace = {
  /** Another one after each step of any worker, and each save of a calculation. */
  readonly mark: string;
  readonly position: Seq;
  /** Of the last change in the catalog. */
  readonly last: Seq;
  /** By the id of the blueprint. One stays until its values are deleted. */
  readonly passes: Readonly<Record<string, CalculationPass>>;
  readonly next_at: string;
};

const NO_PASSES = sql`'{}'::jsonb`;

/** In the save of a blueprint with calculations, so that no worker closes the place meanwhile. */
export async function openCalculations(tx: Tx, tenantId: string, now: Date): Promise<void> {
  await tx.execute(sql`
    insert into catalog_calculation_cursor (tenant_id, last_seq, passes, next_at)
    values (${tenantId}, coalesce(
      (select last_seq from catalog_tenant_sequence where tenant_id = ${tenantId}), 0
    ), ${NO_PASSES}, ${now})
    on conflict (tenant_id) do update set next_at = excluded.next_at
  `);
}

export async function selectCalculationPlace(
  tx: Tx,
  tenantId: string,
): Promise<CalculationPlace | undefined> {
  const { rows } = await tx.execute<CalculationPlace>(sql`
    select c.xmin::text as mark, c.last_seq::text as position, c.passes, c.next_at,
      greatest(c.last_seq, coalesce(s.last_seq, 0))::text as last
    from catalog_calculation_cursor c
    left join catalog_tenant_sequence s on s.tenant_id = c.tenant_id
    where c.tenant_id = ${tenantId}
  `);
  return rows[0];
}

const placeIs = (tenantId: string, mark: string): SQL =>
  sql`tenant_id = ${tenantId} and xmin = ${mark}::text::xid`;

/** Nobody moves the place until the transaction ends. False when somebody did since `mark`. */
export async function holdCalculationPlace(
  tx: Tx,
  tenantId: string,
  mark: string,
): Promise<boolean> {
  const { rowCount } = await tx.execute(
    sql`select 1 from catalog_calculation_cursor where ${placeIs(tenantId, mark)} for update`,
  );
  return rowCount === 1;
}

/** False when another worker did a step since `mark`. */
export async function moveCalculationPlace(
  tx: Tx,
  tenantId: string,
  mark: string,
  to: {
    readonly position: Seq;
    readonly passes: CalculationPlace['passes'];
    readonly nextAt: Date;
  },
): Promise<boolean> {
  const { rowCount } = await tx.execute(sql`
    update catalog_calculation_cursor
    set last_seq = ${to.position}, passes = ${JSON.stringify(to.passes)}::jsonb,
      next_at = ${to.nextAt}
    where ${placeIs(tenantId, mark)}
  `);
  return rowCount === 1;
}

/** When no blueprint has calculations any more. */
export async function closeCalculations(tx: Tx, tenantId: string, mark: string): Promise<boolean> {
  const { rowCount } = await tx.execute(
    sql`delete from catalog_calculation_cursor where ${placeIs(tenantId, mark)}`,
  );
  return rowCount === 1;
}

/** The ids of these blueprints, by their identifiers. */
export async function selectBlueprintIds(
  tx: Tx,
  tenantId: string,
  identifiers: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const { rows } = await tx.execute<{ id: string; identifier: string }>(sql`
    select id, identifier from catalog_blueprint
    where tenant_id = ${tenantId} and identifier = any(${textsOf(identifiers)})
  `);
  return new Map(rows.map(({ id, identifier }) => [identifier, id]));
}

/** The basis of each blueprint whose entities all have their values, by its identifier. */
export async function selectReadyCalculations(
  tx: Tx,
  tenantId: string,
): Promise<ReadonlyMap<string, string>> {
  const { rows } = await tx.execute<{ identifier: string; basis: string }>(sql`
    select b.identifier, p.value ->> 'basis' as basis
    from catalog_calculation_cursor c
    cross join lateral jsonb_each(c.passes) p
    join catalog_blueprint b on b.tenant_id = ${tenantId} and b.id = p.key::uuid
    where c.tenant_id = ${tenantId} and p.value -> 'walk' ->> 'reason' is distinct from 'first'
  `);
  return new Map(rows.map(({ identifier, basis }) => [identifier, basis]));
}

export type EntityToCalculate = {
  readonly id: string;
  readonly identifier: string;
  readonly title: string;
  readonly properties: Record<string, unknown>;
  readonly version: number;
  readonly created_at: string;
  readonly updated_at: string;
};

export type EntitiesToCalculate =
  | { readonly identifiers: readonly string[] }
  | {
      readonly after: string | null;
      readonly limit: number;
      /** Leaves out the ones that already have the values of their version. */
      readonly without?: string;
    };

/** Of one blueprint, by their id. */
export async function selectEntitiesToCalculate(
  tx: Tx,
  tenantId: string,
  blueprintId: string,
  which: EntitiesToCalculate,
): Promise<EntityToCalculate[]> {
  const chosen =
    'identifiers' in which
      ? sql`e.identifier = any(${textsOf(which.identifiers)})`
      : sql`(${which.after}::uuid is null or e.id > ${which.after}::uuid)
          and ${which.without === undefined ? sql`true` : lacks(tenantId, which.without)}`;
  const { rows } = await tx.execute<EntityToCalculate>(sql`
    select e.id, e.identifier, e.title, e.spec_properties as properties, e.version, e.created_at,
      e.updated_at
    from catalog_entity e
    where e.tenant_id = ${tenantId} and e.blueprint_id = ${blueprintId} and ${chosen}
    order by e.id ${'limit' in which ? sql`limit ${which.limit}` : sql``}
  `);
  return rows;
}

const lacks = (tenantId: string, basis: string): SQL => sql`not exists (
  select 1 from catalog_entity_calculation c
  where c.tenant_id = ${tenantId} and c.entity_id = e.id and c.basis = ${basis}
    and c.entity_version >= e.version
)`;

export interface CalculationsToStore {
  readonly entity_id: string;
  readonly entity_version: number;
  readonly basis: string;
  readonly results: Readonly<Record<string, unknown>>;
}

/** Of entities that the caller locked. What an older version gave never replaces a newer one. */
export async function saveCalculations(
  tx: Tx,
  tenantId: string,
  rows: readonly CalculationsToStore[],
  now: Date,
): Promise<void> {
  if (rows.length === 0) return;
  await tx.execute(sql`
    insert into catalog_entity_calculation (tenant_id, entity_id, entity_version, basis, results,
      computed_at)
    select ${tenantId}, r.entity_id, r.entity_version, r.basis, r.results, ${now}
    from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as r(entity_id uuid,
      entity_version int, basis text, results jsonb)
    on conflict (tenant_id, entity_id) do update set
      entity_version = excluded.entity_version, basis = excluded.basis, results = excluded.results,
      computed_at = excluded.computed_at
    where catalog_entity_calculation.basis <> excluded.basis
      or catalog_entity_calculation.entity_version <= excluded.entity_version
  `);
}

const DELETED_AT_ONCE = 5_000;

/** The values of a blueprint that has no calculations any more. True when nothing is left. */
export async function deleteCalculations(
  tx: Tx,
  tenantId: string,
  blueprintId: string,
): Promise<boolean> {
  const { rowCount } = await tx.execute(sql`
    delete from catalog_entity_calculation
    where tenant_id = ${tenantId} and entity_id in (
      select c.entity_id from catalog_entity e
      join catalog_entity_calculation c on c.tenant_id = ${tenantId} and c.entity_id = e.id
      where e.tenant_id = ${tenantId} and e.blueprint_id = ${blueprintId}
      limit ${DELETED_AT_ONCE}
    )
  `);
  return (rowCount ?? 0) < DELETED_AT_ONCE;
}

const COUNT_TIMEOUT_MS = 1_000;

/**
 * In how many entities each calculation has no value because it failed. Only those with some, and
 * undefined when counting takes too long: nobody waits for it to read a blueprint.
 */
export async function countFailedCalculations(
  tx: Tx,
  tenantId: string,
  blueprintId: string,
  basis: string,
): Promise<ReadonlyMap<string, number> | undefined> {
  const setTimeLimit = (value: string) =>
    sql`select current_setting('statement_timeout') as before,
      set_config('statement_timeout', ${value}, true)`;
  // `tx.transaction` would end the one of the caller, and its tenant with it.
  await tx.execute(sql`savepoint count_failures`);
  try {
    const { rows } = await tx.execute<{ before: string }>(setTimeLimit(String(COUNT_TIMEOUT_MS)));
    const counts = await countFailures(tx, tenantId, blueprintId, basis);
    await tx.execute(setTimeLimit(rows[0]?.before ?? '0'));
    return counts;
  } catch (error) {
    if (pgErrorInfo(error).code !== QUERY_CANCELED_SQLSTATE) throw error;
    // The time limit goes back too.
    await tx.execute(sql`rollback to savepoint count_failures`);
    return undefined;
  }
}

async function countFailures(
  tx: Tx,
  tenantId: string,
  blueprintId: string,
  basis: string,
): Promise<ReadonlyMap<string, number>> {
  const { rows } = await tx.execute<{ name: string; count: number }>(sql`
    select r.key as name, count(*)::int as count
    from catalog_entity e
    join catalog_entity_calculation c
      on c.tenant_id = ${tenantId} and c.entity_id = e.id and c.basis = ${basis}
    cross join lateral jsonb_each(c.results) r
    where e.tenant_id = ${tenantId} and e.blueprint_id = ${blueprintId}
      and c.results @? '$.*.problem' and r.value ? 'problem'
    group by r.key
  `);
  return new Map(rows.map(({ name, count }) => [name, count]));
}
