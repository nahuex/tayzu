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
import { loadComputedBlueprints, resolveIn } from './computed-blueprints.js';
import { loadEntityRelationDefinitions, type LoadedRelationDefinitions } from './entity-page.js';

/** The blueprint of `row` as a filter needs it, with how its properties are worked out. */
export async function loadFilterBlueprint(
  tx: BlueprintRepositoryTx,
  tenantId: string,
  row: BlueprintRow,
  loaded?: Pick<LoadedRelationDefinitions, 'definitions'>,
): Promise<FilterBlueprint> {
  const { definitions } = loaded ?? (await loadEntityRelationDefinitions(tx, tenantId, row.id));
  const computed =
    row.computed === null ? undefined : await loadComputedFields(tx, tenantId, row.identifier);
  return {
    identifier: row.identifier,
    schema: row.schema as FilterPropertySchema,
    statusSchema: (row.status_schema ?? undefined) as FilterPropertySchema | undefined,
    relations: definitions,
    ...(computed && { computed }),
  };
}

/** The properties of a blueprint that Tayzu works out, as a filter needs them. */
export async function loadComputedFields(
  tx: BlueprintRepositoryTx,
  tenantId: string,
  identifier: string,
): Promise<NonNullable<FilterBlueprint['computed']>> {
  const properties = resolveIn(await loadComputedBlueprints(tx, tenantId), identifier);
  return Object.fromEntries(
    [...properties].map(([name, plan]) => [name, { property: plan.property, plan }]),
  );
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
