/**
 * The relation rules of a filter as sets of entity ids (005 design D6). Each
 * function gives a `select` that refers to no column outside it.
 *
 * The plan is SQL that names `catalog_entity`, so the entity that declares a
 * relation is always read without an alias: with one, the plan would check the
 * row of the outer query.
 */
import { sql, type SQL } from 'drizzle-orm';

import type { ResolvedPath, ResolvedRelatedTo } from '../domain/filter-types.js';
import { catalogEntity } from './schema.js';

export interface RelationScope {
  readonly tenantId: string;
  /** What the caller may list. Without it, everything in the tenant. */
  readonly authorizationFilter?: SQL;
  /** Whether a relation is looked up from each entity. See `ofEntity`. */
  readonly fromEntity?: boolean;
}

const DECLARING = sql`${catalogEntity.id}`;
const TARGET = sql`r.target_entity_id`;

/** `backward` goes from the targets to the entities that declare the relation. */
const ENDS = {
  backward: { near: TARGET, far: DECLARING },
  forward: { near: DECLARING, far: TARGET },
} as const;

type Direction = keyof typeof ENDS;

/** The declared relations the caller may see, from `from` on, open to more conditions. */
function visibleRelations(definition: SQL, { tenantId, authorizationFilter }: RelationScope): SQL {
  return sql`catalog_entity
    join catalog_entity_relation r
      on r.tenant_id = ${tenantId} and r.source_entity_id = ${catalogEntity.id} and r.scope = 'spec'
    join catalog_relation_definition d
      on d.tenant_id = ${tenantId} and d.id = r.relation_definition_id
    where ${catalogEntity.tenantId} = ${tenantId} and ${definition}
      and (${authorizationFilter ?? sql`true`})`;
}

const definedAs = (relation: string): SQL => sql`d.identifier = ${relation}`;

/**
 * One relation away from the ids of `start`. `materialized` keeps PostgreSQL from
 * repeating the earlier steps for each row when its statistics are old.
 */
function hop(start: SQL, direction: Direction, definition: SQL, scope: RelationScope): SQL {
  const { near, far } = ENDS[direction];
  return sql`
    select ${far} from ${visibleRelations(definition, scope)} and ${near} in (
      with start (id) as materialized (${start}) select start.id from start
    )`;
}

/** From one to `maxHops` relations away. `union` drops repeated rows, so a cycle ends. */
function walk(
  start: SQL,
  direction: Direction,
  { relation, maxHops }: ResolvedPath['steps'][number],
  scope: RelationScope,
): SQL {
  const definition = definedAs(relation);
  if (maxHops === 1) return hop(start, direction, definition, scope);
  const { near, far } = ENDS[direction];
  return sql`
    with recursive walk (id, depth) as (
      select s.id, 0 from (${start}) s (id)
      union
      select ${far}, walk.depth + 1
      from walk cross join ${visibleRelations(definition, scope)}
        and ${near} = walk.id and walk.depth < ${maxHops}::int
    )
    select walk.id from walk where walk.depth > 0`;
}

/** The entities of a blueprint with these identifiers. */
function named(blueprint: string, names: string[], { tenantId }: RelationScope): SQL {
  return sql`
    select t.id from catalog_blueprint b
    join catalog_entity t on t.tenant_id = ${tenantId} and t.blueprint_id = b.id
      and t.identifier = any(${sql.param(names)}::text[])
    where b.tenant_id = ${tenantId} and b.identifier = ${blueprint}`;
}

/** The same, in the blueprint a relation points at. */
function namedTargets(relation: string, names: string[], { tenantId }: RelationScope): SQL {
  return sql`
    select t.id from catalog_relation_definition d
    join catalog_entity t on t.tenant_id = ${tenantId} and t.blueprint_id = d.target_blueprint_id
      and t.identifier = any(${sql.param(names)}::text[])
    where d.tenant_id = ${tenantId} and ${definedAs(relation)}`;
}

/**
 * The entities whose `relation` points at one of `names`, or at anything without them.
 *
 * It leaves the plan out, because the entity that declares the relation is the
 * result itself, and the page checks the plan on every result with `and`. A
 * hidden entity in this set can only change the rule for its own row, which the
 * page drops, also under `or` and `not`. Repeating the plan would run it on
 * every entity of the tenant that has the relation.
 */
export function relationSet(
  relation: string,
  names: string[] | undefined,
  { tenantId }: RelationScope,
): SQL {
  const scope: RelationScope = { tenantId };
  const definition = definedAs(relation);
  return names === undefined
    ? sql`select ${DECLARING} from ${visibleRelations(definition, scope)}`
    : hop(namedTargets(relation, names, scope), 'backward', definition, scope);
}

/**
 * The same, only with the targets that the caller may list, for a filter whose results the caller
 * does not see: the number of them would say what they are related to (011 design D5).
 */
export function listedRelationSet(
  relation: string,
  names: string[] | undefined,
  { tenantId, authorizationFilter }: RelationScope,
): SQL {
  const isNamed =
    names === undefined
      ? sql`true`
      : sql`${catalogEntity.identifier} = any(${sql.param(names)}::text[])`;
  return sql`
    select r.source_entity_id from catalog_entity
    join catalog_entity_relation r
      on r.tenant_id = ${tenantId} and ${TARGET} = ${catalogEntity.id} and r.scope = 'spec'
    join catalog_relation_definition d
      on d.tenant_id = ${tenantId} and d.id = r.relation_definition_id
    where ${catalogEntity.tenantId} = ${tenantId} and ${definedAs(relation)} and ${isNamed}
      and (${authorizationFilter ?? sql`true`})`;
}

/**
 * The same for the entity of the row, from its own relations. It is the better one for a few
 * entities, and much worse for a whole blueprint (012 design D2).
 */
export function ofEntity(
  relation: string,
  names: string[] | undefined,
  { tenantId }: RelationScope,
): SQL {
  const target =
    names === undefined
      ? sql``
      : sql`join catalog_entity t on t.tenant_id = ${tenantId} and t.id = ${TARGET}
          and t.identifier = any(${sql.param(names)}::text[])`;
  return sql`exists (
    select from catalog_entity_relation r
    join catalog_relation_definition d
      on d.tenant_id = ${tenantId} and d.id = r.relation_definition_id
    ${target}
    where r.tenant_id = ${tenantId} and r.source_entity_id = ${DECLARING} and r.scope = 'spec'
      and ${definedAs(relation)}
  )`;
}

export function relatedToSet(
  { blueprint, direction, required }: ResolvedRelatedTo,
  names: string[],
  scope: RelationScope,
): SQL {
  const definition = required === undefined ? sql`true` : sql`d.required = ${required}`;
  const start = named(blueprint, names, scope);
  const upstream = hop(start, 'forward', definition, scope);
  const downstream = hop(start, 'backward', definition, scope);
  if (direction === 'upstream') return upstream;
  if (direction === 'downstream') return downstream;
  return sql`${upstream} union all ${downstream}`;
}

/** Always walks from the named entities, which are few, to the results. */
export function pathSet({ from, steps }: ResolvedPath, names: string[], scope: RelationScope): SQL {
  if (from !== undefined) {
    return steps.reduce(
      (reached, step) => walk(reached, 'forward', step, scope),
      named(from, names, scope),
    );
  }
  const last = steps.at(-1);
  if (last === undefined) throw new Error('A path has no steps');
  return steps.reduceRight(
    (reached, step) => walk(reached, 'backward', step, scope),
    namedTargets(last.relation, names, scope),
  );
}
