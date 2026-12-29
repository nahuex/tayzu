/**
 * The scorecards that a filter names (012 design D5), for the search and for the filter of a
 * saved view.
 */
import type { CerbosClient } from '@tayzu/authz';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import type { CatalogContext } from '../domain/context.js';
import type { Filter, FilterBlueprint, ResolveFilterOptions } from '../domain/filter.js';
import { scorecardsOf } from '../domain/filter.js';
import {
  resolveScorecard,
  SCORECARD_IDENTIFIER_PATTERN,
  type ResolvedScorecard,
} from '../domain/scorecard.js';
import { selectBlueprintScorecards } from '../persistence/scorecards-repository.js';
import { callerMayEach } from './caller-may.js';
import { scorecardCheck } from './scorecard-check.js';

export interface FilterScorecards {
  /** How `resolveFilter` finds them. One that the caller may not view is as if it did not exist. */
  readonly find: NonNullable<ResolveFilterOptions['scorecards']>;
  readonly resolved: ReadonlyMap<string, ResolvedScorecard>;
}

type ScorecardRows = Awaited<ReturnType<typeof selectBlueprintScorecards>>;

/** Reads nothing for a filter that names none. */
export function loadFilterScorecards(
  { tx, authz, ctx }: { tx: NodePgDatabase; authz: CerbosClient; ctx: CatalogContext },
  blueprint: FilterBlueprint,
  filter: Filter,
): Promise<FilterScorecards> {
  return load({ tx, tenantId: ctx.tenantId }, blueprint, filter, async (rows) => {
    const allowed = await callerMayEach(
      authz,
      ctx,
      rows.map((row) => scorecardCheck('view', row.blueprint, row.identifier)),
    );
    return rows.filter((_, index) => allowed[index] === true);
  });
}

/** Every one, for a filter that nobody asks for (010 design D5). */
export function loadFilterScorecardsAsSystem(
  from: { readonly tx: NodePgDatabase; readonly tenantId: string },
  blueprint: FilterBlueprint,
  filter: Filter,
): Promise<FilterScorecards> {
  return load(from, blueprint, filter, (rows) => Promise.resolve(rows));
}

async function load(
  { tx, tenantId }: { readonly tx: NodePgDatabase; readonly tenantId: string },
  blueprint: FilterBlueprint,
  filter: Filter,
  whatIsSeen: (rows: ScorecardRows) => Promise<ScorecardRows>,
): Promise<FilterScorecards> {
  // The database refuses some of the texts that are not an identifier.
  const names = scorecardsOf(filter).filter((name) => SCORECARD_IDENTIFIER_PATTERN.test(name));
  if (names.length === 0) return { find: () => undefined, resolved: new Map() };

  const rows = await selectBlueprintScorecards(tx, tenantId, blueprint.identifier, names);
  const visible = new Map(
    (await whatIsSeen(rows)).map(({ identifier, definition }) => [identifier, definition]),
  );
  const now = new Date();
  return {
    find: (identifier) => visible.get(identifier),
    resolved: new Map(
      [...visible].map(([identifier, definition]) => [
        identifier,
        resolveScorecard(definition, blueprint, now),
      ]),
    ),
  };
}
