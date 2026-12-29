/** The values of the properties that Tayzu works out, for a page of entities (011 design D3, D6). */
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { ComputedProperty } from '../domain/computed-resolve.js';
import { defaultCatalogLimits } from '../domain/limits.js';
import type { ComputedProblemCode, ComputedScope } from './computed-sql.js';
import { computedValues } from './filter-sql.js';
import { uuidsOf } from './sql-arrays.js';

/** Only those that have a value, or a reason not to have it. */
export type ComputedValueRow = {
  readonly entity_id: string;
  /** The index of the property. */
  readonly property: number;
  readonly value: unknown;
  readonly problem: ComputedProblemCode | null;
  readonly stale: boolean | null;
};

const { maxEntityBytes } = defaultCatalogLimits.computed;

export async function selectComputedValues(
  tx: NodePgDatabase,
  properties: readonly ComputedProperty[],
  entityIds: readonly string[],
  scope: ComputedScope,
): Promise<ComputedValueRow[]> {
  if (properties.length === 0 || entityIds.length === 0) return [];
  const base = sql`select unnest(${uuidsOf(entityIds)}) as id`;
  const each = properties.map(
    (property, index) => sql`
      select v.id, ${index}::int as property, v.value, v.problem, v.stale
      from (${computedValues(property, base, scope)}) v
      where v.value is not null or v.problem is not null`,
  );
  // The database measures them, so one that is too large never gets here.
  const { rows } = await tx.execute<ComputedValueRow>(sql`
    select id as entity_id, property,
      case when bytes <= ${maxEntityBytes}::int then value end as value,
      case when bytes > ${maxEntityBytes}::int and value is not null then 'too_large'
        else problem end as problem,
      stale
    from (
      select *, coalesce(
        sum(octet_length(value::text)) over (partition by id order by property), 0
      ) as bytes
      from (${sql.join(each, sql` union all `)}) every_value
    ) measured
    order by property
  `);
  return rows;
}
