/**
 * Which entities pass a filter that is part of something else, as the list of a form: when it is
 * saved, and for those that somebody chose (010 design D5).
 */
import type { CerbosClient } from '@tayzu/authz';
import { withTenantTransaction } from '@tayzu/db';
import { and, eq, sql, type SQL } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool, PoolClient } from 'pg';

import type { CatalogContext } from '../domain/context.js';
import { CatalogError } from '../domain/errors.js';
import {
  type Filter,
  type FilterBlueprint,
  type FilterRule,
  findField,
  operandOf,
  parseFilter,
  resolveFilter,
  type ValueType,
} from '../domain/filter.js';
import { defaultCatalogLimits } from '../domain/limits.js';
import { selectBlueprintRow } from '../persistence/blueprints-repository.js';
import { compileFilter, type FilterCaller } from '../persistence/filter-sql.js';
import { catalogEntity } from '../persistence/schema.js';
import { planEntityList } from './entity-list-plan.js';
import { loadFilterBlueprint, loadFilterBlueprints } from './filter-blueprints.js';
import {
  type FilterScorecards,
  loadFilterScorecards,
  loadFilterScorecardsAsSystem,
} from './filter-scorecards.js';

/** As a search. */
const STATEMENT_TIMEOUT_MS = 3_000;

export interface MatchQuery {
  readonly blueprint: string;
  /** A filter of 005, untrusted. The path of a problem starts here. */
  readonly filter: unknown;
  readonly identifiers: readonly string[];
}

/** Who asks. */
interface Asker {
  readonly tenantId: string;
  readonly caller: FilterCaller;
  readonly authorizationFilter?: SQL | undefined;
  readonly scorecards: (
    tx: NodePgDatabase,
    blueprint: FilterBlueprint,
    filter: Filter,
  ) => Promise<FilterScorecards>;
}

async function readBlueprint(tx: NodePgDatabase, tenantId: string, identifier: string) {
  const row = await selectBlueprintRow(tx, tenantId, identifier);
  if (row === undefined) throw new CatalogError('CATALOG_NOT_FOUND', 'Blueprint not found');
  return { id: row.id, blueprint: await loadFilterBlueprint(tx, tenantId, row) };
}

async function selectMatching(
  tx: NodePgDatabase,
  { tenantId, caller, authorizationFilter, scorecards: loadScorecards }: Asker,
  { blueprint: name, identifiers }: MatchQuery,
  filter: Filter,
): Promise<ReadonlySet<string>> {
  const { id, blueprint } = await readBlueprint(tx, tenantId, name);
  const scorecards = await loadScorecards(tx, blueprint, filter);
  const resolved = resolveFilter(filter, {
    blueprint,
    blueprints: await loadFilterBlueprints(tx, tenantId, filter),
    scorecards: scorecards.find,
    now: new Date(),
  });
  const isAmong = and(
    eq(catalogEntity.tenantId, tenantId),
    eq(catalogEntity.blueprintId, id),
    sql`${catalogEntity.identifier} = any(${sql.param([...identifiers])}::text[])`,
  );
  const rows = await tx
    .select({ identifier: catalogEntity.identifier })
    .from(catalogEntity)
    .where(
      and(
        isAmong,
        authorizationFilter,
        compileFilter(resolved, {
          tenantId,
          authorizationFilter,
          scorecards: scorecards.resolved,
          caller,
          among: sql`select ${catalogEntity.id} from catalog_entity where ${isAmong}`,
        }),
      ),
    );
  return new Set(rows.map(({ identifier }) => identifier));
}

/**
 * Those of `identifiers` that the caller may list and that pass the filter. One that they may not
 * list is as one that does not exist. Nothing here holds a connection while it asks for the plan.
 */
export async function readMatchingIdentifiers(
  { pool, authz, ctx }: { readonly pool: Pool; readonly authz: CerbosClient; ctx: CatalogContext },
  query: MatchQuery,
): Promise<ReadonlySet<string>> {
  if (query.identifiers.length === 0) return new Set();
  const filter = parseFilter(query.filter, defaultCatalogLimits);
  const plan = await planEntityList(authz, ctx);
  if (plan.kind === 'denied') return new Set();
  const { tenantId, actor, principal } = ctx;
  const asker: Asker = {
    tenantId,
    caller: {
      actorId: actor.id,
      userIdentifier: principal?.userIdentifier,
      teams: principal?.teams ?? [],
    },
    authorizationFilter: plan.filter,
    scorecards: (tx, blueprint, of) => loadFilterScorecards({ tx, authz, ctx }, blueprint, of),
  };
  return withTenantTransaction(
    pool,
    ctx,
    (client) => selectMatching(drizzle(client), asker, query, filter),
    { statementTimeoutMs: STATEMENT_TIMEOUT_MS },
  );
}

/** With no caller, as for a workflow that another one calls. A contextual value matches nothing. */
export async function readMatchingIdentifiersAsSystem(
  { pool, tenantId }: { readonly pool: Pool; readonly tenantId: string },
  query: MatchQuery,
): Promise<ReadonlySet<string>> {
  if (query.identifiers.length === 0) return new Set();
  const filter = parseFilter(query.filter, defaultCatalogLimits);
  const asker: Asker = {
    tenantId,
    caller: { actorId: '', teams: [] },
    scorecards: (tx, ...of) => loadFilterScorecardsAsSystem({ tx, tenantId }, ...of),
  };
  return withTenantTransaction(
    pool,
    { tenantId },
    (client) => selectMatching(drizzle(client), asker, query, filter),
    { statementTimeoutMs: STATEMENT_TIMEOUT_MS },
  );
}

/** One of each type, for a value that is only known later. */
const EXAMPLES: Readonly<Record<ValueType, unknown>> = {
  text: 'x',
  number: 0,
  boolean: true,
  date: '2020-01-01T00:00:00Z',
};

/** A value that `rule` takes. Undefined when no value from an expression fits. */
function exampleOf(
  rule: FilterRule,
  blueprint: FilterBlueprint,
  scorecards: FilterScorecards['find'],
): unknown {
  if ('rules' in rule) return undefined;
  const operand = operandOf(rule.operator as Parameters<typeof operandOf>[0]);
  const fit = (value: unknown) => {
    if (operand === 'range') return undefined;
    return operand === 'many' ? [value] : value;
  };
  if ('scorecard' in rule) {
    if (rule.scorecardRule !== undefined) return true;
    return fit(scorecards(rule.scorecard)?.levels[0]?.title);
  }
  if ('relation' in rule) return fit('x');
  if (rule.operator === 'relatedTo' || rule.operator === 'matchAny') return 'x';
  const { valueType = 'text' } = findField(blueprint, rule.property) ?? {};
  return fit(EXAMPLES[valueType]);
}

function ruleAt(filter: Filter, keys: readonly (string | number)[]): FilterRule | undefined {
  let at: unknown = filter;
  for (const key of keys.slice(0, -1)) at = (at as Record<string | number, unknown>)[key];
  return at as FilterRule | undefined;
}

export interface FilterToCheck {
  readonly blueprint: string;
  readonly filter: unknown;
  /** From the filter to each `value` that is null, because an expression gives it later. */
  readonly computed: readonly (readonly (string | number)[])[];
}

/** For a save: whether the filter fits the blueprint, whatever the values that come later are. */
export async function checkEntityFilter(
  { client, tenantId }: { readonly client: PoolClient; readonly tenantId: string },
  { blueprint: name, filter: written, computed }: FilterToCheck,
): Promise<void> {
  const tx = drizzle(client);
  const filter = parseFilter(written, defaultCatalogLimits);
  const { blueprint } = await readBlueprint(tx, tenantId, name);
  const { find } = await loadFilterScorecardsAsSystem({ tx, tenantId }, blueprint, filter);
  for (const keys of computed) {
    // `parseFilter` made a copy, so what was written does not change.
    const rule = ruleAt(filter, keys);
    const example = rule && exampleOf(rule, blueprint, find);
    if (example !== undefined) Object.assign(rule as object, { value: example });
  }
  resolveFilter(filter, {
    blueprint,
    blueprints: await loadFilterBlueprints(tx, tenantId, filter),
    scorecards: find,
    now: new Date(),
  });
}
