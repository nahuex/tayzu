/**
 * The other blueprints a filter reaches (005 design D2, D3), for the search and
 * for the filter of a saved view.
 */
import type {
  Filter,
  FilterBlueprint,
  FilterRule,
  ResolveFilterOptions,
} from '../domain/filter.js';
import type { FilterPropertySchema } from '../domain/filter.js';
import {
  selectBlueprintRelationTargets,
  type BlueprintRepositoryTx,
  type BlueprintRow,
} from '../persistence/blueprints-repository.js';
import { loadEntityRelationDefinitions, type LoadedRelationDefinitions } from './entity-page.js';

/** The blueprint of `row` as a filter needs it. */
export function filterBlueprintOf(
  row: BlueprintRow,
  { definitions }: Pick<LoadedRelationDefinitions, 'definitions'>,
): FilterBlueprint {
  return {
    identifier: row.identifier,
    schema: row.schema as FilterPropertySchema,
    statusSchema: (row.status_schema ?? undefined) as FilterPropertySchema | undefined,
    relations: definitions,
  };
}

export async function loadFilterBlueprint(
  tx: BlueprintRepositoryTx,
  tenantId: string,
  row: BlueprintRow,
): Promise<FilterBlueprint> {
  return filterBlueprintOf(row, await loadEntityRelationDefinitions(tx, tenantId, row.id));
}

/** Whether a rule names another blueprint, or leads to one. */
function reachesOtherBlueprints(rule: FilterRule): boolean {
  if ('rules' in rule) return rule.rules.some(reachesOtherBlueprints);
  return rule.operator === 'relatedTo' || rule.operator === 'matchAny';
}

/**
 * How `resolveFilter` finds the other blueprints of the tenant. They are read
 * only when a rule needs them, with their relations only: no rule reads another
 * schema.
 */
export async function loadFilterBlueprints(
  tx: BlueprintRepositoryTx,
  tenantId: string,
  filter: Filter,
): Promise<ResolveFilterOptions['blueprints']> {
  const blueprints = new Map<string, FilterBlueprint>();
  if (reachesOtherBlueprints(filter)) {
    const rows = await selectBlueprintRelationTargets(tx, tenantId);
    for (const { blueprint, relation, target } of rows) {
      const found = blueprints.get(blueprint) ?? {
        identifier: blueprint,
        schema: { properties: {} },
        relations: Object.create(null) as FilterBlueprint['relations'],
      };
      if (relation !== null && target !== null) found.relations[relation] = { target };
      blueprints.set(blueprint, found);
    }
  }
  return (identifier) => blueprints.get(identifier);
}
