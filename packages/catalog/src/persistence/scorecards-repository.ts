/**
 * Scorecard persistence (012 design D7) and the queries that calculate levels (D2). Same
 * rules as `./blueprints-repository.ts`: every query filters by `tenant_id`, and every value is
 * a bind parameter.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { ActorType, Principal } from '../domain/context.js';
import type { ResolvedScorecard, ScorecardDefinition } from '../domain/scorecard.js';
import { compileScorecard } from './filter-sql.js';
import { catalogEntity } from './schema.js';
import { levelSql, readyEntities } from './scorecard-sql.js';

/** One `catalog_scorecard` row with the identifier of its blueprint. */
export type ScorecardRow = {
  readonly id: string;
  readonly blueprint: string;
  readonly identifier: string;
  readonly definition: ScorecardDefinition;
  /** The identifier of the group that writes it, or null. */
  readonly group: string | null;
  readonly version: number;
  readonly created_at: string;
  readonly created_by_type: ActorType;
  readonly created_by_id: string;
  readonly updated_at: string;
  readonly updated_by_type: ActorType;
  readonly updated_by_id: string;
};

const SELECT_SCORECARD = sql`
  select s.id, b.identifier as blueprint, s.identifier, s.definition, s.version,
         g.identifier as "group", s.created_at, s.created_by_type, s.created_by_id,
         s.updated_at, s.updated_by_type, s.updated_by_id
  from catalog_scorecard s
  join catalog_blueprint b on b.tenant_id = s.tenant_id and b.id = s.blueprint_id
  left join catalog_scorecard_group g on g.tenant_id = s.tenant_id and g.id = s.group_id`;

export async function selectScorecardRow(
  tx: NodePgDatabase,
  { tenantId, blueprint, identifier }: ScorecardKey,
  options: { readonly forUpdate?: boolean } = {},
): Promise<ScorecardRow | undefined> {
  const lockClause = options.forUpdate === true ? sql` for update of s` : sql``;
  const { rows } = await tx.execute<ScorecardRow>(sql`
    ${SELECT_SCORECARD}
    where s.tenant_id = ${tenantId} and b.identifier = ${blueprint}
      and s.identifier = ${identifier}${lockClause}
  `);
  return rows[0];
}

export interface ScorecardKey {
  readonly tenantId: string;
  /** Its identifier. */
  readonly blueprint: string;
  readonly identifier: string;
}

/** Those of the blueprint with this identifier, in order. With `identifiers`, only these. */
export async function selectBlueprintScorecards(
  tx: NodePgDatabase,
  tenantId: string,
  blueprint: string,
  identifiers?: readonly string[],
): Promise<ScorecardRow[]> {
  const only =
    identifiers === undefined
      ? sql``
      : sql` and s.identifier = any(${sql.param([...identifiers])}::text[])`;
  const { rows } = await tx.execute<ScorecardRow>(sql`
    ${SELECT_SCORECARD}
    where s.tenant_id = ${tenantId} and b.identifier = ${blueprint}${only}
    order by s.identifier
  `);
  return rows;
}

/** A page of them, by blueprint and identifier, with one more than `limit` when there is another. */
export async function selectScorecardsPage(
  tx: NodePgDatabase,
  tenantId: string,
  page: {
    readonly blueprintId?: string;
    readonly after?: Pick<ScorecardKey, 'blueprint' | 'identifier'>;
    readonly limit: number;
  },
): Promise<ScorecardRow[]> {
  const { blueprintId, after, limit } = page;
  const conditions = [
    sql`s.tenant_id = ${tenantId}`,
    ...(blueprintId === undefined ? [] : [sql`s.blueprint_id = ${blueprintId}`]),
    ...(after === undefined
      ? []
      : [sql`(b.identifier, s.identifier) > (${after.blueprint}, ${after.identifier})`]),
  ];
  const { rows } = await tx.execute<ScorecardRow>(sql`
    ${SELECT_SCORECARD}
    where ${sql.join(conditions, sql` and `)}
    order by b.identifier, s.identifier
    limit ${limit + 1}
  `);
  return rows;
}

/** The first key of the lock of `lockScorecardsOf`. See `OWNER_LOCK_NAMESPACE` of the saved views. */
const SCORECARDS_LOCK_NAMESPACE = 12;

/** Serializes the creations on one blueprint, so two of them cannot pass the limit together. */
export async function lockScorecardsOf(tx: NodePgDatabase, blueprintId: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(${SCORECARDS_LOCK_NAMESPACE}::int, hashtext(${blueprintId}))`,
  );
}

export interface WriteScorecardParams {
  readonly tenantId: string;
  readonly id: string;
  readonly definition: ScorecardDefinition;
  readonly version: number;
  readonly now: Date;
  readonly actor: Principal;
}

/**
 * May reject with a unique violation on `catalog_scorecard_identifier_uq`, or a foreign-key
 * violation on `catalog_scorecard_blueprint_fk` (the blueprint is gone).
 */
export async function insertScorecardRow(
  tx: NodePgDatabase,
  row: WriteScorecardParams & { readonly blueprintId: string; readonly groupId?: string },
): Promise<void> {
  const { definition, now, actor } = row;
  await tx.execute(sql`
    insert into catalog_scorecard
      (id, tenant_id, blueprint_id, group_id, identifier, definition, version,
       created_at, created_by_type, created_by_id, updated_at, updated_by_type, updated_by_id)
    values
      (${row.id}, ${row.tenantId}, ${row.blueprintId}, ${row.groupId ?? null},
       ${definition.identifier},
       ${JSON.stringify(definition)}::jsonb, ${row.version},
       ${now}, ${actor.type}, ${actor.id}, ${now}, ${actor.type}, ${actor.id})
  `);
}

/** Replaces the definition. The caller holds the row's lock. */
export async function updateScorecardRow(
  tx: NodePgDatabase,
  row: WriteScorecardParams,
): Promise<void> {
  await tx.execute(sql`
    update catalog_scorecard set
      definition = ${JSON.stringify(row.definition)}::jsonb,
      version = ${row.version},
      updated_at = ${row.now},
      updated_by_type = ${row.actor.type},
      updated_by_id = ${row.actor.id}
    where tenant_id = ${row.tenantId} and id = ${row.id}
  `);
}

/** The caller holds the row's lock. */
export async function deleteScorecardRow(
  tx: NodePgDatabase,
  tenantId: string,
  id: string,
): Promise<void> {
  await tx.execute(sql`
    delete from catalog_scorecard where tenant_id = ${tenantId} and id = ${id}
  `);
}

/** The entities of a blueprint that a query is about. */
export interface EntityScope {
  readonly tenantId: string;
  readonly blueprintId: string;
  /** What the caller may list. Without it, everything. */
  readonly authorizationFilter?: SQL;
}

function entitiesOf(
  { tenantId, blueprintId, authorizationFilter }: EntityScope,
  only: SQL = sql`true`,
): SQL {
  return readyEntities(sql`from catalog_entity
    where ${catalogEntity.tenantId} = ${tenantId} and ${catalogEntity.blueprintId} = ${blueprintId}
      and ${only} and (${authorizationFilter ?? sql`true`})`);
}

/** Which rules an entity passes, in their order. `null` when it has no level. */
export type RuleResults = readonly boolean[] | null;

/**
 * A column for each of `scorecards`, `s0` and on, with its `RuleResults`. Each begins with a comma.
 * `among` gives the ids of the entities.
 */
export function scorecardColumns(
  scorecards: readonly ResolvedScorecard[],
  { tenantId, among }: { readonly tenantId: string; readonly among: SQL },
): SQL {
  const columns = scorecards.map((scorecard, index) => {
    // From each entity, which are few: a set would be as large as the blueprint (D2).
    const { filter, rules } = compileScorecard(scorecard, { tenantId, fromEntity: true, among });
    const results = sql.join(
      rules.map(({ passed }) => passed),
      sql`, `,
    );
    return sql`, case when ${filter} then array[${results}] end as ${sql.identifier(`s${String(index)}`)}`;
  });
  return sql.join(columns);
}

/** The results of each of `scorecards`, in their order, for the entities that are there. */
export async function selectScorecardResults(
  tx: NodePgDatabase,
  scope: EntityScope,
  identifiers: readonly string[],
  scorecards: readonly ResolvedScorecard[],
): Promise<ReadonlyMap<string, readonly RuleResults[]>> {
  const { tenantId, blueprintId } = scope;
  const isNamed = sql`${catalogEntity.identifier} = any(${sql.param([...identifiers])}::text[])`;
  const among = sql`select ${catalogEntity.id} from catalog_entity
    where ${catalogEntity.tenantId} = ${tenantId} and ${catalogEntity.blueprintId} = ${blueprintId}
      and ${isNamed}`;
  const { rows } = await tx.execute<{ identifier: string } & Record<string, unknown>>(sql`
    select ${catalogEntity.identifier}${scorecardColumns(scorecards, { tenantId, among })}
    from ${entitiesOf(scope, isNamed)}
  `);
  return new Map(
    rows.map((row) => [
      row.identifier,
      scorecards.map((_, index) => row[`s${String(index)}`] as RuleResults),
    ]),
  );
}

export interface ScorecardCounts {
  /** By the index of the level. */
  readonly levels: readonly number[];
  /** In the order of the rules. */
  readonly rules: readonly number[];
}

/** How many entities have each of the `levelCount` levels, and pass each rule. */
export async function countScorecardResults(
  tx: NodePgDatabase,
  scope: EntityScope,
  scorecard: ResolvedScorecard,
  levelCount: number,
): Promise<ScorecardCounts> {
  const { filter, rules } = compileScorecard(scorecard, { tenantId: scope.tenantId });
  const columns = rules.map(({ level, passed }, index) => {
    const name = sql.identifier(`r${String(index)}`);
    return { level, result: sql`${passed} as ${name}`, passed: sql`${name}` };
  });
  const countOf = (conditions: SQL[]): SQL =>
    sql`array[${sql.join(
      conditions.map((condition) => sql`count(*) filter (where ${condition})::int`),
      sql`, `,
    )}]`;
  const levels = Array.from({ length: levelCount }, (_, index) => sql`level = ${index}::int`);

  const { rows } = await tx.execute<{ levels: number[]; rules: number[] }>(sql`
    select ${countOf(levels)} as levels, ${countOf(columns.map(({ passed }) => passed))} as rules
    from (
      select *, ${levelSql(columns)} as level
      from (
        select ${sql.join(
          columns.map(({ result }) => result),
          sql`, `,
        )}
        from ${entitiesOf(scope)} where ${filter} offset 0
      ) results offset 0
    ) reached
  `);
  const [row] = rows;
  if (row === undefined) throw new Error('A count gave no row');
  return row;
}
