/**
 * The level of an entity as SQL (012 design D2, D3). The conditions come compiled from
 * `filter-sql.ts`, are never null, and name the row `catalog_entity`.
 */
import { sql, type SQL } from 'drizzle-orm';

import { catalogEntity } from './schema.js';

export interface CompiledScorecard {
  /** Whether the entity has a level. */
  readonly filter: SQL;
  /** In the order of the definition. `level` is an index in its levels. */
  readonly rules: readonly { readonly level: number; readonly passed: SQL }[];
}

/**
 * Rows of `catalog_entity`, under its own name, with their documents ready. `|| '{}'` takes
 * each document out of its storage, and `offset 0` keeps it there for every condition: without
 * them each one would decompress it again. `source` is empty for the row of the outer query.
 */
export function readyEntities(source: SQL): SQL {
  const { id, identifier, title, createdAt, updatedAt } = catalogEntity;
  const { createdById, updatedById, specProperties, statusProperties } = catalogEntity;
  return sql`(
    select ${id}, ${identifier}, ${title}, ${createdAt}, ${updatedAt}, ${createdById}, ${updatedById},
      ${specProperties} || '{}'::jsonb as spec_properties,
      ${statusProperties} || '{}'::jsonb as status_properties
    ${source} offset 0
  ) as catalog_entity`;
}

/**
 * The index of the level: the last one with rules such that those of it and of the ones
 * before passed, or the first one.
 */
export function levelSql(rules: CompiledScorecard['rules']): SQL {
  const levels = [...new Set(rules.map(({ level }) => level))].sort((a, b) => a - b);
  let reached = 0;
  const steps = levels.map((level) => {
    const own = rules.filter((rule) => rule.level === level).map(({ passed }) => passed);
    const step = sql`when not (${sql.join(own, sql` and `)}) then ${reached}::int`;
    reached = level;
    return step;
  });
  return sql`(case ${sql.join(steps, sql` `)} else ${reached}::int end)`;
}

/** A condition on the row of the outer query that is false for an entity without a level. */
function ofRow({ filter }: CompiledScorecard, condition: SQL): SQL {
  return sql`coalesce((
    select ${condition} from ${readyEntities(sql``)} where ${filter}
  ), false)`;
}

export function hasLevel(scorecard: CompiledScorecard, levels: readonly number[]): SQL {
  return ofRow(
    scorecard,
    sql`${levelSql(scorecard.rules)} = any(${sql.param([...levels])}::int[])`,
  );
}

export function hasPassed(scorecard: CompiledScorecard, rule: SQL, passed: boolean): SQL {
  return ofRow(scorecard, passed ? rule : sql`not ${rule}`);
}
