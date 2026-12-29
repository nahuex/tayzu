/**
 * The values of the properties that Tayzu works out, as SQL (011 design D2 to D5). Each query gives a
 * row for each id of `base`, so it serves the entities of a page and every one of a blueprint.
 *
 * Every entity that a path reaches passes the filter of Cerbos, also the ones in the middle. The
 * filter names `catalog_entity`, so each step reads it without an alias, in a query of its own.
 */
import { sql, type SQL } from 'drizzle-orm';

import {
  type ComputedAggregation,
  type ComputedCalculation,
  type ComputedMirror,
  type ComputedProperty,
  planOf,
} from '../domain/computed-resolve.js';
import type { ResolvedField, ResolvedGroup } from '../domain/filter-types.js';
import { OWNER_TEAM_RELATION, TEAM_BLUEPRINT_IDENTIFIER } from '../domain/identifiers.js';
import { defaultCatalogLimits } from '../domain/limits.js';
import { catalogEntity } from './schema.js';
import { storedInstant } from './stored-instant-sql.js';

export interface ComputedScope {
  readonly tenantId: string;
  /** What the caller may list. Without it, everything in the tenant. */
  readonly authorizationFilter?: SQL | undefined;
}

/** `filter-sql.ts` gives how a filter is compiled, because it needs this module too. */
export interface ComputedOptions extends ComputedScope {
  readonly compileQuery: (query: ResolvedGroup, scope: ComputedScope) => SQL;
}

/** Why there is no value. `not_allowed` comes only from the definition, never from the value. */
export type ComputedProblemCode = 'too_large' | 'not_allowed' | 'not_ready' | 'failed';

const { maxValueBytes, maxMirroredValues } = defaultCatalogLimits.computed;

/** Seconds. A month is the mean one. */
const PERIOD_SECONDS = { hour: 3_600, day: 86_400, week: 604_800, month: 2_629_746 } as const;

const NOTHING = sql`null::jsonb`;
const NO_PROBLEM = sql`null::text`;

type Direction = 'forward' | 'backward';

/**
 * `query`, worked out once. A step is in the next one, and without good statistics, as in a new
 * organization, PostgreSQL reads a side of a join again for each row of the other: with 5 steps, that
 * is a power of 5.
 */
const once = (query: SQL): SQL =>
  sql`(with once as materialized (${query}) select once.id, once.at from once)`;

/**
 * One relation away from the `at` of `from`, still without the filter of what the caller may list.
 * `offset 0` makes PostgreSQL follow the relations first: it would check that filter for every
 * entity of the organization, and then keep a few.
 */
function step(from: SQL, direction: Direction, definition: SQL, tenantId: string): SQL {
  const source = sql`r.source_entity_id`;
  const target = sql`r.target_entity_id`;
  const [near, far] = direction === 'forward' ? [source, target] : [target, source];
  return sql`
    select p.id, ${far} as at
    from ${once(from)} p
    join catalog_entity_relation r
      on r.tenant_id = ${tenantId} and ${near} = p.at and r.scope = 'spec'
    join catalog_relation_definition d
      on d.tenant_id = ${tenantId} and d.id = r.relation_definition_id and ${definition}
    offset 0`;
}

/** `edge` and its entity, that the caller may list, as the row of `catalog_entity`. */
const joinListed = (edges: SQL, { tenantId, authorizationFilter }: ComputedScope): SQL => sql`
  from ${once(edges)} edge
  join catalog_entity on ${catalogEntity.tenantId} = ${tenantId} and ${catalogEntity.id} = edge.at
    and (${authorizationFilter ?? sql`true`})`;

/** The entities at the end of the edges that the caller may list. */
const listed = (edges: SQL, scope: ComputedScope): SQL =>
  sql`select edge.id, edge.at ${joinListed(edges, scope)}`;

const START = sql`select b.id, b.id as at from base b`;

/** The last edges still have no filter, and an entity that is reached twice is there twice. */
function walk(steps: readonly string[], direction: Direction, scope: ComputedScope): SQL {
  const inOrder = direction === 'forward' ? steps : [...steps].reverse();
  return inOrder.reduce(
    (from, relation, index) =>
      step(
        index === 0 ? from : sql`select distinct l.id, l.at from (${listed(from, scope)}) l`,
        direction,
        sql`d.identifier = ${relation}`,
        scope.tenantId,
      ),
    START,
  );
}

/** Each entity of the target once for each id, still without the filter. */
function reached({ target, route, relations }: ComputedAggregation, scope: ComputedScope): SQL {
  const { tenantId } = scope;
  if (route !== undefined) {
    const direction = route.from === 'here' ? 'forward' : 'backward';
    const edges = walk(route.steps, direction, scope);
    // A relation points once at each entity, so one step reaches nobody twice.
    return route.steps.length === 1 ? edges : sql`select distinct w.id, w.at from (${edges}) w`;
  }
  const blueprint = sql`(
    select t.id from catalog_blueprint t
    where t.tenant_id = ${tenantId} and t.identifier = ${target}
  )`;
  const to = step(START, 'forward', sql`d.target_blueprint_id = ${blueprint}`, tenantId);
  const from = step(START, 'backward', sql`d.source_blueprint_id = ${blueprint}`, tenantId);
  if (relations.to + relations.from === 1) return relations.to === 1 ? to : from;
  return sql`(${to}) union (${from})`;
}

const META = {
  identifier: sql`to_jsonb(${catalogEntity.identifier})`,
  title: sql`to_jsonb(${catalogEntity.title})`,
  createdAt: asJsonDate(sql`${catalogEntity.createdAt}`),
  updatedAt: asJsonDate(sql`${catalogEntity.updatedAt}`),
};

function asJsonDate(instant: SQL): SQL {
  return sql`to_jsonb(to_char(${instant} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))`;
}

/** The team that owns the row of `catalog_entity`. */
const teamOf = (tenantId: string): SQL => sql`(
  select to_jsonb(t.identifier)
  from catalog_entity_relation o
  join catalog_relation_definition od on od.tenant_id = ${tenantId}
    and od.id = o.relation_definition_id and od.identifier = ${OWNER_TEAM_RELATION}
  join catalog_entity t on t.tenant_id = ${tenantId} and t.id = o.target_entity_id
  join catalog_blueprint tb on tb.tenant_id = ${tenantId} and tb.id = t.blueprint_id
    and tb.identifier = ${TEAM_BLUEPRINT_IDENTIFIER}
  where o.tenant_id = ${tenantId} and o.source_entity_id = ${catalogEntity.id} and o.scope = 'spec'
  limit 1
)`;

/** What the row of `catalog_entity` has in `field`, that somebody writes. */
function writtenValue(field: ResolvedField, tenantId: string): SQL {
  switch (field.source) {
    case 'spec':
      return sql`${catalogEntity.specProperties} -> ${field.name}::text`;
    case 'status':
      return sql`${catalogEntity.statusProperties} -> ${field.name}::text`;
    case 'meta':
      if (field.name === 'team') return teamOf(tenantId);
      if (field.name === 'createdBy' || field.name === 'updatedBy') break;
      return META[field.name];
    case 'computed':
      break;
  }
  throw new Error('Not a field that somebody writes');
}

/** The values of `field` at the end of `edges`, as `id`, `value` and `problem`. */
function endValues(field: ResolvedField, edges: SQL, options: ComputedOptions): SQL {
  const plan = planOf(field);
  if (plan === undefined) {
    return sql`
      select edge.id, ${writtenValue(field, options.tenantId)} as value, ${NO_PROBLEM} as problem
      ${joinListed(edges, options)}`;
  }
  return sql`
    with reach as materialized (${listed(edges, options)})
    select reach.id, e.value, e.problem from reach
    join (${valuesOf(plan, sql`select distinct reach.at as id from reach`, options)}) e
      on e.id = reach.at`;
}

/** A value is measured before it is put in a list, so a list never holds one that is too large. */
const measured = (values: SQL): SQL => sql`
  select m.id, case when m.is_large then null else m.value end as value,
    case when m.is_large then 'too_large' else m.problem end as problem
  from (
    select v.id, v.value, v.problem, octet_length(v.value::text) > ${maxValueBytes}::int as is_large
    from (${values}) v offset 0
  ) m`;

function mirrorValues(plan: ComputedMirror, options: ComputedOptions): SQL {
  const ends = measured(endValues(plan.end, walk(plan.steps, 'forward', options), options));
  if (!plan.many) return ends;

  // The list of an entity is one of the values, and its items are the ones of the mirror.
  const items = sql`
    select e.id, i.value, e.problem from (${ends}) e
    left join lateral (
      select item.value from jsonb_array_elements(
        case when jsonb_typeof(e.value) = 'array' then e.value else jsonb_build_array(e.value) end
      ) item
      where jsonb_typeof(item.value) <> 'null'
    ) i on true`;
  return measured(sql`
      select i.id, case when min(i.problem) is null then to_jsonb(
          (array_agg(distinct i.value order by i.value) filter (where i.value is not null))
            [1:${maxMirroredValues}::int]
        ) end as value, min(i.problem) as problem
      from (${items}) i group by i.id
    `);
}

const asNumber = (value: SQL): SQL =>
  sql`(case when jsonb_typeof(${value}) = 'number' then (${value} #>> '{}')::numeric end)`;

function asInstant(field: ResolvedField, value: SQL): SQL {
  if (field.source === 'meta' && field.name === 'createdAt') return sql`${catalogEntity.createdAt}`;
  if (field.source === 'meta' && field.name === 'updatedAt') return sql`${catalogEntity.updatedAt}`;
  return storedInstant(sql`(${value} #>> '{}')`);
}

/** The operation over the entities of the group, as a number. Null for none, except what is counted. */
function operation({ spec }: ComputedAggregation): SQL {
  const number = sql`c.number`;
  const instant = sql`c.instant`;
  const periods = (averageOf: keyof typeof PERIOD_SECONDS): SQL =>
    sql`greatest(1, extract(epoch from now() - min(${instant})) / ${PERIOD_SECONDS[averageOf]}::int)`;
  if (spec.calculationBy === 'entities') {
    return spec.func === 'count'
      ? sql`count(*)::numeric`
      : sql`nullif(count(${instant}), 0) / ${periods(spec.averageOf)}`;
  }
  switch (spec.func) {
    case 'sum':
      return sql`sum(${number})`;
    case 'min':
      return sql`min(${number})`;
    case 'max':
      return sql`max(${number})`;
    case 'median':
      return sql`(percentile_cont(0.5) within group (order by ${number}::float8))::numeric`;
    case 'average':
      return spec.averageOf === 'total'
        ? sql`avg(${number})`
        : sql`sum(${number}) filter (where ${instant} is not null) / ${periods(spec.averageOf)}`;
  }
}

function aggregationValues(plan: ComputedAggregation, options: ComputedOptions): SQL {
  const { measured: number, time, query, spec } = plan;
  const { tenantId } = options;
  const isStored = [number, time].some((field) => field && planOf(field) !== undefined);
  // What another one works out needs to know which entities, before the values are read.
  const edges = isStored ? sql`select reach.id, reach.at from reach` : reached(plan, options);
  const reach = isStored
    ? sql`with reach as materialized (${listed(reached(plan, options), options)})`
    : sql``;
  /** The value of a field, with the join that it needs. */
  const read = (field: ResolvedField | undefined, alias: string): { value: SQL; join: SQL } => {
    if (field === undefined) return { value: NOTHING, join: sql`` };
    const computed = planOf(field);
    if (computed === undefined) return { value: writtenValue(field, tenantId), join: sql`` };
    const name = sql.identifier(alias);
    const values = valuesOf(computed, sql`select distinct reach.at as id from reach`, options);
    return {
      value: sql`${name}.value`,
      join: sql`join (${values}) ${name} on ${name}.id = edge.at`,
    };
  };
  const numbers = read(number, 'measured');
  const times = read(time, 'times');
  const isCounted = spec.func === 'count' || spec.func === 'sum';
  const value = isCounted ? sql`coalesce(g.value, 0)` : sql`g.value`;
  return sql`${reach}
    select b.id, to_jsonb(${value}) as value, ${NO_PROBLEM} as problem
    from base b left join (
      select c.id, ${operation(plan)} as value
      from (
        select edge.id, ${asNumber(numbers.value)} as number,
          ${time === undefined ? sql`null::timestamptz` : asInstant(time, times.value)} as instant
        ${joinListed(edges, options)}
        ${numbers.join} ${times.join}
        where ${query === undefined ? sql`true` : options.compileQuery(query, options)}
      ) c
      group by c.id
    ) g on g.id = b.id`;
}

/** What the worker stored. Values of another definition are as none (D4). */
function calculationValues(
  { name, storedBasis }: ComputedCalculation,
  { tenantId }: ComputedOptions,
): SQL {
  return sql`
    select b.id, c.results -> ${name}::text -> 'value' as value,
      case when c.entity_id is null then 'not_ready' else c.results -> ${name}::text ->> 'problem' end
        as problem,
      c.entity_version < e.version as stale
    from base b
    join catalog_entity e on e.tenant_id = ${tenantId} and e.id = b.id
    left join catalog_entity_calculation c
      on c.tenant_id = ${tenantId} and c.entity_id = b.id and c.basis = ${storedBasis}`;
}

/**
 * A row for each id of `base`, a query with a column `id`: its `value`, null without one, the `problem`
 * when that is why, and whether it is `stale`: of before the last change of the entity.
 */
export function valuesOf(plan: ComputedProperty, base: SQL, options: ComputedOptions): SQL {
  // Nobody learns from it whether there is a value, or whether it failed (D5).
  if (plan.restricted && options.authorizationFilter !== undefined) {
    return sql`select b.id, ${NOTHING} as value, 'not_allowed' as problem, false as stale
      from (${base}) b`;
  }
  const start = sql`with base as materialized (${base})`;
  switch (plan.kind) {
    case 'calculation':
      return sql`${start} ${calculationValues(plan, options)}`;
    case 'aggregation':
      return sql`${start} select v.*, false as stale from (${aggregationValues(plan, options)}) v`;
    case 'mirror':
      return sql`${start}
        select b.id, nullif(v.value, 'null'::jsonb) as value, v.problem, false as stale
        from base b left join (${mirrorValues(plan, options)}) v on v.id = b.id`;
  }
}
