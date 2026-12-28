/** Runs a filter against PostgreSQL, for the `../filter-sql*.int.test.ts` files (005 groups 3 to 5). */
import { withTenantTransaction } from '@tayzu/db';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { PgDialect } from 'drizzle-orm/pg-core';
import { expect } from 'vitest';

import { compileFilter, type FilterCaller } from '../filter-sql.js';
import { parseFilter, resolveFilter, type ResolvedGroup } from '../../domain/filter.js';
import {
  parseScorecard,
  resolveScorecard,
  type ScorecardDefinition,
} from '../../domain/scorecard.js';
import type { TestDb } from '../../service/__fixtures__/blueprint-test-helpers.js';
import { findBlueprint, type World } from './filter-seed.js';

export const NOW = new Date('2026-12-23T12:00:00Z');

/** A person of no team, for the rules that do not name the caller. */
const NOBODY: FilterCaller = { actorId: 'nobody', userIdentifier: 'nobody@example.com', teams: [] };

export const and = (...rules: unknown[]) => ({ combinator: 'and', rules });
export const or = (...rules: unknown[]) => ({ combinator: 'or', rules });

export interface RunOptions {
  readonly caller?: FilterCaller;
  /** The plan: on the declaring entities through the compiler, and on the results, as the page does. */
  readonly plan?: SQL;
  readonly timeZone?: string;
  /** The scorecards of the blueprint, as somebody wrote them (012 design D5). */
  readonly scorecards?: readonly unknown[];
}

export function resolve(
  blueprint: string,
  input: unknown,
  timeZone?: string,
  scorecards: ReadonlyMap<string, ScorecardDefinition> = new Map(),
): ResolvedGroup {
  const found = findBlueprint(blueprint);
  if (found === undefined) throw new Error(`no blueprint ${blueprint}`);
  return resolveFilter(parseFilter(input), {
    blueprint: found,
    blueprints: findBlueprint,
    now: NOW,
    scorecards: (identifier) => scorecards.get(identifier),
    ...(timeZone === undefined ? {} : { timeZone }),
  });
}

function compile(world: World, blueprint: string, input: unknown, options: RunOptions): SQL {
  const found = findBlueprint(blueprint);
  if (found === undefined) throw new Error(`no blueprint ${blueprint}`);
  const scorecards = new Map(
    (options.scorecards ?? []).map((written) => {
      const definition = parseScorecard(written);
      return [definition.identifier, definition];
    }),
  );
  return compileFilter(resolve(blueprint, input, options.timeZone, scorecards), {
    tenantId: world.tenantId,
    scorecards: new Map(
      [...scorecards].map(([name, item]) => [name, resolveScorecard(item, found, NOW)]),
    ),
    caller: options.caller ?? NOBODY,
    ...(options.plan === undefined ? {} : { authorizationFilter: options.plan }),
  });
}

/** The text and the parameters that reach the database. */
export function render(world: World, blueprint: string, input: unknown, options: RunOptions = {}) {
  return new PgDialect().sqlToQuery(compile(world, blueprint, input, options));
}

/**
 * The identifiers a filter selects, sorted, on a connection that is ready. Checks
 * that the filter is true or false, never null, on every row of the blueprint.
 */
export async function select(
  db: Pick<TestDb, 'execute'>,
  world: World,
  blueprint: string,
  input: unknown,
  options: RunOptions = {},
): Promise<string[]> {
  const fragment = compile(world, blueprint, input, options);
  const rows = sql`tenant_id = ${world.tenantId} and blueprint_id = ${world.blueprintId(blueprint)}`;
  const unknown = await db.execute(
    sql`select identifier from catalog_entity where ${rows} and (${fragment}) is null`,
  );
  expect(unknown.rows, 'the filter is null on these rows').toEqual([]);
  const planned = options.plan === undefined ? sql`` : sql` and (${options.plan})`;
  const matched = await db.execute<{ identifier: string }>(
    sql`select identifier from catalog_entity where ${rows} and ${fragment}${planned}`,
  );
  return matched.rows.map((row) => row.identifier).sort();
}

/** `select` in a tenant transaction of `pool`: `tayzu_app`, or the owner, which bypasses RLS. */
export function runFilter(
  pool: TestDb,
  world: World,
  blueprint: string,
  input: unknown,
  options?: RunOptions,
): Promise<string[]> {
  return withTenantTransaction(pool.$client, world, (client) =>
    select(drizzle(client), world, blueprint, input, options),
  );
}

/** A node of `explain (format json)`, with the names PostgreSQL gives its fields. */
export interface PlanNode {
  readonly 'Node Type': string;
  readonly 'Relation Name'?: string;
  /** `InitPlan`: it runs apart from the node it hangs from, also for a `with`. */
  readonly 'Parent Relationship'?: string;
  readonly 'Actual Loops': number;
  readonly Plans?: readonly PlanNode[];
}

/**
 * Leaves PostgreSQL only nested loops, joined in the order of the query, with
 * nothing kept between two runs of a subquery. It is a plan that stale
 * statistics can lead to, without touching the statistics.
 */
const WORST_PLAN = {
  enable_hashjoin: 'off',
  enable_mergejoin: 'off',
  enable_material: 'off',
  enable_memoize: 'off',
  // With these, a join could start from the ids of the subquery, made unique.
  enable_hashagg: 'off',
  enable_sort: 'off',
  join_collapse_limit: '1',
  // With workers, the loops of a node count each worker.
  max_parallel_workers_per_gather: '0',
};

/** The node and every one below it. */
export const nodesOf = (node: PlanNode): PlanNode[] => [
  node,
  ...(node.Plans ?? []).flatMap(nodesOf),
];

/** The plan that ran for a filter, under `WORST_PLAN` in this transaction only. */
export function worstPlan(
  pool: TestDb,
  world: World,
  blueprint: string,
  input: unknown,
): Promise<PlanNode> {
  return withTenantTransaction(pool.$client, world, async (client) => {
    const db = drizzle(client);
    for (const [name, value] of Object.entries(WORST_PLAN)) {
      await db.execute(sql`select set_config(${name}, ${value}, true)`);
    }
    const { rows } = await db.execute<{ 'QUERY PLAN': [{ Plan: PlanNode }] }>(
      sql`explain (analyze, timing off, costs off, format json)
        select identifier from catalog_entity
        where tenant_id = ${world.tenantId} and blueprint_id = ${world.blueprintId(blueprint)}
          and ${compile(world, blueprint, input, {})}`,
    );
    const [row] = rows;
    if (row === undefined) throw new Error('explain gave no plan');
    return row['QUERY PLAN'][0].Plan;
  });
}
