/** The blueprint whose entities an aggregation uses, with what it can read of them (011 design D2). */
import type { Blueprint } from '../catalog/filter-fields.js';
import { asObject, asText } from '../workflow-graph/json.js';

import type { Catalog } from './catalog.js';
import { type Definition, itemsOf, type Kind, setAt, without } from './definition.js';

/** With only what has a title and a type: one that is being written can have neither yet. */
function withWhole(definition: Definition, kind: Kind, path: readonly string[]): Definition {
  const items = itemsOf(definition, kind);
  if (items.length === 0) return definition;
  const whole = items.filter(
    ([, item]) =>
      asText(asObject(item['title'])?.['en']) !== undefined &&
      asText(item[kind === 'relations' ? 'target' : 'type']) !== undefined &&
      (item['type'] !== 'array' || asText(asObject(item['items'])?.['type']) !== undefined),
  );
  return setAt(definition, path, Object.fromEntries(whole));
}

export function targetFor({ all }: Catalog, identifier: string): Blueprint | undefined {
  const definition = all.get(identifier);
  if (definition === undefined) return undefined;
  // Of what is worked out, an aggregation reads only the calculations.
  const own = without(definition, 'mirrorProperties', 'aggregationProperties');
  const parts = [
    ['properties', ['schema', 'properties']],
    ['status', ['statusSchema', 'properties']],
    ['relations', ['relations']],
    ['calculations', ['calculationProperties']],
  ] as const;
  const whole = parts.reduce((next, [kind, path]) => withWhole(next, kind, path), own);
  return { ...whole, identifier } as unknown as Blueprint;
}
