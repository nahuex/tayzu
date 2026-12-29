/**
 * The properties of the entity page (047 design D4 and D8): what the blueprint's layout
 * says, split into the two regions of the page, each in its own order.
 *
 * The layout may be older than the blueprint, so stale ids are handled as for the columns.
 */
import type { CatalogContractClient } from '@tayzu/catalog/contract';

import { computedIds, type WithComputed } from './computed-properties.js';
import { mergeStored, type LayoutAnswer, type ShownItem } from './resolve-columns.js';

type Blueprint = Awaited<ReturnType<CatalogContractClient['blueprints']['get']>>;

export interface ResolvedDetails {
  /** Every spec property, hidden ones included, as `property:<name>`, and `computed:<name>`. */
  readonly spec: ShownItem[];
  /** Every status property, hidden ones included, as `status:<name>`. */
  readonly status: ShownItem[];
  readonly hideEmpty: boolean;
}

/** The property's name in its schema, from its id in the layout. */
export function propertyName(id: string): string {
  return id.slice(id.indexOf(':') + 1);
}

export function resolveDetails(input: {
  readonly blueprint: Pick<Blueprint, 'schema' | 'statusSchema'> & WithComputed;
  readonly layout: LayoutAnswer | undefined;
}): ResolvedDetails {
  const { schema, statusSchema } = input.blueprint;
  const details = input.layout?.layout?.details;
  const stored = details?.properties ?? [];
  const idsOf = (prefix: string, properties: object): string[] =>
    Object.keys(properties).map((name) => `${prefix}:${name}`);
  return {
    // The ids of the other region are unknown here, so they are left out.
    spec: mergeStored(
      [...idsOf('property', schema.properties), ...computedIds(input.blueprint)],
      stored,
    ),
    status: mergeStored(idsOf('status', statusSchema?.properties ?? {}), stored),
    hideEmpty: details?.hideEmpty ?? false,
  };
}
