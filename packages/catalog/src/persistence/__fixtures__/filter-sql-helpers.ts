/** Runs a filter against PostgreSQL, for the `../filter-sql*.int.test.ts` files (005 groups 3 to 5). */
import { withTenantTransaction } from '@tayzu/db';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { PgDialect } from 'drizzle-orm/pg-core';
import { expect } from 'vitest';

import { compileFilter, type FilterCaller } from '../filter-sql.js';
import { parseFilter, resolveFilter, type ResolvedGroup } from '../../domain/filter.js';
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
}

export function resolve(blueprint: string, input: unknown, timeZone?: string): ResolvedGroup {
  const found = findBlueprint(blueprint);
  if (found === undefined) throw new Error(`no blueprint ${blueprint}`);
  return resolveFilter(parseFilter(input), {
    blueprint: found,
    blueprints: findBlueprint,
    now: NOW,
    ...(timeZone === undefined ? {} : { timeZone }),
  });
}

function compile(world: World, blueprint: string, input: unknown, options: RunOptions): SQL {
  return compileFilter(resolve(blueprint, input, options.timeZone), {
    tenantId: world.tenantId,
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
