/**
 * The properties that Tayzu works out (011 design D6), with the shape of the written ones, so that a
 * column, the page of an entity and a filter show them in the same way.
 */
import type { CatalogContractClient } from '@tayzu/catalog/contract';

type Blueprint = Awaited<ReturnType<CatalogContractClient['blueprints']['get']>>;
type PropertyDefinition = Blueprint['schema']['properties'][string];

const LISTS = ['mirrorProperties', 'calculationProperties', 'aggregationProperties'] as const;

export type WithComputed = Partial<Pick<Blueprint, (typeof LISTS)[number] | 'computed'>>;

/** Before the name of one, in the id of a column and in a layout. */
export const COMPUTED_PREFIX = 'computed:';

/** By their names, in the order in which they were written. */
export function computedDefinitions(blueprint: WithComputed): Record<string, PropertyDefinition> {
  return Object.fromEntries(
    LISTS.flatMap((list) =>
      Object.entries(blueprint[list] ?? {}).flatMap(([name, { title, icon }]) => {
        const property = blueprint.computed?.[name]?.property;
        // One that cannot be worked out any more has no type.
        if (property === undefined) return [];
        return [[name, { ...property, title, ...(icon !== undefined && { icon }) }]];
      }),
    ),
  );
}

export const computedIds = (blueprint: WithComputed): string[] =>
  Object.keys(computedDefinitions(blueprint)).map((name) => `${COMPUTED_PREFIX}${name}`);

/** The names of the ones that are shown, of a list of ids. */
export function shownComputed(
  items: readonly { readonly id: string; readonly hidden: boolean }[],
): string[] {
  return items.flatMap(({ id, hidden }) =>
    !hidden && id.startsWith(COMPUTED_PREFIX) ? [id.slice(COMPUTED_PREFIX.length)] : [],
  );
}
