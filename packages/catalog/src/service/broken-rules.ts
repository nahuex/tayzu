/** Which rules the entities do not pass now, whatever is stored (057 design D2). */
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { resolveScorecard } from '../domain/scorecard.js';
import type { BlueprintRow } from '../persistence/blueprints-repository.js';
import { type ScorecardRow, selectScorecardResults } from '../persistence/scorecards-repository.js';
import { loadFilterBlueprint } from './filter-blueprints.js';

export type IsBroken = (scorecardId: string, rule: string, entity: string) => boolean;

/** Not one that is passed or cannot be checked, nor of an entity that the filter leaves out. */
export async function readBrokenRules(
  tx: NodePgDatabase,
  tenantId: string,
  blueprint: BlueprintRow,
  scorecards: readonly ScorecardRow[],
  entities: readonly string[],
): Promise<IsBroken> {
  if (scorecards.length === 0 || entities.length === 0) return () => false;
  const source = await loadFilterBlueprint(tx, tenantId, blueprint);
  const now = new Date();
  const resolved = scorecards.map(({ definition }) => resolveScorecard(definition, source, now));
  const scope = { tenantId, blueprintId: blueprint.id };
  const results = await selectScorecardResults(tx, scope, entities, resolved);
  return (scorecardId, rule, entity) => {
    const position = scorecards.findIndex(({ id }) => id === scorecardId);
    const rules = resolved[position]?.rules ?? [];
    const index = rules.findIndex(({ identifier }) => identifier === rule);
    if ((rules[index]?.query ?? null) === null) return false;
    return results.get(entity)?.[position]?.[index] === false;
  };
}
